'use strict';

// ---------- group detail ----------
let groupTab = 'overview';
async function renderGroup(id) {
  const data = await api(`/groups/${id}`);
  const g = data.group;
  const me = data.members.find((m) => m.id === state.me.id);
  renderShell('groups');
  const v = view();
  v.innerHTML = `
  <button class="back-link" id="back">← المجموعات</button>
  <div class="header-row">
    <div><div class="page-title">${esc(g.name)}</div><div class="page-sub">${esc(g.type)} • العملة: ${esc(g.currency)}</div></div>
    <div style="display:flex; gap:8px"><button class="btn small" id="btn-expense">+ شراء</button><button class="btn secondary small" id="btn-debt">+ سلفة</button></div>
  </div>
  <div class="card"><h3>الأعضاء (${data.members.length})</h3><div class="member-chips">
    ${data.members.map((m) => `<span class="chip">${esc(m.name)}${m.role === 'owner' ? ' 👑' : ''}${m.id !== state.me.id && me.role === 'owner' ? ` <span class="x" data-kick="${m.id}">✕</span>` : ''}</span>`).join('')}
    ${me.role === 'owner' ? `<span class="chip" id="add-member" style="cursor:pointer; color:var(--primary)">+ إضافة</span>` : ''}
  </div></div>
  <div class="tabs" id="gtabs">
    ${[['overview', 'نظرة عامة'], ['expenses', 'المشتريات'], ['debts', 'الديون والسلف'], ['history', 'السجل']].map(([k, l]) => `<button data-tab="${k}" class="${groupTab === k ? 'active' : ''}">${l}</button>`).join('')}
  </div>
  <div id="gtab-body"></div>`;
  v.querySelector('#back').onclick = () => { location.hash = '#/groups'; };
  v.querySelectorAll('#gtabs button').forEach((b) => b.onclick = () => { groupTab = b.dataset.tab; renderGroup(id); });
  v.querySelector('#btn-expense').onclick = () => expenseModal(data);
  v.querySelector('#btn-debt').onclick = () => debtModal(data);
  const addBtn = v.querySelector('#add-member');
  if (addBtn) addBtn.onclick = () => {
    api('/friends').then((fd) => {
      const candidates = fd.friends.filter((f) => !data.members.some((m) => m.id === f.id));
      if (!candidates.length) return toast('كل أصدقائك موجودون في المجموعة', true);
      modal('إضافة أعضاء', candidates.map((u) => `<label class="checkbox-row" style="margin:0"><input type="checkbox" value="${u.id}"> ${esc(u.name)}</label>`).join(''), (m, close) => {
        addSubmit(m, 'إضافة', '', async () => {
          const memberIds = [...m.querySelectorAll('input[type=checkbox]:checked')].map((c) => Number(c.value));
          await api(`/groups/${id}/members`, { method: 'POST', body: { memberIds } });
          close(); toast('تمت الإضافة'); renderGroup(id);
        });
      });
    });
  };
  v.querySelectorAll('[data-kick]').forEach((x) => x.onclick = (e) => {
    e.stopPropagation();
    actAndReload(() => api(`/groups/${id}/members/${x.dataset.kick}`, { method: 'DELETE' }), 'تمت إزالة العضو');
  });
  drawGroupTab(data);
}

const actionLabel = (a) => ({
  group_created: 'أنشأ المجموعة', members_added: 'أضاف أعضاء', member_removed: 'أزال عضواً',
  expense_created: 'سجل مشتريات', expense_deleted: 'حذف مشتريات',
  debt_created: 'سجل سلفة/دين', debt_confirmed: 'أكّد سلفة', debt_rejected: 'رفض سلفة', debt_cancelled: 'ألغى سلفة',
  settlement_created: 'سجل تسديداً', settlement_confirmed: 'أكّد تسديداً', settlement_rejected: 'رفض تسديداً',
  friend_request: 'أرسل طلب صداقة', friend_accepted: 'قُبلت صداقة', group_deleted: 'حذف المجموعة',
  account_created: 'أنشأ حساباً',
}[a] || a);

