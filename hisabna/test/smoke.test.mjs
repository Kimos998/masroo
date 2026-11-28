'use strict';
const BASE = 'http://localhost:' + (process.env.PORT || 3000);
let passed = 0, failed = 0;
function check(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  ✔ ${name}`); }
  else { failed++; console.error(`  ✘ ${name} ${extra}`); }
}
async function req(method, path, body, token) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

const run = async () => {
  const suf = Date.now();
  console.log('— التسجيل والدخول');
  const r1 = await req('POST', '/api/register', { name: 'يوسف', username: `youssef${suf}`, password: 'secret1' });
  check('تسجيل مستخدم 1', r1.status === 200 && r1.data.token, JSON.stringify(r1.data));
  const r2 = await req('POST', '/api/register', { name: 'سعاد', username: `souad${suf}`, password: 'secret2' });
  const r3 = await req('POST', '/api/register', { name: 'كريم', username: `karim${suf}`, password: 'secret3' });
  const T1 = r1.data.token, T2 = r2.data.token, T3 = r3.data.token;
  const U1 = r1.data.user.id, U2 = r2.data.user.id, U3 = r3.data.user.id;
  const dup = await req('POST', '/api/register', { name: 'x', username: `youssef${suf}`, password: 'secret1' });
  check('منع تكرار اسم المستخدم', dup.status === 400);
  const badLogin = await req('POST', '/api/login', { username: `youssef${suf}`, password: 'wrong' });
  check('رفع كلمة مرور خاطئة', badLogin.status === 400);
  const noAuth = await req('GET', '/api/me');
  check('رفض بدون توكن', noAuth.status === 401);

  console.log('— الأصدقاء');
  const fr = await req('POST', '/api/friends/request', { username: `souad${suf}` }, T1);
  check('طلب صداقة', fr.status === 200, JSON.stringify(fr.data));
  const fList2 = await req('GET', '/api/friends', null, T2);
  check('الطلب ظهر عند صاحبه', fList2.data.incoming.length === 1);
  const acc = await req('POST', '/api/friends/respond', { id: fList2.data.incoming[0].friendshipId, action: 'accept' }, T2);
  check('قبول الصداقة', acc.status === 200);
  await req('POST', '/api/friends/request', { username: `karim${suf}` }, T1);
  const fList3 = await req('GET', '/api/friends', null, T3);
  await req('POST', '/api/friends/respond', { id: fList3.data.incoming[0].friendshipId, action: 'accept' }, T3);

  console.log('— المجموعات');
  const g = await req('POST', '/api/groups', { name: 'شركاء السكن', type: 'شركاء سكن', currency: 'د.م.', memberIds: [U2, U3] }, T1);
  check('إنشاء مجموعة', g.status === 200 && g.data.id, JSON.stringify(g.data));
  const gid = g.data.id;
  const gdet = await req('GET', `/api/groups/${gid}`, null, T2);
  check('الأعضاء متزامنون (3)', gdet.data.members.length === 3);
  const outsider = await req('GET', `/api/groups/${gid}`, null, T3 ? T3 : T3);
  check('عضو يرى المجموعة', outsider.status === 200);
  const notif2 = await req('GET', '/api/notifications', null, T2);
  check('إشعار إضافة للمجموعة', notif2.data.notifications.some((n) => n.type === 'group_added'));

  console.log('— المصاريف المشتركة');
  const ex = await req('POST', `/api/groups/${gid}/expenses`, { title: 'قفة الأسبوع', amount: 300, payerId: U1 }, T1);
  check('تسجيل مشتريات 300', ex.status === 200, JSON.stringify(ex.data));
  const gdet2 = await req('GET', `/api/groups/${gid}`, null, T1);
  const exp = gdet2.data.expenses[0];
  check('تقسيم تلقائي متساوٍ (100 لكل واحد)', exp.participants.length === 3 && exp.participants.every((p) => p.amount === 10000));
  check('رصيد يوسف +200', gdet2.data.balances[U1] === 20000, JSON.stringify(gdet2.data.balances));
  check('رصيد سعاد -100', gdet2.data.balances[U2] === -10000);
  const badSplit = await req('POST', `/api/groups/${gid}/expenses`, { title: 'x', amount: 100, payerId: U1, splits: [{ userId: U1, amount: 50 }] }, T1);
  check('رفض حصص لا تطابق المبلغ', badSplit.status === 400);

  console.log('— السلف بموافقة الطرفين');
  const d1 = await req('POST', '/api/debts', { groupId: gid, counterpartyId: U2, direction: 'lent', amount: 500, note: 'سلفة ضرورة' }, T1);
  check('تسجيل سلفة (بانتظار الموافقة)', d1.status === 200, JSON.stringify(d1.data));
  const gdet3 = await req('GET', `/api/groups/${gid}`, null, T1);
  check('السلفة غير المحتسبة لا تغير الرصيد', gdet3.data.balances[U2] === -10000);
  const wrongConfirmer = await req('POST', `/api/debts/${d1.data.id}/confirm`, null, T3);
  check('طرف ثالث لا يستطيع التأكيد', wrongConfirmer.status === 403);
  const conf = await req('POST', `/api/debts/${d1.data.id}/confirm`, null, T2);
  check('موافقة المدين', conf.status === 200);
  const gdet4 = await req('GET', `/api/groups/${gid}`, null, T1);
  check('السلفة المؤكدة تغير الرصيد (-600 لسعاد)', gdet4.data.balances[U2] === -60000, JSON.stringify(gdet4.data.balances));

  console.log('— التسديد بموافقة');
  const st = await req('POST', `/api/debts/${d1.data.id}/settle`, { amount: 200, note: 'نقداً' }, T2);
  check('تسجيل تسديد جزئي 200', st.status === 200, JSON.stringify(st.data));
  const early = await req('GET', `/api/groups/${gid}`, null, T1);
  check('التسديد غير المؤكد لا يخصم', early.data.debts[0].paid_amount === 0);
  const confS = await req('POST', `/api/settlements/${st.data.id}/confirm`, null, T1);
  check('موافقة الدائن على التسديد', confS.status === 200);
  const gdet5 = await req('GET', `/api/groups/${gid}`, null, T1);
  const debt = gdet5.data.debts.find((d) => d.id === d1.data.id);
  check('المسدد = 200 والمتبقي 300', debt.paid_amount === 20000 && debt.status === 'active');
  const over = await req('POST', `/api/debts/${d1.data.id}/settle`, { amount: 400 }, T2);
  check('رفض تسديد أكبر من المتبقي', over.status === 400);
  const st2 = await req('POST', `/api/debts/${d1.data.id}/settle`, { amount: 300 }, T2);
  await req('POST', `/api/settlements/${st2.data.id}/confirm`, null, T1);
  const gdet6 = await req('GET', `/api/groups/${gid}`, null, T1);
  check('الدين مسدد بالكامل', gdet6.data.debts.find((d) => d.id === d1.data.id).status === 'settled');

  console.log('— الإشعارات');
  const notif1 = await req('GET', '/api/notifications', null, T2);
  const types = notif1.data.notifications.map((n) => n.type);
  check('إشعار سلفة', types.includes('debt_pending'));
  check('إشعار تسديد', types.includes('settle_pending') || types.includes('settle_confirmed'));
  check('عدّاد غير المقروء', notif1.data.unread > 0);

  console.log('— السجل التاريخي');
  const hist = await req('GET', `/api/groups/${gid}/history`, null, T1);
  const actions = hist.data.history.map((h) => h.action);
  for (const a of ['group_created', 'expense_created', 'debt_created', 'debt_confirmed', 'settlement_created', 'settlement_confirmed']) {
    check(`سجل: ${a}`, actions.includes(a));
  }
  const confirmedSettles = hist.data.history.filter((h) => h.action === 'settlement_confirmed').map((h) => h.details.paidTotal).sort((a, b) => a - b);
  check('السجل يوثق الإجمالي المسدد (200 ثم 500)', confirmedSettles[0] === 200 && confirmedSettles[confirmedSettles.length - 1] === 500, JSON.stringify(confirmedSettles));

  console.log('— المساحة الخاصة');
  const n1 = await req('POST', '/api/notes', { kind: 'debt_out', title: 'دين عند الحاج مراد', person: 'الحاج مراد', amount: 1200, note: 'خارج الشبكة' }, T1);
  check('إضافة ملاحظة خاصة', n1.status === 200);
  const mine = await req('GET', '/api/notes', null, T1);
  check('الملاحظة ظهرت لصاحبها', mine.data.notes.length === 1);
  const other = await req('GET', '/api/notes', null, T2);
  check('الملاحظة مخفية عن الآخرين', other.data.notes.length === 0);
  const dash1 = await req('GET', '/api/dashboard', null, T1);
  check('لوحة القيادة تعمل', dash1.status === 200 && typeof dash1.data.summary.owedToMe === 'number');

  console.log(`\nالنتيجة: ${passed} ناجح، ${failed} فاشل`);
  process.exit(failed ? 1 : 0);
};
run().catch((e) => { console.error(e); process.exit(1); });
