import puppeteer from "@cloudflare/puppeteer";

// GOLD SNAP BOT v2 — Cloudflare Worker + Telegram (jalan 24/7, laptop off pun takpe)
// Taip "gold" -> bot hantar screenshot chart XAUUSD + harga semasa.
// Boleh tukar timeframe: "gold 5", "gold 15", "gold h1", "gold h4", "gold d"
//
// Environment variables (Worker > Settings > Variables and Secrets):
//   BOT_TOKEN      = token @BotFather                          (Secret)
//   WEBHOOK_SECRET = string rawak, cth hmz8812gold             (Secret)
//   Screenshot guna Browser binding (MYBROWSER dalam wrangler.toml) — tak payah API token
//   ALLOWED_CHAT   = chat ID kau (optional)                    (Text)

const SYMBOL = "OANDA:XAUUSD";
const TF = { "1": "1", "5": "5", "15": "15", "30": "30", "60": "60", "h1": "60", "240": "240", "h4": "240", "d": "D" };
const TF_LABEL = { "1": "M1", "5": "M5", "15": "M15", "30": "M30", "60": "H1", "240": "H4", "D": "D1" };

export default {
  async fetch(req, env, ctx) {
    if (req.method !== "POST") return new Response("Gold snap bot hidup ✅");

    if (env.WEBHOOK_SECRET &&
        req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) {
      return new Response("forbidden", { status: 403 });
    }

    const msg = (await req.json().catch(() => null))?.message;
    if (!msg?.text) return new Response("ok");

    const chatId = msg.chat.id;
    if (env.ALLOWED_CHAT && String(chatId) !== String(env.ALLOWED_CHAT)) return new Response("ok");

    const parts = msg.text.trim().toLowerCase().replace(/^\//, "").split(/\s+/);
    const cmd = parts[0];

    if (cmd === "id") {
      ctx.waitUntil(tg(env, "sendMessage", { chat_id: chatId, text: `Chat ID kau: ${chatId}` }));
    } else if (["gold", "g", "emas", "start"].includes(cmd)) {
      const interval = TF[(parts[1] || "15").replace(/^m/, "")] || "15";
      // Balas Telegram terus, buat kerja berat kat belakang
      ctx.waitUntil(handleGold(env, chatId, interval));
    }
    return new Response("ok");
  },
};

async function handleGold(env, chatId, interval) {
  await tg(env, "sendChatAction", { chat_id: chatId, action: "upload_photo" });

  const [price, shot] = await Promise.all([getPrice(), getShot(env, interval)]);
  const caption = `🟡 XAUUSD ${TF_LABEL[interval]}\n${price}`;

  if (shot) {
    const fd = new FormData();
    fd.append("chat_id", String(chatId));
    fd.append("caption", caption);
    fd.append("photo", new Blob([shot], { type: "image/png" }), "gold.png");
    const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendPhoto`, { method: "POST", body: fd });
    if (r.ok) return;
  }
  // Kalau screenshot gagal (limit / error) -> hantar harga je
  await tg(env, "sendMessage", { chat_id: chatId, text: caption + "\n📷 Screenshot tak dapat kali ni, cuba lagi 10 saat." });
}

async function getShot(env, interval) {
  const html = `<!doctype html><html><body style="margin:0;background:#131722">
<div id="tv" style="width:100vw;height:100vh"></div>
<script src="https://s3.tradingview.com/tv.js"></script>
<script>new TradingView.widget({container_id:"tv",autosize:true,symbol:"${SYMBOL}",interval:"${interval}",
timezone:"Asia/Kuala_Lumpur",theme:"dark",style:"1",locale:"en",hide_side_toolbar:true,
allow_symbol_change:false,save_image:false,withdateranges:false});</script></body></html>`;

  let browser;
  try {
    browser = await puppeteer.launch(env.MYBROWSER);
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    await page.setContent(html, { waitUntil: "networkidle2", timeout: 25000 });
    await new Promise((r) => setTimeout(r, 2500)); // bagi chart siap lukis
    return await page.screenshot({ type: "png" });
  } catch (e) {
    console.log("screenshot error:", String(e));
    return null;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

async function getPrice() {
  // 1) OANDA:XAUUSD dari TradingView (sama feed dengan screenshot, rapat dengan XM)
  // 2) Fallback: gold-api.com
  let usd = 0, hi = 0, lo = 0, chg = null, src = "";
  try {
    const r = await fetch("https://scanner.tradingview.com/cfd/scan", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0" },
      body: JSON.stringify({ symbols: { tickers: [SYMBOL] }, columns: ["close", "high", "low", "change"] }),
    });
    const d = (await r.json())?.data?.[0]?.d;
    if (d && d[0]) { [usd, hi, lo, chg] = d; src = "OANDA"; }
  } catch {}

  if (!usd) {
    try {
      const d = await (await fetch("https://api.gold-api.com/price/XAU")).json();
      usd = Number(d.price) || 0;
      src = "gold-api";
    } catch {}
  }
  if (!usd) return "❌ Harga tak dapat";

  let myr = 0;
  try {
    const fx = await (await fetch("https://xaus.com/api/v1/spot")).json();
    myr = Number(fx.fx_rates?.MYR) || 0;
  } catch {}

  const jam = new Date().toLocaleString("en-MY", {
    timeZone: "Asia/Kuala_Lumpur", hour: "2-digit", minute: "2-digit",
    day: "2-digit", month: "short", hour12: false,
  });

  let s = `💲 ${usd.toFixed(2)}`;
  if (chg !== null) s += `  ${chg >= 0 ? "🟢 +" : "🔴 "}${Number(chg).toFixed(2)}%`;
  if (hi && lo) s += `\nH ${hi.toFixed(2)} | L ${lo.toFixed(2)}`;
  if (myr) s += `\n🇲🇾 RM${(usd * myr / 31.1035).toFixed(2)}/g`;
  s += `\n🕒 ${jam} MYT · ${src}`;
  return s;
}

function tg(env, method, payload) {
  return fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}
