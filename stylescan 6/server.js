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
const quota = new Map(), CHAT_LIMIT = +process.env.CHAT_LIMIT || 20;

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
  if (u.pathname === '/api/search') return send(res, 200, JSON.stringify(search(Object.fromEntries(u.searchParams))));
  if (u.pathname === '/api/chat' && req.method === 'POST') {
    const ip = req.headers['x-forwarded-for']?.split(',')[0] || req.socket.remoteAddress, day = new Date().toDateString();
    const q = quota.get(ip); if (!q || q.day !== day) quota.set(ip, { day, n: 0 });
    if (++quota.get(ip).n > CHAT_LIMIT) return send(res, 429, JSON.stringify({ reply: `You've reached today's limit of ${CHAT_LIMIT} stylist messages. You can still browse and compare prices.`, products: [] }));
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e5) req.destroy(); });
    req.on('end', async () => {
      try { send(res, 200, JSON.stringify(await chat(JSON.parse(body)))); }
      catch (e) { send(res, 500, JSON.stringify({ reply: 'Something went wrong. Please try again.', products: [] })); }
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
