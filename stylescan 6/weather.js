// Live 10-day forecast for StyleScan.
// Forecast: MET Norway Locationforecast (free incl. commercial use; credit "MET Norway", CC BY 4.0; identify the app).
// Place search: OpenStreetMap Nominatim (free for light use; credit "© OpenStreetMap contributors"; max 1 request/second).
const UA = `StyleScan/1.0 (${process.env.CONTACT_EMAIL || 'set CONTACT_EMAIL in Render'})`;
const cache = new Map(); // key -> { t, v }
const cached = async (key, ttl, fn) => { const c = cache.get(key); if (c && Date.now() - c.t < ttl) return c.v; const v = await fn(); cache.set(key, { t: Date.now(), v }); return v; };
let lastGeo = 0;
async function geocode(q) {
  return cached('geo:' + q.toLowerCase(), 7 * 864e5, async () => {
    const wait = 1100 - (Date.now() - lastGeo); if (wait > 0) await new Promise(r => setTimeout(r, wait)); lastGeo = Date.now();
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(q)}`, { headers: { 'User-Agent': UA, 'Accept-Language': 'en' } });
    const j = await r.json(); if (!j[0]) return null;
    return { name: j[0].name || q, label: j[0].display_name.split(',').slice(0, 2).join(','), lat: (+j[0].lat).toFixed(3), lon: (+j[0].lon).toFixed(3) };
  });
}
const SYM = s => /thunder/.test(s) ? ['⛈️', 'Thunderstorms'] : /snow/.test(s) ? ['❄️', 'Snow'] : /sleet/.test(s) ? ['🌨️', 'Sleet'] : /heavyrain/.test(s) ? ['🌧️', 'Heavy rain'] : /rain/.test(s) ? ['🌦️', 'Rain'] : /fog/.test(s) ? ['🌫️', 'Fog'] : /cloudy/.test(s) && !/partly/.test(s) ? ['☁️', 'Cloudy'] : /partly|fair/.test(s) ? ['⛅', 'Sunny spells'] : ['☀️', 'Sunny'];
// StyleScan's own style tips from the forecast numbers. Not official warnings: those come from the national weather service.
function alertsOf(D) {
  const a = [], w = Math.max(D.wind, D.gust / 1.6);
  const kmh = D.gust > D.wind ? `gusts ${Math.round(D.gust * 3.6)} km/h` : `wind ${Math.round(D.wind * 3.6)} km/h`;
  if (w >= 14 || D.gust >= 22) a.push({ type: 'wind', text: `Strong wind (${kmh})`, tip: 'Trousers over skirts, no brimmed hats, a zipped or belted layer.' });
  else if (w >= 9 || D.gust >= 15) a.push({ type: 'wind', text: `Windy (${kmh})`, tip: 'Skip floaty skirts and wide-brim hats.' });
  if (/thunder/.test(D.syms)) a.push({ type: 'storm', text: 'Thunderstorms possible', tip: 'Bring a hooded waterproof; no umbrella in lightning.' });
  if (D.rain >= 10) a.push({ type: 'rain', text: `Heavy rain (${Math.round(D.rain)} mm)`, tip: 'Waterproof shoes and a hood.' });
  if (/snow|sleet/.test(D.syms)) a.push({ type: 'snow', text: 'Snow or sleet', tip: 'Grippy soles, gloves, a warm hat.' });
  if (D.min <= 0) a.push({ type: 'frost', text: `Frost (${Math.round(D.min)}°)`, tip: 'Layer up early and late; watch for ice.' });
  if (D.max >= 30) a.push({ type: 'heat', text: `Heat (${Math.round(D.max)}°)`, tip: 'Loose linen or cotton, a hat, water.' });
  if (D.uv >= 6) a.push({ type: 'uv', text: `High UV (${Math.round(D.uv)})`, tip: 'Sunglasses, a hat and SPF.' });
  return a;
}
async function forecast(q) {
  const g = await geocode(q); if (!g) return { error: 'place_not_found' };
  return cached(`fc:${g.lat},${g.lon}`, 3600e3, async () => {
    const r = await fetch(`https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=${g.lat}&lon=${g.lon}`, { headers: { 'User-Agent': UA } });
    if (!r.ok) return { error: 'forecast_unavailable' };
    const j = await r.json(), off = Math.round(g.lon / 15) * 3600e3, days = {};
    for (const t of j.properties.timeseries) {
      const local = new Date(Date.parse(t.time) + off), d = local.toISOString().slice(0, 10), h = local.getUTCHours();
      const D = days[d] || (days[d] = { date: d, min: 99, max: -99, rain: 0, sym: null, symH: 99, wind: 0, gust: 0, uv: 0, syms: '' });
      const temp = t.data.instant.details.air_temperature; D.min = Math.min(D.min, temp); D.max = Math.max(D.max, temp);
      const x = t.data.instant.details; if (h >= 7 && h <= 22) { D.wind = Math.max(D.wind, x.wind_speed || 0); D.gust = Math.max(D.gust, x.wind_speed_of_gust || 0); D.uv = Math.max(D.uv, x.ultraviolet_index_clear_sky || 0); }
      const nx = t.data.next_1_hours || t.data.next_6_hours || t.data.next_12_hours;
      if (t.data.next_1_hours) D.rain += t.data.next_1_hours.details?.precipitation_amount || 0; else if (t.data.next_6_hours && h % 6 === 0) D.rain += t.data.next_6_hours.details?.precipitation_amount || 0;
      if (nx?.summary?.symbol_code) D.syms += nx.summary.symbol_code + ' ';
      if (nx?.summary?.symbol_code && Math.abs(h - 13) < D.symH) { D.sym = nx.summary.symbol_code; D.symH = Math.abs(h - 13); }
    }
    const today = new Date(Date.now() + off).toISOString().slice(0, 10);
    const list = Object.values(days).filter(D => D.date >= today).slice(0, 11).map(D => { const [e, label] = SYM(D.sym || ''); return { alerts: alertsOf(D), date: D.date, min: Math.round(D.min), max: Math.round(D.max), rain: Math.round(D.rain * 10) / 10, emoji: e, label }; });
    return { place: g.label, days: list, note: 'Weather tips are StyleScan suggestions, not official warnings.', credit: 'Forecast: MET Norway (CC BY 4.0) · Place search: © OpenStreetMap contributors' };
  });
}
module.exports = { forecast };
