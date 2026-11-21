// Imports affiliate product feeds (CSV) into the database.
// Usage: node scripts/import.js            -> imports every feed in FEEDS (env) or feeds.json
//        node scripts/import.js --sample   -> imports data/sample-feed.csv (demo data)
// Column names from Awin, Rakuten and CJ feeds are recognised automatically.
const fs = require('fs');
const path = require('path');
const db = require('../db');

const ALIASES = {
  id: ['aw_product_id', 'product_id', 'id', 'sku', 'merchant_product_id'],
  merchant: ['merchant_name', 'advertiser_name', 'program_name', 'brand_name', 'merchant'],
  title: ['product_name', 'name', 'title'],
  colour: ['colour', 'color', 'fashion:colour', 'custom_1'],
  sizes: ['fashion:size', 'size', 'sizes'],
  price: ['search_price', 'sale_price', 'price', 'store_price'],
  currency: ['currency', 'currency_code'],
  delivery: ['delivery_time', 'delivery_days', 'shipping_time'],
  image: ['merchant_image_url', 'aw_image_url', 'image_url', 'imageurl', 'image_link'],
  url: ['aw_deep_link', 'click_url', 'buy_url', 'link', 'deeplink', 'url'],
  condition: ['condition', 'product_condition'],
  gender: ['gender', 'fashion:suitable_for', 'suitable_for', 'department', 'category_name', 'merchant_category'],
};

function parseCSV(text) {
  const rows = []; let row = [], cell = '', q = false;
  const sep = (text.split('\n')[0].match(/\t/g) || []).length > (text.split('\n')[0].match(/,/g) || []).length ? '\t' : ',';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift().map(h => h.trim().toLowerCase());
  return rows.filter(r => r.length > 1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] || '').trim()])));
}

// Feed colours vary ("Navy Blue", "Ecru", "Bottle Green"): map them to the app's standard names.
const COLOURS = [['rose gold', /rose gold/], ['gold', /\bgold/], ['silver', /silver/], ['tan', /\btan\b/], ['light blue', /light blue|pale blue|sky|powder|baby blue|ice/], ['off-white', /off.?white|ecru|ivory/], ['navy', /navy/], ['burgundy', /burgundy|wine|oxblood|maroon/],
  ['olive', /olive/], ['khaki', /khaki/], ['sage', /sage/], ['teal', /teal|petrol/], ['camel', /camel/], ['rust', /rust|copper|terracotta/], ['mustard', /mustard|ochre/],
  ['coral', /coral/], ['orange', /orange/], ['cream', /cream|oat/], ['beige', /beige|stone|sand|nude/], ['brown', /brown|chocolate|chestnut/], ['lilac', /lilac|lavender/],
  ['purple', /purple|plum|aubergine/], ['pink', /pink|rose|blush/], ['red', /red|raspberry/], ['green', /green|emerald|forest/], ['blue', /blue|cobalt|denim/],
  ['grey', /grey|gray|charcoal/], ['black', /black/], ['white', /white/]];
const stdColour = t => (COLOURS.find(([, re]) => re.test(String(t).toLowerCase())) || [''])[0];
const genderOf = (r, title) => { const t = (pick(r, 'gender') + ' ' + title).toLowerCase(); return /\b(women|womens|women's|ladies|female|woman)\b/.test(t) ? 'w' : /\b(men|mens|men's|male|man)\b/.test(t) ? 'm' : 'w'; };
const pick = (r, k) => { for (const a of ALIASES[k]) if (r[a]) return r[a]; return ''; };

function importRows(rows, { country, feed, nextDay = [], secondHand = [] }) {
  const ins = db.prepare(`INSERT OR REPLACE INTO products
    (id,country,merchant,title,colour,sizes,price,currency,delivery_days,next_day,second_hand,image,url,feed,updated_at,gender,item)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const now = new Date().toISOString(); let n = 0;
  db.exec('BEGIN');
  for (const r of rows) {
    const price = parseFloat(pick(r, 'price').replace(/[^\d.]/g, ''));
    const url = pick(r, 'url'), title = pick(r, 'title');
    if (!price || !url || !title) continue;
    const merchant = pick(r, 'merchant') || 'Unknown';
    const days = parseInt(pick(r, 'delivery').match(/\d+/)?.[0] || '4', 10);
    const cond = pick(r, 'condition').toLowerCase();
    const colour = stdColour(pick(r, 'colour') || title);
    const item = title.replace(/^men's /i, '').toLowerCase().startsWith(colour + ' ') ? title.replace(/^men's /i, '').slice(colour.length + 1).toLowerCase() : title.toLowerCase();
    ins.run(
      `${feed}:${pick(r, 'id') || url}`, r.country || country, merchant, title, colour, pick(r, 'sizes'),
      price, pick(r, 'currency'), days,
      (days <= 1 || nextDay.includes(merchant)) ? 1 : 0,
      (/used|pre-?owned|second/.test(cond) || secondHand.includes(merchant)) ? 1 : 0,
      pick(r, 'image'), url, feed, now, r.g || genderOf(r, title), item);
    n++;
  }
  db.exec('COMMIT');
  // Drop products from this feed that were not in the latest file (sold out / removed).
  db.prepare('DELETE FROM products WHERE feed = ? AND updated_at < ?').run(feed, now);
  return n;
}

async function loadFeed(f) {
  if (f.url.endsWith('.json')) { // demo data: [id,country,merchant,title,colour,price,days,secondHand,url,gender]
    const rows = JSON.parse(fs.readFileSync(path.resolve(f.url), 'utf8')).map(([id, country, merchant, title, colour, price, days, sh, url, g]) =>
      ({ id, country, merchant_name: merchant, product_name: title, colour, search_price: String(price), delivery_time: days + ' days', aw_deep_link: url, condition: sh ? 'used' : 'new', g }));
    return importRows(rows, f);
  }
  const text = f.url.startsWith('http') ? await (await fetch(f.url)).text() : fs.readFileSync(path.resolve(f.url), 'utf8');
  return importRows(parseCSV(text), f);
}

async function main() {
  let feeds;
  if (process.argv.includes('--sample')) feeds = [{ url: path.join(__dirname, '..', 'data', 'sample-products.json'), feed: 'sample', country: 'uk' }];
  else if (process.env.FEEDS) feeds = JSON.parse(process.env.FEEDS);
  else if (fs.existsSync(path.join(__dirname, '..', 'feeds.json'))) feeds = require('../feeds.json');
  else { console.error('No feeds configured. Add feeds.json or set FEEDS, or run with --sample.'); process.exit(1); }
  for (const f of feeds) {
    try { console.log(`${f.feed}: imported ${await loadFeed(f)} products`); }
    catch (e) { console.error(`${f.feed}: failed - ${e.message}`); }
  }
}

if (require.main === module) main();
module.exports = { main, parseCSV, importRows };
