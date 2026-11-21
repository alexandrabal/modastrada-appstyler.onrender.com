// StyleScan server: static front end + search API + click tracking. No dependencies.
try { process.loadEnvFile(require('path').join(__dirname, 'settings.env')); } catch {}
const http = require('http');
const fs = require('fs');
const path = require('path');
const db = require('./db');
const { main: importFeeds } = require('./scripts/import');

const PORT = process.env.PORT || 3000;
const REFRESH_HOURS = +process.env.REFRESH_HOURS || 6;

const CUR = { uk: '£', es: '€', ro: 'lei ' };

function search(p) {
  const r = searchOnce(p);
  const words = (p.q || '').trim().split(/\s+/);
  if (!r.total && words.length > 1) return { ...searchOnce({ ...p, q: words.at(-1) }), broadened: words.at(-1) };
  return r;
}

function searchOnce(p) {
  const where = ['country = ?'], args = [p.country || 'uk'];
  const words = (p.q || '').toLowerCase().split(/\s+/).filter(Boolean);
  for (const w of words) { where.push('LOWER(title) LIKE ?'); args.push(`%${w}%`); }
  if (p.colour) { where.push('colour = ?'); args.push(p.colour.toLowerCase()); }
  if (p.gender) { where.push('gender = ?'); args.push(p.gender === 'men' ? 'm' : 'w'); }
  if (p.max) { where.push('price <= ?'); args.push(+p.max); }
  if (p.nextday === '1') where.push('next_day = 1');
  if (p.secondhand === '0') where.push('second_hand = 0');
  const rows = db.prepare(`SELECT id,merchant,title,colour,sizes,price,delivery_days,next_day,second_hand,image FROM products WHERE ${where.join(' AND ')} LIMIT 500`).all(...args);
  const score = r => r.price + r.delivery_days * 4;
  const sorters = { cheapest: (a, b) => a.price - b.price, fastest: (a, b) => a.delivery_days - b.delivery_days || a.price - b.price, best: (a, b) => score(a) - score(b) };
  const top = k => [...rows].sort(sorters[k])[0] || null;
  const list = [...rows].sort(sorters[p.sort] || sorters.best).slice(0, 60);
  return { currency: CUR[p.country] || '£', total: rows.length, best: top('best'), cheapest: top('cheapest'), fastest: top('fastest'), results: list };
}

const chat = require('./stylist')(search);
// AI question limit per visitor (IP address) per day. Stored in the database so restarts don't reset it.
const CHAT_LIMIT = +process.env.CHAT_LIMIT || 10;
db.exec('CREATE TABLE IF NOT EXISTS chat_quota (ip TEXT, day TEXT, n INTEGER, PRIMARY KEY (ip, day))');
const clientIp = req => (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;
const today = () => new Date().toISOString().slice(0, 10);
const used = ip => db.prepare('SELECT n FROM chat_quota WHERE ip = ? AND day = ?').get(ip, today())?.n || 0;
const bump = (ip, d) => db.prepare('INSERT INTO chat_quota (ip, day, n) VALUES (?, ?, ?) ON CONFLICT(ip, day) DO UPDATE SET n = MAX(0, n + ?)').run(ip, today(), Math.max(0, d), d);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon' };
const send = (res, code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body); };

