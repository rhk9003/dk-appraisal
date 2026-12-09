/**
 * DK 內勤考核系統 — Google Apps Script 後端
 *
 * 安裝：在 Google 試算表「擴充功能 → Apps Script」貼上本檔，
 *       回到試算表執行「考核系統 → 初始化工作表」，
 *       再「部署 → 新增部署作業 → 網頁應用程式」（執行身分：我；存取權：所有人）。
 * 詳細步驟見 README.md。
 */

var TZ = 'Asia/Taipei';
var SHEETS = { config: '設定', people: '人員', records: '評分', summary: '總表', log: '紀錄' };
var KIND_LABEL = { self: '自評', initial: '初評', peer: '互評', final: '複評' };
var STATUS_LABEL = { draft: '草稿', submitted: '已送出' };
var COMMENT_LABEL = { initial: '初評評語', peer: '互評建議', final: '複評評語' };
var TENURE_OPTIONS = ['一年以上', '半年至一年', '三個月至半年', '未滿三個月'];
var SESSION_SECONDS = 6 * 60 * 60;
var AI_CODE_SECONDS = 2 * 60 * 60;

var ITEMS = {
  perf:         { name: '工作績效', desc: '評核確實掌握工作進度，並準時完成工作', criteria: '掌握工作進度並能準時完成' },
  quality:      { name: '工作品質', desc: '評核工作正確並徹底，確實達成工作標準', criteria: '工作正確徹底並達成工作標準' },
  attitude:     { name: '工作態度', desc: '評核對工作執行及改善的主動性，以及擔任艱難任務的自發性', criteria: '自動自發且勇於任事' },
  learning:     { name: '學習能力', desc: '評核接受新知的能力與速度，能遵行並予應用', criteria: '學習能力速度快並舉一反三應用' },
  knowledge:    { name: '專業知識', desc: '評核具備職務必需的專業知識、技巧，及傳授分享程度', criteria: '具專業知識技巧且願意傳授分享' },
  innovation:   { name: '創新規劃', desc: '評核對部門工作提供創新建議，以及對工作規劃能力', criteria: '隨時創新建議且具有規劃能力' },
  project:      { name: '專案工作', desc: '評核處理專案性或臨時性工作之時效及品質', criteria: '專案工作時效及品質能達一定水準' },
  coordination: { name: '協調整合', desc: '評核跨部門間溝通協調能力，整合跨部門事務相互合作', criteria: '具備跨部門協調及合作能力' },
  improvement:  { name: '問題改進', desc: '評核適時確認問題真因，收集分析資料，提報可行方案', criteria: '適時確認問題並提報可行方案' },
  discipline:   { name: '紀律服從', desc: '評核遵守公司各項規定及守時出勤；以及勇於認錯確實改善', criteria: '守規守時勇於認錯改善' }
};
var ITEM_ORDER = ['perf', 'quality', 'attitude', 'learning', 'knowledge', 'innovation', 'project', 'coordination', 'improvement', 'discipline'];

var FORMS = {
  staff: {
    label: '一般', title: '總公司內勤工作能力評核表',
    kinds: ['self', 'initial', 'final'],
    weights: { self: 0.2, initial: 0.4, final: 0.4 },
    items: { perf: 30, quality: 10, attitude: 10, learning: 5, knowledge: 10, innovation: 5, coordination: 10, improvement: 10, discipline: 10 },
    planFields: [['goals', '1. 目標設定'], ['plan', '2. 工作計畫']]
  },
  manager: {
    label: '主管', title: '總公司內勤主管工作能力評核表',
    kinds: ['self', 'peer', 'final'],
    weights: { self: 0.2, peer: 0.4, final: 0.4 },
    peerSlots: 4,
    items: { perf: 25, quality: 10, attitude: 10, learning: 5, knowledge: 10, innovation: 5, project: 5, coordination: 15, improvement: 10, discipline: 5 },
    planFields: [['plan', '1. 工作計畫'], ['goals', '2. 工作目標']]
  }
};

var PEOPLE_HEADERS = ['員工編號', '姓名', '部門', '職稱', '到職日', '表單', '初評人', '互評人', '複評人', '管理員', '登入碼', '備註'];
var RECORD_HEADERS = ['受評人編號', '受評人姓名', '表單', '類型', '評核人編號', '評核人姓名', '狀態', '小計']
  .concat(ITEM_ORDER.map(function (k) { return ITEMS[k].name; }))
  .concat(ITEM_ORDER.map(function (k) { return ITEMS[k].name + '-實例說明'; }))
  .concat(['目標設定', '工作計畫', '對公司建議', '評語', '擔任現職', '到職日', '來源', '更新時間', '送出時間']);
