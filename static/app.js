(() => {
  const app = document.getElementById('app');
  const state = { user: null, csrf: '', page: 'dashboard', cache: {}, loading: false, toast: null, qrScanner: null, qrBusy: false };
  const icons = { dashboard:'◫', scan:'▣', students:'♙', cards:'▤', attendance:'◷', accounts:'♧', notifications:'◉', settings:'⚙', logout:'↗' };
  const esc = (value='') => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmt = value => {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return esc(value);
    return new Intl.DateTimeFormat('en-PK', { timeZone:'Asia/Karachi', day:'2-digit', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:true }).format(date);
  };
  const fmtTime = value => {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? esc(value) : new Intl.DateTimeFormat('en-PK', { timeZone:'Asia/Karachi', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:true }).format(date);
  };
  const todayLabel = new Intl.DateTimeFormat('en-PK', { timeZone:'Asia/Karachi', weekday:'long', day:'numeric', month:'long', year:'numeric' }).format(new Date());
  async function api(url, options={}) {
    const headers = { 'Content-Type':'application/json', ...(options.headers || {}) };
    if (options.method && options.method !== 'GET' && state.csrf) headers['X-CSRF-Token'] = state.csrf;
    const response = await fetch(url, { credentials:'same-origin', ...options, headers });
    const contentType = response.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await response.json() : await response.text();
    if (!response.ok) throw new Error(data?.error || `Request failed (${response.status})`);
    return data;
  }
  function toast(message, kind='success') {
    const host = document.getElementById('toastHost');
    if (!host) return;
    host.innerHTML = `<div class="toast ${kind}">${esc(message)}</div>`;
    setTimeout(() => { if (host) host.innerHTML=''; }, 3600);
  }
  function badge(text, kind='neutral') { return `<span class="badge ${kind}">${esc(text)}</span>`; }
  function avatar(name='User') { return `<span class="avatar">${esc(name.split(/\s+/).map(x=>x[0]).slice(0,2).join('').toUpperCase())}</span>`; }
  function empty(title, description='Nothing to show yet.') { return `<div class="empty-state"><div class="empty-icon">⌁</div><strong>${esc(title)}</strong><p>${esc(description)}</p></div>`; }
  function table(headers, rows) {
    return `<div class="table-wrap"><table><thead><tr>${headers.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${rows || ''}</tbody></table></div>`;
  }
  function modal(title, body, width='620px') {
    document.getElementById('modalRoot').innerHTML = `<div class="modal-backdrop" data-close-modal><section class="modal" style="max-width:${width}" role="dialog" aria-modal="true"><header class="modal-head"><h2>${title}</h2><button class="icon-btn" data-close-modal aria-label="Close">×</button></header>${body}</section></div>`;
  }
  function closeModal() { document.getElementById('modalRoot').innerHTML=''; }
  function loginView() {
    app.innerHTML = `<main class="login-page"><section class="login-art"><div class="login-art-inner"><div class="brand lockup"><span class="brand-logo">C</span><span>CampusTrack</span></div><div class="hero-copy"><div class="eyebrow">SMART CAMPUS ATTENDANCE</div><h1>Every arrival.<br><em>Peace of mind.</em></h1><p>Scan student QR cards, record precise attendance, and keep parents updated.</p></div><div class="login-proof"><div class="proof-line"><span class="proof-dot"></span> Live attendance tracking</div><div class="proof-line"><span class="proof-dot"></span> Parent arrival notifications</div><div class="proof-line"><span class="proof-dot"></span> Secure role-based accounts</div></div><div class="art-footer">Designed for connected campuses · PKT / UTC+05:00</div></div><div class="art-orb orb-one"></div><div class="art-orb orb-two"></div></section><section class="login-panel"><div class="login-box"><div class="mobile-brand brand lockup"><span class="brand-logo">C</span><span>CampusTrack</span></div><div class="login-heading"><span class="eyebrow">WELCOME BACK</span><h2>Sign in to your campus</h2><p>Sign in as the institute administrator or a parent.</p></div><form id="loginForm" class="form-stack"><label>Email address<input name="email" type="email" placeholder="you@institute.com" autocomplete="username" required></label><label>Password<div class="password-field"><input name="password" type="password" placeholder="Enter your password" autocomplete="current-password" required><button type="button" class="show-pass" data-toggle-password>Show</button></div></label><button class="btn btn-primary btn-wide" type="submit">Sign in <span>→</span></button><div id="loginError" class="form-error"></div></form><div class="demo-accounts"><div class="demo-head"><span>DEMO ACCESS</span><span class="demo-pill">Sample data</span></div><button type="button" class="demo-login" data-demo="admin"><span>Institute admin</span><b>admin@campus.local</b></button><button type="button" class="demo-login" data-demo="parent"><span>Parent portal</span><b>parent@campus.local</b></button><small>Demo password: Admin123! (admin) · Parent123! (parent)</small></div><p class="login-legal">Your attendance records are protected by role-based access.</p></div></section></main>`;
  }
  function navItems() {
    if (state.user.role === 'parent') return [ ['dashboard','My children'], ['attendance','Attendance'], ['notifications','Notifications'] ];
    const items = [['dashboard','Overview'],['scan','Scan QR'],['students','Students'],['cards','QR cards'],['attendance','Attendance records']];
    if (state.user.role === 'admin') items.push(['accounts','Accounts'],['notifications','Notifications'],['settings','Settings']);
    return items;
  }
  function shell(content) {
    const items = navItems();
    const title = state.cache.dashboard?.institute || 'CampusTrack Institute';
    app.innerHTML = `<div class="app-shell"><aside class="sidebar" id="sidebar"><div class="side-brand"><div class="brand-logo">C</div><div><strong>CampusTrack</strong><small>ATTENDANCE SYSTEM</small></div><button class="sidebar-close" data-sidebar-toggle>×</button></div><div class="campus-chip"><span class="campus-icon">⌂</span><span><b>${esc(title)}</b><small>Connected campus</small></span><span class="online-dot"></span></div><nav class="side-nav">${items.map(([key,label])=>`<button class="nav-item ${state.page===key?'active':''}" data-page="${key}"><span class="nav-icon">${icons[key]||'·'}</span><span>${label}</span>${key==='notifications' && state.cache.unread ? `<i class="nav-count">${state.cache.unread}</i>`:''}</button>`).join('')}</nav><div class="sidebar-bottom"><div class="help-card"><span class="help-spark">✳</span><b>Need a hand?</b><p>Check the setup guide for camera and notification setup.</p><a href="/setup-guide.html" target="_blank" rel="noreferrer">Open setup guide ↗</a></div><div class="side-user">${avatar(state.user.name)}<div class="user-meta"><b>${esc(state.user.name)}</b><small>${esc(state.user.role.toUpperCase())}</small></div><button class="logout-btn" title="Sign out" data-logout>↗</button></div></div></aside><div class="sidebar-scrim" data-sidebar-toggle></div><main class="main-area"><header class="topbar"><div class="topbar-left"><button class="mobile-menu" data-sidebar-toggle>☰</button><div><div class="breadcrumb">CAMPUS / <b>${esc(state.page.replace('-', ' ').toUpperCase())}</b></div><div class="top-title">${esc(pageTitle())}</div></div></div><div class="topbar-right"><button class="change-password-btn" data-change-password>Change password</button><div class="date-chip"><span>◷</span>${esc(todayLabel)}</div><div class="top-user">${avatar(state.user.name)}<span>${esc(state.user.name.split(' ')[0])}</span></div><button class="top-logout" data-logout title="Sign out"><span>↗</span><b>Logout</b></button></div></header><div class="content-area">${content}</div><footer class="app-footer"><span>CampusTrack <b>·</b> Attendance connected to home</span><span>All times shown in Asia/Karachi (PKT)</span></footer></main><nav class="mobile-bottom-nav ${state.user.role==='parent'?'three-tabs':''}">${(state.user.role==='parent'?[['dashboard','⌂','Home'],['attendance','◷','Attendance'],['notifications','◉','Alerts']]:[['dashboard','⌂','Home'],['scan','▦','Scan QR'],['students','♙','Students'],['attendance','◷','Records']]).map(([key,ico,label])=>`<button class="mobile-nav-item ${state.page===key?'active':''}" data-page="${key}"><span>${ico}</span><small>${label}</small></button>`).join('')}</nav><div id="modalRoot"></div><div id="toastHost" class="toast-host"></div></div>`;
  }
  function pageTitle() { return ({dashboard: state.user.role==='parent'?'Parent portal':'Dashboard',scan:'QR scanner',students:'Student directory',cards:'QR cards',attendance:'Attendance records',accounts:'Parent accounts',notifications:'Parent notifications',settings:'Institute settings'})[state.page] || 'Dashboard'; }
  function stat(label, value, hint, icon, tone='blue') { return `<article class="stat-card"><div class="stat-top"><span>${esc(label)}</span><i class="stat-icon ${tone}">${icon}</i></div><strong>${esc(value)}</strong><small>${esc(hint)}</small></article>`; }
  function dashboardView(d) {
    if (d.parent_view) return parentHomeView(d);
    const rows = (d.recent||[]).map(r=>`<tr><td><div class="person-cell">${avatar(r.name)}<span><b>${esc(r.name)}</b><small>${esc(r.roll_number)}</small></span></div></td><td>${esc(r.class_section||'—')}</td><td><b class="time-value">${fmtTime(r.scanned_at)}</b><small class="sub-cell">${esc(r.attendance_date)}</small></td><td>${badge('Arrived','green')}</td></tr>`).join('');
    const max = Math.max(1, ...(d.week||[]).map(x=>x.count));
    const bars = (d.week||[]).map(x=>`<div class="bar-col"><div class="bar-value">${x.count}</div><div class="bar-track"><div class="bar-fill" style="height:${Math.max(5, x.count/max*100)}%"></div></div><span>${new Intl.DateTimeFormat('en-PK',{timeZone:'Asia/Karachi',weekday:'short'}).format(new Date(x.date+'T12:00:00+05:00'))}</span></div>`).join('');
    return `<div class="welcome-row"><div><div class="eyebrow">ADMIN CONTROL CENTRE</div><h1>Good ${new Date().getHours()<12?'morning':new Date().getHours()<17?'afternoon':'evening'}, ${esc(state.user.name.split(' ')[0])} <span class="wave">✦</span></h1><p>Here's what's happening at your institute today.</p></div><button class="btn btn-primary" data-page="scan"><span>▦</span> Open QR scanner</button></div><div class="stats-grid admin-stats-grid">${stat('Present today',d.present,`${d.attendance_rate}% of active students`, '✓','green')}${stat('Not checked in',d.absent,'Active students without a scan','◷','amber')}${stat('Total students',d.total_students,'Currently active enrolments','♙','blue')}</div><div class="dashboard-grid"><section class="panel recent-panel"><div class="panel-heading"><div><h2>Recent arrivals</h2><p>Latest QR check-ins</p></div><button class="text-action" data-page="attendance">View all <span>→</span></button></div>${rows?table(['STUDENT','CLASS','CHECK-IN TIME','STATUS'],rows):empty('No check-ins recorded today','When a student scans their card, the arrival will appear here.')}</section><section class="panel chart-panel"><div class="panel-heading"><div><h2>Weekly attendance</h2><p>Daily arrival volume · last 7 days</p></div><span class="chart-tag">7 DAYS</span></div><div class="chart-area">${bars}</div><div class="chart-foot"><span><i class="legend-dot"></i> Recorded arrivals</span><b>${(d.week||[]).reduce((n,x)=>n+x.count,0)} <small>this week</small></b></div></section></div><section class="quick-strip"><div class="quick-icon">✳</div><div><b>Make arrivals effortless</b><p>Print each student's QR card and scan it with the admin's mobile phone at the institute entrance.</p></div><button class="btn btn-soft" data-page="scan">Go to scanner <span>→</span></button></section>`;
  }
  function parentHomeView(d) {
    const children = d.children || [];
    return `<div class="welcome-row parent-welcome"><div><div class="eyebrow">FAMILY ATTENDANCE PORTAL</div><h1>Assalamu Alaikum, ${esc(state.user.name.split(' ')[0])}</h1><p>Stay updated with your children's arrivals at ${esc(d.institute)}.</p></div><div class="parent-shield">⌂<span>Secure family access</span></div></div><div class="parent-intro"><span class="parent-intro-icon">✦</span><div><b>Arrival updates, all in one place</b><p>When your child scans their card at the institute, their check-in time appears here. Messages are sent only when the institute has connected a notification provider.</p></div></div><div class="section-title-row"><div><h2>Your children</h2><p>Today's attendance status</p></div></div>${children.length?`<div class="children-grid">${children.map(k=>`<article class="child-card"><div class="child-top">${avatar(k.name)}${badge(k.present_today?'Checked in today':'Not checked in',k.present_today?'green':'amber')}</div><h3>${esc(k.name)}</h3><p>${esc(k.roll_number)} · ${esc(k.class_section||'Class not set')}</p><div class="child-last"><span>Last recorded arrival</span><b>${k.last_seen?fmt(k.last_seen):'No attendance yet'}</b></div></article>`).join('')}</div>`:empty('No children linked to your account','Please contact the institute administrator to link your parent account.')}`;
  }
  function scanView() {
    return `<div class="scan-page-head"><div><div class="eyebrow">INSTITUTE GATE · LIVE ATTENDANCE</div><h1>Scan student QR</h1><p>Use this phone's back camera to scan the QR printed on the student's card.</p></div><span class="live-pill"><i></i> Ready to scan</span></div>
      <section class="panel qr-scanner-panel"><div id="qrReader" class="qr-reader"><div class="qr-reader-placeholder"><div class="qr-frame-icon">▦</div><b>Camera scanner</b><span>Tap the button to open the back camera</span></div></div>
      <div class="qr-camera-actions"><button class="btn btn-primary btn-wide" id="startQrCamera" type="button">Open camera <span>→</span></button><button class="btn btn-soft btn-wide" id="stopQrCamera" type="button">Stop camera</button></div>
      <p class="camera-note">Camera access needs HTTPS (or localhost). Allow camera permission when your browser asks.</p>
      <div id="scanFeedback" class="scan-feedback"></div></section>
      <section class="panel manual-scan-panel"><div><b>Can't use the camera?</b><p>Admin can enter the printed QR code manually as a backup.</p></div><form id="scanForm" class="scan-form"><label class="sr-only" for="cardInput">QR card code</label><input id="cardInput" name="card_uid" type="text" autocomplete="off" placeholder="Enter card code" required><button class="btn btn-soft" type="submit">Check in</button></form></section>`;
  }
  function studentsView(data) {
    const students = data.students || [];
    const parents = (state.cache.accounts?.accounts||[]).filter(a=>a.role==='parent'&&a.active);
    const rows = students.map(s=>`<tr><td><div class="person-cell">${avatar(s.name)}<span><b>${esc(s.name)}</b><small>${esc(s.roll_number)}</small></span></div></td><td>${esc(s.class_section||'—')}</td><td>${esc(s.parent_name||'Not linked')}<small class="sub-cell">${esc(s.parent_phone||s.parent_email||'')}</small></td><td>${s.card_uids?badge('Card linked','blue'):badge('No card','amber')}</td><td>${badge(s.status==='active'?'Active':'Inactive',s.status==='active'?'green':'neutral')}</td><td>${state.user.role==='admin'?`<button class="row-action" data-edit-student="${s.id}">Edit</button>`:''}</td></tr>`).join('');
    return `<div class="welcome-row"><div><div class="eyebrow">STUDENT INFORMATION</div><h1>Student directory</h1><p>Manage enrolments and connect each student to a parent account.</p></div>${state.user.role==='admin'?'<button class="btn btn-primary" data-add-student>＋ Add student</button>':''}</div><div class="toolbar"><div class="search-box"><span>⌕</span><input id="studentSearch" placeholder="Search name, roll number or class…"></div><span class="result-count">${students.length} students</span></div><section class="panel data-panel">${rows?table(['STUDENT','CLASS / SECTION','PARENT ACCOUNT','CARD','STATUS',''],rows):empty('No students added yet','Add your first student to start tracking arrivals.')}</section>`;
  }
  function cardsView(data) {
    const cards = data.cards||[];
    const cardsHtml = cards.map(c=>`<article class="qr-card-item"><div class="qr-card-preview"><div class="qr-code" id="qr-code-${c.id}" data-card-id="${c.id}"></div></div><div class="qr-card-details"><span class="card-tag">STUDENT QR CARD</span><h3>${esc(c.student_name)}</h3><p>${esc(c.roll_number)} · ${esc(c.class_section||'Class not set')}</p><code>${esc(c.uid)}</code><small>${esc(c.label||'QR attendance card')}</small></div><div class="qr-card-actions"><button class="btn btn-soft btn-small" data-print-card="${c.id}">Print card</button>${state.user.role==='admin'?`<button class="text-action danger-text" data-delete-card="${c.id}">Remove</button>`:''}</div></article>`).join('');
    return `<div class="welcome-row"><div><div class="eyebrow">STUDENT ID CARDS</div><h1>QR cards</h1><p>Create and print a unique QR card for each student.</p></div>${state.user.role==='admin'?'<button class="btn btn-primary" data-add-card>＋ Create QR card</button>':''}</div><div class="info-banner qr-info-banner"><span>▦</span><div><b>Admin-managed QR attendance</b><p>Admin creates each student, generates and prints their QR card, then scans the card at the institute gate. Arrival is recorded with the exact Pakistan time.</p></div></div><section class="qr-card-list">${cardsHtml||empty('No QR cards created','Create a student QR card to begin.')}</section>`;
  }
  function attendanceView(data) {
    const rows = (data.attendance||[]).map(a=>`<tr><td><div class="person-cell">${avatar(a.name)}<span><b>${esc(a.name)}</b><small>${esc(a.roll_number)}</small></span></div></td><td>${esc(a.class_section||'—')}</td><td><b>${esc(a.attendance_date)}</b></td><td><b class="time-value">${fmtTime(a.scanned_at)}</b><small class="sub-cell">${fmt(a.scanned_at)}</small></td><td>${badge(a.source==='Mobile QR Scanner'?'QR scan':'Manual',a.source==='Mobile QR Scanner'?'blue':'neutral')}</td><td>${badge('Present','green')}</td></tr>`).join('');
    return `<div class="welcome-row"><div><div class="eyebrow">ATTENDANCE HISTORY</div><h1>Attendance records</h1><p>Review student arrivals with exact date and time in Pakistan Standard Time.</p></div><button class="btn btn-soft" data-export-csv>↓ Export CSV</button></div><div class="toolbar attendance-toolbar"><div class="search-box"><span>⌕</span><input id="attendanceSearch" placeholder="Search student or roll number…"></div><div class="filter-dates"><label>From <input id="fromDate" type="date"></label><label>To <input id="toDate" type="date"></label><button class="btn btn-soft btn-small" data-apply-filter>Apply</button></div></div><section class="panel data-panel">${rows?table(['STUDENT','CLASS','DATE','EXACT CHECK-IN TIME','METHOD','STATUS'],rows):empty('No attendance records found','Attendance appears here when student QR cards are scanned.')}</section><p class="table-footnote">Times are stored with the Asia/Karachi UTC+05:00 offset. Duplicate same-day scans do not create extra arrival entries.</p>`;
  }
  function accountsView(data) {
    const accounts=data.accounts||[];
    const rows=accounts.map(a=>`<tr><td><div class="person-cell">${avatar(a.name)}<span><b>${esc(a.name)}</b><small>${esc(a.email)}</small></span></div></td><td>${badge('Parent','violet')}</td><td>${esc(a.phone||'—')}</td><td>${a.role==='parent'?a.linked_students:'—'}</td><td>${badge(a.active?'Active':'Inactive',a.active?'green':'neutral')}</td><td><button class="row-action danger-text" data-deactivate-account="${a.id}">Deactivate</button></td></tr>`).join('');
    return `<div class="welcome-row"><div><div class="eyebrow">PEOPLE & PERMISSIONS</div><h1>Parent accounts</h1><p>Create and manage parent logins for student attendance updates.</p></div><button class="btn btn-primary" data-add-account>＋ Create account</button></div><div class="info-banner"><span>♧</span><div><b>Two account types</b><p>Admin manages students, QR cards, scanning, attendance and parent accounts. Parents can only see their own linked children and arrival notifications.</p></div></div><section class="panel data-panel">${rows?table(['ACCOUNT','ACCESS ROLE','PHONE','LINKED STUDENTS','STATUS',''],rows):empty('No parent accounts found','Create a parent account to link students and send arrival updates.')}</section>`;
  }
  function notificationsView(data) {
    const items=data.notifications||[];
    const rows=items.map(n=>`<tr><td><div class="person-cell">${avatar(n.student_name)}<span><b>${esc(n.student_name)}</b><small>${esc(n.roll_number)}</small></span></div></td><td>${esc(n.channel.toUpperCase())}</td><td>${esc(n.destination)}</td><td>${badge(n.status==='sent'?'Accepted by provider':n.status==='demo'?'Demo · Not sent':'Failed',n.status==='sent'?'green':n.status==='demo'?'amber':'red')}</td><td><b>${fmt(n.created_at)}</b><small class="sub-cell">${esc(n.detail||'')}</small></td></tr>`).join('');
    const sent=items.filter(x=>x.status==='sent').length, demo=items.filter(x=>x.status==='demo').length, failed=items.filter(x=>x.status==='failed').length;
    return `<div class="welcome-row"><div><div class="eyebrow">PARENT COMMUNICATION</div><h1>Parent notifications</h1><p>Track the delivery status for student arrival updates.</p></div><span class="chart-tag">LATEST ${items.length}</span></div><div class="stats-grid compact-stats">${stat('Accepted',sent,'Accepted by WhatsApp / SMS provider','✓','green')}${stat('Demo mode',demo,'No real message sent','◷','amber')}${stat('Failed',failed,'Provider rejected or request failed','!','rose')}${stat('Total logs',items.length,'Recorded notification attempts','◉','blue')}</div><section class="panel data-panel"><div class="panel-heading"><div><h2>Notification activity</h2><p>A provider acceptance is not the same as a delivered/read receipt.</p></div></div>${rows?table(['STUDENT','CHANNEL','DESTINATION','STATUS','TIME / DETAILS'],rows):empty('No notifications yet','A notification log is created when a student checks in.')}</section>`;
  }
  function settingsView(d) {
    return `<div class="welcome-row"><div><div class="eyebrow">CAMPUS CONFIGURATION</div><h1>Institute settings</h1><p>Set your institute identity and check connected services.</p></div><span class="secure-label">⌑ Secure configuration</span></div><div class="settings-grid"><section class="panel settings-panel"><div class="panel-heading"><div><h2>Institute profile</h2><p>These details appear in the parent arrival message.</p></div></div><form id="settingsForm" class="form-stack settings-form"><label>Institute name<input name="institute_name" value="${esc(d.institute_name)}" maxlength="100" required></label><label>Short tagline<input name="tagline" value="${esc(d.tagline)}" maxlength="180" placeholder="A short line about your institute"></label><div class="readonly-field"><span>System timezone</span><b>Asia/Karachi · UTC+05:00</b></div><button class="btn btn-primary" type="submit">Save institute profile</button></form></section><section class="panel settings-panel"><div class="panel-heading"><div><h2>Connected services</h2><p>Provider credentials are stored in your server .env file.</p></div></div><div class="integration-row"><div class="integration-icon whatsapp">◉</div><div class="integration-copy"><b>WhatsApp Cloud API</b><small>Approved arrival template</small></div>${badge(d.whatsapp_configured?'Configured':'Not connected',d.whatsapp_configured?'green':'amber')}</div><div class="integration-row"><div class="integration-icon sms">✉</div><div class="integration-copy"><b>Twilio SMS</b><small>SMS fallback / alternative</small></div>${badge(d.sms_configured?'Configured':'Not connected',d.sms_configured?'green':'amber')}</div><div class="integration-row"><div class="integration-icon reader">▤</div><div class="integration-copy"><b>Network scanner API</b><small>Secure server scan endpoint</small></div>${badge(d.reader_api_configured?'Configured':'Not connected',d.reader_api_configured?'green':'amber')}</div><div class="integration-row"><div class="integration-icon lock">⌑</div><div class="integration-copy"><b>Secure cookies</b><small>Enable behind HTTPS in production</small></div>${badge(d.secure_cookie?'Enabled':'Local mode',d.secure_cookie?'green':'amber')}</div><div class="settings-note"><b>Important</b><p>Without WhatsApp or SMS credentials, the system records a Demo notification only. It will not claim that a parent received a message.</p></div></section></div>`;
  }
  async function navigate(page) {
    if (!navItems().some(x=>x[0]===page)) return;
    if (state.page==='scan' && page!=='scan') stopQrCamera();
    state.page=page; state.loading=true; renderLoading();
    try {
      let content='';
      if (page==='dashboard') { state.cache.dashboard=await api('/api/dashboard'); content=dashboardView(state.cache.dashboard); }
      else if (page==='scan') content=scanView();
      else if (page==='students') {
        state.cache.students=await api('/api/students');
        if(state.user.role==='admin') state.cache.accounts=await api('/api/accounts');
        content=studentsView(state.cache.students);
      }
      else if (page==='cards') { state.cache.cards=await api('/api/cards'); if(!state.cache.students) state.cache.students=await api('/api/students'); content=cardsView(state.cache.cards); }
      else if (page==='attendance') { state.cache.attendance=await api('/api/attendance'); content=attendanceView(state.cache.attendance); }
      else if (page==='accounts') { state.cache.accounts=await api('/api/accounts'); content=accountsView(state.cache.accounts); }
      else if (page==='notifications') { state.cache.notifications=await api('/api/notifications'); content=notificationsView(state.cache.notifications); }
      else if (page==='settings') { state.cache.settings=await api('/api/settings'); content=settingsView(state.cache.settings); }
      state.loading=false; shell(content);
      if (page==='scan') setTimeout(()=>document.getElementById('cardInput')?.focus(),80);
      if (page==='cards') setTimeout(renderCardQrs,80);
    } catch (error) { state.loading=false; shell(`<section class="panel error-panel"><b>Unable to load this page</b><p>${esc(error.message)}</p><button class="btn btn-soft" data-reload>Try again</button></section>`); }
  }
  function renderLoading() { shell('<div class="page-loading"><div class="loader"></div><span>Loading your workspace…</span></div>'); }
  function showAddStudent() {
    const parents=(state.cache.accounts?.accounts||[]).filter(a=>a.role==='parent'&&a.active);
    modal('Add a student',`<form id="studentForm" class="form-stack modal-form"><div class="form-grid"><label>Student full name<input name="name" placeholder="e.g. Ayaan Ahmed" required></label><label>Roll number<input name="roll_number" placeholder="e.g. BIP-024" required></label><label>Class / section<input name="class_section" placeholder="e.g. Grade 6 · A"></label><label>Parent account<select name="parent_user_id"><option value="">No parent linked</option>${parents.map(p=>`<option value="${p.id}">${esc(p.name)} · ${esc(p.email)}</option>`).join('')}</select></label></div><div class="modal-actions"><button type="button" class="btn btn-soft" data-close-modal>Cancel</button><button class="btn btn-primary" type="submit">Add student</button></div></form>`);
  }
  function showEditStudent(id) {
    const s=(state.cache.students?.students||[]).find(x=>x.id===id); if(!s)return;
    const parents=(state.cache.accounts?.accounts||[]).filter(a=>a.role==='parent'&&a.active);
    modal('Edit student',`<form id="editStudentForm" class="form-stack modal-form" data-id="${s.id}"><div class="form-grid"><label>Student full name<input name="name" value="${esc(s.name)}" required></label><label>Roll number<input name="roll_number" value="${esc(s.roll_number)}" required></label><label>Class / section<input name="class_section" value="${esc(s.class_section)}"></label><label>Parent account<select name="parent_user_id"><option value="">No parent linked</option>${parents.map(p=>`<option value="${p.id}" ${String(s.parent_user_id)===String(p.id)?'selected':''}>${esc(p.name)} · ${esc(p.email)}</option>`).join('')}</select></label><label>Student status<select name="status"><option value="active" ${s.status==='active'?'selected':''}>Active</option><option value="inactive" ${s.status==='inactive'?'selected':''}>Inactive</option></select></label></div><div class="modal-actions"><button type="button" class="btn btn-soft" data-close-modal>Cancel</button><button class="btn btn-primary" type="submit">Save changes</button></div></form>`);
  }
  function showAddCard() {
    const students=(state.cache.students?.students||[]).filter(s=>s.status==='active');
    modal('Create student QR card',`<form id="cardForm" class="form-stack modal-form"><label>Student<select name="student_id" required><option value="">Choose student</option>${students.map(s=>`<option value="${s.id}">${esc(s.name)} · ${esc(s.roll_number)}</option>`).join('')}</select></label><label>Card label <span class="optional">Optional</span><input name="label" placeholder="e.g. Main attendance card"></label><p class="field-help">A secure, unique QR code will be generated automatically. You can print it after creation.</p><div class="modal-actions"><button type="button" class="btn btn-soft" data-close-modal>Cancel</button><button class="btn btn-primary" type="submit">Generate QR card</button></div></form>`);
  }
  function showAddAccount() {
    modal('Create a parent account',`<form id="accountForm" class="form-stack modal-form"><div class="form-grid"><label>Full name<input name="name" placeholder="Account holder name" required></label><label>Email address<input name="email" type="email" placeholder="name@example.com" required></label><input type="hidden" name="role" value="parent"><label>Mobile number<input name="phone" placeholder="+923001234567"></label><label class="span-two">Temporary password<input name="password" type="password" minlength="8" placeholder="At least 8 characters" required></label></div><p class="field-help">Share the login details securely. Parents only see students linked to their account.</p><div class="modal-actions"><button type="button" class="btn btn-soft" data-close-modal>Cancel</button><button class="btn btn-primary" type="submit">Create account</button></div></form>`);
  }
  function renderCardQrs() {
    document.querySelectorAll('.qr-code[data-card-id]').forEach(el=>{
      if (el.dataset.rendered) return;
      const id=encodeURIComponent(el.dataset.cardId);
      const image=document.createElement('img');
      image.alt='Student QR attendance code';
      image.loading='lazy';
      image.src=`/api/cards/${id}/qr.svg`;
      image.onerror=()=>{el.innerHTML='<span class="qr-missing">QR could not be loaded</span>';};
      el.appendChild(image);
      el.dataset.rendered='1';
    });
  }
  function printQrCard(id) {
    const card=(state.cache.cards?.cards||[]).find(x=>String(x.id)===String(id));
    const el=document.getElementById(`qr-code-${id}`); if(!card||!el){toast('QR card is not ready yet','error');return;}
    const image=el.querySelector('img')?.src || el.querySelector('canvas')?.toDataURL('image/png');
    if(!image){toast('QR image could not be prepared','error');return;}
    const w=window.open('','_blank','width=480,height=620');
    if(!w){toast('Allow pop-ups to print the card','error');return;}
    w.document.write(`<!doctype html><html><head><title>Student QR Card</title><meta name="viewport" content="width=device-width, initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;padding:28px;font-family:Arial,sans-serif;color:#111827}.card{width:340px;margin:20px auto;border:2px solid #172554;border-radius:18px;padding:24px;text-align:center}.brand{font-size:12px;letter-spacing:2px;font-weight:800;color:#4664a5}.name{font-size:22px;font-weight:800;margin:17px 0 5px}.meta{font-size:13px;color:#64748b}.qr{width:190px;height:190px;object-fit:contain;margin:17px auto 9px}.code{font:10px monospace;word-break:break-all;color:#64748b}.foot{font-size:10px;color:#64748b;margin-top:15px}@media print{body{padding:0}.card{margin:0 auto}}</style></head><body><div class="card"><div class="brand">CAMPUS TRACK</div><div class="name">${esc(card.student_name)}</div><div class="meta">${esc(card.roll_number)} · ${esc(card.class_section||'')}</div><img class="qr" src="${image}"><div class="code">${esc(card.uid)}</div><div class="foot">Scan this card at the institute entrance</div></div></body></html>`);
    w.document.close();
    const printImage=w.document.querySelector("img");
    const doPrint=()=>{w.focus();w.print();};
    if(printImage?.complete) window.setTimeout(doPrint,180); else if(printImage) printImage.onload=()=>window.setTimeout(doPrint,100); else window.setTimeout(doPrint,180);
  }
  async function stopQrCamera() {
    const scanner=state.qrScanner; state.qrScanner=null; state.qrBusy=false;
    if(scanner){try{await scanner.stop();}catch(_){} try{scanner.clear();}catch(_){}}
  }
  async function startQrCamera() {
    const host=document.getElementById('qrReader'); if(!host)return;
    if(!window.Html5Qrcode){host.innerHTML='<div class="camera-error">Camera scanner could not load. Check your internet connection and refresh.</div>';return;}
    try {
      await stopQrCamera();
      host.innerHTML='';
      const scanner=new Html5Qrcode('qrReader'); state.qrScanner=scanner;
      await scanner.start({facingMode:'environment'},{fps:10,qrbox:{width:230,height:230},aspectRatio:1.0},async decodedText=>{
        if(state.qrBusy)return;
        state.qrBusy=true;
        try{await scanner.pause(true);}catch(_){}
        try{await submitScan(decodedText.trim(),'Mobile QR Scanner');}catch(_){}
        finally{window.setTimeout(()=>{state.qrBusy=false;if(state.qrScanner===scanner&&state.page==='scan'){try{scanner.resume();}catch(_){}}},1500);}
      },()=>{});
      toast('Camera is ready. Point it at a student QR card.');
    } catch(err) {
      state.qrScanner=null;
      host.innerHTML=`<div class="camera-error">${esc(err?.message||'Unable to open the camera. Check permission and HTTPS.')}</div>`;
    }
  }
  async function submitScan(uid,source='Admin Manual Entry') {
    const feedback=document.getElementById('scanFeedback'); if(!feedback)return;
    feedback.innerHTML='<div class="scan-pending"><div class="loader"></div> Checking QR card…</div>';
    try {
      const result=await api('/api/scan',{method:'POST',body:JSON.stringify({card_uid:uid,source})});
      const person=result.student;
      const statuses=(result.notifications||[]).map(n=>`<div class="notice-line">${badge(n.status==='sent'?'Provider accepted':n.status==='demo'?'Demo · not sent':'Failed',n.status==='sent'?'green':n.status==='demo'?'amber':'red')}<span>${esc(n.channel.toUpperCase())} · ${esc(n.detail)}</span></div>`).join('');
      feedback.innerHTML=`<div class="scan-result ${result.already_checked_in?'duplicate':'success'}"><div class="result-mark">${result.already_checked_in?'↻':'✓'}</div><div class="result-content"><div class="result-eyebrow">${result.already_checked_in?'ALREADY CHECKED IN':'ARRIVAL RECORDED'}</div><h3>${esc(person?.name||'Student')}</h3><p>${esc(person?.roll_number||'')} · ${esc(person?.class_section||'')}</p><div class="result-time">${fmt(result.timestamp)}</div>${statuses||'<div class="notice-line">No new parent notification was sent for this repeat scan.</div>'}<small>${esc(result.message)}</small></div></div>`;
      if(!result.already_checked_in) toast(`${person.name} arrived at ${fmtTime(result.timestamp)}`);
      return result;
    } catch(err) {
      feedback.innerHTML=`<div class="scan-error"><b>QR code not accepted</b><p>${esc(err.message)}</p></div>`;
      throw err;
    }
  }
  async function onSubmit(event) {
    const form=event.target; if (!(form instanceof HTMLFormElement)) return;
    const id=form.id;
    if(!['loginForm','scanForm','studentForm','editStudentForm','cardForm','accountForm','settingsForm','passwordForm'].includes(id)) return;
    event.preventDefault();
    const data=Object.fromEntries(new FormData(form).entries());
    const button=form.querySelector('[type="submit"]'); if(button){button.disabled=true;button.dataset.original=button.textContent;button.textContent='Please wait…';}
    try {
      if(id==='loginForm') {
        const result=await api('/api/login',{method:'POST',body:JSON.stringify(data)}); state.user=result.user; state.csrf=result.csrf; state.cache={}; await navigate('dashboard'); return;
      }
      if(id==='scanForm') {
        const input=form.querySelector('[name="card_uid"]'); const uid=input.value.trim(); if(!uid)return;
        try { await submitScan(uid,'Admin Manual Entry'); } catch(_) {}
        input.value=''; input.focus(); return;
      }
      let result;
      if(id==='passwordForm') { result=await api('/api/password',{method:'POST',body:JSON.stringify(data)}); closeModal(); toast(result.message); return; }
      if(id==='studentForm') result=await api('/api/students',{method:'POST',body:JSON.stringify(data)});
      if(id==='editStudentForm') result=await api(`/api/students/${form.dataset.id}`,{method:'PATCH',body:JSON.stringify(data)});
      if(id==='cardForm') result=await api('/api/cards',{method:'POST',body:JSON.stringify(data)});
      if(id==='accountForm') result=await api('/api/accounts',{method:'POST',body:JSON.stringify(data)});
      if(id==='settingsForm') result=await api('/api/settings',{method:'POST',body:JSON.stringify(data)});
      closeModal(); toast(result?.message||'Saved successfully'); state.cache={}; await navigate(state.page);
    } catch(err) {
      const errEl=document.getElementById('loginError'); if(id==='loginForm'&&errEl) errEl.textContent=err.message; else toast(err.message,'error');
    } finally { if(button){button.disabled=false;button.textContent=button.dataset.original||'Submit';} }
  }
  document.addEventListener('submit',onSubmit);
  document.addEventListener('click',async event=>{
    const target=event.target.closest('button,[data-close-modal]'); if(!target)return;
    if(target.id==='startQrCamera'){startQrCamera();return;}
    if(target.id==='stopQrCamera'){stopQrCamera();const host=document.getElementById('qrReader');if(host)host.innerHTML='<div class=\"qr-reader-placeholder\"><div class=\"qr-frame-icon\">▦</div><b>Camera stopped</b><span>Tap Open camera to scan again</span></div>';return;}
    if(target.hasAttribute('data-print-card')){printQrCard(target.dataset.printCard);return;}
    if(target.hasAttribute('data-close-modal')) { if(target.classList.contains('modal-backdrop')&&event.target!==target)return; closeModal(); return; }
    if(target.dataset.page){ navigate(target.dataset.page); document.getElementById('sidebar')?.classList.remove('open'); return; }
    if(target.hasAttribute('data-sidebar-toggle')) { document.getElementById('sidebar')?.classList.toggle('open'); document.querySelector('.sidebar-scrim')?.classList.toggle('show'); return; }
    if(target.hasAttribute('data-logout')) { stopQrCamera(); try { await api('/api/logout',{method:'POST',body:'{}'}); } catch(_){} state.user=null; state.csrf=''; state.cache={}; loginView(); return; }
    if(target.hasAttribute('data-toggle-password')) { const input=target.parentElement.querySelector('input'); input.type=input.type==='password'?'text':'password'; target.textContent=input.type==='password'?'Show':'Hide'; return; }
    if(target.hasAttribute('data-demo')) { const role=target.dataset.demo; const vals={admin:['admin@campus.local','Admin123!'],parent:['parent@campus.local','Parent123!']}[role]; const f=document.getElementById('loginForm'); f.email.value=vals[0]; f.password.value=vals[1]; f.requestSubmit(); return; }
    if(target.hasAttribute('data-change-password')) { modal('Change your password',`<form id="passwordForm" class="form-stack modal-form"><label>Current password<input name="current_password" type="password" autocomplete="current-password" required></label><label>New password<input name="new_password" type="password" minlength="10" autocomplete="new-password" placeholder="At least 10 characters" required></label><div class="modal-actions"><button type="button" class="btn btn-soft" data-close-modal>Cancel</button><button class="btn btn-primary" type="submit">Update password</button></div></form>`,'460px'); return; }
    if(target.hasAttribute('data-add-student')) { showAddStudent(); return; }
    if(target.hasAttribute('data-edit-student')) { showEditStudent(Number(target.dataset.editStudent)); return; }
    if(target.hasAttribute('data-add-card')) { showAddCard(); return; }
    if(target.hasAttribute('data-add-account')) { showAddAccount(); return; }
    if(target.hasAttribute('data-demo-card')) { const input=document.getElementById('cardInput'); if(input){input.value=target.dataset.demoCard; input.focus(); document.getElementById('scanForm').requestSubmit();} return; }
    if(target.hasAttribute('data-delete-card')) { if(!confirm('Remove this card assignment?'))return; try{await api(`/api/cards/${target.dataset.deleteCard}`,{method:'DELETE'});toast('Card removed');state.cache={};navigate('cards');}catch(e){toast(e.message,'error')} return; }
    if(target.hasAttribute('data-deactivate-account')) { if(!confirm('Deactivate this account? It will no longer be able to sign in.'))return; try{await api(`/api/accounts/${target.dataset.deactivateAccount}`,{method:'DELETE'});toast('Account deactivated');state.cache={};navigate('accounts');}catch(e){toast(e.message,'error')} return; }
    if(target.hasAttribute('data-export-csv')) { window.location.href='/api/reports/attendance.csv'; return; }
    if(target.hasAttribute('data-apply-filter')) { const params=new URLSearchParams(); const from=document.getElementById('fromDate').value; const to=document.getElementById('toDate').value; const q=document.getElementById('attendanceSearch').value; if(from)params.set('from',from);if(to)params.set('to',to);if(q)params.set('q',q);try{const d=await api('/api/attendance?'+params);shell(attendanceView(d));}catch(e){toast(e.message,'error')}return; }
    if(target.hasAttribute('data-reload')) navigate(state.page);
  });
  document.addEventListener('input', event=>{
    if(event.target.id==='studentSearch') {
      const q=event.target.value.toLowerCase(); document.querySelectorAll('.data-panel tbody tr').forEach(row=>row.style.display=row.innerText.toLowerCase().includes(q)?'':'none');
    }
  });
  async function boot() {
    try { const me=await api('/api/me'); state.user=me.user; state.csrf=me.csrf; await navigate('dashboard'); }
    catch(_) { loginView(); }
  }
  boot();
})();
