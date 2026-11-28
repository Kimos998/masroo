'use strict';

const crypto = require('node:crypto');
const { db } = require('./db');
const { hashPassword, verifyPassword, signToken, verifyToken } = require('./auth');

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (msg) => new ApiError(400, msg);
const notFound = (msg = 'غير موجود') => new ApiError(404, msg);
const forbidden = (msg = 'غير مسموح') => new ApiError(403, msg);
const now = () => new Date().toISOString();
const toCents = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw bad('المبلغ غير صالح');
  return Math.round(n * 100);
};

function publicUser(u) {
  if (!u) return null;
  return { id: u.id, name: u.name, username: u.username };
}
const userById = (id) => db.prepare('SELECT id, name, username FROM users WHERE id = ?').get(id);

function notify(userIds, type, title, body, link = '') {
  const stmt = db.prepare('INSERT INTO notifications (user_id, type, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  const t = now();
  for (const uid of new Set(userIds)) {
    if (uid) stmt.run(uid, type, title, body, link, t);
  }
}

function logHistory({ groupId = null, actorId, action, targetType = '', targetId = null, details = {} }) {
  db.prepare('INSERT INTO history (group_id, actor_id, action, target_type, target_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(groupId, actorId, action, targetType, targetId, JSON.stringify(details), now());
}

function areLinked(a, b) {
  if (a === b) return true;
  const f = db.prepare(`SELECT id FROM friendships WHERE status='accepted' AND ((a_id=? AND b_id=?) OR (a_id=? AND b_id=?))`).get(a, b, b, a);
  if (f) return true;
  const g = db.prepare(`SELECT gm1.group_id FROM group_members gm1 JOIN group_members gm2 ON gm1.group_id = gm2.group_id WHERE gm1.user_id=? AND gm2.user_id=? LIMIT 1`).get(a, b);
  return !!g;
}

function requireMember(groupId, userId) {
  const m = db.prepare('SELECT * FROM group_members WHERE group_id = ? AND user_id = ?').get(groupId, userId);
  if (!m) throw forbidden('لست عضواً في هذه المجموعة');
  return m;
}
function getGroup(id) {
  const g = db.prepare('SELECT * FROM groups WHERE id = ?').get(id);
  if (!g) throw notFound('المجموعة غير موجودة');
  return g;
}
function getTx(id) {
  const t = db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);
  if (!t) throw notFound('المعاملة غير موجودة');
  return t;
}

const hydrateTx = (t) => ({
  ...t,
  participants: JSON.parse(t.participants || '[]'),
  created_by_user: publicUser(userById(t.created_by)),
  payer: publicUser(userById(t.payer_id)),
  lender: publicUser(userById(t.lender_id)),
  borrower: publicUser(userById(t.borrower_id)),
  counterparty: publicUser(userById(t.counterparty_id)),
});

const groupMembers = (groupId) =>
  db.prepare(`SELECT gm.role, gm.joined_at, u.id, u.name, u.username FROM group_members gm JOIN users u ON u.id = gm.user_id WHERE gm.group_id = ? ORDER BY gm.joined_at`).all(groupId);

function groupBalances(group) {
  const members = groupMembers(group.id);
  const net = Object.fromEntries(members.map((m) => [m.id, 0]));
  const expenses = db.prepare(`SELECT * FROM transactions WHERE group_id = ? AND kind='expense' AND status='confirmed'`).all(group.id);
  for (const e of expenses) {
    for (const p of JSON.parse(e.participants || '[]')) {
      net[p.user_id] -= p.amount;
      if (net[p.user_id] === -0) net[p.user_id] = 0;
    }
    if (net[e.payer_id] !== undefined) net[e.payer_id] += e.amount;
  }
  const debts = db.prepare(`SELECT * FROM transactions WHERE group_id = ? AND kind='debt' AND status IN ('active','settled')`).all(group.id);
  const debtLedger = {};
  for (const d of debts) {
    const remaining = d.amount - d.paid_amount;
    if (remaining > 0) {
      net[d.lender_id] += remaining;
      net[d.borrower_id] -= remaining;
      const key = [d.lender_id, d.borrower_id].sort((a, b) => a - b).join('-');
      debtLedger[key] = (debtLedger[key] || 0) + (d.lender_id < d.borrower_id ? remaining : -remaining);
    }
  }
  const suggestions = [];
  const debtors = Object.entries(net).filter(([, v]) => v < -0).map(([id, v]) => ({ id, v: -v }));
  const creditors = Object.entries(net).filter(([, v]) => v > 0).map(([id, v]) => ({ id, v }));
  let i = 0, j = 0;
  while (i < debtors.length && j < creditors.length) {
    const pay = Math.min(debtors[i].v, creditors[j].v);
    suggestions.push({ from: userById(debtors[i].id), to: userById(creditors[j].id), amount: pay });
    debtors[i].v -= pay;
    creditors[j].v -= pay;
    if (debtors[i].v <= 0) i++;
    if (creditors[j].v <= 0) j++;
  }
  return { net, suggestions };
}

function personalSummary(userId) {
  const expenses = db.prepare(`SELECT * FROM transactions WHERE kind='expense' AND status='confirmed' AND (payer_id=? OR participants LIKE ?)`).all(userId, `%"user_id":${userId},%`);
  let expenseNet = 0;
  for (const e of expenses) {
    const parts = JSON.parse(e.participants || '[]');
    const mine = parts.find((p) => p.user_id === userId);
    if (mine) expenseNet -= mine.amount;
    if (e.payer_id === userId) expenseNet += e.amount;
  }
  const debts = db.prepare(`SELECT * FROM transactions WHERE kind='debt' AND status IN ('active','settled') AND (lender_id=? OR borrower_id=?)`).all(userId, userId);
  let debtNet = 0, owedToMe = 0, iOwe = 0;
  for (const d of debts) {
    const remaining = d.amount - d.paid_amount;
    if (remaining <= 0) continue;
    if (d.lender_id === userId) { debtNet += remaining; owedToMe += remaining; }
    else { debtNet -= remaining; iOwe += remaining; }
  }
  const pendingDebts = db.prepare(`SELECT COUNT(*) c FROM transactions WHERE kind='debt' AND status='pending' AND created_by != ? AND (counterparty_id = ? OR lender_id = ? OR borrower_id = ?)`).get(userId, userId, userId, userId).c;
  const pendingSettlements = db.prepare(`SELECT COUNT(*) c FROM transactions WHERE kind='settlement' AND status='pending' AND created_by != ? AND (counterparty_id = ? OR lender_id = ? OR borrower_id = ?)`).get(userId, userId, userId, userId).c;
  const unread = db.prepare('SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND read = 0').get(userId).c;
  return { expenseNet, debtNet, owedToMe, iOwe, pendingCount: pendingDebts + pendingSettlements, unread };
}

// ---------- handlers ----------

const routes = [];
const route = (method, pattern, handler, { auth = true } = {}) => routes.push({ method, pattern, handler, auth });

route('POST', /^\/api\/register$/, (ctx) => {
  const { name, username, password } = ctx.body;
  if (!name || String(name).trim().length < 2) throw bad('الاسم قصير جداً');
  if (!/^[a-zA-Z0-9_.]{3,20}$/.test(String(username || ''))) throw bad('اسم المستخدم: 3-20 حرفاً إنجليزياً/أرقاماً/ _ .');
  if (String(password || '').length < 6) throw bad('كلمة المرور: 6 أحرف على الأقل');
  const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(String(username));
  if (exists) throw bad('اسم المستخدم محجوز');
  const info = db.prepare('INSERT INTO users (name, username, pass_hash, created_at) VALUES (?, ?, ?, ?)')
    .run(String(name).trim(), String(username), hashPassword(String(password)), now());
  return { token: signToken(Number(info.lastInsertRowid)), user: publicUser(userById(info.lastInsertRowid)) };
}, { auth: false });

route('POST', /^\/api\/login$/, (ctx) => {
  const { username, password } = ctx.body;
  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || ''));
  if (!row || !verifyPassword(String(password || ''), row.pass_hash)) throw bad('بيانات الدخول غير صحيحة');
  return { token: signToken(row.id), user: publicUser(row) };
}, { auth: false });