var SUMMARY_HEADERS = ['員工編號', '姓名', '部門', '職稱', '表單', '自評', '初評', '互評平均', '互評進度', '複評', '加權總分', '狀態'];
var LOG_HEADERS = ['時間', '員工編號', '姓名', '動作', '內容'];
var CONFIG_DEFAULTS = [
  ['項目', '值', '說明'],
  ['考核名稱', '2026 第四季考核（內勤）', '顯示在網頁標題'],
  ['評定期間', '2026/10/01 – 2026/11/30', '顯示用'],
  ['年資計算基準日', '2026-11-30', '年資算到這一天（YYYY-MM-DD）'],
  ['開放自評', true, '打勾才能填寫或修改'],
  ['開放初評', true, '一般同仁由直屬主管評分'],
  ['開放互評', true, '經理職由各部門主管互評'],
  ['開放複評', true, '總經理複評'],
  ['需要登入碼', false, '不打勾：只輸入員工編號就能登入。打勾：還要輸入「人員」表的登入碼'],
  ['自評期間', '12/01 – 12/07', '顯示用'],
  ['互評期間', '12/08 – 12/14', '顯示用'],
  ['初評期間', '12/15 – 12/21', '顯示用'],
  ['複評期間', '12/31 – 01/01', '顯示用'],
  ['公告', '各督導務必與員工進行考核面談。如有疑問請洽管理部人資單位。', '顯示在首頁']
];

/* ───────────────────────── HTTP 入口 ───────────────────────── */

function doGet() {
  return json_({ ok: true, service: 'DK 內勤考核 API' });
}

function doPost(e) {
  var req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, error: '請求格式錯誤' });
  }
  try {
    var handler = API[req.action];
    if (!handler) fail_('未知的動作：' + req.action);
    var out = handler(req) || {};
    out.ok = true;
    return json_(out);
  } catch (err) {
    if (!(err && err.app)) console.error(err && err.stack ? err.stack : err);
    return json_({
      ok: false,
      error: err && err.app ? err.message : '系統錯誤：' + (err && err.message ? err.message : err),
      code: err && err.code ? err.code : undefined
    });
  }
}

