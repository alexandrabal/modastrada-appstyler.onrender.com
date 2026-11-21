// SQLite via Node's built-in driver (Node 22.13+). No native dependencies.
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

const file = process.env.DB_PATH || path.join(__dirname, 'data', 'stylescan.db');
fs.mkdirSync(path.dirname(file), { recursive: true });
const db = new DatabaseSync(file);

db.exec(`
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  country TEXT NOT NULL,
  merchant TEXT NOT NULL,
  title TEXT NOT NULL,
  colour TEXT,
  sizes TEXT,
  price REAL NOT NULL,
  currency TEXT,
  delivery_days INTEGER,
  next_day INTEGER DEFAULT 0,
  second_hand INTEGER DEFAULT 0,
  image TEXT,
  url TEXT NOT NULL,
  feed TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_country_price ON products(country, price);
CREATE TABLE IF NOT EXISTS clicks (id INTEGER PRIMARY KEY, product_id TEXT, at TEXT);
`);

for (const c of ['gender TEXT', 'item TEXT']) { try { db.exec(`ALTER TABLE products ADD COLUMN ${c}`); } catch {} }
module.exports = db;