route('GET', /^\/api\/me$/, (ctx) => ({ user: ctx.user, summary: personalSummary(ctx.user.id) }));

route('GET', /^\/api\/dashboard$/, (ctx) => ({ summary: personalSummary(ctx.user.id) }));

route('GET', /^\/api\/users\/search\?q=(.*)$/, (ctx) => {
  const q = decodeURIComponent(ctx.match[1] || '').trim();
  if (q.length < 2) return { users: [] };
  const rows = db.prepare(`SELECT id, name, username FROM users WHERE username LIKE ? AND id != ? LIMIT 10`).all(`%${q}%`, ctx.user.id);
  return { users: rows };
});

// ---------- friends ----------

route('GET', /^\/api\/friends$/, (ctx) => {
  const uid = ctx.user.id;
  const rows = db.prepare(`SELECT f.*, ua.id ua_id, ub.id ub_id FROM friendships f JOIN users ua ON ua.id=f.a_id JOIN users ub ON ub.id=f.b_id
    WHERE (f.a_id=? OR f.b_id=?) AND f.status IN ('pending','accepted') ORDER BY f.updated_at DESC`).all(uid, uid);
  const friends = [], incoming = [], outgoing = [];
  for (const f of rows) {
    const otherId = f.a_id === uid ? f.b_id : f.a_id;
    const other = publicUser(userById(otherId));
    if (f.status === 'accepted') friends.push(other);
    else if (f.requested_by === uid) outgoing.push({ ...other, friendshipId: f.id });
    else incoming.push({ ...other, friendshipId: f.id });
  }
  return { friends, incoming, outgoing };
});