var API = {
  login: function (req) {
    var id = normId_(req.id), code = normCode_(req.code);
    if (!id) fail_('請輸入員工編號');
    var cache = CacheService.getScriptCache();
    var failKey = 'fail:' + id;
    var fails = Number(cache.get(failKey) || 0);
    if (fails >= 5) fail_('錯誤次數過多，請 15 分鐘後再試');
    var db = loadDb_();
    var needCode = truthy_(db.config['需要登入碼']);
    if (needCode && !code) fail_('請輸入登入碼', 'NEED_CODE');
    var me = db.byId[id];
    if (!me || (needCode && (!me.code || normCode_(me.code) !== code))) {
      cache.put(failKey, String(fails + 1), 900);
      fail_(needCode ? '員工編號或登入碼錯誤' : '查無此員工編號，請確認後再試');
    }
    cache.remove(failKey);
    var token = Utilities.getUuid();
    cache.put('t:' + token, id, SESSION_SECONDS);
    log_(me, '登入', '');
    return { token: token, data: bootstrap_(db, me) };
  },

  logout: function (req) {
    if (req.token) CacheService.getScriptCache().remove('t:' + req.token);
    return {};
  },

  me: function (req) {
    var s = session_(req);
    return { data: bootstrap_(s.db, s.me) };
  },

  getForm: function (req) {
    var s = session_(req);
    return formFor_(s.db, s.me, req.evaluateeId, req.kind);
  },

  // 批次列印：一次取多份評核，沒有權限的那份回傳 error，不影響其他份
  getForms: function (req) {
    var s = session_(req);
    var items = Array.isArray(req.items) ? req.items.slice(0, 100) : [];
    return {
      forms: items.map(function (it) {
        try {
          return formFor_(s.db, s.me, it && it.evaluateeId, it && it.kind);
        } catch (err) {
          if (!(err && err.app)) throw err;
          return { evaluateeId: it && it.evaluateeId, kind: it && it.kind, error: err.message };
        }
      })
    };
  },

  save: function (req) {
    return withLock_(function () {
      var s = session_(req), db = s.db, me = s.me;
      var p = evaluatee_(db, req.evaluateeId);
      var kind = req.kind;
      if (!canFill_(p, kind, me)) fail_('沒有權限填寫這份評核');
      if (!stageOpen_(db.config, kind)) fail_(KIND_LABEL[kind] + '目前未開放填寫');
      var existing = findRecord_(db, p.id, kind, me.id);
      var submit = !!req.submit;
      if (!submit && existing && existing.status === 'submitted') fail_('這份評核已送出，修改後請按「更新送出」');
      var data = normalize_(p, kind, req.data || {}, { submit: submit });
      writeRecord_(db, p, kind, me, data, submit ? 'submitted' : 'draft', '線上', existing);
      log_(me, submit ? '送出' : '儲存草稿', p.id + ' ' + p.name + ' ' + KIND_LABEL[kind] + ' 小計 ' + data.total);
      return { status: submit ? 'submitted' : 'draft', total: data.total };
    });
  },

  aiCode: function (req) {
    var s = session_(req), db = s.db, me = s.me;
    var p = evaluatee_(db, req.evaluateeId);
    var kind = req.kind;
    if (!canFill_(p, kind, me)) fail_('沒有權限填寫這份評核');
    if (!stageOpen_(db.config, kind)) fail_(KIND_LABEL[kind] + '目前未開放填寫');
    var column = kind;
    if (kind === 'peer') column = /^peer[1-4]$/.test(req.column) ? req.column : 'peer1';
    var code = randomCode_(12);
    CacheService.getScriptCache().put('ai:' + code, JSON.stringify({
      uid: me.id, evaluateeId: p.id, kind: kind, column: column
    }), AI_CODE_SECONDS);
    log_(me, '產生 AI 上傳碼', p.id + ' ' + p.name + ' ' + KIND_LABEL[kind]);
    return { code: code, minutes: AI_CODE_SECONDS / 60 };
  },

  aiUpload: function (req) {
    var code = normCode_(req.code);
    var raw = code ? CacheService.getScriptCache().get('ai:' + code) : null;
    if (!raw) fail_('上傳碼無效或已過期，請回考核網頁重新產生');
    var info = JSON.parse(raw);
    return withLock_(function () {
      var db = loadDb_();
      var me = db.byId[info.uid];
      var p = evaluatee_(db, info.evaluateeId);
      if (!me || !canFill_(p, info.kind, me)) fail_('沒有權限填寫這份評核');
      if (!stageOpen_(db.config, info.kind)) fail_(KIND_LABEL[info.kind] + '目前未開放填寫');
      var existing = findRecord_(db, p.id, info.kind, me.id);
      if (existing && existing.status === 'submitted') fail_('這份評核已經送出，不能用 AI 上傳覆蓋，請到網頁上修改');
      var paper = req.paper !== undefined ? req.paper : req.data;
      if (typeof paper === 'string') {
        try { paper = JSON.parse(paper); } catch (err) { fail_('paper 不是有效的 JSON'); }
      }
      if (!paper || typeof paper !== 'object') fail_('缺少 paper（謄寫後的表單 JSON）');
      var data = normalize_(p, info.kind, paperToData_(paper, info.kind, info.column), { lenient: true });
      writeRecord_(db, p, info.kind, me, data, 'draft', 'AI匯入', existing);
      log_(me, 'AI 上傳草稿', p.id + ' ' + p.name + ' ' + KIND_LABEL[info.kind] + ' 小計 ' + data.total);
      return {
        message: '已存成草稿。請' + me.name + '回到考核網頁核對內容後按「送出」。',
        evaluatee: p.name,
        kind: KIND_LABEL[info.kind],
        total: data.total,
        filledScores: Object.keys(data.scores).filter(function (k) { return data.scores[k] !== ''; }).length,
        warnings: data.warnings
      };
    });
  },

  admin: function (req) {
    var s = session_(req);
    if (!s.me.admin) fail_('需要管理員權限');
    return { rows: summary_(s.db) };
  }
};

/* ───────────────────────── 試算表選單 ───────────────────────── */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('考核系統')
    .addItem('1. 初始化工作表', 'setupSheets')
    .addItem('2. 產生登入碼（只補空白的）', 'generateCodes')
    .addSeparator()
    .addItem('更新總表', 'updateSummarySheet')
    .addToUi();
}

function setupSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var addedKeys = [];
  var cfg = ss.getSheetByName(SHEETS.config);
  if (!cfg) {
    cfg = ss.insertSheet(SHEETS.config);
    cfg.getRange(1, 1, CONFIG_DEFAULTS.length, 3).setValues(CONFIG_DEFAULTS);
    cfg.getRange(1, 1, 1, 3).setFontWeight('bold');
    cfg.setFrozenRows(1);
    for (var i = 1; i < CONFIG_DEFAULTS.length; i++) {
      if (typeof CONFIG_DEFAULTS[i][1] === 'boolean') {
        var box = cfg.getRange(i + 1, 2).insertCheckboxes();
        if (CONFIG_DEFAULTS[i][1]) box.check();
      }
    }
    cfg.setColumnWidth(1, 140);
    cfg.setColumnWidth(2, 320);
  } else {
    addedKeys = addMissingConfig_(cfg);
  }
  var people = ensureSheet_(ss, SHEETS.people, PEOPLE_HEADERS);
  var col = function (h) { return PEOPLE_HEADERS.indexOf(h) + 1; };
  var seeded = 0;
  if (people.getLastRow() <= 1) {
    // 只在「人員」還是空的時候設定格式，避免重跑時把已勾選的管理員清掉（insertCheckboxes 會把值設成 false）
    people.getRange(2, col('表單'), 500, 1).setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(['一般', '主管', '不受評'], true).build());
    people.getRange(2, col('管理員'), 500, 1).insertCheckboxes();
    people.getRange(2, col('到職日'), 500, 1).setNumberFormat('yyyy-mm-dd');
    // 部署時可另外放一個 Roster.gs（不進 GitHub）定義 ROSTER，第一次初始化會自動匯入名單
    if (typeof ROSTER !== 'undefined' && ROSTER.length) {
      var rows = ROSTER.map(function (r) {
        return PEOPLE_HEADERS.map(function (h) {
          if (h === '管理員') return truthy_(r[h]);
          return r[h] === undefined ? '' : safe_(r[h]);
        });
      });
      people.getRange(2, 1, rows.length, PEOPLE_HEADERS.length).setValues(rows);
      seeded = rows.length;
    }
  }
  ensureSheet_(ss, SHEETS.records, RECORD_HEADERS);
  ensureSheet_(ss, SHEETS.summary, SUMMARY_HEADERS);
  ensureSheet_(ss, SHEETS.log, LOG_HEADERS);
  var sheet1 = ss.getSheetByName('工作表1') || ss.getSheetByName('Sheet1');
  if (sheet1 && sheet1.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(sheet1);
  if (seeded) {
    var n = generateCodes_();
    toast_('已建立工作表並匯入 ' + seeded + ' 人名單，產生 ' + n + ' 組登入碼。請檢查「人員」的初評人、互評人。');
  } else if (people.getLastRow() > 1) {
    toast_('工作表檢查完成' + (addedKeys.length ? '，已在「設定」補上：' + addedKeys.join('、') : '，不需要變更') + '。');
  } else {
    toast_('工作表已建立。請在「人員」貼上名單，再執行「產生登入碼」。');
  }
}

// 舊的「設定」表補上新版程式才有的項目（不動已有的值）
function addMissingConfig_(cfg) {
  var have = {};
  cfg.getDataRange().getValues().forEach(function (r) { have[str_(r[0])] = true; });
  var added = [];
  CONFIG_DEFAULTS.slice(1).forEach(function (d) {
    if (have[d[0]]) return;
    var r = cfg.getLastRow() + 1;
    cfg.getRange(r, 1, 1, 3).setValues([d]);
    if (typeof d[1] === 'boolean') {
      var box = cfg.getRange(r, 2).insertCheckboxes();
      if (d[1]) box.check();
    }
    added.push(d[0]);
  });
  return added;
}

function generateCodes() {
  var n = generateCodes_();
  toast_('已產生 ' + n + ' 組登入碼。請私下分別交給每位同仁。');
}

function generateCodes_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.people);
  if (!sh) fail_('請先執行「初始化工作表」');
  var t = table_(sh);
  var codeCol = t.idx['登入碼'] + 1;
  var n = 0;
  t.rows.forEach(function (r) {
    if (normId_(r.get('員工編號')) && !str_(r.get('登入碼'))) {
      sh.getRange(r.row, codeCol).setValue(randomCode_(8));
      n++;
    }
  });
  return n;
}

function updateSummarySheet() {
  var db = loadDb_();
  var rows = summary_(db).map(function (r) {
    return [r.id, r.name, r.dept, r.title, r.formLabel,
      cell_(r.self), r.initial ? cell_(r.initial) : '—',
      r.peerAvg === '' ? '' : r.peerAvg, r.form === 'manager' ? r.peerDone + '/' + r.peers.length : '—',
      cell_(r.final), r.weighted, r.complete ? '完成' : '進行中'];
  });
  var sh = ensureSheet_(db.ss, SHEETS.summary, SUMMARY_HEADERS);
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, SUMMARY_HEADERS.length).clearContent();
  if (rows.length) sh.getRange(2, 1, rows.length, SUMMARY_HEADERS.length).setValues(rows);
  toast_('總表已更新（' + rows.length + ' 人）。');

  function cell_(x) {
    if (!x || x.status === 'none') return '';
    return x.status === 'submitted' ? x.total : '草稿';
  }
}