function detailText(e) {
  const d = e.details || {};
  if (e.action === 'expense_created') return `«${d.title}» بمبلغ ${d.amount} — دفع ${d.payer}`;
  if (e.action === 'debt_created') return `من ${d.lender} إلى ${d.borrower} بمبلغ ${d.amount}`;
  if (e.action === 'settlement_created') return `مبلغ ${d.amount} (المتبقي قبلها ${d.remainingBefore})`;
  if (e.action === 'settlement_confirmed') return `مبلغ ${d.amount} — إجمالي المسدد ${d.paidTotal} • حالة الدين: ${d.debtStatus === 'settled' ? 'مُسدد بالكامل' : 'نشط'}`;
  if (e.action === 'members_added') return (d.added || []).length + ' عضو/أعضاء';
  return Object.entries(d).map(([k, val]) => `${k}: ${typeof val === 'object' ? JSON.stringify(val) : val}`).join(' • ');
}

function drawGroupTab(data) {
  const body = view().querySelector('#gtab-body');
  const cur = data.group.currency;
  const nameOf = (id) => data.members.find((m) => m.id === id)?.name || '?';
  if (groupTab === 'overview') {
    const rows = Object.entries(data.balances).filter(([, val]) => val !== 0).map(([uid, val]) => `
      <div class="row">${avatar({ id: Number(uid), name: nameOf(Number(uid)) })}
      <div class="grow"><div class="name">${esc(nameOf(Number(uid)))}</div></div>
      <div class="${val > 0 ? 'amount-pos' : 'amount-neg'}">${val > 0 ? 'له ' : 'عليه '}${fmt(Math.abs(val), cur)}</div></div>`).join('');
    body.innerHTML = `
      <div class="card"><h3>⚖️ الأرصدة</h3>${rows || '<div class="empty">كل شيء متوازن ✅</div>'}</div>
      ${data.suggestions.length ? `<div class="card"><h3>💡 أسرع طريقة للتسوية</h3>${data.suggestions.map((s) => `
        <div class="row"><div class="grow"><div class="name">${esc(s.from.name)} يدفع لـ ${esc(s.to.name)}</div></div><div class="amount-neg">${fmt(s.amount, cur)}</div></div>`).join('')}</div>` : ''}`;
  } else if (groupTab === 'expenses') {
    const confirmed = data.expenses.filter((e) => e.status === 'confirmed');
    const cancelled = data.expenses.filter((e) => e.status === 'cancelled');
    body.innerHTML = `<div class="card"><h3>🛒 المشتريات المشتركة</h3>
      ${confirmed.length ? confirmed.map((e) => `
      <div class="row">${avatar(e.payer)}
        <div class="grow"><div class="name">${esc(e.title)} — ${fmt(e.amount, cur)}</div>
        <div class="sub">دفع ${esc(e.payer.name)} • ${e.participants.length} مشاركين • ${when(e.created_at)}</div></div>
        ${e.created_by === state.me.id ? `<button class="btn danger small" data-del-exp="${e.id}">حذف</button>` : ''}</div>`).join('') : '<div class="empty"><span class="big">🛒</span>لا مشتريات بعد</div>'}
      ${cancelled.length ? `<div class="sub" style="color:var(--muted); padding-top:10px">محذوفات (موثقة في السجل): ${cancelled.map((e) => esc(e.title)).join('، ')}</div>` : ''}
    </div>`;
    body.querySelectorAll('[data-del-exp]').forEach((b) => b.onclick = () => actAndReload(() => api(`/expenses/${b.dataset.delExp}`, { method: 'DELETE' }), 'تم الحذف (بقي في السجل)'));
  } else if (groupTab === 'debts') {
    body.innerHTML = `<div class="card"><h3>💰 الديون والسلف داخل المجموعة</h3>${debtListHtml(data.debts, nameOf)}</div>`;
    wireDebtActions(body, () => renderGroup(data.group.id));
  } else {
    body.innerHTML = '<div class="card"><div class="timeline" id="g-hist">تحميل...</div></div>';
    api(`/groups/${data.group.id}/history`).then((h) => {
      body.querySelector('#g-hist').innerHTML = h.history.map((e) => `
        <div class="tl-item"><div style="font-weight:700; font-size:14px">${esc(e.actor.name)} — ${esc(actionLabel(e.action))}</div>
        <div style="color:var(--muted); font-size:12.5px">${esc(detailText(e))}</div>
        <div class="when">${when(e.created_at)}</div></div>`).join('') || '<div class="empty">لا سجل بعد</div>';
    });
  }
}

