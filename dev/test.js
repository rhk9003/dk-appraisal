// Backend scenario test: node dev/test.js
const assert = require('assert');
const { loadGas, seed } = require('./gas-mock');

const gas = loadGas();
seed(gas);
const { call } = gas;
let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };
const expectError = (res, text) => { ok(!res.ok && res.error.includes(text), `expected error "${text}", got ${JSON.stringify(res)}`); };

function login(id, code) {
  const r = call({ action: 'login', id, code });
  assert.ok(r.ok, JSON.stringify(r));
  return r;
}

// ── login: default is employee ID only ──
const cfgSheet = gas.ss.getSheetByName('設定');
const needRow = cfgSheet._data.findIndex(x => x[0] === '需要登入碼');
ok(needRow > 0 && cfgSheet._data[needRow][1] === false, 'needCode setting exists and is off');
ok(call({ action: 'login', id: 't02' }).ok, 'ID-only login works without code');
ok(call({ action: 'login', id: 'T02', code: 'whatever' }).ok, 'ID-only login ignores code');
expectError(call({ action: 'login', id: 'NOPE' }), '查無此員工編號');
expectError(call({ action: 'login', id: '' }), '請輸入員工編號');
// old 設定 sheet without the new key: re-running setup adds it, keeps existing values
cfgSheet._data.splice(needRow, 1);
const openRow = cfgSheet._data.findIndex(x => x[0] === '開放自評');
cfgSheet._data[openRow][1] = false;
ok(call({ action: 'login', id: 'T02' }).ok, 'missing key means ID-only');
gas.ctx.setupSheets();
ok(cfgSheet._data.some(x => x[0] === '需要登入碼' && x[1] === false), 'setup re-adds missing key');
ok(cfgSheet._data[openRow][1] === false, 'setup keeps existing values');
cfgSheet._data[openRow][1] = true;
ok(gas.ss.getSheetByName('人員')._data.length === 9, 'setup re-run keeps people');

// ── login: with 需要登入碼 checked ──
cfgSheet._data.find(x => x[0] === '需要登入碼')[1] = true;
const nc = call({ action: 'login', id: 'T01' });
ok(!nc.ok && nc.code === 'NEED_CODE', 'code required -> NEED_CODE');
expectError(call({ action: 'login', id: 'T01', code: 'wrong' }), '錯誤');
const t01 = login('t01', 'aaaa-1111');                       // case/dash tolerant
ok(t01.data.me.name === '王小明', 'me name');
ok(t01.data.tasks.length === 1 && t01.data.tasks[0].kind === 'self', 'staff has only self task');
ok(t01.data.forms.staff.items.length === 9 && t01.data.forms.manager.items.length === 10, 'item counts');
ok(t01.data.forms.staff.items.reduce((a, i) => a + i.max, 0) === 100, 'staff max 100');
ok(t01.data.forms.manager.items.reduce((a, i) => a + i.max, 0) === 100, 'manager max 100');
for (let i = 0; i < 5; i++) call({ action: 'login', id: 'T02', code: 'nope' });
expectError(call({ action: 'login', id: 'T02', code: 'AAAA2222' }), '次數過多');
gas.cache.remove('fail:T02');

const T = r => r.token;
const tok01 = T(t01);
const tok10 = T(login('T10', 'BBBB1010'));
const tok11 = T(login('T11', 'BBBB1111'));
const tok12 = T(login('T12', 'BBBB1212'));
const tokGM = T(login('GM', 'CCCCGMGM'));
const tokHR = T(login('HR', 'DDDDHRHR'));

// ── task lists ──
const tasks10 = call({ action: 'me', token: tok10 }).data.tasks;
ok(tasks10.some(t => t.kind === 'self'), 'manager self');
ok(tasks10.filter(t => t.kind === 'initial').length === 2, 'T10 initial-evaluates T01,T02');
ok(tasks10.filter(t => t.kind === 'peer').map(t => t.evaluateeId).sort().join() === 'T11,T12', 'T10 peers');
const tasksGM = call({ action: 'me', token: tokGM }).data.tasks;
ok(tasksGM.length === 6 && tasksGM.every(t => t.kind === 'final'), 'GM final for all 6');