/* ───────────────────────── 資料讀取 ───────────────────────── */

function loadDb_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var cfgSheet = ss.getSheetByName(SHEETS.config);
  var peopleSheet = ss.getSheetByName(SHEETS.people);
  var recSheet = ss.getSheetByName(SHEETS.records);
  if (!cfgSheet || !peopleSheet || !recSheet) {
    fail_('試算表尚未初始化，請管理員在試算表執行「考核系統 → 初始化工作表」');
  }
  var config = {};
  cfgSheet.getDataRange().getValues().slice(1).forEach(function (r) {
    if (str_(r[0])) config[str_(r[0])] = r[1];
  });
  var people = table_(peopleSheet).rows.map(function (r) {
    return {
      row: r.row,
      id: normId_(r.get('員工編號')),
      name: str_(r.get('姓名')),
      dept: str_(r.get('部門')),
      title: str_(r.get('職稱')),
      hireDate: dateStr_(r.get('到職日')),
      form: formKey_(r.get('表單')),
      initial: normId_(r.get('初評人')),
      peers: splitIds_(r.get('互評人')),
      final: normId_(r.get('複評人')),
      admin: truthy_(r.get('管理員')),
      code: str_(r.get('登入碼'))
    };
  }).filter(function (p) { return p.id; });
  var byId = {};
  people.forEach(function (p) { byId[p.id] = p; });
  var recTable = table_(recSheet);
  var records = recTable.rows.map(recordFromRow_).filter(function (r) { return r.evaluateeId && r.kind; });
  return { ss: ss, config: config, people: people, byId: byId, records: records, recTable: recTable, recSheet: recSheet };
}

function table_(sh) {
  var values = sh.getDataRange().getValues();
  var headers = (values[0] || []).map(function (h) { return str_(h); });
  var idx = {};
  headers.forEach(function (h, i) { if (h && idx[h] === undefined) idx[h] = i; });
  var rows = values.slice(1).map(function (v, i) {
    return { row: i + 2, values: v, get: function (k) { return idx[k] === undefined ? '' : v[idx[k]]; } };
  });
  return { headers: headers, idx: idx, rows: rows };
}

function recordFromRow_(r) {
  var labelToKind = {};
  Object.keys(KIND_LABEL).forEach(function (k) { labelToKind[KIND_LABEL[k]] = k; });
  var scores = {}, examples = {};
  ITEM_ORDER.forEach(function (k) {
    var v = r.get(ITEMS[k].name);
    scores[k] = v === '' || v === null ? '' : Number(v);
    examples[k] = str_(r.get(ITEMS[k].name + '-實例說明'));
  });
  var status = str_(r.get('狀態'));
  return {
    row: r.row,
    evaluateeId: normId_(r.get('受評人編號')),
    kind: labelToKind[str_(r.get('類型'))] || '',
    evaluatorId: normId_(r.get('評核人編號')),
    evaluatorName: str_(r.get('評核人姓名')),
    status: status === STATUS_LABEL.submitted ? 'submitted' : 'draft',
    total: r.get('小計') === '' ? '' : Number(r.get('小計')),
    scores: scores,
    examples: examples,
    goals: str_(r.get('目標設定')),
    plan: str_(r.get('工作計畫')),
    suggestion: str_(r.get('對公司建議')),
    comment: str_(r.get('評語')),
    tenure: str_(r.get('擔任現職')),
    hireDate: dateStr_(r.get('到職日')),
    source: str_(r.get('來源')),
    updatedAt: timeStr_(r.get('更新時間')),
    submittedAt: timeStr_(r.get('送出時間'))
  };
}

function publicRecord_(r) {
  if (!r) return null;
  var out = {};
  Object.keys(r).forEach(function (k) { if (k !== 'row') out[k] = r[k]; });
  return out;
}

function findRecord_(db, evaluateeId, kind, evaluatorId) {
  for (var i = 0; i < db.records.length; i++) {
    var r = db.records[i];
    if (r.evaluateeId === evaluateeId && r.kind === kind && r.evaluatorId === evaluatorId) return r;
  }
  return null;
}

function session_(req) {
  var cache = CacheService.getScriptCache();
  var id = req.token ? cache.get('t:' + req.token) : null;
  if (!id) fail_('登入已逾時，請重新登入', 'AUTH');
  var db = loadDb_();
  var me = db.byId[id];
  if (!me || !me.code) fail_('帳號已停用，請洽管理部', 'AUTH');
  cache.put('t:' + req.token, id, SESSION_SECONDS);
  return { db: db, me: me };
}

