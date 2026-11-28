#!/usr/bin/env python3
"""CampusTrack attendance system — Python standard-library implementation."""
from __future__ import annotations

import base64
import csv
import hashlib
import hmac
import io
import json
import os
import secrets
import sqlite3
import sys
import threading
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent


def load_env_file() -> None:
    """Load simple KEY=VALUE .env entries without third-party dependencies."""
    env_file = ROOT / ".env"
    if not env_file.exists():
        return
    for raw_line in env_file.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("\"", "'"):
            value = value[1:-1]
        if key:
            os.environ.setdefault(key, value)


load_env_file()
DB_PATH = Path(os.getenv("DATABASE_PATH", str(ROOT / "campustrack.db")))
HOST = os.getenv("HOST", "127.0.0.1")
PORT = int(os.getenv("PORT", "8000"))
TZ = ZoneInfo("Asia/Karachi")
SESSION_DAYS = int(os.getenv("SESSION_DAYS", "7"))
COOKIE_SECURE = os.getenv("COOKIE_SECURE", "0").lower() in {"1", "true", "yes"}
READER_API_KEY = os.getenv("READER_API_KEY", "")
PBKDF2_ROUNDS = 310_000
DB_LOCK = threading.RLock()


def now_local() -> datetime:
    return datetime.now(TZ)


def now_iso() -> str:
    return now_local().isoformat(timespec="milliseconds")


def date_key() -> str:
    return now_local().date().isoformat()


def connect_db() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(DB_PATH, timeout=20)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    con.execute("PRAGMA journal_mode = WAL")
    return con


def password_hash(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ROUNDS)
    return f"{base64.urlsafe_b64encode(salt).decode()}${base64.urlsafe_b64encode(digest).decode()}"


def password_verify(password: str, encoded: str) -> bool:
    try:
        salt_b64, digest_b64 = encoded.split("$", 1)
        salt = base64.urlsafe_b64decode(salt_b64.encode())
        expected = base64.urlsafe_b64decode(digest_b64.encode())
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ROUNDS)
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def init_db() -> None:
    with DB_LOCK, connect_db() as con:
        con.executescript("""
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            email TEXT NOT NULL UNIQUE COLLATE NOCASE,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('admin','parent')),
            phone TEXT DEFAULT '',
            active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            csrf_token TEXT NOT NULL,
            expires_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS students (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            roll_number TEXT NOT NULL UNIQUE COLLATE NOCASE,
            class_section TEXT NOT NULL DEFAULT '',
            parent_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
            status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive')),
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS cards (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uid TEXT NOT NULL UNIQUE COLLATE NOCASE,
            student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
            label TEXT DEFAULT '',
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS attendance (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
            attendance_date TEXT NOT NULL,
            scanned_at TEXT NOT NULL,
            card_uid TEXT NOT NULL,
            source TEXT NOT NULL DEFAULT 'Mobile QR Scanner',
            scanned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
            UNIQUE(student_id, attendance_date)
        );
        CREATE TABLE IF NOT EXISTS notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            attendance_id INTEGER REFERENCES attendance(id) ON DELETE CASCADE,
            student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
            parent_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
            channel TEXT NOT NULL,
            destination TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('sent','failed','demo')),
            message TEXT NOT NULL,
            provider_reference TEXT DEFAULT '',
            detail TEXT DEFAULT '',
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance(attendance_date);
        CREATE INDEX IF NOT EXISTS idx_attendance_student ON attendance(student_id);
        CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at);
        """)
        # Legacy staff users are promoted to admin because this system has only
        # two roles: Admin and Parent. This also migrates existing databases.
        con.execute("UPDATE users SET role='admin' WHERE role='staff'")

        defaults = {
            "institute_name": "CampusTrack Institute",
            "tagline": "Attendance, connected to home.",
        }
        for key, value in defaults.items():
            con.execute("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)", (key, value))

        # Demo accounts and sample records are created only on a fresh database.
        if con.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0:
            stamp = now_iso()
            users = [
                ("Institute Admin", "admin@campus.local", password_hash("Admin123!"), "admin", ""),
                ("Demo Parent", "parent@campus.local", password_hash("Parent123!"), "parent", "+923001234567"),
            ]
            con.executemany(
                "INSERT INTO users(name,email,password_hash,role,phone,created_at) VALUES(?,?,?,?,?,?)",
                [(n, e, p, r, ph, stamp) for n, e, p, r, ph in users],
            )
            parent_id = con.execute("SELECT id FROM users WHERE email='parent@campus.local'").fetchone()[0]
            con.executemany(
                "INSERT INTO students(name,roll_number,class_section,parent_user_id,status,created_at) VALUES(?,?,?,?,?,?)",
                [
                    ("Ayaan Ahmed", "BIP-001", "Grade 6 · A", parent_id, "active", stamp),
                    ("Maryam Ahmed", "BIP-002", "Grade 4 · B", parent_id, "active", stamp),
                    ("Hamza Khan", "BIP-003", "Grade 7 · A", None, "active", stamp),
                ],
            )
            sids = con.execute("SELECT id,roll_number FROM students ORDER BY id").fetchall()
            con.executemany(
                "INSERT INTO cards(uid,student_id,label,created_at) VALUES(?,?,?,?)",
                [
                    ("04A1B2C301", sids[0]["id"], "Ayaan · Demo card", stamp),
                    ("04A1B2C302", sids[1]["id"], "Maryam · Demo card", stamp),
                    ("04A1B2C303", sids[2]["id"], "Hamza · Demo card", stamp),
                ],
            )
        con.commit()


