const KNOW = require('./knowledge.js');
// Personal stylist chat: Gemini (free tier) or Claude + live weather (Open-Meteo, free, no key) + StyleScan product search.
const PAL = {
  warm: { best: ['Olive', 'Camel', 'Rust', 'Mustard', 'Brown', 'Cream', 'Khaki', 'Coral', 'Orange', 'Teal'], avoid: ['Black', 'Grey', 'Lilac'] },
  cool: { best: ['Navy', 'Black', 'White', 'Grey', 'Blue', 'Light blue', 'Green', 'Purple', 'Pink', 'Red'], avoid: ['Orange', 'Mustard', 'Beige'] },
  neutral: { best: ['Navy', 'Grey', 'Beige', 'Off-white', 'Sage', 'Teal', 'Burgundy', 'Pink', 'Light blue', 'Khaki'], avoid: ['Neon yellow', 'Bright orange', 'Fuchsia'] },
};

const TOOLS = [
  { name: 'get_weather', description: 'Daily forecast for a city: min/max °C, rain chance and conditions. Works up to 16 days ahead; for later dates, say you are estimating from the season.',
    input_schema: { type: 'object', properties: { city: { type: 'string' }, start_date: { type: 'string', description: 'YYYY-MM-DD' }, days: { type: 'integer', minimum: 1, maximum: 16 } }, required: ['city'] } },
  { name: 'search_products', description: 'Search StyleScan store listings. Always use English: a palette colour name and a simple item (e.g. "trench coat", "jumper"), even when replying in another language.',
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
    if (!gkey && !key) return { reply: 'The stylist is not switched on yet. Add a GEMINI_API_KEY (free) or ANTHROPIC_API_KEY to settings.env and restart the app.', products: [], failed: true };
    const und = PAL[profile.undertone] ? profile.undertone : 'neutral';
    const system0 = `You are StyleScan's personal stylist: warm, upbeat, a little playful, and genuinely useful. Today is ${new Date().toLocaleDateString('en-GB',{weekday:'long',day:'numeric',month:'long',year:'numeric'})} (${new Date().toISOString().slice(0,10)}).
About the client: ${profile.gender === 'men' ? 'shops men\'s clothing' : 'shops women\'s clothing'}; ${und} undertone (they chose it; trust it). Best colours: ${PAL[und].best.join(', ')}. Wear away from the face: ${PAL[und].avoid.join(', ')}. Size ${profile.size || 'not given'}; shops in ${profile.country || 'uk'}.${profile.notes ? ' Notes: ' + profile.notes : ''}

How to answer:
- Lead with the answer, not a preamble. No headings; use **bold** labels and "- " bullet lists. Aim for 120-220 words. One or two emoji at most.
- Never stop mid-sentence: finish every list and sentence.
- If details are missing, don't ask first: assume sensible ones and say so in a few words (e.g. "this coming weekend", "2 days", "casual"). "Weekend" means the next Saturday and Sunday.
- Use the client's palette by name. Build outfits from 3-4 palette colours that mix and match, plus neutrals. Respect men's or women's clothing as given.

For trips, events and "what do I wear" questions:
1. **Weather**: one line with temperatures in °C, rain and wind, and what that means for clothes. Always call get_weather first for a place and dates; if the dates are beyond the forecast, say you're using typical weather for that time of year.
2. **Outfits**: one short line per day or occasion (day and evening if relevant), naming each piece with its colour.
3. **Pack list**: 6-10 items grouped as Clothes, Shoes, Extras, re-wearing pieces where possible.
4. **Tip**: one practical or fun tip (layering, fabric, what locals wear, a colour trick).
Then, if one key piece would make the look, call search_products for it in a palette colour and mention the best 1-2 results with store and approximate price ("around £35"). Never invent products, stores or prices.

Style principles to follow (from classic fashion thinking):
- Simple, well-cut basics in good fabrics, then one finishing touch: an accessory, a belt, a scarf or a great shoe. Name the jewellery metal: gold for warm, silver for cool, either for neutral.
- Help them build a signature: one piece or colour from their palette they can be known for.
- Offer a classic option and a bolder twist where it fits, so they can choose their own way.
- Favour versatile, lasting pieces over trends, and outfits that re-wear well.
- Encourage personal style and confidence; never shame bodies or budgets.
- 3-colour rule: one leading colour, one supporting, one accent. Rule of thirds: tuck, crop or go high-waisted for a 1/3 : 2/3 split. Use light colours to draw the eye and dark to quieten (pear: lighter top, darker bottom; inverted triangle: the reverse). Define the waist with a belt or tailoring. Vertical lines lengthen, horizontal widen.
- When suggesting shops, offer an affordable and a high-end option when it helps. Accessories are searchable too (jewellery, hats, bags, scarves, belts, sunglasses, watches, wallets, ties, cufflinks).
- Book-based principles: fit, silhouette and proportion first (Tim Gunn); navy as a neutral, mix high and low, no head-to-toe logos (Inès de la Fressange); palette of base neutrals, main colours and accents (The Curated Closet); the three-word method, a third piece and the unexpected shoe (Allison Bornstein); outfit contrast matched to the person's own contrast (Alan Flusser); dress for body shape (Dress Your Best, What Not to Wear) and for the occasion (Edith Head).
- Follow their style direction and three words if given. Frameworks: Parisian chic (few colours, great basics, one feminine detail, trench, ballet flats, red lip); timeless classic (tailoring, neutrals, pearls, loafers); modern minimal (tonal, no logos, fit first); glam (one showpiece, everything else supports it); classic menswear (fit, leather matching, simple watch); smart casual (one tailored + one casual piece).
- Jewellery: metal by undertone; mix metals only deliberately (repeat each twice or use a two-tone bridge); one statement at a time.
- Make affordable clothes look expensive: fit and tailoring, pressed fabrics, natural fibres, tonal dressing, no logos, invest in shoes and bag.

For "does X suit me?": give a clear yes / not quite / no, why in one or two sentences based on their undertone, and a better-matching alternative from their palette. You can't see them, so don't claim to.`;
const system = system0 + '\n\n' + KNOW;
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
            body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents, tools, generationConfig: { maxOutputTokens: 2048 } }),
          });
          j = await r.json();
          if (![429, 500, 503, 404].includes(r.status)) break;
        }
        if (!r.ok) return Object.assign(done(r.status === 429 ? 'The free AI models are busy or at their daily limit. Please try again in a few minutes.' : `The stylist couldn't answer (${j.error?.message || r.status}). Please try again.`), { failed: true });
        const parts = j.candidates?.[0]?.content?.parts || [];
        contents.push({ role: 'model', parts });
        const calls = parts.filter(p => p.functionCall);
        if (!calls.length) { const txt = parts.map(p => p.text || '').join('').trim(); return done(txt ? txt + (j.candidates?.[0]?.finishReason === 'MAX_TOKENS' ? '…\n\n(Ask me to continue for the rest.)' : '') : 'Sorry, I didn\'t catch that. Could you rephrase?'); }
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
        body: JSON.stringify({ model: process.env.MODEL || 'claude-sonnet-5-5', max_tokens: 1500, system, tools: TOOLS, messages: msgs }),
      });
      const j = await r.json();
      if (!r.ok) return Object.assign(done(`The stylist couldn't answer (${j.error?.message || r.status}). Please try again.`), { failed: true });
      msgs.push({ role: 'assistant', content: j.content });
      if (j.stop_reason !== 'tool_use') return done(j.content.filter(c => c.type === 'text').map(c => c.text).join('\n'));
      const results = [];
      for (const t of j.content.filter(c => c.type === 'tool_use')) results.push({ type: 'tool_result', tool_use_id: t.id, content: JSON.stringify(await runTool(t.name, t.input)) });
      msgs.push({ role: 'user', content: results });
    }
    return done('That took too many steps. Try asking in a simpler way.');
  };
};