function evaluatee_(db, id) {
  var p = db.byId[normId_(id)];
  if (!p || p.form === 'none') fail_('找不到這位受評人');
  return p;
}

function formFor_(db, me, evaluateeId, kind) {
  var p = evaluatee_(db, evaluateeId);
  var canViewAll = me.admin || p.final === me.id;
  if (kind === 'view') {
    if (!canViewAll && p.id !== me.id) fail_('沒有權限查看這份評核');
  } else if (!canFill_(p, kind, me)) {
    fail_('沒有權限填寫這份評核');
  }
  var recs = db.records.filter(function (r) { return r.evaluateeId === p.id; });
  var mine = kind === 'view' ? null : findRecord_(db, p.id, kind, me.id);
  var context = recs.filter(function (r) {
    if (r === mine || r.status !== 'submitted') return false;
    if (canViewAll) return true;
    if (kind === 'view') return r.kind === 'self';           // 受評人看自己
    return kind !== 'self' && r.kind === 'self';             // 初評、互評看得到自評
  });
  return {
    evaluatee: evaluateeOut_(db, p),
    kind: kind,
    mine: publicRecord_(mine),
    context: context.map(publicRecord_),
    open: kind === 'view' ? false : stageOpen_(db.config, kind)
  };
}

function canFill_(p, kind, me) {
  if (kind === 'self') return p.id === me.id;
  if (kind === 'initial') return p.form === 'staff' && p.initial === me.id;
  if (kind === 'peer') return p.form === 'manager' && p.peers.indexOf(me.id) >= 0;
  if (kind === 'final') return p.final === me.id;
  return false;
}

function stageOpen_(config, kind) {
  return truthy_(config['開放' + KIND_LABEL[kind]]);
}

/* ───────────────────────── 回應組裝 ───────────────────────── */

function bootstrap_(db, me) {
  return {
    me: { id: me.id, name: me.name, dept: me.dept, title: me.title, admin: me.admin, form: me.form },
    config: configOut_(db.config),
    forms: formsOut_(),
    tenureOptions: TENURE_OPTIONS,
    tasks: tasks_(db, me)
  };
}

function configOut_(c) {
  var stages = {};
  Object.keys(KIND_LABEL).forEach(function (k) {
    stages[k] = { label: KIND_LABEL[k], open: truthy_(c['開放' + KIND_LABEL[k]]), period: str_(c[KIND_LABEL[k] + '期間']) };
  });
  return {
    name: str_(c['考核名稱']) || '內勤考核',
    period: str_(c['評定期間']),
    tenureBase: dateStr_(c['年資計算基準日']),
    announcement: str_(c['公告']),
    stages: stages
  };
}

function formsOut_() {
  var out = {};
  Object.keys(FORMS).forEach(function (key) {
    var f = FORMS[key];
    out[key] = {
      key: key, label: f.label, title: f.title, kinds: f.kinds, weights: f.weights,
      peerSlots: f.peerSlots || 0, planFields: f.planFields,
      commentLabels: COMMENT_LABEL,
      items: ITEM_ORDER.filter(function (k) { return f.items[k] !== undefined; }).map(function (k) {
        return { key: k, name: ITEMS[k].name, desc: ITEMS[k].desc, criteria: ITEMS[k].criteria, max: f.items[k] };
      })
    };
  });
  return out;
}

function tasks_(db, me) {
  var tasks = [];
  db.people.forEach(function (p) {
    if (p.form === 'none') return;
    ['self', 'initial', 'peer', 'final'].forEach(function (kind) {
      if (!canFill_(p, kind, me)) return;
      var mine = findRecord_(db, p.id, kind, me.id);
      var self = findRecord_(db, p.id, 'self', p.id);
      tasks.push({
        evaluateeId: p.id, name: p.name, dept: p.dept, title: p.title, form: p.form, kind: kind,
        status: mine ? mine.status : 'none',
        total: mine ? mine.total : '',
        selfStatus: self ? self.status : 'none'
      });
    });
  });
  return tasks;
}

function evaluateeOut_(db, p) {
  var who = function (id) { return { id: id, name: id ? ((db.byId[id] || {}).name || id) : '' }; };
  return {
    id: p.id, name: p.name, dept: p.dept, title: p.title, hireDate: p.hireDate, form: p.form,
    initial: p.form === 'staff' ? who(p.initial) : null,
    peers: p.form === 'manager' ? p.peers.map(who) : [],
    final: who(p.final)
  };
}

