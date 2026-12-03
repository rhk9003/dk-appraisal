(() => {
  'use strict';

  // ?api= override is only honoured on localhost, so a crafted link can't send logins elsewhere.
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  const qsApi = new URLSearchParams(location.search).get('api');
  const API_URL = (isLocal && qsApi) || (window.APP_CONFIG && window.APP_CONFIG.API_URL) || '';

  const KIND_LABEL = { self: '自評', initial: '初評', peer: '互評', final: '複評', view: '檢視' };
  const STATUS = { none: ['未填', 'gray'], draft: ['草稿', 'amber'], submitted: ['已送出', 'green'] };
  const app = document.getElementById('app');
  const state = { token: sessionStorage.getItem('dk_token') || '', data: null, dirty: false };

  /* ───────────── helpers ───────────── */

  const esc = s => String(s === null || s === undefined ? '' : s)
    .replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = v => (v === '' || v === null || v === undefined ? '' : String(v));
  const badge = (status, extra) => {
    const [label, color] = STATUS[status] || STATUS.none;
    return `<span class="badge ${color}">${label}${extra ? '・' + esc(extra) : ''}</span>`;
  };
  const pct = w => Math.round(w * 100) + '%';

  function toast(msg, type) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.className = 'show ' + (type || '');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => { el.className = ''; }, type === 'error' ? 6000 : 3000);
  }

  async function api(action, payload) {
    if (!API_URL) throw new Error('尚未設定後端網址（config.js 的 API_URL）');
    let res;
    try {
      res = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(Object.assign({ action, token: state.token }, payload || {}))
      });
    } catch (e) {
      throw new Error('連線失敗，請檢查網路後再試');
    }
    let j;
    try { j = await res.json(); } catch (e) { throw new Error('伺服器回應格式錯誤（' + res.status + '）'); }
    if (!j.ok) {
      if (j.code === 'AUTH') clearSession();
      const err = new Error(j.error || '發生錯誤');
      err.code = j.code;
      throw err;
    }
    return j;
  }

  function clearSession() {
    state.token = '';
    state.data = null;
    sessionStorage.removeItem('dk_token');
  }

  function refreshMe() {
    return api('me').then(r => { state.data = r.data; }).catch(() => {});
  }

  function seniority(from, to) {
    const P = s => { const [y, m, d] = String(s).split('-').map(Number); return Date.UTC(y, m - 1, d); };
    if (!from || !to) return '';
    const s = P(from), e = P(to);
    if (isNaN(s) || isNaN(e) || e < s) return '';
    const dim = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const add = (t, n) => {
      const d = new Date(t), m = d.getUTCMonth() + n;
      const y = d.getUTCFullYear() + Math.floor(m / 12), mm = ((m % 12) + 12) % 12;
      return Date.UTC(y, mm, Math.min(d.getUTCDate(), dim(y, mm)));
    };
    const sd = new Date(s), ed = new Date(e);
    let months = (ed.getUTCFullYear() - sd.getUTCFullYear()) * 12 + ed.getUTCMonth() - sd.getUTCMonth();
    if (add(s, months) > e) months--;
    const days = Math.round((e - add(s, months)) / 86400000);
    return `${Math.floor(months / 12)} 年 ${months % 12} 個月 ${days} 天`;
  }

  function today() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  /* ───────────── layout ───────────── */

  function shell(inner, opts) {
    opts = opts || {};
    const d = state.data;
    app.innerHTML = `
      <header class="topbar no-print">
        <a class="brand" href="#/"><span class="logo">DK</span><span class="brand-name">${esc(d ? d.config.name : '內勤考核系統')}</span></a>
        ${d ? `<nav>
          <a href="#/">我的評核</a>
          ${d.me.admin ? '<a href="#/admin">進度總覽</a>' : ''}
          <span class="who">${esc(d.me.name)}</span>
          <button class="linkbtn" data-act="logout">登出</button>
        </nav>` : ''}
      </header>
      <main class="${opts.wide ? 'wide' : ''}">${inner}</main>`;
    const lo = app.querySelector('[data-act=logout]');
    if (lo) lo.onclick = logout;
  }

  function loading() {
    shell('<p class="loading">載入中…</p>', { wide: true });
  }

  function renderError(e) {
    if (!state.token) return renderLogin(e.message);
    shell(`<section class="card"><h1>發生錯誤</h1><p class="error">${esc(e.message)}</p>
      <p><a class="btn" href="#/">回首頁</a> <button class="btn" data-act="retry">重試</button></p></section>`);
    app.querySelector('[data-act=retry]').onclick = route;
  }

  function logout() {
    if (state.dirty && !confirm('有尚未儲存的修改，確定要登出嗎？')) return;
    api('logout').catch(() => {});
    clearSession();
    state.dirty = false;
    location.hash = '#/';
    renderLogin();
  }

  /* ───────────── routing ───────────── */

  let lastHash = location.hash, skipHash = false;
  window.addEventListener('hashchange', () => {
    if (skipHash) { skipHash = false; return; }
    if (state.dirty && !confirm('有尚未儲存的修改，確定要離開嗎？')) {
      skipHash = true;
      location.hash = lastHash;
      return;
    }
    state.dirty = false;
    lastHash = location.hash;
    route();
  });
  window.addEventListener('beforeunload', e => {
    if (state.dirty) { e.preventDefault(); e.returnValue = ''; }
  });

  async function route() {
    if (!API_URL) return renderSetup();
    if (!state.token) return renderLogin();
    if (!state.data) {
      loading();
      try { state.data = (await api('me')).data; } catch (e) { return renderError(e); }
    }
    const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
    window.scrollTo(0, 0);
    if (parts[0] === 'form' && parts[1] && parts[2]) return renderForm(parts[1], parts[2]);
    if (parts[0] === 'print' && parts[1] && parts[2]) return renderPrint(parts[1], parts[2]);
    if (parts[0] === 'admin') return renderAdmin();
    return renderHome();
  }

  /* ───────────── setup / login ───────────── */

  function renderSetup() {
    shell(`<section class="card">
      <h1>尚未連接後端</h1>
      <p>請管理員依照 README 部署 Google Apps Script，並把網頁應用程式網址填進 <code>config.js</code> 的 <code>API_URL</code>。</p>
    </section>`);
  }

  function renderLogin(msg) {
    shell(`<div class="login-notice">很抱歉我沒有想到可能會有人有電腦使用障礙，但我也沒空做教學影片教你怎麼用手機跟電腦喔</div>
    <div class="login-video"><iframe src="https://www.youtube-nocookie.com/embed/bFgn8Lf11HA" title="適用於全年齡層的貼心電腦教學" loading="lazy" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe></div>
    <section class="card login">
      <h1>內勤考核系統</h1>
      <p class="muted">請輸入你的員工編號</p>
      <form id="loginForm">
        <label>員工編號<input name="empId" autocomplete="username" required autocapitalize="characters" placeholder="例如 A123"></label>
        <label id="codeRow" hidden>登入碼<input name="code" type="password" autocomplete="current-password"></label>
        <p class="error" id="loginErr">${esc(msg || '')}</p>
        <button class="btn primary block" type="submit">登入</button>
      </form>
      <p class="hint">無法登入請洽管理部人資單位。</p>
    </section>`);
    const form = document.getElementById('loginForm');
    form.elements.namedItem('empId').focus({ preventScroll: true }); // 不要捲走上方的公告和影片
    form.onsubmit = async e => {
      e.preventDefault();
      const btn = form.querySelector('button');
      btn.disabled = true;
      btn.textContent = '登入中…';
      try {
        const r = await api('login', { id: form.elements.namedItem('empId').value, code: form.elements.namedItem('code').value });
        state.token = r.token;
        state.data = r.data;
        sessionStorage.setItem('dk_token', r.token);
        route();
      } catch (err) {
        document.getElementById('loginErr').textContent = err.message;
        btn.disabled = false;
        btn.textContent = '登入';
        const codeRow = document.getElementById('codeRow');
        if (err.code === 'NEED_CODE' || !codeRow.hidden) {
          // 管理員在「設定」打勾「需要登入碼」時才會顯示登入碼欄位
          codeRow.hidden = false;
          form.closest('.card').querySelector('.muted').textContent = '請輸入員工編號與管理部發給你的登入碼';
          form.closest('.card').querySelector('.hint').textContent = '忘記登入碼請洽管理部人資單位。登入碼請勿告訴他人。';
          form.elements.namedItem('code').focus();
        }
      }
    };
  }

  /* ───────────── home ───────────── */

  function renderHome() {
    const d = state.data, c = d.config;
    const stages = ['self', 'peer', 'initial', 'final'].map(k => {
      const s = c.stages[k];
      return `<div class="stage ${s.open ? 'open' : ''}"><b>${esc(s.label)}</b><span>${esc(s.period)}</span><em>${s.open ? '開放中' : '未開放'}</em></div>`;
    }).join('');
    const groups = [
      ['self', '我的自評'],
      ['initial', '待我初評（直屬主管評分）'],
      ['peer', '待我互評（部門主管互評）'],
      ['final', '待我複評']
    ];
    let body = '';
    groups.forEach(([kind, title]) => {
      const list = d.tasks.filter(t => t.kind === kind);
      if (!list.length) return;
      const done = list.filter(t => t.status === 'submitted').length;
      body += `<section class="group"><h2>${title} <small>${done} / ${list.length} 已送出</small></h2>
        <div class="tasks">${list.map(taskCard).join('')}</div></section>`;
    });
    if (!body) body = '<p class="card empty">目前沒有需要你填寫的評核。</p>';
    shell(`<section class="intro">
        <h1>${esc(c.name)}</h1>
        <p class="muted">評定期間 ${esc(c.period)}</p>
        ${c.announcement ? `<p class="notice">${esc(c.announcement)}</p>` : ''}
        <div class="stages">${stages}</div>
      </section>${body}`);
  }

  function taskCard(t) {
    const f = state.data.forms[t.form];
    const waiting = t.kind !== 'self' && t.selfStatus !== 'submitted' ? '<span class="note">受評人尚未送出自評</span>' : '';
    const score = t.status !== 'none' && t.total !== '' ? t.total + ' 分' : '';
    return `<a class="task" href="#/form/${encodeURIComponent(t.evaluateeId)}/${t.kind}">
      <div class="task-main"><b>${esc(t.name)}</b><span class="muted">${esc(t.dept)}・${esc(t.title)}</span></div>
      <div class="task-meta"><span class="tag">${esc(f.label)}版</span>${waiting}${badge(t.status, score)}</div>
    </a>`;
  }

  /* ───────────── form ───────────── */

  function columnsFor(def, ev, records) {
    // Columns shown in the score table besides the user's own input.
    const cols = [];
    const add = (kind, evaluatorId, label, weight) => {
      const rec = records.find(r => r.kind === kind && (!evaluatorId || r.evaluatorId === evaluatorId));
      if (rec) cols.push({ kind, label, weight, rec, sub: kind === 'self' ? '' : rec.evaluatorName });
    };
    add('self', ev.id, '自評', def.weights.self);
    if (def.key === 'staff') records.filter(r => r.kind === 'initial').forEach(r => add('initial', r.evaluatorId, '初評', def.weights.initial));
    else ev.peers.forEach(p => add('peer', p.id, '互評', 0.1));
    records.filter(r => r.kind === 'final').forEach(r => add('final', r.evaluatorId, '複評', def.weights.final));
    return cols;
  }

  async function renderForm(evaluateeId, kind) {
    loading();
    let f;
    try { f = await api('getForm', { evaluateeId, kind }); } catch (e) { return renderError(e); }
    const d = state.data, ev = f.evaluatee, def = d.forms[ev.form];
    const mine = f.mine || { scores: {}, examples: {} };
    const editable = f.open;
    const dis = editable ? '' : 'disabled';
    const selfRec = kind === 'self' ? f.mine : f.context.find(r => r.kind === 'self');
    const refCols = kind === 'self' ? [] : columnsFor(def, ev, f.context);
    const myWeight = kind === 'peer' ? 0.1 : def.weights[kind];
    const submitted = mine.status === 'submitted';

    const hireDate = ev.hireDate || (selfRec && selfRec.hireDate) || '';
    const hireCell = kind === 'self' && !ev.hireDate && editable
      ? `<input type="date" id="hireDate" value="${esc(mine.hireDate || '')}" max="${today()}">`
      : esc(hireDate || '—');
    const tenure = (selfRec && selfRec.tenure) || '';
    const tenureCell = kind === 'self'
      ? `<div class="radios">${d.tenureOptions.map(o => `<label class="radio"><input type="radio" name="tenure" value="${esc(o)}" ${tenure === o ? 'checked' : ''} ${dis}> ${esc(o)}</label>`).join('')}</div>`
      : esc(tenure || '—');
    const base = d.config.tenureBase || today();

    const banners = [];
    if (!editable) banners.push(`<p class="banner gray">${KIND_LABEL[kind]}目前未開放，只能檢視。</p>`);
    if (kind !== 'self' && !selfRec) banners.push('<p class="banner amber">受評人還沒送出自評。你可以先填，自評送出後重新整理就看得到。</p>');
    if (mine.source === 'AI匯入' && mine.status === 'draft') banners.push('<p class="banner amber">這份草稿是 AI 從紙本謄寫的，請逐項核對後再送出。</p>');

    const head = `<tr>
        <th>評核項目（比重）</th><th class="crit">評分內容</th>
        ${refCols.map(c => `<th class="ref">${c.label} ${pct(c.weight)}${c.sub ? `<small>${esc(c.sub)}</small>` : ''}</th>`).join('')}
        <th class="mine">${KIND_LABEL[kind]} ${pct(myWeight)}<small>${kind === 'self' ? '' : '你的評分'}</small></th>
        <th class="ex">${kind === 'self' ? '實例說明（必填）' : '自評實例說明'}</th>
      </tr>`;
    const rows = def.items.map(it => {
      const v = mine.scores ? mine.scores[it.key] : '';
      const exCell = kind === 'self'
        ? `<td class="ex" data-label="實例說明（必填）"><textarea data-ex="${it.key}" rows="2" ${dis} placeholder="寫一個具體事例">${esc(mine.examples ? mine.examples[it.key] : '')}</textarea></td>`
        : `<td class="ex ro" data-label="自評實例說明">${esc((selfRec && selfRec.examples[it.key]) || '')}</td>`;
      return `<tr>
        <th class="item" scope="row"><b>【${esc(it.name)}】${it.max} 分</b><small>${esc(it.desc)}</small></th>
        <td class="crit">${esc(it.criteria)}</td>
        ${refCols.map(c => `<td class="ref" data-label="${c.label}${c.sub ? '（' + esc(c.sub) + '）' : ''}">${fmt(c.rec.scores[it.key])}</td>`).join('')}
        <td class="mine" data-label="${KIND_LABEL[kind]}（滿分 ${it.max}）"><div class="score">
          <input type="number" inputmode="decimal" min="0" max="${it.max}" step="0.5" data-score="${it.key}" value="${fmt(v)}" ${dis} aria-label="${esc(it.name)}分數">
          <span>/ ${it.max}</span></div></td>
        ${exCell}
      </tr>`;
    }).join('');
    const foot = `<tr class="sum">
        <th colspan="2">評分小計（滿分 100 分）</th>
        ${refCols.map(c => `<td class="ref" data-label="${c.label}小計">${fmt(c.rec.total)}</td>`).join('')}
        <td class="mine" data-label="我的小計"><b class="subtotal">0</b></td><td class="ex"></td>
      </tr>`;

    let back = '';
    if (kind === 'self') {
      back = `<div class="grid2">
        <div class="box"><h3>自評：未來半年的 ${def.planFields.map(x => x[1]).join(' ')}</h3>
          ${def.planFields.map(([key, label]) => `<label>${esc(label)}<textarea data-text="${key}" rows="4" ${dis}>${esc(mine[key] || '')}</textarea></label>`).join('')}
        </div>
        <div class="box"><h3>對公司的建議</h3><textarea data-text="suggestion" rows="10" ${dis}>${esc(mine.suggestion || '')}</textarea></div>
      </div>`;
    } else {
      const ro = (title, text) => `<div class="box ro"><h3>${esc(title)}</h3><p class="pre">${esc(text) || '<span class="muted">（未填）</span>'}</p></div>`;
      const parts = [];
      if (selfRec) {
        parts.push(ro('自評：未來半年的 ' + def.planFields.map(x => x[1]).join(' '),
          def.planFields.map(([key, label]) => label + '\n' + (selfRec[key] || '')).join('\n\n')));
        parts.push(ro('對公司的建議', selfRec.suggestion));
      }
      refCols.filter(c => c.kind !== 'self' && c.rec.comment).forEach(c => parts.push(ro(`${def.commentLabels[c.kind]}（${c.sub}）`, c.rec.comment)));
      const required = kind === 'final' ? '（選填）' : '（必填）';
      parts.push(`<div class="box mine-box"><h3>${esc(def.commentLabels[kind])}${required}</h3><textarea data-text="comment" rows="6" ${dis}>${esc(mine.comment || '')}</textarea></div>`);
      back = `<div class="grid2">${parts.join('')}</div>`;
    }

    shell(`
      <nav class="crumbs no-print"><a href="#/">← 回我的評核</a></nav>
      <section class="sheet">
        <h1 class="sheet-title">${esc(def.title)}<small>${KIND_LABEL[kind]}・${esc(def.label)}版</small></h1>
        ${banners.join('')}
        <table class="info">
          <tr><th>部門名稱</th><td>${esc(ev.dept)}</td><th>姓名</th><td>${esc(ev.name)}</td><th>職稱</th><td>${esc(ev.title)}</td></tr>
          <tr><th>到職日</th><td>${hireCell}</td><th>年資</th><td><span id="seniority">${esc(seniority(hireDate || mine.hireDate, base) || '—')}</span><small class="muted block">計至 ${esc(base)}</small></td>
            <th>擔任現職</th><td>${tenureCell}</td></tr>
        </table>
        <div class="table-wrap"><table class="scores">
          <thead>${head}</thead><tbody>${rows}</tbody><tfoot>${foot}</tfoot>
        </table></div>
        ${back}
      </section>
      <div class="actionbar no-print">
        <div class="total">小計 <b class="subtotal">0</b> / 100 ${badge(mine.status || 'none', mine.updatedAt ? '更新於 ' + mine.updatedAt : '')}</div>
        <div class="btns">
          ${editable ? '<button class="btn" data-act="import">紙本匯入（AI）</button>' : ''}
          <a class="btn" href="#/print/${encodeURIComponent(ev.id)}/${kind}">列印</a>
          ${editable && !submitted ? '<button class="btn" data-act="draft">儲存草稿</button>' : ''}
          ${editable ? `<button class="btn primary" data-act="submit">${submitted ? '更新送出' : '送出'}</button>` : ''}
        </div>
      </div>`, { wide: true });

    const recalc = () => {
      let sum = 0;
      app.querySelectorAll('[data-score]').forEach(i => {
        const n = Number(i.value);
        if (i.value !== '' && isFinite(n)) sum += n;
      });
      app.querySelectorAll('.subtotal').forEach(el => { el.textContent = Math.round(sum * 10) / 10; });
    };
    recalc();
    app.querySelector('.sheet').addEventListener('input', e => {
      state.dirty = true;
      if (e.target.matches('[data-score]')) recalc();
      if (e.target.id === 'hireDate') document.getElementById('seniority').textContent = seniority(e.target.value, base) || '—';
    });
    const act = (name, fn) => { const b = app.querySelector(`[data-act=${name}]`); if (b) b.onclick = fn; };
    act('draft', () => save(false));
    act('submit', () => save(true));
    act('import', () => openImport(def, ev, kind));

    async function save(submit) {
      const bad = [...app.querySelectorAll('[data-score]')].find(i => !i.checkValidity());
      if (bad) { bad.focus(); return toast('分數超出範圍，請檢查標紅的欄位', 'error'); }
      if (submit && !confirm(submitted ? '確定要更新已送出的內容嗎？' : '確定送出？開放期間內仍可修改。')) return;
      const btns = app.querySelectorAll('.actionbar button');
      btns.forEach(b => { b.disabled = true; });
      try {
        await api('save', { evaluateeId: ev.id, kind, data: collect(), submit });
        state.dirty = false;
        toast(submit ? '已送出' : '草稿已儲存', 'ok');
        const y = window.scrollY;
        await refreshMe();
        await renderForm(ev.id, kind);
        window.scrollTo(0, y);
      } catch (e) {
        toast(e.message, 'error');
        btns.forEach(b => { b.disabled = false; });
      }
    }
  }

  function collect() {
    const data = { scores: {}, examples: {} };
    app.querySelectorAll('[data-score]').forEach(i => { data.scores[i.dataset.score] = i.value === '' ? '' : Number(i.value); });
    app.querySelectorAll('[data-ex]').forEach(t => { data.examples[t.dataset.ex] = t.value; });
    app.querySelectorAll('[data-text]').forEach(t => { data[t.dataset.text] = t.value; });
    const tn = app.querySelector('input[name=tenure]:checked');
    if (tn) data.tenure = tn.value;
    const hd = document.getElementById('hireDate');
    if (hd) data.hireDate = hd.value;
    return data;
  }

  /* ───────────── paper import (AI) ───────────── */

  function buildPrompt(def) {
    const isMgr = def.key === 'manager';
    const cols = isMgr ? ['self', 'peer1', 'peer2', 'peer3', 'peer4', 'final'] : ['self', 'initial', 'final'];
    const nulls = Object.fromEntries(def.items.map(i => [i.key, null]));
    const skeleton = {
      form: def.key,
      header: { dept: null, name: null, title: null, hireDate: null, tenure: null },
      scores: Object.fromEntries(cols.map(c => [c, nulls])),
      examples: nulls,
      text: isMgr
        ? { plan: null, goals: null, suggestion: null, peerComment: null, finalComment: null }
        : { goals: null, plan: null, suggestion: null, initialComment: null, finalComment: null }
    };
    return [
      `你是表單謄寫助手。附件是 DK「${def.title}」紙本的照片（正反兩面）。`,
      '請把表上的手寫內容謄寫成下面格式的 JSON。只回覆 JSON 本身，不要加任何說明文字。',
      '',
      '規則：',
      '1. 看不清楚或空白的欄位填 null，不要猜。',
      '2. 分數只填數字。各項目代號與滿分：' + def.items.map(i => `${i.name}=${i.key}（滿分 ${i.max}）`).join('、') + '。',
      '3. 分數欄對應：' + (isMgr ? '自評→self、互評第 1～4 欄→peer1～peer4、複評→final' : '自評→self、初評→initial、複評→final') + '。',
      '4. examples 是每一項右邊的「實例說明」。',
      '5. header.hireDate 是到職日，格式 YYYY-MM-DD；寫民國年的話請換算成西元（民國年 + 1911）。',
      '6. header.tenure 是「擔任現職日」勾選的那一項，只能是：一年以上、半年至一年、三個月至半年、未滿三個月。',
      '7. 背面：' + (isMgr
        ? 'plan = 自評的「1. 工作計畫」、goals = 「2. 工作目標」、suggestion = 對公司的建議、peerComment = 互評建議、finalComment = 複評評語'
        : 'goals = 自評的「1. 目標設定」、plan = 「2. 工作計畫」、suggestion = 對公司的建議、initialComment = 初評評語、finalComment = 複評評語') + '。',
      '',
      'JSON 格式：',
      JSON.stringify(skeleton, null, 2)
    ].join('\n');
  }

  function parsePaper(text) {
    const t = String(text).trim();
    const a = t.indexOf('{'), b = t.lastIndexOf('}');
    if (a < 0 || b < a) throw new Error('找不到 JSON，請貼上 AI 回覆的完整內容');
    try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { throw new Error('JSON 格式有誤：' + e.message); }
  }

  function paperToData(paper, def, kind, column) {
    const all = paper.scores || {};
    const raw = all[column] || all[kind] || all[KIND_LABEL[kind]] || {};
    const pick = (obj, it) => (obj ? (obj[it.key] !== undefined ? obj[it.key] : obj[it.name]) : undefined);
    const scores = {}, examples = {};
    def.items.forEach(it => {
      const v = pick(raw, it);
      if (v !== undefined && v !== null && v !== '') scores[it.key] = v;
      const ex = pick(paper.examples, it);
      if (ex) examples[it.key] = ex;
    });
    const text = paper.text || {}, header = paper.header || {};
    const ck = { initial: 'initialComment', peer: 'peerComment', final: 'finalComment' }[kind];
    let comment = text[ck];
    if (comment && typeof comment === 'object') comment = comment[column];
    return { scores, examples, goals: text.goals, plan: text.plan, suggestion: text.suggestion, comment, tenure: header.tenure, hireDate: header.hireDate };
  }

  function applyData(data, def, kind) {
    let n = 0;
    def.items.forEach(it => {
      const input = app.querySelector(`[data-score="${it.key}"]`);
      if (input && data.scores[it.key] !== undefined) { input.value = data.scores[it.key]; n++; }
      const ex = app.querySelector(`[data-ex="${it.key}"]`);
      if (ex && data.examples[it.key]) ex.value = data.examples[it.key];
    });
    const setText = (key, v) => { const el = app.querySelector(`[data-text="${key}"]`); if (el && v) el.value = v; };
    if (kind === 'self') {
      ['goals', 'plan', 'suggestion'].forEach(k => setText(k, data[k]));
      const r = data.tenure && [...app.querySelectorAll('input[name=tenure]')].find(x => x.value === data.tenure);
      if (r) r.checked = true;
      const hd = document.getElementById('hireDate');
      if (hd && /^\d{4}-\d{2}-\d{2}$/.test(data.hireDate || '')) {
        hd.value = data.hireDate;
        hd.dispatchEvent(new Event('input', { bubbles: true }));
      }
    } else {
      setText('comment', data.comment);
    }
    app.querySelector('[data-score]').dispatchEvent(new Event('input', { bubbles: true }));
    state.dirty = true;
    return n;
  }

  function copy(text, btn) {
    const done = () => { const t = btn.textContent; btn.textContent = '已複製 ✓'; setTimeout(() => { btn.textContent = t; }, 1500); };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, () => fallback());
    else fallback();
    function fallback() {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      done();
    }
  }

  function openImport(def, ev, kind) {
    const peerPicker = kind === 'peer'
      ? `<label class="inline">你在紙本上填的是第幾欄互評？
          <select id="peerCol">${[1, 2, 3, 4].map(n => `<option value="peer${n}">第 ${n} 欄</option>`).join('')}</select></label>`
      : '';
    const modal = document.createElement('div');
    modal.className = 'modal no-print';
    modal.innerHTML = `<div class="dialog" role="dialog" aria-modal="true" aria-label="紙本匯入">
      <header><h2>紙本匯入：${esc(ev.name)} 的${KIND_LABEL[kind]}</h2><button class="x" data-close aria-label="關閉">×</button></header>
      ${peerPicker}
      <div class="tabs" role="tablist">
        <button class="tab active" data-tab="paste">方法一：貼上 AI 的回覆</button>
        <button class="tab" data-tab="direct">方法二：讓 AI 直接上傳</button>
      </div>
      <section data-pane="paste">
        <ol class="steps">
          <li>把已經手寫好的評核表<b>正反兩面</b>各拍一張清楚的照片。</li>
          <li>複製提示詞，連同照片一起傳給 ChatGPT、Claude 或 Gemini。
            <div><button class="btn" data-copy-prompt>複製提示詞</button></div></li>
          <li>把 AI 回覆的內容整段貼到下面，按「檢查內容」。</li>
        </ol>
        <textarea id="pasteBox" rows="7" placeholder="把 AI 的回覆貼在這裡（以 { 開頭的 JSON）"></textarea>
        <div id="preview"></div>
        <div class="row"><button class="btn" data-parse>檢查內容</button><button class="btn primary" data-apply disabled>帶入表單</button></div>
        <p class="hint">帶入後還沒存檔，請核對內容再按「儲存草稿」或「送出」。</p>
      </section>
      <section data-pane="direct" hidden>
        <p>如果你用的 AI 能自己上網送資料（例如 Claude Code、Claude 桌面版、ChatGPT Agent 模式），可以讓它直接上傳。AI 上傳的內容只會存成<b>草稿</b>，最後仍要由你回來核對、按送出。</p>
        <button class="btn primary" data-gen>產生 AI 上傳碼（2 小時內有效）</button>
        <div id="directOut"></div>
      </section>
    </div>`;
    document.body.appendChild(modal);
    const $ = sel => modal.querySelector(sel);
    const column = () => (kind === 'peer' ? $('#peerCol').value : kind);
    const close = () => modal.remove();
    $('[data-close]').onclick = close;
    modal.addEventListener('click', e => { if (e.target === modal) close(); });
    modal.querySelectorAll('[data-tab]').forEach(tab => {
      tab.onclick = () => {
        modal.querySelectorAll('[data-tab]').forEach(t => t.classList.toggle('active', t === tab));
        modal.querySelectorAll('[data-pane]').forEach(p => { p.hidden = p.dataset.pane !== tab.dataset.tab; });
      };
    });
    $('[data-copy-prompt]').onclick = e => copy(buildPrompt(def), e.target);

    let parsed = null;
    $('[data-parse]').onclick = () => {
      parsed = null;
      $('[data-apply]').disabled = true;
      const out = $('#preview');
      try {
        const paper = parsePaper($('#pasteBox').value);
        const data = paperToData(paper, def, kind, column());
        const warn = [];
        if (paper.form && paper.form !== def.key) warn.push(`AI 判斷這是「${paper.form === 'manager' ? '主管' : '一般'}版」表單，但這份評核是「${def.label}版」，請確認照片沒有拿錯。`);
        if (paper.header && paper.header.name && paper.header.name !== ev.name) warn.push(`紙本上的姓名是「${paper.header.name}」，這份評核是「${ev.name}」。`);
        const items = def.items.map(it => {
          const v = data.scores[it.key];
          const n = Number(v);
          const bad = v !== undefined && (!isFinite(n) || n < 0 || n > it.max);
          if (bad) warn.push(`${it.name} 的分數 ${v} 超出 0～${it.max}。`);
          return `<li class="${bad ? 'bad' : v === undefined ? 'miss' : ''}">${esc(it.name)}：<b>${v === undefined ? '（沒讀到）' : esc(v)}</b> / ${it.max}</li>`;
        }).join('');
        const filled = Object.keys(data.scores).length;
        const textNote = kind === 'self'
          ? `實例說明 ${Object.keys(data.examples).length} 項、未來計畫 ${data.goals || data.plan ? '有' : '無'}、對公司建議 ${data.suggestion ? '有' : '無'}`
          : `${def.commentLabels[kind]} ${data.comment ? '有' : '無'}`;
        out.innerHTML = `${warn.map(w => `<p class="banner amber">${esc(w)}</p>`).join('')}
          <p>讀到 <b>${filled}</b> / ${def.items.length} 項分數；${textNote}。</p><ul class="preview-list">${items}</ul>`;
        if (!filled && !data.comment && !Object.keys(data.examples).length) throw new Error(`在「${KIND_LABEL[kind]}」欄沒有讀到內容，請確認欄位或重新請 AI 謄寫。`);
        parsed = data;
        $('[data-apply]').disabled = false;
      } catch (e) {
        out.innerHTML += `<p class="error">${esc(e.message)}</p>`;
      }
    };
    $('[data-apply]').onclick = () => {
      if (!parsed) return;
      const n = applyData(parsed, def, kind);
      close();
      toast(`已帶入 ${n} 項分數，請逐項核對後再儲存`, 'ok');
    };

    $('[data-gen]').onclick = async e => {
      e.target.disabled = true;
      try {
        const r = await api('aiCode', { evaluateeId: ev.id, kind, column: column() });
        const prompt = [
          `請幫我把附上的紙本評核表照片謄寫後，直接上傳到 DK 內勤考核系統。`,
          '',
          '做法：',
          '1. 依照下方「謄寫規則」把照片內容整理成 JSON，下面稱為 paper。',
          '2. 用 HTTP POST 送出：',
          `   網址：${API_URL}`,
          '   標頭：Content-Type: text/plain;charset=utf-8',
          `   內容：{"action":"aiUpload","code":"${r.code}","paper": <paper>}`,
          '   這個網址會轉址，請跟著轉址（curl 要加 -L）。',
          '3. 把伺服器回應裡的 message 和 warnings 告訴我。',
          '',
          `上傳碼 ${r.code} 在 ${r.minutes} 分鐘內有效，只能上傳「${ev.name}」的${KIND_LABEL[kind]}${kind === 'peer' ? `（紙本第 ${column().slice(-1)} 欄）` : ''}，上傳後會存成草稿。`,
          '',
          '──── 謄寫規則 ────',
          buildPrompt(def)
        ].join('\n');
        $('#directOut').innerHTML = `<p>把下面整段連同照片交給 AI。完成後回到這頁按重新整理，就會看到 AI 存的草稿。</p>
          <textarea readonly rows="10" id="directPrompt">${esc(prompt)}</textarea>
          <div class="row"><button class="btn" data-copy-direct>複製</button></div>`;
        $('[data-copy-direct]').onclick = ev2 => copy(prompt, ev2.target);
      } catch (err) {
        toast(err.message, 'error');
        e.target.disabled = false;
      }
    };
  }

  /* ───────────── print ───────────── */

  async function renderPrint(evaluateeId, kind) {
    loading();
    let f;
    try { f = await api('getForm', { evaluateeId, kind }); } catch (e) { return renderError(e); }
    const d = state.data, ev = f.evaluatee, def = d.forms[ev.form];
    const all = f.context.concat(f.mine ? [f.mine] : []);
    const find = (k, id) => all.find(r => r.kind === k && (!id || r.evaluatorId === id));
    const self = find('self', ev.id);
    const cols = [{ label: '自評', w: '20%', rec: self }];
    if (def.key === 'staff') cols.push({ label: '初評', w: '40%', rec: ev.initial && find('initial', ev.initial.id), who: ev.initial });
    else for (let i = 0; i < def.peerSlots; i++) {
      const p = ev.peers[i];
      cols.push({ label: '互評', w: '10%', rec: p && find('peer', p.id), who: p, peer: true });
    }
    cols.push({ label: '複評', w: '40%', rec: find('final', ev.final.id), who: ev.final });
    const cell = (rec, key) => (rec ? fmt(key === 'total' ? rec.total : rec.scores[key]) : '');
    const draftMark = rec => (rec && rec.status === 'draft' ? '<small>(草稿)</small>' : '');
    const hireDate = ev.hireDate || (self && self.hireDate) || '';
    const tenure = (self && self.tenure) || '';
    const box = (on, label) => `<span class="cb">${on ? '☑' : '☐'}</span>${label}`;
    const peersHead = def.key === 'manager';

    const sign = (rec, who) => rec && rec.status === 'submitted'
      ? `<div class="sig">${esc(rec.evaluatorName)}<small>${esc(rec.submittedAt)} 線上送出</small></div>`
      : `<div class="sig muted">${esc(who && who.name ? who.name : '')}</div>`;
    const comments = (k) => all.filter(r => r.kind === k && r.comment)
      .map(r => (k === 'peer' ? `【${esc(r.evaluatorName)}】` : '') + esc(r.comment)).join('\n\n');

    shell(`
      <div class="print-tools no-print">
        <a class="btn" href="javascript:history.back()">← 返回</a>
        <button class="btn primary" data-act="print">列印 / 存成 PDF</button>
        <span class="muted">只會印出你有權限看到的欄位</span>
      </div>
      <div class="paper">
        <div class="page">
          <div class="p-head"><div class="p-logo">DK<small>DR.KAO</small></div><h1>${esc(def.title)}</h1></div>
          <table class="p-table p-info">
            <tr><th>部門名稱</th><td>${esc(ev.dept)}</td><th>姓名</th><td>${esc(ev.name)}</td><th>職稱</th><td colspan="2">${esc(ev.title)}</td></tr>
            <tr><th>到職日</th><td>${esc(hireDate.replace(/-/g, ' / '))}</td><th>年資</th><td>${esc(seniority(hireDate, d.config.tenureBase || today()))}</td>
              <th>擔任<br>現職日</th><td colspan="2" class="tenure">${d.tenureOptions.map(o => box(tenure === o, o)).join(' ')}</td></tr>
          </table>
          <table class="p-table p-scores">
            <tr class="band"><th colspan="${4 + cols.length}">評核內容</th></tr>
            <tr class="band"><th rowspan="${peersHead ? 1 : 1}">評核項目（比重）</th><th>評分內容</th>
              <th>自評</th>${peersHead ? `<th colspan="${def.peerSlots}">互評</th>` : '<th>初評</th>'}<th>複評</th><th>實例說明（必填）</th></tr>
            <tr class="band"><th>分數配比</th><th></th>${cols.map(c => `<th>${c.w}</th>`).join('')}<th></th></tr>
            ${def.items.map(it => `<tr>
              <td class="p-item"><b>【${esc(it.name)}】<u>${it.max} 分</u></b><small>${esc(it.desc)}</small></td>
              <td class="p-crit">${esc(it.criteria)}</td>
              ${cols.map(c => `<td class="p-num">${cell(c.rec, it.key)}</td>`).join('')}
              <td class="p-ex">${esc(self ? self.examples[it.key] : '')}</td></tr>`).join('')}
            <tr class="band"><th colspan="2">評分小計（滿分 100 分）</th>${cols.map(c => `<th class="p-num">${cell(c.rec, 'total')}${draftMark(c.rec)}</th>`).join('')}<th></th></tr>
          </table>
          <p class="p-foot">表單編號：DKH015(A4 雙面)_2022.11　・　線上考核系統列印 ${esc(today())}</p>
        </div>
        <div class="page">
          <div class="p-head"><div class="p-logo">DK<small>DR.KAO</small></div><h1>${esc(def.title)}</h1></div>
          <div class="p-boxes">
            <div><h3>自評：（未來半年的 ${def.planFields.map(x => x[1]).join(' ')}）</h3>
              <p class="pre">${self ? def.planFields.map(([k, l]) => esc(l) + '\n' + esc(self[k])).join('\n\n') : ''}</p></div>
            <div><h3>對公司的建議：</h3><p class="pre">${esc(self ? self.suggestion : '')}</p></div>
            <div><h3>${def.key === 'staff' ? '初評評語' : '互評建議'}：</h3><p class="pre">${comments(def.key === 'staff' ? 'initial' : 'peer')}</p></div>
            <div><h3>複評評語：</h3><p class="pre">${comments('final')}</p></div>
          </div>
          <table class="p-table p-sign">
            <tr><th>核　准（董事長）</th><th>複　評</th>
              <th colspan="${def.key === 'staff' ? 1 : def.peerSlots}">${def.key === 'staff' ? '初　評（直屬主管）' : '互　評（各部門主管）'}</th><th>受評人</th></tr>
            <tr><td></td><td>${sign(find('final', ev.final.id), ev.final)}</td>
              ${cols.filter(c => c.label === '初評' || c.peer).map(c => `<td>${sign(c.rec, c.who)}</td>`).join('')}
              <td>${self && self.status === 'submitted' ? `<div class="sig">${esc(ev.name)}<small>${esc(self.submittedAt)} 線上送出</small></div>` : ''}</td></tr>
          </table>
          <p class="p-foot">表單編號：DKH015(A4 雙面)_2022.11</p>
        </div>
      </div>`, { wide: true });
    app.querySelector('[data-act=print]').onclick = () => window.print();
  }

  /* ───────────── admin ───────────── */

  async function renderAdmin() {
    loading();
    let rows;
    try { rows = (await api('admin')).rows; } catch (e) { return renderError(e); }
    const depts = [...new Set(rows.map(r => r.dept))];
    const cell = x => (x ? badge(x.status, x.status === 'submitted' ? x.total : '') + `<small class="muted block">${esc(x.name)}</small>` : '—');
    const middle = r => (r.form === 'staff'
      ? cell(r.initial)
      : `<span class="badge ${r.peerDone === r.peers.length && r.peers.length ? 'green' : r.peerDone ? 'amber' : 'gray'}">${r.peerDone} / ${r.peers.length}${r.peerAvg !== '' ? '・平均 ' + r.peerAvg : ''}</span>
         <small class="muted block">${r.peers.map(p => p.status === 'submitted' ? '<span class="done">' + esc(p.name) + '</span>' : esc(p.name)).join('、') || '（未設定互評人）'}</small>`);
    const stat = {
      total: rows.length,
      self: rows.filter(r => r.self.status === 'submitted').length,
      done: rows.filter(r => r.complete).length
    };

    shell(`
      <section class="intro"><h1>進度總覽</h1>
        <div class="stats">
          <div><b>${stat.total}</b><span>受評人數</span></div>
          <div><b>${stat.self}</b><span>自評已送出</span></div>
          <div><b>${stat.done}</b><span>全部完成</span></div>
        </div>
        <div class="filters no-print">
          <select id="fDept"><option value="">全部部門</option>${depts.map(x => `<option>${esc(x)}</option>`).join('')}</select>
          <select id="fStatus"><option value="">全部狀態</option><option value="todo">未完成</option><option value="done">已完成</option></select>
          <button class="btn" data-act="csv">下載 CSV</button>
          <button class="btn" data-act="reload">重新整理</button>
        </div>
      </section>
      <div class="table-wrap"><table class="admin">
        <thead><tr><th>部門</th><th>姓名</th><th>職稱</th><th>表單</th><th>自評 20%</th><th>初評 40% / 互評 40%</th><th>複評 40%</th><th>加權總分</th><th></th></tr></thead>
        <tbody>${rows.map(r => `<tr data-dept="${esc(r.dept)}" data-done="${r.complete ? 'done' : 'todo'}">
          <td>${esc(r.dept)}</td><td><b>${esc(r.name)}</b><small class="muted block">${esc(r.id)}</small></td><td>${esc(r.title)}</td>
          <td>${esc(r.formLabel)}</td><td>${cell(r.self)}</td><td>${middle(r)}</td><td>${cell(r.final)}</td>
          <td class="num">${r.weighted !== '' ? `<b>${r.weighted}</b>` : '<span class="muted">—</span>'}</td>
          <td><a class="btn small" href="#/print/${encodeURIComponent(r.id)}/view">查看</a></td></tr>`).join('')}</tbody>
      </table></div>
      <p class="hint">加權總分要等所有評核都送出才會出現。試算表選單「考核系統 → 更新總表」可以把這份結果寫進「總表」工作表。</p>`, { wide: true });

    const filter = () => {
      const dept = document.getElementById('fDept').value, st = document.getElementById('fStatus').value;
      app.querySelectorAll('table.admin tbody tr').forEach(tr => {
        tr.hidden = (dept && tr.dataset.dept !== dept) || (st && tr.dataset.done !== st);
      });
    };
    document.getElementById('fDept').onchange = filter;
    document.getElementById('fStatus').onchange = filter;
    app.querySelector('[data-act=reload]').onclick = renderAdmin;
    app.querySelector('[data-act=csv]').onclick = () => {
      const s = x => (x && x.status === 'submitted' ? x.total : x && x.status === 'draft' ? '草稿' : '');
      const lines = [['員工編號', '姓名', '部門', '職稱', '表單', '自評', '初評', '互評平均', '互評進度', '複評', '加權總分', '狀態']]
        .concat(rows.map(r => [r.id, r.name, r.dept, r.title, r.formLabel, s(r.self), r.initial ? s(r.initial) : '',
          r.peerAvg, r.form === 'manager' ? `${r.peerDone}/${r.peers.length}` : '', s(r.final), r.weighted, r.complete ? '完成' : '進行中']));
      const csv = '﻿' + lines.map(l => l.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      a.download = `考核進度_${today()}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
    };
  }

  route();
})();