def get_setting(con: sqlite3.Connection, key: str, default: str = "") -> str:
    row = con.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    return row["value"] if row else default


def normalize_phone(phone: str) -> str:
    raw = "".join(ch for ch in (phone or "") if ch.isdigit() or ch == "+")
    if raw.startswith("00"):
        raw = "+" + raw[2:]
    if raw.startswith("0") and len(raw) >= 10:
        raw = "+92" + raw[1:]
    if raw and not raw.startswith("+"):
        raw = "+" + raw
    return raw


def send_whatsapp(phone: str, message: str, student_name: str, institute: str, timestamp: str) -> tuple[str, str, str, str]:
    token = os.getenv("WHATSAPP_ACCESS_TOKEN", "").strip()
    phone_id = os.getenv("WHATSAPP_PHONE_NUMBER_ID", "").strip()
    template = os.getenv("WHATSAPP_TEMPLATE_NAME", "student_arrival").strip()
    version = os.getenv("WHATSAPP_API_VERSION", "v23.0").strip()
    if not token or not phone_id:
        return "demo", "", "WhatsApp not configured", "demo"
    destination = normalize_phone(phone)
    if not destination:
        return "failed", "", "Parent phone number is missing", "whatsapp"
    # Meta WhatsApp Cloud API template: {{1}} student, {{2}} institute, {{3}} exact check-in time.
    body = {
        "messaging_product": "whatsapp",
        "to": destination,
        "type": "template",
        "template": {
            "name": template,
            "language": {"code": os.getenv("WHATSAPP_TEMPLATE_LANGUAGE", "en")},
            "components": [{"type": "body", "parameters": [
                {"type": "text", "text": student_name},
                {"type": "text", "text": institute},
                {"type": "text", "text": timestamp},
            ]}],
        },
    }
    req = urllib.request.Request(
        f"https://graph.facebook.com/{version}/{phone_id}/messages",
        data=json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=12) as response:
            payload = json.loads(response.read().decode("utf-8"))
        ref = (payload.get("messages") or [{}])[0].get("id", "")
        return "sent", ref, "WhatsApp API accepted the message", "whatsapp"
    except Exception as exc:
        return "failed", "", str(exc)[:220], "whatsapp"