// The whole catalogue for in-browser search, compact and gzipped; rebuilt after each import.
const zlib = require('zlib');
let catalogue = null;
function getCatalogue() {
  const n = db.prepare('SELECT COUNT(*) n, MAX(updated_at) t FROM products').get();
  if (!catalogue || catalogue.key !== n.n + n.t) {
    const rows = db.prepare('SELECT id,country,merchant,title,colour,price,delivery_days,second_hand,gender,image,item FROM products').all()
      .map(r => [r.id, r.country, r.merchant, r.title, r.colour, r.price, r.delivery_days, r.second_hand, '/go/' + encodeURIComponent(r.id), r.gender, r.image || '', r.item || '']);
    catalogue = { key: n.n + n.t, gz: zlib.gzipSync(JSON.stringify(rows)) };
  }
  return catalogue.gz;
}

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/products.json') {
    const gz = getCatalogue();
    if (/gzip/.test(req.headers['accept-encoding'] || '')) { res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Cache-Control': 'public, max-age=300' }); return res.end(gz); }
    return send(res, 200, zlib.gunzipSync(gz));
  }
  if (u.pathname === '/api/forecast') {
    const q = (u.searchParams.get('q') || '').trim().slice(0, 80);
    if (!q) return send(res, 400, JSON.stringify({ error: 'missing_place' }));
    require('./weather').forecast(q).then(r => send(res, r.error ? 404 : 200, JSON.stringify(r))).catch(() => send(res, 502, JSON.stringify({ error: 'forecast_unavailable' })));
    return;
  }
  if (u.pathname === '/api/search') return send(res, 200, JSON.stringify(search(Object.fromEntries(u.searchParams))));
  if (u.pathname === '/api/quota') return send(res, 200, JSON.stringify({ left: Math.max(0, CHAT_LIMIT - used(clientIp(req))), limit: CHAT_LIMIT }));
  if (u.pathname === '/api/chat' && req.method === 'POST') {
    const ip = clientIp(req);
    if (used(ip) >= CHAT_LIMIT) return send(res, 429, JSON.stringify({ reply: `You've used your ${CHAT_LIMIT} stylist questions for today. They reset tomorrow, and you can still browse colours, styles and prices.`, products: [], left: 0, limit: CHAT_LIMIT }));
    bump(ip, 1);
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e5) req.destroy(); });
    req.on('end', async () => {
      try { const r = await chat(JSON.parse(body)); if (r.failed) bump(ip, -1); send(res, 200, JSON.stringify({ ...r, left: Math.max(0, CHAT_LIMIT - used(ip)), limit: CHAT_LIMIT })); }
      catch (e) { bump(ip, -1); send(res, 500, JSON.stringify({ reply: 'Something went wrong. Please try again.', products: [] })); }
    });
    return;
  }
  if (u.pathname.startsWith('/go/')) { // affiliate redirect + click log
    const id = decodeURIComponent(u.pathname.slice(4));
    const row = db.prepare('SELECT url FROM products WHERE id = ?').get(id);
    if (!row) return send(res, 404, 'Product no longer available', 'text/plain');
    db.prepare('INSERT INTO clicks (product_id, at) VALUES (?, ?)').run(id, new Date().toISOString());
    res.writeHead(302, { Location: row.url }); return res.end();
  }
  if (u.pathname === '/api/stats') {
    const t = req.headers['x-admin-token'];
    if (!process.env.ADMIN_TOKEN || t !== process.env.ADMIN_TOKEN) return send(res, 401, '{"error":"unauthorised"}');
    return send(res, 200, JSON.stringify({
      products: db.prepare('SELECT COUNT(*) n FROM products').get().n,
      clicks7d: db.prepare("SELECT COUNT(*) n FROM clicks WHERE at > datetime('now','-7 days')").get().n,
      topMerchants: db.prepare('SELECT p.merchant, COUNT(*) clicks FROM clicks c JOIN products p ON p.id=c.product_id GROUP BY 1 ORDER BY 2 DESC LIMIT 10').all(),
    }));
  }
  const f = path.join(__dirname, 'public', u.pathname === '/' ? 'index.html' : path.normalize(u.pathname).replace(/^(\.\.[/\\])+/, ''));
  if (!f.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return send(res, 404, 'Not found', 'text/plain');
  send(res, 200, fs.readFileSync(f), TYPES[path.extname(f)] || 'application/octet-stream');
}).listen(PORT, () => console.log(`StyleScan running on http://localhost:${PORT}`));

// No real feeds yet: (re)load the demo data on every start. With real feeds: import now and refresh on a schedule.
const hasFeeds = !!(process.env.FEEDS || fs.existsSync(path.join(__dirname, 'feeds.json')));
if (!hasFeeds) process.argv.push('--sample');
importFeeds();
if (hasFeeds) setInterval(importFeeds, REFRESH_HOURS * 3600e3);