function debtListHtml(debts, nameOf) {
  if (!debts.length) return '<div class="empty"><span class="big">💰</span>لا ديون مسجلة</div>';
  return debts.map((d) => {
    const remaining = d.amount - d.paid_amount;
    const isParty = d.lender_id === state.me.id || d.borrower_id === state.me.id;
    const iAmCounterparty = d.status === 'pending' && d.counterparty_id === state.me.id;
    const iCreated = d.created_by === state.me.id;
    const pct = Math.min(100, Math.round((d.paid_amount / d.amount) * 100));
    return `<div class="row" style="align-items:flex-start; flex-wrap:wrap">
      <div class="grow">
        <div class="name">${esc(nameOf(d.lender_id))} أقرض ${esc(nameOf(d.borrower_id))} — ${fmt(d.amount, d.currency)}</div>
        <div class="sub">${d.note ? esc(d.note) + ' • ' : ''}${when(d.created_at)}</div>
        ${d.status === 'active' || d.status === 'settled' ? `<div class="sub">المسدد: ${fmt(d.paid_amount, d.currency)} (${pct}%)${d.status === 'active' ? ` — المتبقي: <b>${fmt(remaining, d.currency)}</b>` : ''}</div><div class="progress"><div style="width:${pct}%"></div></div>` : ''}
      </div>
      <span class="pill ${d.status}">${({ pending: 'بانتظار تأكيد', active: 'نشطة', settled: 'مُسددة', rejected: 'مرفوضة', cancelled: 'ملغاة', confirmed: 'مؤكدة' }[d.status])}</span>
      ${iAmCounterparty ? `<button class="btn ok small" data-confirm-debt="${d.id}">موافقة</button><button class="btn danger small" data-reject-debt="${d.id}">رفض</button>` : ''}
      ${d.status === 'pending' && iCreated ? `<button class="btn secondary small" data-cancel-debt="${d.id}">إلغاء</button>` : ''}
      ${d.status === 'active' && isParty ? `<button class="btn small" data-settle="${d.id}" data-remaining="${remaining}">تسديد</button>` : ''}
    </div>`;
  }).join('');
}

function wireDebtActions(container, reload) {
  container.querySelectorAll('[data-confirm-debt]').forEach((b) => b.onclick = () => actAndReload(() => api(`/debts/${b.dataset.confirmDebt}/confirm`, { method: 'POST' }), 'تم تأكيد السلفة').then(reload));
  container.querySelectorAll('[data-reject-debt]').forEach((b) => b.onclick = () => actAndReload(() => api(`/debts/${b.dataset.rejectDebt}/reject`, { method: 'POST' }), 'تم الرفض').then(reload));
  container.querySelectorAll('[data-cancel-debt]').forEach((b) => b.onclick = () => actAndReload(() => api(`/debts/${b.dataset.cancelDebt}/cancel`, { method: 'POST' }), 'تم الإلغاء').then(reload));
  container.querySelectorAll('[data-settle]').forEach((b) => b.onclick = () => {
    const remaining = Number(b.dataset.remaining) / 100;
    modal('تسديد دين', `
      <label>المبلغ المُسدد (المتبقي ${remaining})</label><input id="s-amount" type="number" step="0.01" min="0.01" value="${remaining}">
      <label>ملاحظة (اختياري)</label><input id="s-note" placeholder="مثال: نقداً / تحويل بنكي">`,
      (m, close) => {
        addSubmit(m, 'إرسال للتأكيد', '', async () => {
          await api(`/debts/${b.dataset.settle}/settle`, { method: 'POST', body: { amount: Number(m.querySelector('#s-amount').value), note: m.querySelector('#s-note').value } });
          close(); toast('أُرسل التسديد — بانتظار موافقة الطرف الآخر'); await refreshBadges(); reload();
        });
      });
  });
}