route('POST', /^\/api\/friends\/request$/, (ctx) => {
  const { username } = ctx.body;
  const target = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || ''));
  if (!target) throw notFound('لا يوجد مستخدم بهذا الاسم');
  if (target.id === ctx.user.id) throw bad('لا يمكنك إضافة نفسك');
  const dup = db.prepare(`SELECT * FROM friendships WHERE status IN ('pending','accepted') AND ((a_id=? AND b_id=?) OR (a_id=? AND b_id=?))`).get(ctx.user.id, target.id, target.id, ctx.user.id);
  if (dup) throw bad('الطلب موجود مسبقاً أو أنكما صديقان');
  db.prepare('INSERT INTO friendships (a_id, b_id, status, requested_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(ctx.user.id, target.id, 'pending', ctx.user.id, now(), now());
  notify([target.id], 'friend_request', 'طلب صداقة جديد', `${ctx.user.name} (@${ctx.user.username}) أرسل لك طلب صداقة`, '#/friends');
  logHistory({ actorId: ctx.user.id, action: 'friend_request', targetType: 'user', targetId: target.id, details: { to: target.username } });
  return { ok: true };
});

route('POST', /^\/api\/friends\/respond$/, (ctx) => {
  const { id, action } = ctx.body;
  const f = db.prepare('SELECT * FROM friendships WHERE id = ?').get(Number(id));
  if (!f || f.status !== 'pending') throw notFound('الطلب غير موجود');
  if (f.requested_by === ctx.user.id) throw bad('لا يمكنك الرد على طلبك الخاص');
  if (ctx.user.id !== f.a_id && ctx.user.id !== f.b_id) throw forbidden();
  if (action === 'accept') {
    db.prepare('UPDATE friendships SET status=?, updated_at=? WHERE id=?').run('accepted', now(), f.id);
    const otherId = f.requested_by;
    notify([otherId], 'friend_accepted', 'تم قبول طلب الصداقة', `${ctx.user.name} أصبح صديقك الآن`, '#/friends');
    logHistory({ actorId: ctx.user.id, action: 'friend_accepted', targetType: 'friendship', targetId: f.id, details: { with: userById(otherId)?.username } });
  } else {
    db.prepare('UPDATE friendships SET status=?, updated_at=? WHERE id=?').run('rejected', now(), f.id);
  }
  return { ok: true };
});

route('DELETE', /^\/api\/friends\/(\d+)$/, (ctx) => {
  const otherId = Number(ctx.match[1]);
  const f = db.prepare(`SELECT * FROM friendships WHERE status='accepted' AND ((a_id=? AND b_id=?) OR (a_id=? AND b_id=?))`).get(ctx.user.id, otherId, otherId, ctx.user.id);
  if (!f) throw notFound('الصداقة غير موجودة');
  db.prepare('UPDATE friendships SET status=?, updated_at=? WHERE id=?').run('rejected', now(), f.id);
  return { ok: true };
});

// ---------- groups ----------

route('GET', /^\/api\/groups$/, (ctx) => {
  const rows = db.prepare(`SELECT g.* FROM groups g JOIN group_members gm ON gm.group_id = g.id WHERE gm.user_id = ? ORDER BY g.created_at DESC`).all(ctx.user.id);
  return { groups: rows.map((g) => ({ ...g, members: groupMembers(g.id) })) };
});

