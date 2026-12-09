// Local test server: serves the static site and runs gas/Code.gs (with mocks) at /exec.
// Usage: node dev/server.js  →  http://localhost:8787/?api=http://localhost:8787/exec
const http = require('http');
const fs = require('fs');
const path = require('path');
const { loadGas, seed } = require('./gas-mock');

const PORT = Number(process.env.PORT || 8787);
const ROOT = path.join(__dirname, '..');
const gas = loadGas();
seed(gas);

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/exec') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.method === 'OPTIONS') return res.end();
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      const out = gas.ctx.doPost({ postData: { contents: body || '{}' } }).getContent();
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(out);
    });
    return;
  }
  if (url.pathname === '/__as') {
    // dev only: /__as?id=HR&to=/print/T01/view  → logs in as a fake test account and opens that page (for headless print checks)
    const r = JSON.parse(gas.ctx.doPost({ postData: { contents: JSON.stringify({ action: 'login', id: url.searchParams.get('id') }) } }).getContent());
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.end(`<script>sessionStorage.setItem('dk_token', ${JSON.stringify(r.token || '')});${url.searchParams.get('opts') ? `sessionStorage.setItem('dk_print_opts', ${JSON.stringify(url.searchParams.get('opts'))});` : ''}location.replace('/?api=http://localhost:${PORT}/exec#' + ${JSON.stringify(url.searchParams.get('to') || '/')});</script>`);
  }
  if (url.pathname === '/__config') {
    // e.g. /__config?key=需要登入碼&value=true
    const row = gas.ss.getSheetByName('設定')._data.find(x => x[0] === url.searchParams.get('key'));
    if (row && url.searchParams.has('value')) {
      const v = url.searchParams.get('value');
      row[1] = v === 'true' ? true : v === 'false' ? false : v;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify(row || null));
  }
  if (url.pathname === '/__sheet') {
    const name = url.searchParams.get('name') || '評分';
    const sh = gas.ss.getSheetByName(name);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify(sh ? sh._data : null, null, 1));
  }
  let file = path.normalize(path.join(ROOT, url.pathname === '/' ? 'index.html' : url.pathname));
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.statusCode = 404;
    return res.end('not found');
  }
  res.setHeader('Content-Type', (TYPES[path.extname(file)] || 'text/plain') + '; charset=utf-8');
  fs.createReadStream(file).pipe(res);
}).listen(PORT, () => console.log(`dev server http://localhost:${PORT}/?api=http://localhost:${PORT}/exec`));