function expenseModal(data) {
  const members = data.members;
  const cur = data.group.currency;
  const checks = members.map((m) => `<label class="checkbox-row" style="margin:0"><input type="checkbox" class="x-part" value="${m.id}" checked> ${esc(m.name)}${m.id === state.me.id ? ' (أنا)' : ''}</label>`).join('');
  modal('مشتريات مشتركة', `
    <label>الوصف</label><input id="e-title" placeholder="مثال: قفة الأسبوع">
    <label>المبلغ الإجمالي (${esc(cur)})</label><input id="e-amount" type="number" step="0.01" min="0.01">
    <label>من دفع؟</label><select id="e-payer">${members.map((m) => `<option value="${m.id}" ${m.id === state.me.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select>
    <label>المشاركون في التقسيم</label><div>${checks}</div>`,
    (m, close) => {
      addSubmit(m, 'تسجيل', '', async () => {
        const participantIds = [...m.querySelectorAll('.x-part:checked')].map((c) => Number(c.value));
        if (!participantIds.length) throw new Error('اختر مشاركاً واحداً على الأقل');
        await api(`/groups/${data.group.id}/expenses`, {
          method: 'POST',
          body: { title: m.querySelector('#e-title').value, amount: Number(m.querySelector('#e-amount').value), payerId: Number(m.querySelector('#e-payer').value), participantIds },
        });
        close(); toast('تم تسجيل المشتريات وإشعار الجميع'); renderGroup(data.group.id);
      });
    });
}

function debtModal(data) {
  const members = data.members.filter((m) => m.id !== state.me.id);
  if (!members.length) return toast('لا يوجد أعضاء آخرون في المجموعة', true);
  modal('سلفة / دين جديد', `
    <label>الطرف الآخر</label><select id="d-person">${members.map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join('')}</select>
    <label>نوع العملية</label><select id="d-direction"><option value="lent">أنا أقرضه (له عندي)</option><option value="borrowed">أنا أستلف منه (عندي له)</option></select>
    <label>المبلغ</label><input id="d-amount" type="number" step="0.01" min="0.01">
    <label>ملاحظة</label><input id="d-note" placeholder="السبب / تفاصيل">
    <div style="color:var(--muted); font-size:12.5px; margin-top:8px">⚠️ لن تُحتسب السلفة إلا بعد موافقة الطرف الآخر — حماية للطرفين.</div>`,
    (m, close) => {
      addSubmit(m, 'إرسال', '', async () => {
        await api('/debts', {
          method: 'POST',
          body: { groupId: data.group.id, counterpartyId: Number(m.querySelector('#d-person').value), direction: m.querySelector('#d-direction').value, amount: Number(m.querySelector('#d-amount').value), note: m.querySelector('#d-note').value },
        });
        close(); toast('أُرسلت السلفة — بانتظار موافقة الطرف الآخر'); renderGroup(data.group.id);
      });
    });
}

// ---------- debts page ----------
async function renderDebts() {
  const data = await api('/debts');
  state.pending = data.debts.filter((d) => d.status === 'pending' && d.counterparty_id === state.me.id).length
    + data.settlements.filter((x) => x.status === 'pending' && x.counterparty_id === state.me.id).length;
  renderShell('debts');
  const v = view();
  const pool = [...data.debts.flatMap((d) => [d.lender, d.borrower]), ...data.settlements.flatMap((s) => [s.lender, s.borrower])].filter(Boolean);
  const nameOf = (id) => pool.find((u) => u && u.id === id)?.name || '?';
  v.innerHTML = `
  <div class="page-title">ديوني وسلفي</div><div class="page-sub">كل سلفة وتسديد يتطلب موافقة الطرف الآخر — لا تُحتسب أي عملية بدون تأكيد</div>
  <div class="card"><h3>💸 السلف والديون</h3>${debtListHtml(data.debts, nameOf)}</div>
  <div class="card"><h3>🧾 عمليات التسديد</h3>
    ${data.settlements.length ? data.settlements.map((s) => `
    <div class="row">${avatar(s.created_by_user)}
      <div class="grow"><div class="name">${esc(s.created_by_user.name)} سجل تسديداً ${fmt(s.amount, s.currency)}</div>
      <div class="sub">${esc(nameOf(s.lender_id))} ← ${esc(nameOf(s.borrower_id))} • ${when(s.created_at)}</div></div>
      <span class="pill ${s.status}">${({ pending: 'بانتظار تأكيد', confirmed: 'مؤكد', rejected: 'مرفوض' }[s.status])}</span>
      ${s.status === 'pending' && s.counterparty_id === state.me.id ? `<button class="btn ok small" data-confirm-settle="${s.id}">موافقة</button><button class="btn danger small" data-reject-settle="${s.id}">رفض</button>` : ''}
    </div>`).join('') : '<div class="empty">لا تسديدات بعد</div>'}
  </div>`;
  wireDebtActions(v, renderDebts);
  v.querySelectorAll('[data-confirm-settle]').forEach((b) => b.onclick = () => actAndReload(() => api(`/settlements/${b.dataset.confirmSettle}/confirm`, { method: 'POST' }), 'تم تأكيد التسديد'));
  v.querySelectorAll('[data-reject-settle]').forEach((b) => b.onclick = () => actAndReload(() => api(`/settlements/${b.dataset.rejectSettle}/reject`, { method: 'POST' }), 'تم الرفض'));
}

// ---------- notes ----------
async function renderNotes() {
  const data = await api('/notes');
  renderShell('notes');
  const v = view();
  const kindLabel = { debt_out: 'دين استلفتُه', debt_in: 'دين أعطيتُه', note: 'ملاحظة' };
  v.innerHTML = `
  <div class="page-title">🔒 مساحتي الخاصة</div><div class="page-sub">ديون مع أشخاص خارج الشبكة وملاحظات شخصية — لا يراها أحد غيرك أبداً</div>
  <div class="card">
    <h3>➕ إضافة</h3>
    <label>النوع</label><select id="n-kind"><option value="note">ملاحظة شخصية</option><option value="debt_out">دين استلفتُه من شخص (خارج الشبكة)</option><option value="debt_in">دين أعطيتُه لشخص (خارج الشبكة)</option></select>
    <label>العنوان</label><input id="n-title" placeholder="مثال: دين عند الحاج مراد">
    <label>اسم الشخص (اختياري)</label><input id="n-person" placeholder="مثال: الحاج مراد">
    <label>المبلغ (اختياري)</label><input id="n-amount" type="number" step="0.01" min="0">
    <label>تفاصيل</label><textarea id="n-note" rows="2" placeholder="تاريخ، سبب، اتفاق..."></textarea>
    <button class="btn" id="n-save" style="margin-top:12px">حفظ</button>
  </div>
  ${data.notes.length ? data.notes.map((n) => `
  <div class="card">
    <div class="header-row" style="margin-bottom:4px"><h3 style="margin:0">${n.kind === 'debt_out' ? '📕' : n.kind === 'debt_in' ? '📗' : '📝'} ${esc(n.title)}</h3><button class="btn danger small" data-del-note="${n.id}">حذف</button></div>
    <div style="color:var(--muted); font-size:13px">${esc(kindLabel[n.kind])}${n.person ? ' • ' + esc(n.person) : ''}${n.amount ? ' • ' + fmt(n.amount) : ''} • ${when(n.created_at)}</div>
    ${n.note ? `<div style="margin-top:8px; font-size:14px">${esc(n.note)}</div>` : ''}
  </div>`).join('') : '<div class="empty card"><span class="big">🔒</span>مساحتك فارغة — كل ما تكتبه هنا يبقى لك وحدك</div>'}`;
  v.querySelector('#n-save').onclick = async () => {
    try {
      await api('/notes', { method: 'POST', body: { kind: v.querySelector('#n-kind').value, title: v.querySelector('#n-title').value, person: v.querySelector('#n-person').value, amount: v.querySelector('#n-amount').value, note: v.querySelector('#n-note').value } });
      toast('تم الحفظ في مساحتك الخاصة'); renderNotes();
    } catch (e) { toast(e.message, true); }
  };
  v.querySelectorAll('[data-del-note]').forEach((b) => b.onclick = () => actAndReload(() => api(`/notes/${b.dataset.delNote}`, { method: 'DELETE' }), 'تم الحذف'));
}

// ---------- history ----------
async function renderHistory() {
  const data = await api('/history');
  renderShell('history');
  view().innerHTML = `
  <div class="page-title">📜 السجل التاريخي</div><div class="page-sub">سجل غير قابل للتعديل لكل العمليات — سلاحك ضد النصب وضياع الحقوق</div>
  <div class="card"><div class="timeline">
    ${data.history.length ? data.history.map((e) => `
    <div class="tl-item"><div style="font-weight:700; font-size:14px">${esc(e.actor.name)} — ${esc(actionLabel(e.action))}</div>
    <div style="color:var(--muted); font-size:12.5px">${esc(detailText(e))}</div>
    <div class="when">${when(e.created_at)}</div></div>`).join('') : '<div class="empty">لا سجل بعد</div>'}
  </div></div>`;
}

// ---------- notifications ----------
async function renderNotifications() {
  const data = await api('/notifications');
  state.unread = 0;
  renderShell('notifications');
  view().innerHTML = `
  <div class="page-title">🔔 الإشعارات</div><div class="page-sub">كل طلب موافقة أو تحديث يصلك هنا</div>
  <div class="card">
    ${data.notifications.length ? data.notifications.map((n) => `
    <div class="row" style="${n.read ? 'opacity:.55' : ''}">
      <div class="grow"><div class="name">${esc(n.title)}</div><div class="sub">${esc(n.body)}</div><div class="sub" style="font-size:11.5px">${when(n.created_at)}</div></div>
      ${n.link ? `<button class="btn secondary small" data-go="${esc(n.link)}">فتح</button>` : ''}
    </div>`).join('') : '<div class="empty"><span class="big">🔔</span>لا إشعارات بعد</div>'}
  </div>`;
  view().querySelectorAll('[data-go]').forEach((b) => b.onclick = () => { location.hash = b.dataset.go; });
  api('/notifications/read', { method: 'POST' }).then(refreshBadges);
}

// ---------- router & polling ----------
let currentRoute = '';
async function route() {
  if (location.hash === currentRoute && document.querySelector('.shell')) return;
  currentRoute = location.hash;
  const parts = (location.hash || '#/').replace('#/', '').split('/').filter(Boolean);
  try {
    if (!state.token) return renderAuth(parts[0] === 'register' ? 'register' : 'login');
    if (!state.me) state.me = (await api('/me')).user;
    await refreshBadges();
    const page = parts[0] || '';
    if (page === '') await renderDash();
    else if (page === 'friends') await renderFriends();
    else if (page === 'groups') await renderGroups();
    else if (page === 'group') await renderGroup(Number(parts[1]));
    else if (page === 'debts') await renderDebts();
    else if (page === 'notes') await renderNotes();
    else if (page === 'history') await renderHistory();
    else if (page === 'notifications') await renderNotifications();
    else await renderDash();
  } catch (e) {
    console.error(e);
    if (document.getElementById('view')) view().innerHTML = `<div class="empty card"><span class="big">⚠️</span>${esc(e.message)}</div>`;
  }
}

async function refreshBadges() {
  try {
    const s = (await api('/dashboard')).summary;
    state.pending = s.pendingCount;
    state.unread = s.unread;
    document.querySelectorAll('.nav-item').forEach((el) => {
      const href = el.dataset.nav;
      const b = el.querySelector('.badge');
      const want = href === '#/notifications' ? s.unread : href === '#/debts' ? s.pendingCount : 0;
      if (want > 0) { if (b) b.textContent = want; else el.insertAdjacentHTML('beforeend', `<span class="badge">${want}</span>`); }
      else if (b) b.remove();
    });
  } catch { /* تجاهل */ }
}

window.addEventListener('hashchange', route);
setInterval(() => {
  if (state.token && !document.querySelector('.modal-overlay')) {
    refreshBadges();
    const page = (location.hash || '#/').replace('#/', '').split('/')[0];
    if (['', 'friends', 'groups', 'debts', 'notes', 'history', 'notifications'].includes(page)) { currentRoute = ''; route(); }
  }
}, 8000);
route();