function summary_(db) {
  return db.people.filter(function (p) { return p.form !== 'none'; }).map(function (p) {
    var form = FORMS[p.form];
    var pick = function (kind, evaluatorId) {
      var r = evaluatorId ? findRecord_(db, p.id, kind, evaluatorId) : null;
      return {
        id: evaluatorId,
        name: evaluatorId ? ((db.byId[evaluatorId] || {}).name || evaluatorId) : '（未設定）',
        status: r ? r.status : 'none',
        total: r && r.status === 'submitted' ? r.total : ''
      };
    };
    var val = function (x) { return x && x.status === 'submitted' && x.total !== '' ? Number(x.total) : null; };
    var self = pick('self', p.id);
    var initial = p.form === 'staff' ? pick('initial', p.initial) : null;
    var peers = p.form === 'manager' ? p.peers.map(function (id) { return pick('peer', id); }) : [];
    var fin = pick('final', p.final);

    var complete = true, score = 0;
    var add = function (v, w) { if (v === null) complete = false; else score += v * w; };
    add(val(self), form.weights.self);
    var peerVals = peers.map(val).filter(function (v) { return v !== null; });
    var peerAvg = peerVals.length ? round1_(peerVals.reduce(function (a, b) { return a + b; }, 0) / peerVals.length) : '';
    if (p.form === 'staff') add(val(initial), form.weights.initial);
    else add(peerVals.length === peers.length && peers.length ? peerAvg : null, form.weights.peer);
    add(val(fin), form.weights.final);

    return {
      id: p.id, name: p.name, dept: p.dept, title: p.title, form: p.form, formLabel: form.label,
      self: self, initial: initial, peers: peers, final: fin,
      peerAvg: peerAvg, peerDone: peerVals.length,
      weighted: complete ? round1_(score) : '',
      complete: complete
    };
  });
}

/* ───────────────────────── 寫入 ───────────────────────── */

function normalize_(p, kind, d, opts) {
  opts = opts || {};
  var form = FORMS[p.form];
  var keys = Object.keys(form.items);
  var warnings = [];
  var scores = {}, total = 0, filled = 0, missing = [];
  keys.forEach(function (k) {
    var max = form.items[k];
    var v = d.scores ? d.scores[k] : '';
    if (v === '' || v === null || v === undefined) { scores[k] = ''; missing.push(ITEMS[k].name); return; }
    var n = Number(v);
    if (!isFinite(n) || n < 0 || n > max) {
      var msg = ITEMS[k].name + ' 的分數要在 0 到 ' + max + ' 之間（收到 ' + v + '）';
      if (!opts.lenient) fail_(msg);
      warnings.push(msg + '，已留空');
      scores[k] = '';
      missing.push(ITEMS[k].name);
      return;
    }
    n = round1_(n);
    scores[k] = n;
    total += n;
    filled++;
  });
  var out = {
    scores: scores, total: filled ? round1_(total) : '', warnings: warnings,
    examples: {}, goals: '', plan: '', suggestion: '', comment: '', tenure: '', hireDate: ''
  };
  if (kind === 'self') {
    keys.forEach(function (k) { out.examples[k] = text_(d.examples && d.examples[k]); });
    out.goals = text_(d.goals);
    out.plan = text_(d.plan);
    out.suggestion = text_(d.suggestion);
    out.tenure = TENURE_OPTIONS.indexOf(d.tenure) >= 0 ? d.tenure : '';
    out.hireDate = p.hireDate || dateStr_(d.hireDate);
  } else {
    out.comment = text_(d.comment);
  }
  if (opts.submit) {
    if (missing.length) fail_('還沒評分：' + missing.join('、'));
    if (kind === 'self') {
      var noEx = keys.filter(function (k) { return !out.examples[k]; }).map(function (k) { return ITEMS[k].name; });
      if (noEx.length) fail_('實例說明為必填，還缺：' + noEx.join('、'));
      if (!out.goals || !out.plan) fail_('請填寫未來半年的目標與工作計畫');
      if (!out.tenure) fail_('請勾選擔任現職時間');
      if (!out.hireDate) fail_('請填寫到職日');
    } else if (kind !== 'final' && !out.comment) {
      fail_('請填寫' + COMMENT_LABEL[kind]);
    }
  }
  return out;
}

