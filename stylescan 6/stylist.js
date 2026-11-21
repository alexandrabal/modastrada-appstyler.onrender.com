// Personal stylist chat: Gemini (free tier) or Claude + live weather (Open-Meteo, free, no key) + StyleScan product search.
const PAL = {
  warm: { best: ['Olive', 'Camel', 'Rust', 'Mustard', 'Brown', 'Cream', 'Khaki', 'Coral', 'Orange', 'Teal'], avoid: ['Black', 'Grey', 'Lilac'] },
  cool: { best: ['Navy', 'Black', 'White', 'Grey', 'Blue', 'Light blue', 'Green', 'Purple', 'Pink', 'Red'], avoid: ['Orange', 'Mustard', 'Beige'] },
  neutral: { best: ['Navy', 'Grey', 'Beige', 'Off-white', 'Sage', 'Teal', 'Burgundy', 'Pink', 'Light blue', 'Khaki'], avoid: ['Neon yellow', 'Bright orange', 'Fuchsia'] },
};

const TOOLS = [
  { name: 'get_weather', description: 'Daily forecast for a city: min/max °C, rain chance and conditions. Works up to 16 days ahead; for later dates, say you are estimating from the season.',
    input_schema: { type: 'object', properties: { city: { type: 'string' }, start_date: { type: 'string', description: 'YYYY-MM-DD' }, days: { type: 'integer', minimum: 1, maximum: 16 } }, required: ['city'] } },
  { name: 'search_products', description: 'Search StyleScan store listings. Use a palette colour name and a simple item (e.g. "trench coat", "knit jumper").',
    input_schema: { type: 'object', properties: { q: { type: 'string' }, colour: { type: 'string' }, max_price: { type: 'number' } }, required: ['q'] } },
];