// ── permissions ──
expectError(call({ action: 'getForm', token: tok01, evaluateeId: 'T02', kind: 'self' }), '沒有權限');
expectError(call({ action: 'getForm', token: tok11, evaluateeId: 'T01', kind: 'initial' }), '沒有權限');
expectError(call({ action: 'getForm', token: tok01, evaluateeId: 'T10', kind: 'view' }), '沒有權限');
expectError(call({ action: 'admin', token: tok01 }), '管理員');
expectError(call({ action: 'me', token: 'bogus' }), '逾時');

// ── self evaluation ──
const staffItems = t01.data.forms.staff.items;
const fullScores = Object.fromEntries(staffItems.map(i => [i.key, i.max - 1]));      // 91
const examples = Object.fromEntries(staffItems.map(i => [i.key, '例：' + i.name]));
let r = call({ action: 'save', token: tok01, evaluateeId: 'T01', kind: 'self', data: { scores: { perf: 25 } } });
ok(r.ok && r.status === 'draft' && r.total === 25, 'draft save');
expectError(call({ action: 'save', token: tok01, evaluateeId: 'T01', kind: 'self', submit: true, data: { scores: fullScores } }), '實例說明');
expectError(call({ action: 'save', token: tok01, evaluateeId: 'T01', kind: 'self', data: { scores: { perf: 31 } } }), '0 到 30');
const selfData = { scores: fullScores, examples, goals: '=SUM(A1)', plan: '計畫', suggestion: '建議', tenure: '一年以上' };
r = call({ action: 'save', token: tok01, evaluateeId: 'T01', kind: 'self', submit: true, data: selfData });
ok(r.ok && r.status === 'submitted' && r.total === 91, 'self submit ' + JSON.stringify(r));
let f = call({ action: 'getForm', token: tok01, evaluateeId: 'T01', kind: 'self' });
ok(f.mine.goals === '=SUM(A1)', 'formula-looking text round-trips as text');
ok(f.mine.hireDate === '2021-03-15', 'hire date from sheet wins');
expectError(call({ action: 'save', token: tok01, evaluateeId: 'T01', kind: 'self', data: selfData }), '更新送出');

// T03 has a Date object hire date in sheet
const tok03 = T(login('T03', 'AAAA3333'));
f = call({ action: 'getForm', token: tok03, evaluateeId: 'T03', kind: 'self' });
ok(f.evaluatee.hireDate === '2024-01-31', 'Date cell formatted: ' + f.evaluatee.hireDate);

// ── initial evaluation sees self ──
f = call({ action: 'getForm', token: tok10, evaluateeId: 'T01', kind: 'initial' });
ok(f.context.length === 1 && f.context[0].kind === 'self', 'initial sees submitted self');
expectError(call({ action: 'save', token: tok10, evaluateeId: 'T01', kind: 'initial', submit: true, data: { scores: fullScores } }), '初評評語');
r = call({ action: 'save', token: tok10, evaluateeId: 'T01', kind: 'initial', submit: true, data: { scores: Object.fromEntries(staffItems.map(i => [i.key, i.max - 2])), comment: '表現穩定' } });
ok(r.ok && r.total === 82, 'initial submit');

// ── AI upload (draft only) ──
const code = call({ action: 'aiCode', token: tokGM, evaluateeId: 'T01', kind: 'final' });
ok(code.ok && code.code.length === 12, 'ai code');
r = call({ action: 'aiUpload', code: code.code.toLowerCase(), paper: JSON.stringify({
  form: 'staff',
  scores: { self: fullScores, final: { perf: 28, 工作品質: 9, attitude: 99, learning: 5 } },
  text: { finalComment: '值得肯定' }
}) });
ok(r.ok && r.filledScores === 3 && r.warnings.length === 1 && r.total === 42, 'ai upload lenient ' + JSON.stringify(r));
f = call({ action: 'getForm', token: tokGM, evaluateeId: 'T01', kind: 'final' });
ok(f.mine.status === 'draft' && f.mine.source === 'AI匯入' && f.mine.comment === '值得肯定', 'ai draft stored');
ok(f.context.length === 2, 'GM sees self + initial');
expectError(call({ action: 'aiUpload', code: 'NOPE', paper: {} }), '無效');