def send_twilio(phone: str, message: str) -> tuple[str, str, str, str]:
    sid = os.getenv("TWILIO_ACCOUNT_SID", "").strip()
    token = os.getenv("TWILIO_AUTH_TOKEN", "").strip()
    sender = os.getenv("TWILIO_FROM_NUMBER", "").strip()
    if not sid or not token or not sender:
        return "demo", "", "Twilio SMS not configured", "demo"
    destination = normalize_phone(phone)
    if not destination:
        return "failed", "", "Parent phone number is missing", "sms"
    data = urllib.parse.urlencode({"To": destination, "From": sender, "Body": message}).encode()
    auth = base64.b64encode(f"{sid}:{token}".encode()).decode()
    req = urllib.request.Request(
        f"https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json",
        data=data,
        headers={"Authorization": f"Basic {auth}", "Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=12) as response:
            payload = json.loads(response.read().decode("utf-8"))
        return "sent", payload.get("sid", ""), "Twilio accepted the SMS", "sms"
    except Exception as exc:
        return "failed", "", str(exc)[:220], "sms"


def create_notifications(con: sqlite3.Connection, student: sqlite3.Row, attendance_id: int, scanned_at: str) -> list[dict]:
    parent = None
    if student["parent_user_id"]:
        parent = con.execute("SELECT * FROM users WHERE id=? AND active=1", (student["parent_user_id"],)).fetchone()
    institute = get_setting(con, "institute_name", "Your Institute")
    human_time = datetime.fromisoformat(scanned_at).astimezone(TZ).strftime("%d %b %Y, %I:%M:%S %p")
    message = f"Assalamu Alaikum. {student['name']} has arrived at {institute} on {human_time}."
    outcomes: list[dict] = []
    channels = []
    if os.getenv("WHATSAPP_ACCESS_TOKEN") and os.getenv("WHATSAPP_PHONE_NUMBER_ID"):
        channels.append("whatsapp")
    if os.getenv("TWILIO_ACCOUNT_SID") and os.getenv("TWILIO_AUTH_TOKEN") and os.getenv("TWILIO_FROM_NUMBER"):
        channels.append("sms")
    if not channels:
        channels = ["demo"]
    phone = parent["phone"] if parent else ""
    for channel in channels:
        if channel == "whatsapp":
            status, ref, detail, actual_channel = send_whatsapp(phone, message, student["name"], institute, human_time)
        elif channel == "sms":
            status, ref, detail, actual_channel = send_twilio(phone, message)
        else:
            status, ref, detail, actual_channel = "demo", "", "No messaging provider configured; no message was sent", "demo"
        destination = normalize_phone(phone) or "No parent contact linked"
        con.execute(
            "INSERT INTO notifications(attendance_id,student_id,parent_user_id,channel,destination,status,message,provider_reference,detail,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (attendance_id, student["id"], parent["id"] if parent else None, actual_channel, destination, status, message, ref, detail, now_iso()),
        )
        outcomes.append({"channel": actual_channel, "status": status, "detail": detail, "destination": destination})
    return outcomes


def qr_svg(payload: str) -> str:
    """Render an opaque card token as a crisp, dependency-free SVG QR image."""
    vendor_path = str(ROOT / "vendor")
    if vendor_path not in sys.path:
        sys.path.insert(0, vendor_path)
    import qrcode
    from qrcode.constants import ERROR_CORRECT_M
    code = qrcode.QRCode(version=None, error_correction=ERROR_CORRECT_M, box_size=1, border=4)
    code.add_data(payload)
    code.make(fit=True)
    matrix = code.get_matrix()
    size = len(matrix)
    paths = "".join(f"M{x},{y}h1v1h-1z" for y, row in enumerate(matrix) for x, dark in enumerate(row) if dark)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 {size} {size}" '
            f'role="img" aria-label="Student QR attendance code" shape-rendering="crispEdges">'
            f'<rect width="{size}" height="{size}" fill="#fff"/>'
            f'<path d="{paths}" fill="#111827"/></svg>')


def safe_user(row: sqlite3.Row | dict) -> dict:
    return {"id": row["id"], "name": row["name"], "email": row["email"], "role": row["role"], "phone": row["phone"] or ""}


class AppServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class Handler(BaseHTTPRequestHandler):
    server_version = "CampusTrack/1.0"

    def log_message(self, fmt: str, *args) -> None:
        print(f"[{now_local().strftime('%Y-%m-%d %H:%M:%S')}] {self.address_string()} {fmt % args}")

    def _headers(self, content_type: str = "application/json; charset=utf-8", length: int | None = None) -> None:
        self.send_header("Content-Type", content_type)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self' https://unpkg.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:; connect-src 'self' https://unpkg.com; base-uri 'self'; frame-ancestors 'none'; form-action 'self'")
        if length is not None:
            self.send_header("Content-Length", str(length))

    def send_json(self, status: int, payload: dict | list, extra_headers: list[tuple[str, str]] | None = None) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self._headers(length=len(raw))
        for key, value in extra_headers or []:
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(raw)

    def send_text(self, status: int, text: str, content_type: str = "text/plain; charset=utf-8") -> None:
        raw = text.encode("utf-8")
        self.send_response(status)
        self._headers(content_type, len(raw))
        self.end_headers()
        self.wfile.write(raw)

    def body_json(self) -> dict:
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if size > 64_000:
                raise ValueError("Request too large")
            return json.loads(self.rfile.read(size).decode("utf-8")) if size else {}
        except Exception as exc:
            raise ValueError("Invalid JSON body") from exc

    def db(self) -> sqlite3.Connection:
        return connect_db()

    def path_parts(self) -> tuple[str, dict[str, list[str]]]:
        parsed = urllib.parse.urlparse(self.path)
        return parsed.path, urllib.parse.parse_qs(parsed.query)

    def current_session(self, con: sqlite3.Connection):
        cookie = SimpleCookie(self.headers.get("Cookie", ""))
        morsel = cookie.get("campus_session")
        if not morsel:
            return None
        token_hash = hashlib.sha256(morsel.value.encode()).hexdigest()
        row = con.execute(
            "SELECT s.*,u.id AS id,u.name,u.email,u.role,u.phone,u.active FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?",
            (token_hash,),
        ).fetchone()
        if not row or not row["active"] or datetime.fromisoformat(row["expires_at"]) < now_local():
            if row:
                con.execute("DELETE FROM sessions WHERE token_hash=?", (token_hash,))
            return None
        return row

    def require_user(self, con: sqlite3.Connection, roles: tuple[str, ...] | None = None):
        session = self.current_session(con)
        if not session:
            self.send_json(401, {"error": "Please sign in again"})
            return None
        if roles and session["role"] not in roles:
            self.send_json(403, {"error": "You do not have permission for this action"})
            return None
        return session

    def check_csrf(self, session: sqlite3.Row) -> bool:
        supplied = self.headers.get("X-CSRF-Token", "")
        return bool(supplied) and hmac.compare_digest(supplied, session["csrf_token"])

    def do_GET(self) -> None:
        path, query = self.path_parts()
        if path == "/" or path == "/index.html":
            return self.send_static("index.html", "text/html; charset=utf-8")
        if path in ("/app.js", "/styles.css", "/setup-guide.html"):
            return self.send_static(path.lstrip("/"), "text/javascript; charset=utf-8" if path.endswith(".js") else "text/css; charset=utf-8" if path.endswith(".css") else "text/html; charset=utf-8")
        if path == "/favicon.ico":
            return self.send_text(204, "")
        if not path.startswith("/api/"):
            return self.send_json(404, {"error": "Not found"})
        with self.db() as con:
            if path == "/api/health":
                return self.send_json(200, {"ok": True, "time": now_iso()})
            session = self.require_user(con)
            if not session:
                return
            role = session["role"]
            if path.startswith("/api/cards/") and path.endswith("/qr.svg"):
                if role != "admin":
                    return self.send_json(403, {"error": "Not allowed"})
                try:
                    card_id = int(path.split("/")[3])
                except (ValueError, IndexError):
                    return self.send_json(400, {"error": "Invalid QR card id"})
                card = con.execute("SELECT uid FROM cards WHERE id=?", (card_id,)).fetchone()
                if not card:
                    return self.send_json(404, {"error": "QR card not found"})
                try:
                    return self.send_text(200, qr_svg(card["uid"]), "image/svg+xml; charset=utf-8")
                except Exception:
                    return self.send_json(500, {"error": "Could not generate QR image"})
            if path == "/api/me":
                return self.send_json(200, {"user": safe_user(session), "csrf": session["csrf_token"], "timezone": "Asia/Karachi"})
            if path == "/api/dashboard":
                if role == "parent":
                    return self.parent_dashboard(con, session)
                today = date_key()
                total = con.execute("SELECT COUNT(*) FROM students WHERE status='active'").fetchone()[0]
                present = con.execute("SELECT COUNT(*) FROM attendance WHERE attendance_date=?", (today,)).fetchone()[0]
                scans = con.execute("""SELECT a.id,a.scanned_at,a.attendance_date,s.name,s.roll_number,s.class_section,a.card_uid
                    FROM attendance a JOIN students s ON s.id=a.student_id ORDER BY a.id DESC LIMIT 9""").fetchall()
                students = con.execute("SELECT COUNT(*) FROM students WHERE status='active'").fetchone()[0]
                week = []
                for offset in range(6, -1, -1):
                    day = (now_local().date() - timedelta(days=offset)).isoformat()
                    count = con.execute("SELECT COUNT(*) FROM attendance WHERE attendance_date=?", (day,)).fetchone()[0]
                    week.append({"date": day, "count": count})
                return self.send_json(200, {
                    "institute": get_setting(con, "institute_name", "CampusTrack Institute"),
                    "today": today, "present": present, "absent": max(0, total - present),
                    "total_students": students,
                    "attendance_rate": round(present * 100 / total) if total else 0,
                    "week": week, "recent": [dict(r) for r in scans],
                })
            if path == "/api/students":
                if role != "admin":
                    return self.send_json(403, {"error": "Not allowed"})
                rows = con.execute("""SELECT s.*,u.name AS parent_name,u.email AS parent_email,u.phone AS parent_phone,
                    (SELECT GROUP_CONCAT(uid, ', ') FROM cards c WHERE c.student_id=s.id) AS card_uids
                    FROM students s LEFT JOIN users u ON u.id=s.parent_user_id ORDER BY s.id DESC""").fetchall()
                return self.send_json(200, {"students": [dict(r) for r in rows]})
            if path == "/api/accounts":
                if role != "admin":
                    return self.send_json(403, {"error": "Admin only"})
                rows = con.execute("""SELECT u.id,u.name,u.email,u.role,u.phone,u.active,u.created_at,
                    (SELECT COUNT(*) FROM students s WHERE s.parent_user_id=u.id) AS linked_students
                    FROM users u WHERE u.role='parent' ORDER BY u.name""").fetchall()
                return self.send_json(200, {"accounts": [dict(r) for r in rows]})
            if path == "/api/cards":
                if role != "admin":
                    return self.send_json(403, {"error": "Not allowed"})
                rows = con.execute("""SELECT c.*,s.name AS student_name,s.roll_number,s.class_section
                    FROM cards c JOIN students s ON s.id=c.student_id ORDER BY c.id DESC""").fetchall()
                return self.send_json(200, {"cards": [dict(r) for r in rows]})
            if path == "/api/attendance":
                if role == "parent":
                    return self.parent_attendance(con, session, query)
                start = query.get("from", [""])[0]
                end = query.get("to", [""])[0]
                search = query.get("q", [""])[0].strip()
                sql = """SELECT a.*,s.name,s.roll_number,s.class_section,u.name AS parent_name
                         FROM attendance a JOIN students s ON s.id=a.student_id
                         LEFT JOIN users u ON u.id=s.parent_user_id WHERE 1=1"""
                args: list = []
                if start:
                    sql += " AND a.attendance_date>=?"; args.append(start)
                if end:
                    sql += " AND a.attendance_date<=?"; args.append(end)
                if search:
                    sql += " AND (s.name LIKE ? OR s.roll_number LIKE ?)"; args += [f"%{search}%", f"%{search}%"]
                sql += " ORDER BY a.scanned_at DESC LIMIT 500"
                rows = con.execute(sql, args).fetchall()
                return self.send_json(200, {"attendance": [dict(r) for r in rows]})
            if path == "/api/notifications":
                sql = """SELECT n.*,s.name AS student_name,s.roll_number FROM notifications n
                         JOIN students s ON s.id=n.student_id WHERE 1=1"""
                args: list = []
                if role == "parent":
                    sql += " AND n.parent_user_id=?"; args.append(session["user_id"])
                sql += " ORDER BY n.id DESC LIMIT 200"
                rows = con.execute(sql, args).fetchall()
                return self.send_json(200, {"notifications": [dict(r) for r in rows]})
            if path == "/api/settings":
                if role != "admin":
                    return self.send_json(403, {"error": "Admin only"})
                return self.send_json(200, {
                    "institute_name": get_setting(con, "institute_name", "CampusTrack Institute"),
                    "tagline": get_setting(con, "tagline", ""),
                    "timezone": "Asia/Karachi",
                    "whatsapp_configured": bool(os.getenv("WHATSAPP_ACCESS_TOKEN") and os.getenv("WHATSAPP_PHONE_NUMBER_ID")),
                    "sms_configured": bool(os.getenv("TWILIO_ACCOUNT_SID") and os.getenv("TWILIO_AUTH_TOKEN") and os.getenv("TWILIO_FROM_NUMBER")),
                    "reader_api_configured": bool(READER_API_KEY),
                    "secure_cookie": COOKIE_SECURE,
                })
            if path == "/api/reports/attendance.csv":
                if role != "admin":
                    return self.send_json(403, {"error": "Not allowed"})
                rows = con.execute("""SELECT a.attendance_date,a.scanned_at,s.roll_number,s.name,s.class_section,a.card_uid,a.source
                    FROM attendance a JOIN students s ON s.id=a.student_id ORDER BY a.scanned_at DESC""").fetchall()
                out = io.StringIO()
                writer = csv.writer(out)
                writer.writerow(["Date", "Exact check-in time (Asia/Karachi)", "Roll number", "Student", "Class", "QR credential", "Scan source"])
                for r in rows:
                    writer.writerow([r["attendance_date"], r["scanned_at"], r["roll_number"], r["name"], r["class_section"], r["card_uid"], r["source"]])
                raw = out.getvalue().encode("utf-8-sig")
                self.send_response(200)
                self._headers("text/csv; charset=utf-8", len(raw))
                self.send_header("Content-Disposition", "attachment; filename=campustrack-attendance.csv")
                self.end_headers(); self.wfile.write(raw)
                return
            return self.send_json(404, {"error": "API route not found"})

    def parent_dashboard(self, con: sqlite3.Connection, session: sqlite3.Row) -> None:
        kids = con.execute("""SELECT s.id,s.name,s.roll_number,s.class_section,
            (SELECT MAX(scanned_at) FROM attendance a WHERE a.student_id=s.id) AS last_seen,
            (SELECT COUNT(*) FROM attendance a WHERE a.student_id=s.id AND a.attendance_date=?) AS present_today
            FROM students s WHERE s.parent_user_id=? AND s.status='active' ORDER BY s.name""", (date_key(), session["user_id"])).fetchall()
        notifications = con.execute("SELECT COUNT(*) FROM notifications WHERE parent_user_id=?", (session["user_id"],)).fetchone()[0]
        return self.send_json(200, {"parent_view": True, "institute": get_setting(con, "institute_name", "CampusTrack Institute"), "children": [dict(r) for r in kids], "notification_count": notifications})

    def parent_attendance(self, con: sqlite3.Connection, session: sqlite3.Row, query: dict) -> None:
        rows = con.execute("""SELECT a.*,s.name,s.roll_number,s.class_section FROM attendance a
            JOIN students s ON s.id=a.student_id WHERE s.parent_user_id=? ORDER BY a.scanned_at DESC LIMIT 300""", (session["user_id"],)).fetchall()
        return self.send_json(200, {"attendance": [dict(r) for r in rows]})

    def send_static(self, filename: str, content_type: str) -> None:
        path = (ROOT / "static" / filename).resolve()
        if ROOT / "static" not in path.parents:
            return self.send_json(403, {"error": "Forbidden"})
        try:
            raw = path.read_bytes()
        except FileNotFoundError:
            return self.send_json(404, {"error": "Asset not found"})
        self.send_response(200); self._headers(content_type, len(raw)); self.end_headers(); self.wfile.write(raw)

    def do_POST(self) -> None:
        path, _ = self.path_parts()
        try:
            data = self.body_json()
        except ValueError as exc:
            return self.send_json(400, {"error": str(exc)})
        if path == "/api/login":
            email = str(data.get("email", "")).strip().lower()
            password = str(data.get("password", ""))
            with self.db() as con:
                user = con.execute("SELECT * FROM users WHERE email=? AND active=1", (email,)).fetchone()
                if not user or not password_verify(password, user["password_hash"]):
                    time.sleep(0.25)
                    return self.send_json(401, {"error": "Email or password is incorrect"})
                token = secrets.token_urlsafe(36)
                token_hash = hashlib.sha256(token.encode()).hexdigest()
                csrf = secrets.token_urlsafe(32)
                expires = (now_local() + timedelta(days=SESSION_DAYS)).isoformat(timespec="seconds")
                con.execute("INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at) VALUES(?,?,?,?)", (token_hash, user["id"], csrf, expires))
                con.commit()
                cookie = f"campus_session={token}; HttpOnly; Path=/; SameSite=Lax; Max-Age={SESSION_DAYS*86400}"
                if COOKIE_SECURE:
                    cookie += "; Secure"
                return self.send_json(200, {"user": safe_user(user), "csrf": csrf}, [("Set-Cookie", cookie)])
        if path == "/api/reader/scan":
            supplied = self.headers.get("X-Reader-Key", "")
            if not READER_API_KEY or not hmac.compare_digest(supplied, READER_API_KEY):
                return self.send_json(401, {"error": "Reader key invalid or not configured"})
            return self.process_scan(data.get("card_uid"), None, "Network Scan API")
        with self.db() as con:
            session = self.require_user(con)
            if not session:
                return
            if not self.check_csrf(session):
                return self.send_json(403, {"error": "Security token expired. Refresh the page."})
            role = session["role"]
            if path == "/api/logout":
                cookie = SimpleCookie(self.headers.get("Cookie", "")); morsel = cookie.get("campus_session")
                if morsel:
                    con.execute("DELETE FROM sessions WHERE token_hash=?", (hashlib.sha256(morsel.value.encode()).hexdigest(),))
                headers = [("Set-Cookie", "campus_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0")]
                return self.send_json(200, {"ok": True}, headers)
            if path == "/api/password":
                current_password = str(data.get("current_password", ""))
                new_password = str(data.get("new_password", ""))
                user = con.execute("SELECT password_hash FROM users WHERE id=?", (session["user_id"],)).fetchone()
                if not password_verify(current_password, user["password_hash"]):
                    return self.send_json(400, {"error": "Current password is incorrect"})
                if len(new_password) < 10:
                    return self.send_json(400, {"error": "New password must be at least 10 characters"})
                con.execute("UPDATE users SET password_hash=? WHERE id=?", (password_hash(new_password), session["user_id"]))
                con.execute("DELETE FROM sessions WHERE user_id=? AND token_hash<>?", (session["user_id"], session["token_hash"]))
                con.commit()
                return self.send_json(200, {"message": "Password updated. Other active sessions have been signed out."})
            if role != "admin":
                return self.send_json(403, {"error": "Admin only"})
            if path == "/api/students":
                if role != "admin": return self.send_json(403, {"error": "Admin only"})
                name = str(data.get("name", "")).strip()
                roll = str(data.get("roll_number", "")).strip()
                cls = str(data.get("class_section", "")).strip()
                parent_id = data.get("parent_user_id") or None
                if not name or not roll:
                    return self.send_json(400, {"error": "Student name and roll number are required"})
                if parent_id:
                    parent = con.execute("SELECT id FROM users WHERE id=? AND role='parent' AND active=1", (parent_id,)).fetchone()
                    if not parent: return self.send_json(400, {"error": "Select a valid parent account"})
                try:
                    cur = con.execute("INSERT INTO students(name,roll_number,class_section,parent_user_id,status,created_at) VALUES(?,?,?,?,?,?)", (name, roll, cls, parent_id, "active", now_iso()))
                    con.commit()
                    return self.send_json(201, {"id": cur.lastrowid, "message": "Student added"})
                except sqlite3.IntegrityError:
                    return self.send_json(409, {"error": "This roll number is already in use"})
            if path == "/api/accounts":
                if role != "admin": return self.send_json(403, {"error": "Admin only"})
                name = str(data.get("name", "")).strip(); email = str(data.get("email", "")).strip().lower()
                password = str(data.get("password", "")); account_role = data.get("role")
                phone = normalize_phone(str(data.get("phone", "")))
                if not name or "@" not in email or len(password) < 8 or account_role != "parent":
                    return self.send_json(400, {"error": "Enter a name, valid email, password (8+ characters), and choose Parent account"})
                try:
                    cur = con.execute("INSERT INTO users(name,email,password_hash,role,phone,active,created_at) VALUES(?,?,?,?,?,1,?)", (name,email,password_hash(password),account_role,phone,now_iso()))
                    con.commit(); return self.send_json(201, {"id": cur.lastrowid, "message": "Account created"})
                except sqlite3.IntegrityError:
                    return self.send_json(409, {"error": "An account with this email already exists"})
            if path == "/api/cards":
                if role != "admin": return self.send_json(403, {"error": "Admin only"})
                student_id = data.get("student_id")
                label = str(data.get("label", "")).strip()
                if not student_id:
                    return self.send_json(400, {"error": "Choose a student"})
                # QR credentials are generated by the server; users never choose or type the token.
                uid = "CT-" + secrets.token_hex(18).upper()
                try:
                    cur = con.execute("INSERT INTO cards(uid,student_id,label,created_at) VALUES(?,?,?,?)", (uid,int(student_id),label or "Student QR card",now_iso()))
                    con.commit(); return self.send_json(201, {"id": cur.lastrowid, "uid": uid, "message": "QR card created"})
                except sqlite3.IntegrityError:
                    return self.send_json(409, {"error": "Could not create card. Please try again."})
            if path == "/api/scan":
                source = str(data.get("source", "Admin Manual Entry"))
                if source not in ("Mobile QR Scanner", "Admin Manual Entry"):
                    source = "Admin Manual Entry"
                return self.process_scan(data.get("card_uid"), session["user_id"], source)
            if path == "/api/settings":
                if role != "admin": return self.send_json(403, {"error": "Admin only"})
                name = str(data.get("institute_name", "")).strip()[:100]
                tagline = str(data.get("tagline", "")).strip()[:180]
                if not name: return self.send_json(400, {"error": "Institute name is required"})
                con.execute("INSERT INTO settings(key,value) VALUES('institute_name',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (name,))
                con.execute("INSERT INTO settings(key,value) VALUES('tagline',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (tagline,))
                con.commit(); return self.send_json(200, {"message": "Settings saved"})
            return self.send_json(404, {"error": "API route not found"})

    def process_scan(self, raw_uid, scanned_by: int | None, source: str) -> None:
        uid = "".join(str(raw_uid or "").split()).upper()
        if not uid or len(uid) > 80:
            return self.send_json(400, {"error": "QR card code is missing or invalid"})
        with self.db() as con:
            card = con.execute("""SELECT c.uid,c.student_id,s.id AS id,s.name,s.roll_number,s.class_section,s.parent_user_id,s.status
                FROM cards c JOIN students s ON s.id=c.student_id WHERE c.uid=? COLLATE NOCASE""", (uid,)).fetchone()
            if not card:
                return self.send_json(404, {"error": "QR card not registered", "card_uid": uid, "hint": "Ask the administrator to create a QR card for this student."})
            if card["status"] != "active":
                return self.send_json(409, {"error": "This student's account is inactive"})
            today = date_key()
            existing = con.execute("SELECT id,scanned_at FROM attendance WHERE student_id=? AND attendance_date=?", (card["student_id"], today)).fetchone()
            if existing:
                return self.send_json(200, {
                    "ok": True, "already_checked_in": True, "student": {"id": card["student_id"], "name": card["name"], "roll_number": card["roll_number"], "class_section": card["class_section"]},
                    "timestamp": existing["scanned_at"], "notifications": [], "message": "Already checked in today — duplicate scan ignored.",
                })
            scanned_at = now_iso()
            try:
                cur = con.execute("INSERT INTO attendance(student_id,attendance_date,scanned_at,card_uid,source,scanned_by) VALUES(?,?,?,?,?,?)", (card["student_id"], today, scanned_at, uid, source, scanned_by))
            except sqlite3.IntegrityError:
                existing = con.execute("SELECT scanned_at FROM attendance WHERE student_id=? AND attendance_date=?", (card["student_id"], today)).fetchone()
                return self.send_json(200, {"ok": True, "already_checked_in": True, "timestamp": existing["scanned_at"], "notifications": [], "message": "Already checked in today."})
            # Commit arrival first so a slow/failed messaging provider cannot lose the attendance record.
            con.commit()
            outcomes = create_notifications(con, card, cur.lastrowid, scanned_at)
            con.commit()
            return self.send_json(200, {
                "ok": True, "already_checked_in": False,
                "student": {"id": card["student_id"], "name": card["name"], "roll_number": card["roll_number"], "class_section": card["class_section"]},
                "timestamp": scanned_at, "notifications": outcomes,
                "message": "Attendance recorded. Parent notification status is shown below.",
            })

    def _dynamic(self, method: str) -> None:
        pass

    def do_PATCH(self) -> None:
        path, _ = self.path_parts()
        try: data = self.body_json()
        except ValueError as exc: return self.send_json(400, {"error": str(exc)})
        if not path.startswith("/api/students/"):
            return self.send_json(404, {"error": "API route not found"})
        with self.db() as con:
            session = self.require_user(con, ("admin",))
            if not session: return
            if not self.check_csrf(session): return self.send_json(403, {"error": "Security token expired"})
            try: sid = int(path.rsplit("/", 1)[1])
            except ValueError: return self.send_json(400, {"error": "Invalid student id"})
            existing = con.execute("SELECT * FROM students WHERE id=?", (sid,)).fetchone()
            if not existing: return self.send_json(404, {"error": "Student not found"})
            name = str(data.get("name", existing["name"])).strip()
            roll = str(data.get("roll_number", existing["roll_number"])).strip()
            cls = str(data.get("class_section", existing["class_section"])).strip()
            parent_id = data.get("parent_user_id", existing["parent_user_id"]) or None
            status = data.get("status", existing["status"])
            if not name or not roll or status not in ("active", "inactive"):
                return self.send_json(400, {"error": "Invalid student details"})
            if parent_id and not con.execute("SELECT 1 FROM users WHERE id=? AND role='parent'", (parent_id,)).fetchone():
                return self.send_json(400, {"error": "Invalid parent account"})
            try:
                con.execute("UPDATE students SET name=?,roll_number=?,class_section=?,parent_user_id=?,status=? WHERE id=?", (name,roll,cls,parent_id,status,sid)); con.commit()
                return self.send_json(200, {"message": "Student updated"})
            except sqlite3.IntegrityError:
                return self.send_json(409, {"error": "Roll number already exists"})

    def do_DELETE(self) -> None:
        path, _ = self.path_parts()
        with self.db() as con:
            session = self.require_user(con, ("admin",))
            if not session: return
            if not self.check_csrf(session): return self.send_json(403, {"error": "Security token expired"})
            if path.startswith("/api/cards/"):
                try: cid = int(path.rsplit("/",1)[1])
                except ValueError: return self.send_json(400, {"error": "Invalid card id"})
                cur = con.execute("DELETE FROM cards WHERE id=?", (cid,)); con.commit()
                return self.send_json(200 if cur.rowcount else 404, {"message": "Card removed"} if cur.rowcount else {"error": "Card not found"})
            if path.startswith("/api/accounts/"):
                try: uid = int(path.rsplit("/",1)[1])
                except ValueError: return self.send_json(400, {"error": "Invalid account id"})
                user = con.execute("SELECT role FROM users WHERE id=?", (uid,)).fetchone()
                if not user or user["role"] == "admin": return self.send_json(404, {"error": "Account not found"})
                con.execute("UPDATE users SET active=0 WHERE id=?", (uid,)); con.execute("DELETE FROM sessions WHERE user_id=?", (uid,)); con.commit()
                return self.send_json(200, {"message": "Account deactivated"})
        return self.send_json(404, {"error": "API route not found"})


def main() -> None:
    init_db()
    server = AppServer((HOST, PORT), Handler)
    print("\n  CampusTrack is running")
    print(f"  Local URL: http://127.0.0.1:{PORT}")
    print(f"  Bind host: {HOST}")
    print("  Timezone:  Asia/Karachi")
    print("  Press Ctrl+C to stop\n")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping CampusTrack...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