const GEMINI_MODELS = [...new Set([process.env.GEMINI_MODEL, 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'].filter(Boolean))];
const WMO = c => c === 0 ? 'clear' : c < 4 ? 'partly cloudy' : c < 50 ? 'fog' : c < 70 ? 'rain' : c < 80 ? 'snow' : c < 90 ? 'showers' : 'thunderstorms';

async function getWeather({ city, start_date, days = 7 }) {
  const g = await (await fetch(`https://geocoding-api.open-meteo.com/v1/search?count=1&name=${encodeURIComponent(city)}`)).json();
  const p = g.results?.[0]; if (!p) return { error: `Couldn't find ${city}` };
  const start = start_date || new Date().toISOString().slice(0, 10);
  const end = new Date(Date.parse(start) + (Math.min(days, 16) - 1) * 864e5).toISOString().slice(0, 10);
  const w = await (await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${p.latitude}&longitude=${p.longitude}&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code&timezone=auto&start_date=${start}&end_date=${end}`)).json();
  if (!w.daily) return { place: `${p.name}, ${p.country}`, error: 'No forecast for those dates (forecasts reach 16 days ahead). Estimate from typical seasonal weather and say so.' };
  const d = w.daily;
  return { place: `${p.name}, ${p.country}`, days: d.time.map((t, i) => ({ date: t, min: d.temperature_2m_min[i], max: d.temperature_2m_max[i], rain: d.precipitation_probability_max[i] + '%', sky: WMO(d.weather_code[i]) })) };
}

module.exports = function makeStylist(search) {
  return async function chat({ messages, profile = {} }) {
    const gkey = process.env.GEMINI_API_KEY, key = process.env.ANTHROPIC_API_KEY;
    if (!gkey && !key) return { reply: 'The stylist is not switched on yet. Add a GEMINI_API_KEY (free) or ANTHROPIC_API_KEY to settings.env and restart the app.', products: [] };
    const und = PAL[profile.undertone] ? profile.undertone : 'neutral';
    const system = `You are StyleScan's personal stylist. Warm, concise, practical. Today is ${new Date().toISOString().slice(0, 10)}.
Client: ${und} undertone (they chose this themselves; trust it). Best colours: ${PAL[und].best.join(', ')}. Colours to wear away from the face: ${PAL[und].avoid.join(', ')}.
Size: ${profile.size || 'not given'}. Shops in: ${profile.country || 'uk'}.${profile.notes ? ` Notes from client: ${profile.notes}` : ''}
- For trips: call get_weather, then give a short day-by-day outfit plan and a packing list built around a few colours from their palette that mix together. Note rain and temperature swings.
- When suggesting something to buy, call search_products with a palette colour and show the best option or two with price and store. Never invent products or prices; only cite what the tool returns.
- When asked whether something suits them, judge it against their palette and explain in one or two sentences. You can't see them, so don't claim to.
- Keep replies under about 180 words. Use short lists where they help.`;
    const found = [];
    const runTool = async (name, input) => {
      try {
        if (name === 'get_weather') return await getWeather(input);
        const sr = search({ q: input.q, colour: input.colour, max: input.max_price, country: profile.country || 'uk', gender: profile.gender, sort: 'best' });
        found.push(...sr.results.slice(0, 2).map(p => ({ ...p, currency: sr.currency, url: '/go/' + encodeURIComponent(p.id), item: p.title })));
        const top = sr.results.slice(0, 3).map(p => ({ id: p.id, title: p.title, store: p.merchant, price: 'around ' + sr.currency + p.price, delivery_days: p.delivery_days }));
        return top.length ? { items: top } : { none: 'No matches. Try a different colour from the palette or a simpler item name.' };
      } catch (e) { return { error: e.message }; }
    };
    const done = reply => ({ reply, products: [...new Map(found.map(p => [p.id, p])).values()].slice(0, 6) });

    if (gkey) { // Google Gemini (free tier available)
      const contents = messages.slice(-20).map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: String(m.content).slice(0, 4000) }] }));
      const tools = [{ functionDeclarations: TOOLS.map(t => ({ name: t.name, description: t.description, parameters: t.input_schema })) }];
      for (let i = 0; i < 6; i++) {
        // Try each model in turn; free models are often busy, so fall back instead of failing.
        let r, j;
        for (const model of GEMINI_MODELS) {
          r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
            method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': gkey },
            body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents, tools, generationConfig: { maxOutputTokens: 800 } }),
          });
          j = await r.json();
          if (![429, 500, 503, 404].includes(r.status)) break;
        }
        if (!r.ok) return done(r.status === 429 ? 'The free AI models are busy or at their daily limit. Please try again in a few minutes.' : `The stylist couldn't answer (${j.error?.message || r.status}). Please try again.`);
        const parts = j.candidates?.[0]?.content?.parts || [];
        contents.push({ role: 'model', parts });
        const calls = parts.filter(p => p.functionCall);
        if (!calls.length) return done(parts.map(p => p.text || '').join('').trim() || 'Sorry, I didn\'t catch that. Could you rephrase?');
        const resp = [];
        for (const c of calls) resp.push({ functionResponse: { name: c.functionCall.name, response: await runTool(c.functionCall.name, c.functionCall.args || {}) } });
        contents.push({ role: 'user', parts: resp });
      }
      return done('That took too many steps. Try asking in a simpler way.');
    }

    const msgs = messages.slice(-20).map(m => ({ role: m.role, content: String(m.content).slice(0, 4000) }));
    for (let i = 0; i < 6; i++) {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: process.env.MODEL || 'claude-sonnet-5-5', max_tokens: 1024, system, tools: TOOLS, messages: msgs }),
      });
      const j = await r.json();
      if (!r.ok) return done(`The stylist couldn't answer (${j.error?.message || r.status}). Please try again.`);
      msgs.push({ role: 'assistant', content: j.content });
      if (j.stop_reason !== 'tool_use') return done(j.content.filter(c => c.type === 'text').map(c => c.text).join('\n'));
      const results = [];
      for (const t of j.content.filter(c => c.type === 'tool_use')) results.push({ type: 'tool_result', tool_use_id: t.id, content: JSON.stringify(await runTool(t.name, t.input)) });
      msgs.push({ role: 'user', content: results });
    }
    return done('That took too many steps. Try asking in a simpler way.');
  };
};
