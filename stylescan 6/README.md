# StyleScan

Compare clothes in your best colours across stores: Best, Cheapest and Fastest, like a flight search.
No dependencies. Needs Node 22.13 or later.

## Run it locally
    npm start        # http://localhost:3000

## Go live: what only you can do
1. **Join affiliate networks** (free): Awin (ASOS, Mango, John Lewis, M&S, River Island), Rakuten, CJ. Apply to each store's programme. Approval takes days to weeks and needs a live site, so deploy with sample data first.
2. **Add your feeds**: copy `feeds.example.json` to `feeds.json` and paste each feed's download URL (Awin → Toolbox → Create-a-Feed). Or set `FEEDS` as an env var holding the same JSON. Feeds refresh every 6 hours (`REFRESH_HOURS`).
3. **Delete the sample data** once real feeds work: remove `data/stylescan.db` and restart.
4. **Deploy** (about 10 minutes): push this folder to GitHub, then on Render or Railway create a web service from the repo using the Dockerfile. Attach a disk mounted at `/data` so the database survives restarts. Set `ADMIN_TOKEN` to a secret to use `/api/stats` (send it as the `x-admin-token` header).
5. **Domain**: buy one (e.g. Namecheap, Cloudflare) and point it at the service in the host's settings.
6. **Legal**: finish `public/privacy.html`, keep the commission disclosure in the footer, and add a cookie banner if you add analytics.

## Turn on the stylist chat
**Free option (Google Gemini):**
1. Go to https://aistudio.google.com/apikey, sign in with Google and click "Create API key".
2. Open `settings.env` in TextEdit, paste the key after `GEMINI_API_KEY=`, save.
3. Restart the app: Ctrl+C in the terminal, then `node server.js`.
The free tier has daily limits, and Google may use free-tier chats to improve its products. Fine for demos; switch to a paid tier before real customers use it. To change model, add `GEMINI_MODEL=` (default `gemini-3.8-flash`).

**Paid alternative (Claude):** leave `GEMINI_API_KEY` empty and fill in `ANTHROPIC_API_KEY` (from https://console.anthropic.com). Set a monthly spend limit there.

When you deploy, add the key in the host's environment settings instead. Never upload `settings.env` to GitHub.

The stylist knows the shopper's undertone, palette, size and country, checks the live forecast (Open-Meteo, free) for trips, and recommends real items from your product data.

## How the app flows
1. **Colours**: upload a selfie and tap the cheek (or pick Warm / Cool / Neutral). Shows a colour "vibe", best colours, colours to skip, a colour preview on the photo, and an optional wrist vein check. Photos never leave the phone.
2. **Style**: Women / Men, body shape, height and size give recommended styles.
3. **Shop**: Best / Cheapest / Fastest for that colour and style, max price, next-day and second-hand filters, hearts to save items. No AI is used here, so it costs nothing.
4. **Stylist pop-up**: appears after a style is picked. Mic to speak, "Voice" to hear answers (Chrome, Edge, Safari). Uses live weather for trips. 10 AI questions per visitor (IP) per day, kept in the database (`CHAT_LIMIT`, default 10).

It can be added to a phone's home screen like an app (browser menu → Add to Home Screen).

## Put it online (GitHub + Render)
1. Create a free account at github.com → New repository → upload everything in this folder **except settings.env**.
2. Create a free account at render.com → New → Web Service → connect the repository. Render detects the Dockerfile.
3. In Render → Environment, add `GEMINI_API_KEY` (and optionally `ADMIN_TOKEN`). Deploy. Render gives you a public link.
4. Free plan sleeps after ~15 minutes idle (first visit then takes up to a minute). The paid Starter plan stays awake and lets you add a disk at `/data` for click stats.

## Real products
Product data comes from affiliate feeds (Awin, Rakuten, CJ). Copy `feeds.example.json` to `feeds.json`, paste each feed's download link, and redeploy. Colours are mapped to the app's standard names automatically (e.g. "Navy Blue" → navy, "Ecru" → off-white) and men's/women's is read from the feed's gender or category. Product photos from feeds show automatically. Without feeds, the app uses ~11,500 sample products marked with estimated prices.

## How it works
- `scripts/import.js` reads Awin/Rakuten/CJ CSV feeds, detects their columns, and stores products in SQLite.
- `stylist.js` runs the stylist chat: Claude plus weather and product-search tools.
- `server.js` serves the site, `/api/search`, and `/go/:id` (logs the click, then redirects to your affiliate link).
- Colour matching maps each palette colour to common retailer names (e.g. Burgundy → wine, oxblood).