function paperToData_(paper, kind, column) {
  var allScores = paper.scores || {};
  var raw = allScores[column] || allScores[kind] || allScores[KIND_LABEL[kind]] || {};
  var pickItem = function (obj, k) {
    if (!obj) return undefined;
    return obj[k] !== undefined ? obj[k] : obj[ITEMS[k].name];
  };
  var scores = {}, examples = {};
  ITEM_ORDER.forEach(function (k) {
    var v = pickItem(raw, k);
    if (v !== undefined && v !== null && v !== '') scores[k] = v;
    examples[k] = pickItem(paper.examples, k);
  });
  var text = paper.text || {}, header = paper.header || {};
  var commentKey = { initial: 'initialComment', peer: 'peerComment', final: 'finalComment' }[kind];
  var comment = text[commentKey];
  if (kind === 'peer' && comment && typeof comment === 'object') comment = comment[column];
  return {
    scores: scores, examples: examples,
    goals: text.goals, plan: text.plan, suggestion: text.suggestion,
    comment: comment, tenure: header.tenure, hireDate: header.hireDate
  };
}

function writeRecord_(db, p, kind, me, data, status, source, existing) {
  var now = timeStr_(new Date());
  var obj = {
    '受評人編號': p.id, '受評人姓名': p.name, '表單': FORMS[p.form].label, '類型': KIND_LABEL[kind],
    '評核人編號': me.id, '評核人姓名': me.name, '狀態': STATUS_LABEL[status], '小計': data.total,
    '目標設定': data.goals, '工作計畫': data.plan, '對公司建議': data.suggestion, '評語': data.comment,
    '擔任現職': data.tenure, '到職日': data.hireDate, '來源': source, '更新時間': now,
    '送出時間': status === 'submitted' ? now : ''
  };
  ITEM_ORDER.forEach(function (k) {
    obj[ITEMS[k].name] = data.scores[k] === undefined ? '' : data.scores[k];
    obj[ITEMS[k].name + '-實例說明'] = data.examples[k] || '';
  });
  var headers = db.recTable.headers;
  var row = headers.map(function (h) { return obj.hasOwnProperty(h) ? safe_(obj[h]) : ''; });
  if (existing) db.recSheet.getRange(existing.row, 1, 1, headers.length).setValues([row]);
  else db.recSheet.appendRow(row);
}

function log_(me, action, detail) {
  try {
    var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.log);
    if (sh) sh.appendRow([timeStr_(new Date()), me.id, me.name, action, safe_(detail)]);
  } catch (err) {
    console.error(err);
  }
}

/* ───────────────────────── 小工具 ───────────────────────── */

function fail_(msg, code) {
  var e = new Error(msg);
  e.app = true;
  e.code = code;
  throw e;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) fail_('系統忙碌中，請稍後再試');
  try { return fn(); } finally { lock.releaseLock(); }
}

function ensureSheet_(ss, name, headers) {
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function toast_(msg) {
  try { SpreadsheetApp.getActiveSpreadsheet().toast(msg, '考核系統', 8); } catch (err) { console.log(msg); }
}

function str_(v) { return v === null || v === undefined ? '' : String(v).trim(); }
function text_(v) { return str_(v).slice(0, 3000); }
function normId_(v) { return str_(v).toUpperCase(); }
function normCode_(v) { return str_(v).toUpperCase().replace(/[^A-Z0-9]/g, ''); }
function truthy_(v) { return v === true || /^(TRUE|Y|YES|是|V|1)$/i.test(str_(v)); }
function round1_(n) { return Math.round(n * 10) / 10; }
function splitIds_(v) { return str_(v).split(/[,，、\s]+/).map(normId_).filter(String); }

function formKey_(v) {
  var s = str_(v);
  if (s === '主管') return 'manager';
  if (s === '一般') return 'staff';
  return 'none';
}

function dateStr_(v) {
  if (v instanceof Date && !isNaN(v.getTime())) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  var m = str_(v).match(/^(\d{2,4})\s*[-\/.年]\s*(\d{1,2})\s*[-\/.月]\s*(\d{1,2})/);
  if (!m) return '';
  var y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (y < 1911) y += 1911;                       // 民國年
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  return y + '-' + (mo < 10 ? '0' : '') + mo + '-' + (d < 10 ? '0' : '') + d;
}

function timeStr_(v) {
  if (v instanceof Date && !isNaN(v.getTime())) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd HH:mm');
  return str_(v);
}

function safe_(v) {
  // 避免以 = + - @ 開頭的文字被試算表當成公式
  return typeof v === 'string' && /^[=+\-@]/.test(v) ? "'" + v : v;
}

function randomCode_(len) {
  var alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  var out = '';
  while (out.length < len) {
    var hex = Utilities.getUuid().replace(/-/g, '');
    for (var i = 0; i + 1 < hex.length && out.length < len; i += 2) {
      if (i === 12 || i === 16) continue;          // UUID 版本位元不隨機
      out += alphabet[parseInt(hex.substr(i, 2), 16) % 32];
    }
  }
  return out;
}
