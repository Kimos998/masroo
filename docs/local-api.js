'use strict';

// طبقة API محلية تعمل بالكامل في المتصفح — نفس منطق الخادم (api.js) مع تخزين دائم في localStorage.
// تناسب المعاينة وتجربة إنشاء حسابات متعددة وتجربة كل التدفقات على نفس الجهاز/المتصفح.
// المزامنة بين أجهزة مختلفة تتطلب تشغيل الخادم الحقيقي: cd hisabna && npm start

(async () => {
  const KEY = 'hisabna_local_db_v1';
  const enc = new TextEncoder();

  async function hashPass(password, salt) {
    const buf = await crypto.subtle.digest('SHA-256', enc.encode(salt + ':' + password));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  function load() {
    try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; }
  }
  function blank() {
    return { seq: { user: 0, fr: 0, group: 0, tx: 0, hist: 0, notif: 0, note: 0 }, users: [], friendships: [], groups: [], members: {}, transactions: [], history: [], notifications: [], notes: [] };
  }
  let db = load() || blank();

  const save = () => localStorage.setItem(KEY, JSON.stringify(db));
  save();

  const now = () => new Date().toISOString();
  const toCents = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) throw new Error('المبلغ غير صالح');
    return Math.round(n * 100);
  };
  const pub = (u) => (u ? { id: u.id, name: u.name, username: u.username } : null);
  const userById = (id) => db.users.find((u) => u.id === id) || null;
  const membersOf = (gid) => (db.members[gid] || []).map((m) => ({ ...m, user: pub(userById(m.user_id)) }));

  function notify(userIds, type, title, body, link = '') {
    const t = now();
    for (const uid of new Set(userIds)) {
      if (uid) db.notifications.push({ id: ++db.seq.notif, user_id: uid, type, title, body, link, read: 0, created_at: t });
    }
  }
  function logHist({ group_id = null, actor_id, action, target_type = '', target_id = null, details = {} }) {
    db.history.push({ id: ++db.seq.hist, group_id, actor_id, action, target_type, target_id, details, created_at: now() });
  }
  function areLinked(a, b) {
    if (a === b) return true;
    if (db.friendships.some((f) => f.status === 'accepted' && ((f.a_id === a && f.b_id === b) || (f.a_id === b && f.b_id === a)))) return true;
    const ga = new Set(Object.entries(db.members).filter(([, ms]) => ms.some((m) => m.user_id === a)).map(([g]) => +g));
    return Object.entries(db.members).some(([g, ms]) => ga.has(+g) && ms.some((m) => m.user_id === b));
  }
  function requireMember(gid, uid) {
    const m = (db.members[gid] || []).find((m) => m.user_id === uid);
    if (!m) throw new Error('لست عضواً في هذه المجموعة');
    return m;
  }
  const getGroup = (gid) => db.groups.find((g) => g.id === gid) || (() => { throw new Error('المجموعة غير موجودة'); })();
  const getTx = (id) => db.transactions.find((t) => t.id === id) || (() => { throw new Error('المعاملة غير موجودة'); })();

  function hydrateTx(t) {
    const d = { ...t, participants: JSON.parse(t.participants || '[]') };
    d.created_by_user = pub(userById(t.created_by));
    d.payer = pub(userById(t.payer_id));
    d.lender = pub(userById(t.lender_id));
    d.borrower = pub(userById(t.borrower_id));
    d.counterparty = pub(userById(t.counterparty_id));
    return d;
  }

  function groupBalances(g) {
    const ms = membersOf(g.id);
    const net = Object.fromEntries(ms.map((m) => [m.user_id, 0]));
    for (const e of db.transactions.filter((t) => t.group_id === g.id && t.kind === 'expense' && t.status === 'confirmed')) {
      for (const p of JSON.parse(e.participants || '[]')) net[p.user_id] -= p.amount;
      if (net[e.payer_id] !== undefined) net[e.payer_id] += e.amount;
    }
    for (const d of db.transactions.filter((t) => t.group_id === g.id && t.kind === 'debt' && (t.status === 'active' || t.status === 'settled'))) {
      const r = d.amount - d.paid_amount;
      if (r > 0) { net[d.lender_id] += r; net[d.borrower_id] -= r; }
    }
    const suggestions = [];
    const neg = Object.entries(net).filter(([, v]) => v < 0).map(([i, v]) => ({ i: +i, v: -v }));
    const pos = Object.entries(net).filter(([, v]) => v > 0).map(([i, v]) => ({ i: +i, v }));
    let a = 0, b = 0;
    while (a < neg.length && b < pos.length) {
      const p = Math.min(neg[a].v, pos[b].v);
      suggestions.push({ from: pub(userById(neg[a].i)), to: pub(userById(pos[b].i)), amount: p });
      neg[a].v -= p; pos[b].v -= p;
      if (!neg[a].v) a++; if (!pos[b].v) b++;
    }
    return { net, suggestions };
  }

  function personalSummary(uid) {
    let expenseNet = 0;
    for (const e of db.transactions.filter((t) => t.kind === 'expense' && t.status === 'confirmed')) {
      const mine = JSON.parse(e.participants || '[]').find((p) => p.user_id === uid);
      if (mine) expenseNet -= mine.amount;
      if (e.payer_id === uid) expenseNet += e.amount;
    }
    let owedToMe = 0, iOwe = 0;
    for (const d of db.transactions.filter((t) => t.kind === 'debt' && (t.status === 'active' || t.status === 'settled') && (t.lender_id === uid || t.borrower_id === uid))) {
      const r = d.amount - d.paid_amount;
      if (r <= 0) continue;
      if (d.lender_id === uid) owedToMe += r; else iOwe += r;
    }
    const pendingCount = db.transactions.filter((t) => t.status === 'pending' && t.created_by !== uid && [t.counterparty_id, t.lender_id, t.borrower_id].includes(uid)).length;
    const unread = db.notifications.filter((n) => n.user_id === uid && !n.read).length;
    return { expenseNet, debtNet: owedToMe - iOwe, owedToMe, iOwe, pendingCount, unread };
  }

  function histRow(h) {
    return { ...h, details: h.details || {}, actor: pub(userById(h.actor_id)) };
  }

  const routes = [];
  const route = (method, re, fn) => routes.push({ method, re, fn });

  route('POST', /^\/register$/, async (m, body) => {
    if (!body.name || body.name.trim().length < 2) throw new Error('الاسم قصير جداً');
    if (!/^[a-zA-Z0-9_.]{3,20}$/.test(String(body.username || ''))) throw new Error('اسم المستخدم: 3-20 حرفاً إنجليزياً/أرقاماً');
    if (String(body.password || '').length < 6) throw new Error('كلمة المرور: 6 أحرف على الأقل');
    if (db.users.some((u) => u.username.toLowerCase() === String(body.username).toLowerCase())) throw new Error('اسم المستخدم محجوز');
    const salt = Math.random().toString(36).slice(2);
    const u = { id: ++db.seq.user, name: body.name.trim(), username: body.username, salt, pass_hash: await hashPass(body.password, salt), created_at: now() };
    db.users.push(u);
    logHist({ actor_id: u.id, action: 'account_created', target_type: 'user', target_id: u.id, details: { username: u.username } });
    save();
    return { token: 'local.' + u.id, user: pub(u) };
  });

  route('POST', /^\/login$/, async (m, body) => {
    const u = db.users.find((x) => x.username.toLowerCase() === String(body.username || '').toLowerCase());
    if (!u || (await hashPass(body.password || '', u.salt)) !== u.pass_hash) throw new Error('بيانات الدخول غير صحيحة');
    return { token: 'local.' + u.id, user: pub(u) };
  });

  route('GET', /^\/me$/, (m, b, uid) => ({ user: pub(userById(uid)), summary: personalSummary(uid) }));
  route('GET', /^\/dashboard$/, (m, b, uid) => ({ summary: personalSummary(uid) }));

  route('GET', /^\/users\/search$/, (m, b, uid, q) => {
    const s = (q.get('q') || '').trim().toLowerCase();
    return { users: s.length < 2 ? [] : db.users.filter((u) => u.username.toLowerCase().includes(s) && u.id !== uid).slice(0, 10).map(pub) };
  });

  route('GET', /^\/friends$/, (m, b, uid) => {
    const friends = [], incoming = [], outgoing = [];
    for (const f of db.friendships) {
      if (f.status === 'rejected') continue;
      if (f.a_id !== uid && f.b_id !== uid) continue;
      const otherId = f.a_id === uid ? f.b_id : f.a_id;
      const other = { ...pub(userById(otherId)), friendshipId: f.id };
      if (f.status === 'accepted') friends.push(other);
      else if (f.requested_by === uid) outgoing.push(other);
      else incoming.push(other);
    }
    return { friends, incoming, outgoing };
  });

  route('POST', /^\/friends\/request$/, (m, body, uid) => {
    const t = db.users.find((u) => u.username.toLowerCase() === String(body.username || '').toLowerCase());
    if (!t) throw new Error('لا يوجد مستخدم بهذا الاسم');
    if (t.id === uid) throw new Error('لا يمكنك إضافة نفسك');
    if (db.friendships.some((f) => (f.status === 'pending' || f.status === 'accepted') && ((f.a_id === uid && f.b_id === t.id) || (f.a_id === t.id && f.b_id === uid)))) throw new Error('الطلب موجود مسبقاً أو أنكما صديقان');
    db.friendships.push({ id: ++db.seq.fr, a_id: uid, b_id: t.id, status: 'pending', requested_by: uid, created_at: now(), updated_at: now() });
    notify([t.id], 'friend_request', 'طلب صداقة جديد', `${userById(uid).name} (@${userById(uid).username}) أرسل لك طلب صداقة`, '#/friends');
    logHist({ actor_id: uid, action: 'friend_request', target_type: 'user', target_id: t.id, details: { to: t.username } });
    save();
    return { ok: true };
  });

  route('POST', /^\/friends\/respond$/, (m, body, uid) => {
    const f = db.friendships.find((x) => x.id === Number(body.id) && x.status === 'pending');
    if (!f) throw new Error('الطلب غير موجود');
    if (f.requested_by === uid) throw new Error('لا يمكنك الرد على طلبك الخاص');
    if (body.action === 'accept') {
      f.status = 'accepted'; f.updated_at = now();
      notify([f.requested_by], 'friend_accepted', 'تم قبول طلب الصداقة', `${userById(uid).name} أصبح صديقك الآن`, '#/friends');
      logHist({ actor_id: uid, action: 'friend_accepted', target_type: 'friendship', target_id: f.id, details: { with: userById(f.requested_by).username } });
    } else { f.status = 'rejected'; f.updated_at = now(); }
    save();
    return { ok: true };
  });

  route('DELETE', /^\/friends\/(\d+)$/, (m, b, uid) => {
    const f = db.friendships.find((x) => x.status === 'accepted' && ((x.a_id === uid && x.b_id === +m[1]) || (x.a_id === +m[1] && x.b_id === uid)));
    if (!f) throw new Error('الصداقة غير موجودة');
    f.status = 'rejected'; f.updated_at = now();
    save();
    return { ok: true };
  });

  route('GET', /^\/groups$/, (m, b, uid) => ({
    groups: db.groups.filter((g) => (db.members[g.id] || []).some((x) => x.user_id === uid)).map((g) => ({ ...g, members: membersOf(g.id) })),
  }));

  route('POST', /^\/groups$/, (m, body, uid) => {
    if (!body.name || body.name.trim().length < 2) throw new Error('اسم المجموعة قصير جداً');
    const ids = [...new Set((body.memberIds || []).map(Number).filter(Boolean))].filter((id) => id !== uid);
    for (const id of ids) {
      if (!userById(id)) throw new Error('أحد الأعضاء غير موجود');
      if (!areLinked(uid, id)) throw new Error(`يجب أن تكون صديقاً مع @${userById(id).username} قبل إضافته`);
    }
    const g = { id: ++db.seq.group, name: body.name.trim(), type: String(body.type || 'أصدقاء').trim(), currency: String(body.currency || 'د.م.').trim(), created_by: uid, created_at: now() };
    db.groups.push(g);
    db.members[g.id] = [{ group_id: g.id, user_id: uid, role: 'owner', joined_at: now() }, ...ids.map((id) => ({ group_id: g.id, user_id: id, role: 'member', joined_at: now() }))];
    notify(ids, 'group_added', 'أُضفت إلى مجموعة', `${userById(uid).name} أضافك إلى مجموعة «${g.name}»`, `#/group/${g.id}`);
    logHist({ group_id: g.id, actor_id: uid, action: 'group_created', target_type: 'group', target_id: g.id, details: { name: g.name, members: [uid, ...ids] } });
    save();
    return { id: g.id };
  });

  route('GET', /^\/groups\/(\d+)$/, (m, b, uid) => {
    const g = getGroup(+m[1]);
    requireMember(g.id, uid);
    const { net, suggestions } = groupBalances(g);
    return {
      group: g,
      members: membersOf(g.id),
      expenses: db.transactions.filter((t) => t.group_id === g.id && t.kind === 'expense' && t.status !== 'cancelled').map(hydrateTx),
      debts: db.transactions.filter((t) => t.group_id === g.id && t.kind === 'debt' && t.status !== 'cancelled').map(hydrateTx),
      settlements: db.transactions.filter((t) => t.group_id === g.id && t.kind === 'settlement').map(hydrateTx),
      balances: net,
      suggestions,
    };
  });

  route('POST', /^\/groups\/(\d+)\/members$/, (m, body, uid) => {
    const g = getGroup(+m[1]);
    const me = requireMember(g.id, uid);
    if (me.role !== 'owner') throw new Error('مالك المجموعة فقط يضيف أعضاء');
    const added = [];
    for (const id of [...new Set((body.memberIds || []).map(Number).filter(Boolean))]) {
      if (!userById(id)) throw new Error('عضو غير موجود');
      if (!areLinked(uid, id)) throw new Error(`يجب أن تكون صديقاً مع @${userById(id).username}`);
      if ((db.members[g.id] || []).some((x) => x.user_id === id)) continue;
      db.members[g.id].push({ group_id: g.id, user_id: id, role: 'member', joined_at: now() });
      added.push(id);
    }
    notify(added, 'group_added', 'أُضفت إلى مجموعة', `${userById(uid).name} أضافك إلى «${g.name}»`, `#/group/${g.id}`);
    logHist({ group_id: g.id, actor_id: uid, action: 'members_added', target_type: 'group', target_id: g.id, details: { added } });
    save();
    return { ok: true, added };
  });

  route('DELETE', /^\/groups\/(\d+)$/, (m, b, uid) => {
    const g = getGroup(+m[1]);
    const me = requireMember(g.id, uid);
    if (me.role !== 'owner') throw new Error('مالك المجموعة فقط يحذفها');
    const memberIds = membersOf(g.id).map((x) => x.user_id);
    db.groups = db.groups.filter((x) => x.id !== g.id);
    delete db.members[g.id];
    notify(memberIds.filter((id) => id !== uid), 'group_deleted', 'حُذفت مجموعة', `${userById(uid).name} حذف مجموعة «${g.name}»`, '');
    logHist({ actor_id: uid, action: 'group_deleted', target_type: 'group', target_id: g.id, details: { name: g.name } });
    save();
    return { ok: true };
  });

  route('DELETE', /^\/groups\/(\d+)\/members\/(\d+)$/, (m, b, uid) => {
    const g = getGroup(+m[1]);
    const me = requireMember(g.id, uid);
    if (me.role !== 'owner' && +m[2] !== uid) throw new Error('غير مسموح');
    db.members[g.id] = (db.members[g.id] || []).filter((x) => x.user_id !== +m[2]);
    logHist({ group_id: g.id, actor_id: uid, action: 'member_removed', target_type: 'user', target_id: +m[2], details: { user: userById(+m[2])?.username } });
    save();
    return { ok: true };
  });

  route('POST', /^\/groups\/(\d+)\/expenses$/, (m, body, uid) => {
    const g = getGroup(+m[1]);
    requireMember(g.id, uid);
    const ms = membersOf(g.id);
    const memberIds = new Set(ms.map((x) => x.user_id));
    const amount = toCents(body.amount);
    const payerId = Number(body.payerId) || uid;
    if (!memberIds.has(payerId)) throw new Error('الدافع يجب أن يكون عضواً في المجموعة');
    let splits = (body.splits || []).map((s) => ({ user_id: Number(s.userId ?? s.user_id), amount: Math.round(Number(s.amount) * 100) }));
    if (!splits.length) {
      const targets = (body.participantIds || []).map(Number).filter((id) => memberIds.has(id));
      const useIds = targets.length ? [...new Set(targets)] : [...memberIds];
      const share = Math.floor(amount / useIds.length);
      splits = useIds.map((id, idx) => ({ user_id: id, amount: share + (idx === 0 ? amount - share * useIds.length : 0) }));
    }
    if (splits.reduce((a, s) => a + s.amount, 0) !== amount) throw new Error('مجموع الحصص لا يساوي المبلغ الإجمالي');
    for (const s of splits) if (!memberIds.has(s.user_id)) throw new Error('جميع المشاركين يجب أن يكونوا أعضاء في المجموعة');
    const t = { id: ++db.seq.tx, group_id: g.id, kind: 'expense', created_by: uid, payer_id: payerId, title: String(body.title || 'مشتريات').trim(), note: String(body.note || ''), amount, paid_amount: 0, participants: JSON.stringify(splits), status: 'confirmed', currency: g.currency, created_at: now(), decided_at: now() };
    db.transactions.push(t);
    notify(ms.map((x) => x.user_id).filter((id) => id !== uid), 'expense_added', 'مشتريات مشتركة جديدة', `${userById(uid).name} سجل «${t.title}» بمبلغ ${amount / 100} ${g.currency}`, `#/group/${g.id}`);
    logHist({ group_id: g.id, actor_id: uid, action: 'expense_created', target_type: 'expense', target_id: t.id, details: { title: t.title, amount: amount / 100, payer: userById(payerId).username } });
    save();
    return { id: t.id };
  });

  route('DELETE', /^\/expenses\/(\d+)$/, (m, b, uid) => {
    const t = getTx(+m[1]);
    if (t.kind !== 'expense') throw new Error('ليست مصروفاً');
    const me = requireMember(t.group_id, uid);
    if (t.created_by !== uid && me.role !== 'owner') throw new Error('منشئ المصروف أو مالك المجموعة فقط');
    t.status = 'cancelled'; t.decided_at = now();
    notify(membersOf(t.group_id).map((x) => x.user_id).filter((id) => id !== uid), 'expense_deleted', 'حُذف مصروف', `${userById(uid).name} حذف «${t.title}»`, `#/group/${t.group_id}`);
    logHist({ group_id: t.group_id, actor_id: uid, action: 'expense_deleted', target_type: 'expense', target_id: t.id, details: { title: t.title, amount: t.amount / 100 } });
    save();
    return { ok: true };
  });

  route('POST', /^\/debts$/, (m, body, uid) => {
    const cp = userById(Number(body.counterpartyId));
    if (!cp) throw new Error('الطرف الآخر غير موجود');
    if (cp.id === uid) throw new Error('لا يمكن أن تكون الطرفين');
    if (!areLinked(uid, cp.id)) throw new Error('يجب أن تكونا صديقين أو في مجموعة مشتركة');
    let gid = null;
    if (body.groupId) { const g = getGroup(Number(body.groupId)); requireMember(g.id, uid); requireMember(g.id, cp.id); gid = g.id; }
    const amount = toCents(body.amount);
    const isLent = body.direction === 'lent';
    const t = {
      id: ++db.seq.tx, group_id: gid, kind: 'debt', created_by: uid,
      lender_id: isLent ? uid : cp.id, borrower_id: isLent ? cp.id : uid, counterparty_id: cp.id,
      title: isLent ? 'سلفة ممنوحة' : 'دين مستلَف', note: String(body.note || ''), amount, paid_amount: 0,
      participants: '[]', status: 'pending', currency: gid ? getGroup(gid).currency : 'د.م.', created_at: now(), decided_at: null,
    };
    db.transactions.push(t);
    notify([cp.id], 'debt_pending', 'طلب تأكيد سلفة/دين', `${userById(uid).name} سجل: ${isLent ? 'أقرضك' : 'استلف منك'} ${amount / 100} ${t.currency} — بانتظار موافقتك`, gid ? `#/group/${gid}` : '#/debts');
    logHist({ group_id: gid, actor_id: uid, action: 'debt_created', target_type: 'debt', target_id: t.id, details: { lender: userById(t.lender_id).username, borrower: userById(t.borrower_id).username, amount: amount / 100, note: t.note } });
    save();
    return { id: t.id };
  });

  route('POST', /^\/debts\/(\d+)\/confirm$/, (m, b, uid) => {
    const t = getTx(+m[1]);
    if (t.kind !== 'debt' || t.status !== 'pending') throw new Error('غير قابلة للتأكيد');
    if (uid !== t.counterparty_id) throw new Error('الطرف الآخر فقط يؤكد');
    t.status = 'active'; t.decided_at = now();
    notify([t.created_by], 'debt_confirmed', 'تم تأكيد السلفة', `${userById(uid).name} أكّد السلفة بمبلغ ${t.amount / 100} ${t.currency}`, t.group_id ? `#/group/${t.group_id}` : '#/debts');
    logHist({ group_id: t.group_id, actor_id: uid, action: 'debt_confirmed', target_type: 'debt', target_id: t.id, details: { amount: t.amount / 100 } });
    save();
    return { ok: true };
  });

  route('POST', /^\/debts\/(\d+)\/reject$/, (m, b, uid) => {
    const t = getTx(+m[1]);
    if (t.kind !== 'debt' || t.status !== 'pending') throw new Error('غير قابلة للرفض');
    if (uid !== t.counterparty_id) throw new Error('الطرف الآخر فقط يرفض');
    t.status = 'rejected'; t.decided_at = now();
    notify([t.created_by], 'debt_rejected', 'رُفضت سلفة', `${userById(uid).name} رفض تسجيل السلفة بمبلغ ${t.amount / 100} ${t.currency}`, t.group_id ? `#/group/${t.group_id}` : '#/debts');
    logHist({ group_id: t.group_id, actor_id: uid, action: 'debt_rejected', target_type: 'debt', target_id: t.id, details: { amount: t.amount / 100 } });
    save();
    return { ok: true };
  });

  route('POST', /^\/debts\/(\d+)\/cancel$/, (m, b, uid) => {
    const t = getTx(+m[1]);
    if (t.kind !== 'debt' || t.status !== 'pending') throw new Error('غير قابلة للإلغاء');
    if (uid !== t.created_by) throw new Error('منشئ السلفة فقط يلغي');
    t.status = 'cancelled'; t.decided_at = now();
    logHist({ group_id: t.group_id, actor_id: uid, action: 'debt_cancelled', target_type: 'debt', target_id: t.id, details: { amount: t.amount / 100 } });
    save();
    return { ok: true };
  });

  route('POST', /^\/debts\/(\d+)\/settle$/, (m, body, uid) => {
    const debt = getTx(+m[1]);
    if (debt.kind !== 'debt' || debt.status !== 'active') throw new Error('السلفة غير نشطة');
    if (uid !== debt.lender_id && uid !== debt.borrower_id) throw new Error('غير مسموح');
    const remaining = debt.amount - debt.paid_amount;
    const amount = toCents(body.amount);
    if (amount > remaining) throw new Error(`المبلغ يتجاوز المتبقي (${remaining / 100})`);
    const s = {
      id: ++db.seq.tx, group_id: debt.group_id, kind: 'settlement', created_by: uid,
      lender_id: debt.lender_id, borrower_id: debt.borrower_id, counterparty_id: uid === debt.lender_id ? debt.borrower_id : debt.lender_id,
      related_id: debt.id, title: 'تسديد دين', note: String(body.note || ''), amount, paid_amount: 0,
      participants: '[]', status: 'pending', currency: debt.currency, created_at: now(), decided_at: null,
    };
    db.transactions.push(s);
    notify([s.counterparty_id], 'settle_pending', 'طلب تأكيد تسديد', `${userById(uid).name} سجل تسديداً بمبلغ ${amount / 100} ${debt.currency} — بانتظار موافقتك`, debt.group_id ? `#/group/${debt.group_id}` : '#/debts');
    logHist({ group_id: debt.group_id, actor_id: uid, action: 'settlement_created', target_type: 'settlement', target_id: s.id, details: { debtId: debt.id, amount: amount / 100, remainingBefore: remaining / 100 } });
    save();
    return { id: s.id };
  });

  route('POST', /^\/settlements\/(\d+)\/confirm$/, (m, b, uid) => {
    const s = getTx(+m[1]);
    if (s.kind !== 'settlement' || s.status !== 'pending') throw new Error('غير قابل للتأكيد');
    if (uid !== s.counterparty_id) throw new Error('الطرف الآخر فقط يؤكد');
    const debt = getTx(s.related_id);
    debt.paid_amount += s.amount;
    if (debt.paid_amount >= debt.amount) debt.status = 'settled';
    s.status = 'confirmed'; s.decided_at = now();
    notify([s.created_by], 'settle_confirmed', 'تم تأكيد التسديد', `${userById(uid).name} أكّد تسديداً بمبلغ ${s.amount / 100} ${s.currency}`, s.group_id ? `#/group/${s.group_id}` : '#/debts');
    logHist({ group_id: s.group_id, actor_id: uid, action: 'settlement_confirmed', target_type: 'settlement', target_id: s.id, details: { debtId: debt.id, amount: s.amount / 100, paidTotal: debt.paid_amount / 100, debtStatus: debt.status } });
    save();
    return { ok: true };
  });

  route('POST', /^\/settlements\/(\d+)\/reject$/, (m, b, uid) => {
    const s = getTx(+m[1]);
    if (s.kind !== 'settlement' || s.status !== 'pending') throw new Error('غير قابل للرفض');
    if (uid !== s.counterparty_id) throw new Error('الطرف الآخر فقط يرفض');
    s.status = 'rejected'; s.decided_at = now();
    notify([s.created_by], 'settle_rejected', 'رُفض تسديد', `${userById(uid).name} رفض تسجيل التسديد بمبلغ ${s.amount / 100} ${s.currency}`, s.group_id ? `#/group/${s.group_id}` : '#/debts');
    logHist({ group_id: s.group_id, actor_id: uid, action: 'settlement_rejected', target_type: 'settlement', target_id: s.id, details: { amount: s.amount / 100 } });
    save();
    return { ok: true };
  });

  route('GET', /^\/debts$/, (m, b, uid) => ({
    debts: db.transactions.filter((t) => t.kind === 'debt' && (t.lender_id === uid || t.borrower_id === uid) && t.status !== 'cancelled').map(hydrateTx),
    settlements: db.transactions.filter((t) => t.kind === 'settlement' && (t.lender_id === uid || t.borrower_id === uid)).map(hydrateTx),
  }));

  route('GET', /^\/groups\/(\d+)\/history$/, (m, b, uid) => {
    const g = getGroup(+m[1]);
    requireMember(g.id, uid);
    return { history: db.history.filter((h) => h.group_id === g.id).slice(-200).reverse().map(histRow) };
  });

  route('GET', /^\/history$/, (m, b, uid) => ({
    history: db.history.filter((h) => h.actor_id === uid || h.target_id === uid).slice(-200).reverse().map(histRow),
  }));

  route('GET', /^\/notifications$/, (m, b, uid) => {
    const list = db.notifications.filter((n) => n.user_id === uid).slice(-100).reverse();
    return { notifications: list, unread: list.filter((n) => !n.read).length };
  });

  route('POST', /^\/notifications\/read$/, (m, b, uid) => {
    db.notifications.forEach((n) => { if (n.user_id === uid) n.read = 1; });
    save();
    return { ok: true };
  });

  route('GET', /^\/notes$/, (m, b, uid) => ({ notes: db.notes.filter((n) => n.user_id === uid) }));

  route('POST', /^\/notes$/, (m, body, uid) => {
    if (!body.title || String(body.title).trim().length < 1) throw new Error('العنوان مطلوب');
    const n = { id: ++db.seq.note, user_id: uid, kind: ['debt_out', 'debt_in', 'note'].includes(body.kind) ? body.kind : 'note', title: String(body.title).trim(), person: String(body.person || ''), amount: body.amount != null && body.amount !== '' ? toCents(body.amount) : null, note: String(body.note || ''), created_at: now() };
    db.notes.push(n);
    save();
    return { id: n.id };
  });

  route('DELETE', /^\/notes\/(\d+)$/, (m, b, uid) => {
    const n = db.notes.find((x) => x.id === +m[1] && x.user_id === uid);
    if (!n) throw new Error('الملاحظة غير موجودة');
    db.notes = db.notes.filter((x) => x !== n);
    save();
    return { ok: true };
  });

  window.LOCAL_API = async (apiPath, { method = 'GET', body } = {}) => {
    const [path, query] = String(apiPath).split('?');
    const token = (localStorage.getItem('hisabna_token') || '').replace(/^local\./, '');
    for (const r of routes) {
      if (r.method !== method) continue;
      const m = path.match(r.re);
      if (!m) continue;
      if (path !== '/register' && path !== '/login') {
        const uid = Number(token);
        if (!uid || !userById(uid)) throw new Error('يجب تسجيل الدخول');
        const q = new URLSearchParams(query || '');
        return await r.fn(m, body || {}, uid, q);
      }
      return await r.fn(m, body || {}, null, new URLSearchParams());
    }
    throw new Error('المسار غير موجود');
  };
})();