route('POST', /^\/api\/groups$/, (ctx) => {
  const { name, type, currency, memberIds } = ctx.body;
  if (!name || String(name).trim().length < 2) throw bad('اسم المجموعة قصير جداً');
  const ids = [...new Set((memberIds || []).map(Number).filter(Boolean))].filter((id) => id !== ctx.user.id);
  for (const id of ids) {
    if (!userById(id)) throw bad('أحد الأعضاء غير موجود');
    if (!areLinked(ctx.user.id, id)) throw bad(`يجب أن تكون صديقاً مع @${userById(id)?.username} قبل إضافته`);
  }
  const info = db.prepare('INSERT INTO groups (name, type, currency, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(String(name).trim(), String(type || 'أصدقاء').trim(), String(currency || 'د.م.').trim(), ctx.user.id, now());
  const gid = Number(info.lastInsertRowid);
  const ins = db.prepare('INSERT INTO group_members (group_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)');
  ins.run(gid, ctx.user.id, 'owner', now());
  for (const id of ids) ins.run(gid, id, 'member', now());
  notify(ids, 'group_added', 'أُضفت إلى مجموعة', `${ctx.user.name} أضافك إلى مجموعة «${String(name).trim()}»`, `#/group/${gid}`);
  logHistory({ groupId: gid, actorId: ctx.user.id, action: 'group_created', targetType: 'group', targetId: gid, details: { name, members: [ctx.user.id, ...ids] } });
  return { id: gid };
});

route('GET', /^\/api\/groups\/(\d+)$/, (ctx) => {
  const gid = Number(ctx.match[1]);
  const group = getGroup(gid);
  requireMember(gid, ctx.user.id);
  const members = groupMembers(gid);
  const expenses = db.prepare(`SELECT * FROM transactions WHERE group_id=? AND kind='expense' AND status != 'cancelled' ORDER BY created_at DESC`).all(gid).map(hydrateTx);
  const debts = db.prepare(`SELECT * FROM transactions WHERE group_id=? AND kind='debt' AND status != 'cancelled' ORDER BY created_at DESC`).all(gid).map(hydrateTx);
  const settlements = db.prepare(`SELECT * FROM transactions WHERE group_id=? AND kind='settlement' ORDER BY created_at DESC`).all(gid).map(hydrateTx);
  const { net, suggestions } = groupBalances(group);
  return { group, members, expenses, debts, settlements, balances: net, suggestions };
});

route('POST', /^\/api\/groups\/(\d+)\/members$/, (ctx) => {
  const gid = Number(ctx.match[1]);
  getGroup(gid);
  const me = requireMember(gid, ctx.user.id);
  if (me.role !== 'owner') throw forbidden('مالك المجموعة فقط يضيف أعضاء');
  const ids = [...new Set((ctx.body.memberIds || []).map(Number).filter(Boolean))];
  for (const id of ids) {
    if (!userById(id)) throw bad('عضو غير موجود');
    if (!areLinked(ctx.user.id, id)) throw bad(`يجب أن تكون صديقاً مع @${userById(id)?.username}`);
  }
  const ins = db.prepare('INSERT INTO group_members (group_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)');
  const added = [];
  for (const id of ids) {
    try { ins.run(gid, id, 'member', now()); added.push(id); } catch { /* موجود مسبقاً */ }
  }
  notify(added, 'group_added', 'أُضفت إلى مجموعة', `${ctx.user.name} أضافك إلى «${getGroup(gid).name}»`, `#/group/${gid}`);
  logHistory({ groupId: gid, actorId: ctx.user.id, action: 'members_added', targetType: 'group', targetId: gid, details: { added } });
  return { ok: true, added };
});

route('DELETE', /^\/api\/groups\/(\d+)$/, (ctx) => {
  const gid = Number(ctx.match[1]);
  const group = getGroup(gid);
  const me = requireMember(gid, ctx.user.id);
  if (me.role !== 'owner') throw forbidden('مالك المجموعة فقط يحذفها');
  const memberIds = groupMembers(gid).map((m) => m.id);
  db.prepare('DELETE FROM groups WHERE id = ?').run(gid);
  notify(memberIds.filter((id) => id !== ctx.user.id), 'group_deleted', 'حُذفت مجموعة', `${ctx.user.name} حذف مجموعة «${group.name}»`, '');
  logHistory({ actorId: ctx.user.id, action: 'group_deleted', targetType: 'group', targetId: gid, details: { name: group.name } });
  return { ok: true };
});

route('DELETE', /^\/api\/groups\/(\d+)\/members\/(\d+)$/, (ctx) => {
  const gid = Number(ctx.match[1]);
  const targetId = Number(ctx.match[2]);
  getGroup(gid);
  const me = requireMember(gid, ctx.user.id);
  if (me.role !== 'owner' && targetId !== ctx.user.id) throw forbidden();
  db.prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?').run(gid, targetId);
  logHistory({ groupId: gid, actorId: ctx.user.id, action: 'member_removed', targetType: 'user', targetId, details: { user: userById(targetId)?.username } });
  return { ok: true };
});

// ---------- expenses ----------

route('POST', /^\/api\/groups\/(\d+)\/expenses$/, (ctx) => {
  const gid = Number(ctx.match[1]);
  const group = getGroup(gid);
  requireMember(gid, ctx.user.id);
  const members = groupMembers(gid);
  const memberIds = new Set(members.map((m) => m.id));
  const amount = toCents(ctx.body.amount);
  const payerId = Number(ctx.body.payerId) || ctx.user.id;
  if (!memberIds.has(payerId)) throw bad('الدافع يجب أن يكون عضواً في المجموعة');
  let splits = (ctx.body.splits || []).map((s) => ({ user_id: Number(s.userId ?? s.user_id), amount: Math.round(Number(s.amount) * 100) }));
  if (!splits.length) {
    const targets = (ctx.body.participantIds || []).map(Number).filter((id) => memberIds.has(id));
    const useIds = targets.length ? [...new Set(targets)] : [...memberIds];
    const share = Math.floor(amount / useIds.length);
    const remainder = amount - share * useIds.length;
    splits = useIds.map((id, idx) => ({ user_id: id, amount: share + (idx === 0 ? remainder : 0) }));
  }
  const total = splits.reduce((a, s) => a + s.amount, 0);
  if (total !== amount) throw bad('مجموع الحصص لا يساوي المبلغ الإجمالي');
  for (const s of splits) if (!memberIds.has(s.user_id)) throw bad('جميع المشاركين يجب أن يكونوا أعضاء في المجموعة');
  const info = db.prepare(`INSERT INTO transactions (group_id, kind, created_by, payer_id, title, note, amount, participants, status, currency, created_at, decided_at)
    VALUES (?, 'expense', ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?)`)
    .run(gid, ctx.user.id, payerId, String(ctx.body.title || 'مشتريات').trim(), String(ctx.body.note || ''), amount, JSON.stringify(splits), group.currency, now(), now());
  const others = members.map((m) => m.id).filter((id) => id !== ctx.user.id);
  notify(others, 'expense_added', 'مشتريات مشتركة جديدة', `${ctx.user.name} سجل «${String(ctx.body.title || 'مشتريات')}» بمبلغ ${amount / 100} ${group.currency}`, `#/group/${gid}`);
  logHistory({
    groupId: gid, actorId: ctx.user.id, action: 'expense_created', targetType: 'expense', targetId: Number(info.lastInsertRowid),
    details: { title: ctx.body.title, amount: amount / 100, payer: userById(payerId)?.username, splits: splits.map((s) => ({ user: userById(s.user_id)?.username, amount: s.amount / 100 })) },
  });
  return { id: Number(info.lastInsertRowid) };
});

route('DELETE', /^\/api\/expenses\/(\d+)$/, (ctx) => {
  const t = getTx(Number(ctx.match[1]));
  if (t.kind !== 'expense') throw bad('ليست مصروفاً');
  const me = requireMember(t.group_id, ctx.user.id);
  if (t.created_by !== ctx.user.id && me.role !== 'owner') throw forbidden('منشئ المصروف أو مالك المجموعة فقط');
  db.prepare(`UPDATE transactions SET status='cancelled', decided_at=? WHERE id=?`).run(now(), t.id);
  const members = groupMembers(t.group_id).map((m) => m.id).filter((id) => id !== ctx.user.id);
  notify(members, 'expense_deleted', 'حُذف مصروف', `${ctx.user.name} حذف «${t.title}»`, `#/group/${t.group_id}`);
  logHistory({ groupId: t.group_id, actorId: ctx.user.id, action: 'expense_deleted', targetType: 'expense', targetId: t.id, details: { title: t.title, amount: t.amount / 100 } });
  return { ok: true };
});

// ---------- debts & settlements ----------

route('POST', /^\/api\/debts$/, (ctx) => {
  const { counterpartyId, direction, groupId, note } = ctx.body;
  const counterparty = userById(Number(counterpartyId));
  if (!counterparty) throw notFound('الطرف الآخر غير موجود');
  if (counterparty.id === ctx.user.id) throw bad('لا يمكن أن تكون الطرفين');
  if (!areLinked(ctx.user.id, counterparty.id)) throw bad('يجب أن تكونا صديقين أو في مجموعة مشتركة');
  let gid = null;
  if (groupId) { getGroup(Number(groupId)); requireMember(Number(groupId), ctx.user.id); requireMember(Number(groupId), counterparty.id); gid = Number(groupId); }
  const amount = toCents(ctx.body.amount);
  const isLent = direction === 'lent';
  const lenderId = isLent ? ctx.user.id : counterparty.id;
  const borrowerId = isLent ? counterparty.id : ctx.user.id;
  const currency = gid ? getGroup(gid).currency : 'د.م.';
  const info = db.prepare(`INSERT INTO transactions (group_id, kind, created_by, lender_id, borrower_id, counterparty_id, title, note, amount, status, currency, created_at)
    VALUES (?, 'debt', ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`)
    .run(gid, ctx.user.id, lenderId, borrowerId, counterparty.id, isLent ? 'سلفة ممنوحة' : 'دين مستلَف', String(note || ''), amount, currency, now());
  notify([counterparty.id], 'debt_pending', 'طلب تأكيد سلفة/دين',
    `${ctx.user.name} سجل: ${isLent ? `أقرضك` : `استلف منك`} ${amount / 100} ${currency} — بانتظار موافقتك`, gid ? `#/group/${gid}` : '#/debts');
  logHistory({
    groupId: gid, actorId: ctx.user.id, action: 'debt_created', targetType: 'debt', targetId: Number(info.lastInsertRowid),
    details: { lender: userById(lenderId)?.username, borrower: userById(borrowerId)?.username, amount: amount / 100, note },
  });
  return { id: Number(info.lastInsertRowid) };
});

route('POST', /^\/api\/debts\/(\d+)\/confirm$/, (ctx) => {
  const t = getTx(Number(ctx.match[1]));
  if (t.kind !== 'debt' || t.status !== 'pending') throw bad('غير قابلة للتأكيد');
  if (ctx.user.id !== t.counterparty_id) throw forbidden('الطرف الآخر فقط يؤكد');
  db.prepare(`UPDATE transactions SET status='active', decided_at=? WHERE id=?`).run(now(), t.id);
  notify([t.created_by], 'debt_confirmed', 'تم تأكيد السلفة', `${ctx.user.name} أكّد السلفة بمبلغ ${t.amount / 100} ${t.currency}`, t.group_id ? `#/group/${t.group_id}` : '#/debts');
  logHistory({ groupId: t.group_id, actorId: ctx.user.id, action: 'debt_confirmed', targetType: 'debt', targetId: t.id, details: { amount: t.amount / 100 } });
  return { ok: true };
});

route('POST', /^\/api\/debts\/(\d+)\/reject$/, (ctx) => {
  const t = getTx(Number(ctx.match[1]));
  if (t.kind !== 'debt' || t.status !== 'pending') throw bad('غير قابلة للرفض');
  if (ctx.user.id !== t.counterparty_id) throw forbidden('الطرف الآخر فقط يرفض');
  db.prepare(`UPDATE transactions SET status='rejected', decided_at=? WHERE id=?`).run(now(), t.id);
  notify([t.created_by], 'debt_rejected', 'رُفضت سلفة', `${ctx.user.name} رفض تسجيل السلفة بمبلغ ${t.amount / 100} ${t.currency}`, t.group_id ? `#/group/${t.group_id}` : '#/debts');
  logHistory({ groupId: t.group_id, actorId: ctx.user.id, action: 'debt_rejected', targetType: 'debt', targetId: t.id, details: { amount: t.amount / 100 } });
  return { ok: true };
});

route('POST', /^\/api\/debts\/(\d+)\/cancel$/, (ctx) => {
  const t = getTx(Number(ctx.match[1]));
  if (t.kind !== 'debt' || t.status !== 'pending') throw bad('غير قابلة للإلغاء');
  if (ctx.user.id !== t.created_by) throw forbidden('منشئ السلفة فقط يلغي');
  db.prepare(`UPDATE transactions SET status='cancelled', decided_at=? WHERE id=?`).run(now(), t.id);
  logHistory({ groupId: t.group_id, actorId: ctx.user.id, action: 'debt_cancelled', targetType: 'debt', targetId: t.id, details: { amount: t.amount / 100 } });
  return { ok: true };
});

route('POST', /^\/api\/debts\/(\d+)\/settle$/, (ctx) => {
  const debt = getTx(Number(ctx.match[1]));
  if (debt.kind !== 'debt' || debt.status !== 'active') throw bad('السلفة غير نشطة');
  if (ctx.user.id !== debt.lender_id && ctx.user.id !== debt.borrower_id) throw forbidden();
  const remaining = debt.amount - debt.paid_amount;
  const amount = toCents(ctx.body.amount);
  if (amount > remaining) throw bad(`المبلغ يتجاوز المتبقي (${remaining / 100})`);
  const info = db.prepare(`INSERT INTO transactions (group_id, kind, created_by, lender_id, borrower_id, counterparty_id, related_id, title, note, amount, status, currency, created_at)
    VALUES (?, 'settlement', ?, ?, ?, ?, ?, 'تسديد دين', ?, ?, 'pending', ?, ?)`)
    .run(debt.group_id, ctx.user.id, debt.lender_id, debt.borrower_id, ctx.user.id === debt.lender_id ? debt.borrower_id : debt.lender_id,
      debt.id, String(ctx.body.note || ''), amount, debt.currency, now());
  const otherId = ctx.user.id === debt.lender_id ? debt.borrower_id : debt.lender_id;
  notify([otherId], 'settle_pending', 'طلب تأكيد تسديد', `${ctx.user.name} سجل تسديداً بمبلغ ${amount / 100} ${debt.currency} — بانتظار موافقتك`, debt.group_id ? `#/group/${debt.group_id}` : '#/debts');
  logHistory({
    groupId: debt.group_id, actorId: ctx.user.id, action: 'settlement_created', targetType: 'settlement', targetId: Number(info.lastInsertRowid),
    details: { debtId: debt.id, amount: amount / 100, remainingBefore: remaining / 100 },
  });
  return { id: Number(info.lastInsertRowid) };
});

route('POST', /^\/api\/settlements\/(\d+)\/confirm$/, (ctx) => {
  const s = getTx(Number(ctx.match[1]));
  if (s.kind !== 'settlement' || s.status !== 'pending') throw bad('غير قابل للتأكيد');
  if (ctx.user.id !== s.counterparty_id) throw forbidden('الطرف الآخر فقط يؤكد');
  const debt = getTx(s.related_id);
  const newPaid = debt.paid_amount + s.amount;
  const newStatus = newPaid >= debt.amount ? 'settled' : 'active';
  db.prepare(`UPDATE transactions SET status='confirmed', decided_at=? WHERE id=?`).run(now(), s.id);
  db.prepare(`UPDATE transactions SET paid_amount=?, status=?, decided_at=? WHERE id=?`).run(newPaid, newStatus, now(), debt.id);
  notify([s.created_by], 'settle_confirmed', 'تم تأكيد التسديد', `${ctx.user.name} أكّد تسديداً بمبلغ ${s.amount / 100} ${s.currency}`, s.group_id ? `#/group/${s.group_id}` : '#/debts');
  logHistory({
    groupId: s.group_id, actorId: ctx.user.id, action: 'settlement_confirmed', targetType: 'settlement', targetId: s.id,
    details: { debtId: debt.id, amount: s.amount / 100, paidTotal: newPaid / 100, debtStatus: newStatus },
  });
  return { ok: true };
});

route('POST', /^\/api\/settlements\/(\d+)\/reject$/, (ctx) => {
  const s = getTx(Number(ctx.match[1]));
  if (s.kind !== 'settlement' || s.status !== 'pending') throw bad('غير قابل للرفض');
  if (ctx.user.id !== s.counterparty_id) throw forbidden('الطرف الآخر فقط يرفض');
  db.prepare(`UPDATE transactions SET status='rejected', decided_at=? WHERE id=?`).run(now(), s.id);
  notify([s.created_by], 'settle_rejected', 'رُفض تسديد', `${ctx.user.name} رفض تسجيل التسديد بمبلغ ${s.amount / 100} ${s.currency}`, s.group_id ? `#/group/${s.group_id}` : '#/debts');
  logHistory({ groupId: s.group_id, actorId: ctx.user.id, action: 'settlement_rejected', targetType: 'settlement', targetId: s.id, details: { amount: s.amount / 100 } });
  return { ok: true };
});

route('GET', /^\/api\/debts$/, (ctx) => {
  const rows = db.prepare(`SELECT * FROM transactions WHERE kind='debt' AND (lender_id=? OR borrower_id=?) AND status != 'cancelled' ORDER BY created_at DESC`).all(ctx.user.id, ctx.user.id);
  const settlements = db.prepare(`SELECT * FROM transactions WHERE kind='settlement' AND (lender_id=? OR borrower_id=?) ORDER BY created_at DESC`).all(ctx.user.id, ctx.user.id);
  return { debts: rows.map(hydrateTx), settlements: settlements.map(hydrateTx) };
});

// ---------- history / notifications / notes ----------

route('GET', /^\/api\/groups\/(\d+)\/history$/, (ctx) => {
  const gid = Number(ctx.match[1]);
  getGroup(gid);
  requireMember(gid, ctx.user.id);
  const rows = db.prepare('SELECT * FROM history WHERE group_id = ? ORDER BY id DESC LIMIT 200').all(gid);
  return { history: rows.map((h) => ({ ...h, details: JSON.parse(h.details || '{}'), actor: publicUser(userById(h.actor_id)) })) };
});

route('GET', /^\/api\/history$/, (ctx) => {
  const rows = db.prepare(`SELECT h.* FROM history h WHERE h.actor_id = ? OR h.target_id = ? ORDER BY h.id DESC LIMIT 200`).all(ctx.user.id, ctx.user.id);
  return { history: rows.map((h) => ({ ...h, details: JSON.parse(h.details || '{}'), actor: publicUser(userById(h.actor_id)) })) };
});

route('GET', /^\/api\/notifications$/, (ctx) => {
  const rows = db.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 100').all(ctx.user.id);
  return { notifications: rows, unread: rows.filter((n) => !n.read).length };
});

route('POST', /^\/api\/notifications\/read$/, (ctx) => {
  db.prepare('UPDATE notifications SET read = 1 WHERE user_id = ?').run(ctx.user.id);
  return { ok: true };
});

route('GET', /^\/api\/notes$/, (ctx) => {
  const rows = db.prepare('SELECT * FROM notes WHERE user_id = ? ORDER BY id DESC').all(ctx.user.id);
  return { notes: rows };
});

route('POST', /^\/api\/notes$/, (ctx) => {
  const { kind, title, person, amount, note } = ctx.body;
  if (!title || String(title).trim().length < 1) throw bad('العنوان مطلوب');
  const info = db.prepare('INSERT INTO notes (user_id, kind, title, person, amount, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(ctx.user.id, ['debt_out', 'debt_in', 'note'].includes(kind) ? kind : 'note', String(title).trim(), String(person || ''), amount != null && amount !== '' ? toCents(amount) : null, String(note || ''), now());
  return { id: Number(info.lastInsertRowid) };
});

route('DELETE', /^\/api\/notes\/(\d+)$/, (ctx) => {
  const n = db.prepare('SELECT * FROM notes WHERE id = ?').get(Number(ctx.match[1]));
  if (!n || n.user_id !== ctx.user.id) throw notFound('الملاحظة غير موجودة');
  db.prepare('DELETE FROM notes WHERE id = ?').run(n.id);
  return { ok: true };
});

// ---------- dispatch ----------

async function handleApi(req, res, url, body) {
  for (const r of routes) {
    if (r.method !== req.method) continue;
    const m = url.pathname.match(r.pattern);
    if (!m) continue;
    let user = null;
    if (r.auth) {
      const header = req.headers['authorization'] || '';
      const token = header.startsWith('Bearer ') ? header.slice(7) : (body && body.token) || url.searchParams.get('token');
      user = verifyToken(token);
      if (!user) throw new ApiError(401, 'يجب تسجيل الدخول');
    }
    const ctx = { req, res, url, body: body || {}, match: m, user };
    return r.handler(ctx);
  }
  throw notFound('المسار غير موجود');
}

module.exports = { handleApi, ApiError };