// ── manager flow: self + 2 peers + final ──
const mItems = t01.data.forms.manager.items;
const mScores = v => Object.fromEntries(mItems.map(i => [i.key, Math.round(i.max * v)]));
const mExamples = Object.fromEntries(mItems.map(i => [i.key, 'x']));
r = call({ action: 'save', token: tok12, evaluateeId: 'T12', kind: 'self', submit: true, data: { scores: mScores(1), examples: mExamples, goals: 'g', plan: 'p', tenure: '半年至一年' } });
ok(r.ok && r.total === 100, 'manager self 100');
call({ action: 'save', token: tok10, evaluateeId: 'T12', kind: 'peer', submit: true, data: { scores: mScores(0.8), comment: 'c' } });
let adm = call({ action: 'admin', token: tokHR }).rows.find(x => x.id === 'T12');
ok(adm.peerDone === 1 && adm.weighted === '' && !adm.complete, 'incomplete with 1/2 peers');
call({ action: 'save', token: tok11, evaluateeId: 'T12', kind: 'peer', submit: true, data: { scores: mScores(0.6), comment: 'c' } });
call({ action: 'save', token: tokGM, evaluateeId: 'T12', kind: 'final', submit: true, data: { scores: mScores(0.9) } });
adm = call({ action: 'admin', token: tokHR }).rows.find(x => x.id === 'T12');
// peer totals depend on rounding per item; compute expected from the same data
const tot = v => mItems.reduce((a, i) => a + Math.round(i.max * v), 0);
const expected = Math.round((tot(1) * 0.2 + ((tot(0.8) + tot(0.6)) / 2) * 0.4 + tot(0.9) * 0.4) * 10) / 10;
ok(adm.complete && adm.weighted === expected, `manager weighted ${adm.weighted} vs ${expected}`);

// staff weighted after GM submits
call({ action: 'save', token: tokGM, evaluateeId: 'T01', kind: 'final', submit: true, data: { scores: fullScores } });
adm = call({ action: 'admin', token: tokHR }).rows.find(x => x.id === 'T01');
ok(adm.complete && adm.weighted === Math.round((91 * 0.2 + 82 * 0.4 + 91 * 0.4) * 10) / 10, 'staff weighted ' + adm.weighted);

// ── stage closed ──
const cfg = gas.ss.getSheetByName('設定');
const row = cfg._data.findIndex(x => x[0] === '開放自評');
cfg._data[row][1] = false;
expectError(call({ action: 'save', token: tok03, evaluateeId: 'T03', kind: 'self', data: { scores: {} } }), '未開放');
cfg._data[row][1] = true;

// ── summary sheet + view ──
gas.ctx.updateSummarySheet();
ok(gas.ss.getSheetByName('總表')._data.length === 7, 'summary sheet rows');
f = call({ action: 'getForm', token: tokHR, evaluateeId: 'T12', kind: 'view' });
ok(f.context.length === 4 && f.mine === null, 'admin view sees all 4 submitted');
ok(gas.ss.getSheetByName('紀錄')._data.length > 10, 'log written');

// ── batch print ──
let batch = call({ action: 'getForms', token: tok10, items: [{ evaluateeId: 'T01', kind: 'initial' }, { evaluateeId: 'T03', kind: 'initial' }, { evaluateeId: 'NOPE', kind: 'initial' }] });
ok(batch.ok && batch.forms.length === 3, 'getForms returns one entry per item');
ok(!batch.forms[0].error && batch.forms[0].evaluatee.id === 'T01', 'own staff form returned');
ok(batch.forms[0].context.every(r => r.kind === 'self'), 'initial evaluator only sees self in batch');
ok(batch.forms[1].error && batch.forms[2].error, 'no permission / unknown id -> per-item error');
batch = call({ action: 'getForms', token: tokHR, items: ['T01', 'T02', 'T03', 'T10', 'T11', 'T12'].map(id => ({ evaluateeId: id, kind: 'view' })) });
ok(batch.forms.every(f => !f.error), 'admin can batch view everyone');
expectError(call({ action: 'getForms', items: [] }), '登入');

console.log(`all ${passed} checks passed`);
