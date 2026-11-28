'use strict';

const app = document.getElementById('app');
const state = { token: localStorage.getItem('hisabna_token') || '', me: null, unread: 0, pending: 0 };

// ---------- helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const COLORS = ['#0f766e', '#7c3aed', '#dc2626', '#ea580c', '#2563eb', '#db2777', '#65a30d', '#0891b2', '#9333ea', '#b45309'];
const avatar = (u) => {
  if (!u) return '<div class="avatar" style="background:#94a3b8">؟</div>';
  const c = COLORS[u.id % COLORS.length];
  return `<div class="avatar" style="background:${c}">${esc((u.name || '?').trim()[0] || '?')}</div>`;
};
const fmt = (cents, currency = 'د.م.') => `${(cents / 100).toLocaleString('ar-MA', { maximumFractionDigits: 2 })} ${esc(currency)}`;
const when = (iso) => new Date(iso).toLocaleString('ar-MA', { dateStyle: 'medium', timeStyle: 'short' });

function toast(msg, isErr = false) {
  const el = document.createElement('div');
  el.className = 'toast' + (isErr ? ' err' : '');
  el.textContent = msg;
  document.getElementById('toasts').appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

async function api(path, { method = 'GET', body } = {}) {
  if (window.LOCAL_API) return window.LOCAL_API(path, { method, body });
  const res = await fetch('/api' + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(state.token ? { Authorization: 'Bearer ' + state.token } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) { logout(); throw new Error(data.error || 'انتهت الجلسة'); }
    throw new Error(data.error || 'حدث خطأ');
  }
  return data;
}

function modal(title, bodyHtml, onMount) {
  const root = document.getElementById('modal-root');
  root.innerHTML = `<div class="modal-overlay"><div class="modal"><h3>${esc(title)}</h3><div id="modal-body">${bodyHtml}</div>
    <div class="actions"><button class="btn secondary" id="modal-cancel">إلغاء</button></div></div></div>`;
  const close = () => { root.innerHTML = ''; };
  root.querySelector('.modal-overlay').addEventListener('click', (e) => { if (e.target.classList.contains('modal-overlay')) close(); });
  root.querySelector('#modal-cancel').onclick = close;
  if (onMount) onMount(root.querySelector('.modal'), close);
}
const modalActions = (m) => m.querySelector('.actions');
function addSubmit(m, label, cls, fn) {
  const b = document.createElement('button');
  b.className = 'btn ' + (cls || '');
  b.textContent = label;
  modalActions(m).prepend(b);
  b.onclick = async () => {
    b.disabled = true;
    try { await fn(); } catch (e) { toast(e.message, true); b.disabled = false; }
  };
}

const logout = () => { state.token = ''; state.me = null; localStorage.removeItem('hisabna_token'); location.hash = ''; route(); };

// ---------- auth ----------
function renderAuth(mode) {
  const isReg = mode === 'register';
  app.innerHTML = `
  <div class="auth-wrap"><div class="auth-card">
    <div class="brand"><div class="logo">💰</div> حسابنا</div>
    <div class="sub">ميزانية الأصدقاء — من شخصين فما فوق</div>
    <div class="auth-tabs">
      <button id="tab-login" class="${isReg ? '' : 'active'}">دخول</button>
      <button id="tab-register" class="${isReg ? 'active' : ''}">حساب جديد</button>
    </div>
    <form id="auth-form">
      ${isReg ? `<label>الاسم الكامل</label><input name="name" required placeholder="مثال: يوسف العلوي">` : ''}
      <label>اسم المستخدم</label><input name="username" required autocomplete="username" placeholder="بالإنجليزية مثال: youssef" dir="ltr">
      <label>كلمة المرور</label><input name="password" type="password" required autocomplete="${isReg ? 'new-password' : 'current-password'}" placeholder="6 أحرف على الأقل">
      <div class="auth-error" id="auth-error"></div>
      <button class="btn" style="width:100%">${isReg ? 'إنشاء الحساب' : 'دخول'}</button>
    </form>
  </div></div>`;
  document.getElementById('tab-login').onclick = () => { location.hash = '#/login'; };
  document.getElementById('tab-register').onclick = () => { location.hash = '#/register'; };
  document.getElementById('auth-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const err = document.getElementById('auth-error');
    err.textContent = '';
    try {
      const path = isReg ? '/register' : '/login';
      const body = isReg ? { name: f.get('name'), username: f.get('username'), password: f.get('password') } : { username: f.get('username'), password: f.get('password') };
      const data = await api(path, { method: 'POST', body });
      state.token = data.token;
      localStorage.setItem('hisabna_token', data.token);
      state.me = data.user;
      location.hash = '#/';
      currentRoute = '';
      route();
      toast(isReg ? `مرحباً ${data.user.name}! تم إنشاء حسابك` : `مرحباً بعودتك ${data.user.name}`);
    } catch (ex) { err.textContent = ex.message; }
  };
}

// ---------- shell ----------
const NAV = [
  ['#/', '🏠', 'الرئيسية', 'dash'],
  ['#/groups', '👥', 'المجموعات', 'groups'],
  ['#/friends', '🤝', 'الأصدقاء', 'friends'],
  ['#/debts', '💰', 'الديون', 'debts'],
  ['#/notes', '🔒', 'الخاص', 'notes'],
  ['#/history', '📜', 'السجل', 'history'],
  ['#/notifications', '🔔', 'الإشعارات', 'notifications'],
];

function badgeHtml(key) {
  if (key === 'notifications' && state.unread > 0) return `<span class="badge">${state.unread}</span>`;
  if (key === 'debts' && state.pending > 0) return `<span class="badge">${state.pending}</span>`;
  return '';
}

function renderShell(activeKey) {
  const side = NAV.map(([href, icon, label, key]) =>
    `<button class="nav-item ${key === activeKey ? 'active' : ''}" data-nav="${href}">${icon} ${label} ${badgeHtml(key)}</button>`).join('');
  const bottom = NAV.filter(([,, , key]) => ['dash', 'groups', 'friends', 'debts', 'notifications'].includes(key))
    .map(([href, icon, label, key]) =>
      `<button class="nav-item ${key === activeKey ? 'active' : ''}" data-nav="${href}">${icon}<span>${label}</span>${badgeHtml(key)}</button>`).join('');
  app.innerHTML = `
  <div class="shell">
    <aside class="sidebar">
      <div class="brand"><div class="logo">💰</div> حسابنا</div>
      ${side}
      <div style="margin-top:auto; padding:10px">
        <div style="font-weight:800; font-size:14px">${esc(state.me.name)}</div>
        <div style="color:var(--muted); font-size:12px; margin-bottom:8px" dir="ltr">@${esc(state.me.username)}</div>
        <button class="btn secondary small" id="btn-logout" style="width:100%">تسجيل الخروج</button>
      </div>
    </aside>
    <main class="main" id="view"></main>
    <nav class="bottomnav">${bottom}</nav>
  </div>`;
  app.querySelectorAll('[data-nav]').forEach((b) => { b.onclick = () => { location.hash = b.dataset.nav; }; });
  document.getElementById('btn-logout').onclick = logout;
}

const view = () => document.getElementById('view');

async function actAndReload(fn, msg) {
  try { await fn(); toast(msg); await refreshBadges(); currentRoute = ''; route(); } catch (e) { toast(e.message, true); }
}

// ---------- dashboard ----------
async function renderDash() {
  const [dash, groupsData, debtsData] = await Promise.all([api('/dashboard'), api('/groups'), api('/debts')]);
  const s = dash.summary;
  state.pending = s.pendingCount;
  state.unread = s.unread;
  renderShell('dash');
  const pendingDebts = debtsData.debts.filter((d) => d.status === 'pending' && d.counterparty_id === state.me.id);
  const pendingSettle = debtsData.settlements.filter((x) => x.status === 'pending' && x.counterparty_id === state.me.id);
  const nameOf = (id) => {
    const u = [...debtsData.debts.flatMap((d) => [d.lender, d.borrower]), ...debtsData.settlements.flatMap((x) => [x.lender, x.borrower])].find((u) => u && u.id === id);
    return u ? u.name : '?';
  };

  view().innerHTML = `
  <div class="page-title">أهلاً ${esc(state.me.name)} 👋</div><div class="page-sub">هذه صورة أموالك في الشبكة</div>
  <div class="grid3">
    <div class="stat good"><div class="t">لِي عند الآخرين (ديون)</div><div class="v">${fmt(s.owedToMe)}</div></div>
    <div class="stat bad"><div class="t">عليّ للآخرين (ديون)</div><div class="v">${fmt(s.iOwe)}</div></div>
    <div class="stat"><div class="t">بانتظار موافقتك</div><div class="v">${s.pendingCount}</div></div>
  </div>

  ${s.pendingCount ? `<div class="card" style="margin-top:14px; border-color:var(--warn)">
    <h3>⏳ بانتظار موافقتك</h3>
    ${pendingDebts.map((d) => `
      <div class="row">
        ${avatar(d.created_by_user)}
        <div class="grow"><div class="name">${esc(d.created_by_user.name)} يسجل سلفة ${fmt(d.amount, d.currency)}</div>
        <div class="sub">${esc(d.lender.name)} ← ${esc(d.borrower.name)} ${d.note ? '• ' + esc(d.note) : ''}</div></div>
        <button class="btn ok small" data-confirm-debt="${d.id}">موافقة</button>
        <button class="btn danger small" data-reject-debt="${d.id}">رفض</button>
      </div>`).join('')}
    ${pendingSettle.map((x) => `
      <div class="row">
        ${avatar(x.created_by_user)}
        <div class="grow"><div class="name">${esc(x.created_by_user.name)} سجل تسديداً ${fmt(x.amount, x.currency)}</div>
        <div class="sub">دين: ${esc(nameOf(x.lender_id))} → ${esc(nameOf(x.borrower_id))} ${x.note ? '• ' + esc(x.note) : ''}</div></div>
        <button class="btn ok small" data-confirm-settle="${x.id}">موافقة</button>
        <button class="btn danger small" data-reject-settle="${x.id}">رفض</button>
      </div>`).join('')}
  </div>` : ''}

  <div class="card" style="margin-top:14px">
    <div class="header-row"><h3 style="margin:0">👥 مجموعاتي</h3><button class="btn small" id="go-groups">إدارة</button></div>
    ${groupsData.groups.length ? groupsData.groups.slice(0, 4).map((g) => `
      <div class="row" style="cursor:pointer" data-open-group="${g.id}">
        ${avatar({ id: g.id, name: g.name })}
        <div class="grow"><div class="name">${esc(g.name)}</div><div class="sub">${esc(g.type)} • ${g.members.length} أعضاء</div></div>
        <span class="pill confirmed">دخول</span>
      </div>`).join('') : `<div class="empty"><span class="big">👥</span>لا توجد مجموعات بعد — أنشئ أول مجموعة مع أصدقائك</div>`}
  </div>

  <div class="grid2">
    <div class="card" style="cursor:pointer" id="go-notes"><h3>🔒 مساحتي الخاصة</h3><div style="color:var(--muted); font-size:13px">ديون مع أشخاص خارج الشبكة وملاحظات تظهر لك وحدك</div></div>
    <div class="card" style="cursor:pointer" id="go-history"><h3>📜 السجل التاريخي</h3><div style="color:var(--muted); font-size:13px">كل عملية موثقة بالوقت والطرفين — حماية من النصب</div></div>
  </div>`;

  const v = view();
  v.querySelectorAll('[data-confirm-debt]').forEach((b) => b.onclick = () => actAndReload(() => api(`/debts/${b.dataset.confirmDebt}/confirm`, { method: 'POST' }), 'تم تأكيد السلفة'));
  v.querySelectorAll('[data-reject-debt]').forEach((b) => b.onclick = () => actAndReload(() => api(`/debts/${b.dataset.rejectDebt}/reject`, { method: 'POST' }), 'تم الرفض'));
  v.querySelectorAll('[data-confirm-settle]').forEach((b) => b.onclick = () => actAndReload(() => api(`/settlements/${b.dataset.confirmSettle}/confirm`, { method: 'POST' }), 'تم تأكيد التسديد'));
  v.querySelectorAll('[data-reject-settle]').forEach((b) => b.onclick = () => actAndReload(() => api(`/settlements/${b.dataset.rejectSettle}/reject`, { method: 'POST' }), 'تم الرفض'));
  wireCommonActions();
}

function wireCommonActions() {
  const v = view();
  v.querySelectorAll('[data-open-group]').forEach((r) => r.onclick = () => { location.hash = `#/group/${r.dataset.openGroup}`; });
  const g = v.querySelector('#go-groups'); if (g) g.onclick = () => { location.hash = '#/groups'; };
  const n = v.querySelector('#go-notes'); if (n) n.onclick = () => { location.hash = '#/notes'; };
  const h = v.querySelector('#go-history'); if (h) h.onclick = () => { location.hash = '#/history'; };
}

// ---------- friends ----------
async function renderFriends() {
  const data = await api('/friends');
  renderShell('friends');
  const v = view();
  v.innerHTML = `
  <div class="page-title">شبكة أصدقائي</div><div class="page-sub">الأصدقاء أساس كل مجموعة — شركاء سكن، عمل، أزواج، تلاميذ...</div>
  <div class="card">
    <h3>➕ إضافة صديق باسم المستخدم</h3>
    <div style="display:flex; gap:8px">
      <input id="f-username" placeholder="اسم المستخدم (بالإنجليزية)" dir="ltr">
      <button class="btn" id="f-send" style="flex-shrink:0">إرسال طلب</button>
    </div>
  </div>
  ${data.incoming.length ? `<div class="card"><h3>📥 طلبات واردة</h3>${data.incoming.map((u) => `
    <div class="row">${avatar(u)}<div class="grow"><div class="name">${esc(u.name)}</div><div class="sub" dir="ltr">@${esc(u.username)}</div></div>
    <button class="btn ok small" data-accept="${u.friendshipId}">قبول</button>
    <button class="btn danger small" data-rejectf="${u.friendshipId}">رفض</button></div>`).join('')}</div>` : ''}
  ${data.outgoing.length ? `<div class="card"><h3>📤 طلبات أرسلتها</h3>${data.outgoing.map((u) => `
    <div class="row">${avatar(u)}<div class="grow"><div class="name">${esc(u.name)}</div><div class="sub" dir="ltr">@${esc(u.username)}</div></div>
    <span class="pill pending">بانتظار الرد</span></div>`).join('')}</div>` : ''}
  <div class="card"><h3>🤝 أصدقائي (${data.friends.length})</h3>
    ${data.friends.length ? data.friends.map((u) => `
    <div class="row">${avatar(u)}<div class="grow"><div class="name">${esc(u.name)}</div><div class="sub" dir="ltr">@${esc(u.username)}</div></div>
    <button class="btn secondary small" data-unfriend="${u.id}">إزالة</button></div>`).join('') : `<div class="empty"><span class="big">🤝</span>أضف أصدقاء لتكوين شبكتك</div>`}
  </div>`;
  v.querySelector('#f-send').onclick = async () => {
    const input = v.querySelector('#f-username');
    try { await api('/friends/request', { method: 'POST', body: { username: input.value.trim() } }); toast('تم إرسال الطلب'); input.value = ''; renderFriends(); }
    catch (e) { toast(e.message, true); }
  };
  v.querySelectorAll('[data-accept]').forEach((b) => b.onclick = () => actAndReload(() => api('/friends/respond', { method: 'POST', body: { id: b.dataset.accept, action: 'accept' } }), 'أصبحتما صديقين'));
  v.querySelectorAll('[data-rejectf]').forEach((b) => b.onclick = () => actAndReload(() => api('/friends/respond', { method: 'POST', body: { id: b.dataset.rejectf, action: 'reject' } }), 'تم الرفض'));
  v.querySelectorAll('[data-unfriend]').forEach((b) => b.onclick = () => actAndReload(() => api(`/friends/${b.dataset.unfriend}`, { method: 'DELETE' }), 'تمت الإزالة'));
}

// ---------- groups ----------
async function renderGroups() {
  const [data, friendsData] = await Promise.all([api('/groups'), api('/friends')]);
  renderShell('groups');
  const v = view();
  v.innerHTML = `
  <div class="header-row">
    <div><div class="page-title">مجموعاتي</div><div class="page-sub">شركاء السكن، العمل، الأزواج، التلاميذ... لكل علاقة مجموعة</div></div>
    <button class="btn" id="btn-newgroup">+ مجموعة جديدة</button>
  </div>
  ${data.groups.length ? data.groups.map((g) => `
    <div class="card" style="cursor:pointer" data-open-group="${g.id}">
      <div class="header-row" style="margin-bottom:6px">
        <h3 style="margin:0">${esc(g.name)}</h3><span class="pill confirmed">${esc(g.type)}</span>
      </div>
      <div class="member-chips">${g.members.slice(0, 6).map((m) => `<span class="chip">${esc(m.name)}${m.role === 'owner' ? ' 👑' : ''}</span>`).join('')}${g.members.length > 6 ? `<span class="chip">+${g.members.length - 6}</span>` : ''}</div>
    </div>`).join('') : `<div class="empty card"><span class="big">👥</span>لا توجد مجموعات بعد<br>أنشئ مجموعة وأضف أصدقاءك</div>`}`;

  v.querySelector('#btn-newgroup').onclick = () => {
    if (!friendsData.friends.length) return toast('أضف أصدقاء أولاً من صفحة الأصدقاء', true);
    const friendsHtml = friendsData.friends.map((u) => `
      <label class="checkbox-row" style="margin:0"><input type="checkbox" value="${u.id}"> ${esc(u.name)} <span dir="ltr" style="color:var(--muted); font-size:12px">@${esc(u.username)}</span></label>`).join('');
    modal('مجموعة جديدة', `
      <label>اسم المجموعة</label><input id="g-name" placeholder="مثال: شركاء السكن 12">
      <label>نوع العلاقة</label>
      <select id="g-type"><option>شركاء سكن</option><option>أصدقاء</option><option>أزواج</option><option>شركاء عمل</option><option>تلاميذ/طلبة</option><option>عائلة</option><option>أخرى</option></select>
      <label>العملة</label><input id="g-currency" value="د.م." style="width:120px">
      <label>الأعضاء (أصدقاؤك)</label><div style="max-height:180px; overflow-y:auto">${friendsHtml}</div>`,
      (m, close) => {
        addSubmit(m, 'إنشاء', '', async () => {
          const memberIds = [...m.querySelectorAll('input[type=checkbox]:checked')].map((c) => Number(c.value));
          const r = await api('/groups', { method: 'POST', body: { name: m.querySelector('#g-name').value, type: m.querySelector('#g-type').value, currency: m.querySelector('#g-currency').value || 'د.م.', memberIds } });
          close(); toast('تم إنشاء المجموعة'); location.hash = `#/group/${r.id}`;
        });
      });
  };
  wireCommonActions();
}
