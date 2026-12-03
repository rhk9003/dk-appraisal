// Loads gas/Code.gs into a sandbox with minimal in-memory mocks of the
// Apps Script services it uses, so the real backend code can run locally.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

// Any formatting call we don't model (setFontWeight, insertCheckboxes, ...) is a chainable no-op.
function chainable(target) {
  return new Proxy(target, {
    get(t, prop) {
      if (prop in t) return t[prop];
      if (prop === 'then') return undefined;
      return () => chainable({});
    }
  });
}

function makeSheet(name, ss) {
  const s = { name, data: [] };
  const width = () => Math.max(0, ...s.data.map(r => r.length));
  const store = v => (typeof v === 'string' && v.startsWith("'") ? v.slice(1) : v);
  const range = (r, c, nr = 1, nc = 1) => chainable({
    getValues() {
      const out = [];
      for (let i = 0; i < nr; i++) {
        const row = [];
        for (let j = 0; j < nc; j++) {
          const v = (s.data[r - 1 + i] || [])[c - 1 + j];
          row.push(v === undefined ? '' : v);
        }
        out.push(row);
      }
      return out;
    },
    setValues(vals) {
      vals.forEach((row, i) => row.forEach((v, j) => {
        while (s.data.length < r + i) s.data.push([]);
        s.data[r - 1 + i][c - 1 + j] = store(v);
      }));
      return range(r, c, nr, nc);
    },
    setValue(v) { return this.setValues([[v]]); },
    clearContent() {
      for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) if (s.data[r - 1 + i]) s.data[r - 1 + i][c - 1 + j] = '';
      return range(r, c, nr, nc);
    }
  });
  return chainable({
    getName: () => name,
    getDataRange: () => range(1, 1, Math.max(1, s.data.length), Math.max(1, width())),
    getRange: (r, c, nr, nc) => range(r, c, nr, nc),
    getLastRow: () => s.data.length,
    getLastColumn: () => width(),
    appendRow(row) { s.data.push(row.map(store)); },
    _data: s.data,
    _set(rows) { s.data.length = 0; rows.forEach(r => s.data.push(r.slice())); }
  });
}

function createSpreadsheet() {
  const sheets = new Map();
  const ss = chainable({
    getSheetByName: n => sheets.get(n) || null,
    insertSheet: n => { const sh = makeSheet(n, ss); sheets.set(n, sh); return sh; },
    getSheets: () => [...sheets.values()],
    deleteSheet: sh => sheets.delete(sh.getName()),
    toast: () => {}
  });
  return ss;
}

function createCache() {
  const m = new Map();
  return {
    get(k) { const e = m.get(k); if (!e) return null; if (e.exp < Date.now()) { m.delete(k); return null; } return e.v; },
    put(k, v, sec = 600) { m.set(k, { v: String(v), exp: Date.now() + sec * 1000 }); },
    remove(k) { m.delete(k); }
  };
}

function formatDate(d, tz, fmt) {
  // Format in Asia/Taipei (UTC+8) regardless of host timezone.
  const t = new Date(d.getTime() + 8 * 3600 * 1000);
  const p = n => String(n).padStart(2, '0');
  return fmt
    .replace('yyyy', t.getUTCFullYear()).replace('MM', p(t.getUTCMonth() + 1)).replace('dd', p(t.getUTCDate()))
    .replace('HH', p(t.getUTCHours())).replace('mm', p(t.getUTCMinutes()));
}

function loadGas() {
  const ss = createSpreadsheet();
  const cache = createCache();
  const ctx = {
    console,
    SpreadsheetApp: chainable({
      getActiveSpreadsheet: () => ss,
      getUi: () => chainable({}),
      newDataValidation: () => chainable({})
    }),
    CacheService: { getScriptCache: () => cache },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock() {}, releaseLock() {} }) },
    Utilities: { getUuid: () => crypto.randomUUID(), formatDate },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: content => ({ content, setMimeType() { return this; }, getContent() { return content; } })
    }
  };
  vm.createContext(ctx);
  const code = fs.readFileSync(path.join(__dirname, '..', 'gas', 'Code.gs'), 'utf8');
  vm.runInContext(code, ctx, { filename: 'Code.gs' });
  const call = body => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(body) } }).getContent());
  return { ctx, ss, cache, call };
}

// Fake people for local testing only (not the real roster).
function seed(gas) {
  gas.ctx.setupSheets();
  const people = gas.ss.getSheetByName('人員');
  const H = ['員工編號', '姓名', '部門', '職稱', '到職日', '表單', '初評人', '互評人', '複評人', '管理員', '登入碼', '備註'];
  people._set([
    H,
    ['T01', '王小明', '行銷部', '專員', '2021-03-15', '一般', 'T10', '', 'GM', '', 'AAAA1111', ''],
    ['T02', '林小華', '行銷部', '設計專員', '', '一般', 'T10', '', 'GM', '', 'AAAA2222', ''],
    // Sheets hands dates back as Date objects; build it inside the sandbox realm so instanceof works.
    ['T03', '張小美', '財會部', '專員', vm.runInContext('new Date("2024-01-31T00:00:00+08:00")', gas.ctx), '一般', 'T11', '', 'GM', '', 'AAAA3333', ''],
    ['T10', '陳經理', '行銷部', '經理', '2015-06-01', '主管', '', 'T11,T12', 'GM', '', 'BBBB1010', ''],
    ['T11', '李經理', '財會部', '經理', '2018-09-10', '主管', '', 'T10,T12', 'GM', '', 'BBBB1111', ''],
    ['T12', '吳經理', '電商部', '經理', '2019-02-20', '主管', '', 'T10,T11', 'GM', '', 'BBBB1212', ''],
    ['GM', '測試總經理', '總經理室', '總經理', '', '不受評', '', '', '', '', 'CCCCGMGM', ''],
    ['HR', '測試人資', '管理部', '人資專員', '2020-01-01', '不受評', '', '', '', true, 'DDDDHRHR', '']
  ]);
}

module.exports = { loadGas, seed };
