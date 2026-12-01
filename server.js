// LittleSpark Studio: static page + a small proxy to the Gemini API.
// The Gemini key stays on the server (GEMINI_API_KEY); the browser only talks to /api/*.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const PORT = Number(process.env.PORT || 3000);
const KEY = process.env.GEMINI_API_KEY || "";
const IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || "gemini-3.1-flash-image";
const TEXT_MODEL = process.env.GEMINI_TEXT_MODEL || "gemini-3-flash-preview";
const HOURLY_IMAGES_PER_IP = Number(process.env.HOURLY_IMAGES_PER_IP || 25);
const DAILY_IMAGE_LIMIT = Number(process.env.DAILY_IMAGE_LIMIT || 300);
const API = process.env.GEMINI_API_BASE || "https://generativelanguage.googleapis.com/v1beta/models/";
const PUBLIC = path.join(__dirname, "public");

const AGE_ART = {
  "3-4": "very simple, large shapes, minimal background clutter, ideal for toddlers ages 3 to 4",
  "5-6": "charming children's book outlines, clear medium shapes, fun details for ages 5 to 6",
  "7-8": "rich, imaginative storybook line art with fun details to color for ages 7 to 8",
};
const WORDS = { "3-4": "35 to 50", "5-6": "50 to 70", "7-8": "70 to 90" };

// ---------- limits (in memory; fine for one Render instance) ----------
const perIp = new Map(); // ip -> [timestamps]
let day = new Date().toISOString().slice(0, 10), dayCount = 0;
function takeImage(ip) {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) { day = today; dayCount = 0; }
  if (dayCount >= DAILY_IMAGE_LIMIT) return "The studio has made all its pictures for today. Please come back tomorrow.";
  const now = Date.now(), list = (perIp.get(ip) || []).filter(t => now - t < 3600e3);
  if (list.length >= HOURLY_IMAGES_PER_IP) return "That's a lot of pictures! Take a short break and try again in a little while.";
  list.push(now); perIp.set(ip, list); dayCount++;
  return null;
}
setInterval(() => { const now = Date.now(); for (const [ip, l] of perIp) if (!l.some(t => now - t < 3600e3)) perIp.delete(ip); }, 600e3).unref();

// ---------- Gemini ----------
class Friendly extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

async function gemini(model, body) {
  if (!KEY) throw new Friendly("The studio isn't set up yet (missing Gemini key).", 503);
  let last;
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 120e3);
    try {
      const r = await fetch(API + encodeURIComponent(model) + ":generateContent", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": KEY },
        body: JSON.stringify(body),
        signal: ctl.signal,
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok) return j;
      last = `Gemini ${r.status}: ${j?.error?.message || ""}`.slice(0, 300);
      console.error(last);
      if (r.status !== 429 && r.status < 500) break;
      await new Promise(res => setTimeout(res, 1500 * (attempt + 1)));
    } catch (e) {
      last = String(e); console.error("Gemini call failed:", last);
    } finally { clearTimeout(timer); }
  }
  throw new Friendly("The picture maker is busy right now. Please try again.", 502);
}

function partsOf(j) {
  const c = j?.candidates?.[0];
  if (!c) {
    if (j?.promptFeedback?.blockReason) throw new Friendly("That idea couldn't be drawn. Try describing it a different way.");
    throw new Friendly("Nothing came back. Please try again.", 502);
  }
  return c.content?.parts || [];
}

async function image(prompt, aspectRatio, ref) {
  const parts = [{ text: prompt }];
  if (ref) {
    const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(ref);
    if (m) parts.push({ inlineData: { mimeType: m[1], data: m[2] } });
  }
  const j = await gemini(IMAGE_MODEL, {
    contents: [{ role: "user", parts }],
    generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio } },
  });
  const p = partsOf(j).find(p => p.inlineData?.data || p.inline_data?.data);
  const d = p && (p.inlineData || p.inline_data);
  if (!d) throw new Friendly("That idea couldn't be drawn. Try describing it a different way.");
  return `data:${d.mimeType || d.mime_type || "image/png"};base64,${d.data}`;
}

async function json(prompt, schema) {
  const j = await gemini(TEXT_MODEL, {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: "application/json", responseSchema: schema },
  });
  const t = partsOf(j).map(p => p.text || "").join("");
  try { return JSON.parse(t); } catch { throw new Friendly("The answer came back garbled. Please try again.", 502); }
}

// ---------- helpers ----------
const clip = (v, n) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
const age = v => (AGE_ART[v] ? v : "5-6");

const routes = {
  async coloring(b, ip) {
    const subject = clip(b.prompt, 240);
    if (!subject) throw new Friendly("Describe a picture first.");
    const a = age(b.age), limit = takeImage(ip);
    if (limit) throw new Friendly(limit, 429);
    const [img, info] = await Promise.all([
      image(`Children's printable coloring book page illustration of: ${subject}. Pure solid white background, crisp bold black ink outlines only, zero shading, zero gray tones, zero color fill, clean closed line art, ${AGE_ART[a]}, one big friendly main subject, centered composition, no text, no border frame.`, "3:4"),
      json(`For a children's coloring page of "${subject}" (ages ${a}), give a short fun title (at most 5 words) and one true, kid-friendly fun fact related to it, starting with "Fun fact:", under 22 words.`,
        { type: "OBJECT", properties: { title: { type: "STRING" }, fact: { type: "STRING" } }, propertyOrdering: ["title", "fact"] }).catch(() => ({})),
    ]);
    return { image: img, title: clip(info.title, 60) || clip(subject, 42), fact: clip(info.fact, 200) };
  },

  async story(b) {
    const name = clip(b.name, 24) || "Sam", a = age(b.age);
    const character = clip(b.character, 80) || "a gentle teddy bear";
    const theme = clip(b.theme, 240) || "a quiet adventure under the stars";
    const r = await json(`Write a gentle, soothing bedtime story for a child named "${name}", age ${a}. Co-star: ${character}. The adventure: ${theme}.
Exactly 4 pages of ${WORDS[a]} words each, calm and cozy, using the child's name, ending with ${name} drifting peacefully to sleep. Nothing scary.
Also give: "look", one or two sentences fixing how ${name} and the co-star look (colors, clothes, size) so every picture matches, with ${name} in pajamas; "cover_scene", one sentence for the cover picture; for each page a "scene", one sentence saying who is where doing what; and "reflection", one gentle question for the child to think about before sleep.`,
      { type: "OBJECT", properties: {
          title: { type: "STRING" }, look: { type: "STRING" }, cover_scene: { type: "STRING" },
          pages: { type: "ARRAY", items: { type: "OBJECT", properties: { text: { type: "STRING" }, scene: { type: "STRING" } }, propertyOrdering: ["text", "scene"] } },
          reflection: { type: "STRING" } },
        propertyOrdering: ["title", "look", "cover_scene", "pages", "reflection"] });
    if (!Array.isArray(r.pages) || !r.pages.length) throw new Friendly("The story came back empty. Please try again.", 502);
    return {
      title: clip(r.title, 80) || `${name}'s Sleepy Adventure`, look: clip(r.look, 400) || character, character,
      cover_scene: clip(r.cover_scene, 300) || clip(r.title, 80), reflection: clip(r.reflection, 200),
      pages: r.pages.slice(0, 5).map(p => ({ text: clip(p.text, 900), scene: clip(p.scene || p.text, 300) })),
    };
  },

  async illustration(b, ip) {
    const scene = clip(b.scene, 300), look = clip(b.look, 400);
    if (!scene) throw new Friendly("Missing scene.");
    const limit = takeImage(ip);
    if (limit) throw new Friendly(limit, 429);
    const line = b.style === "line";
    const style = line
      ? "whimsical children's bedtime storybook illustration in crisp black-and-white ink line art on a pure white background, so a child can color it in; clean closed outlines, no gray shading"
      : "warm, gentle pastel watercolor children's bedtime storybook illustration, cozy moonlight glow, charming classic picture-book style";
    const ref = typeof b.ref === "string" && b.ref.length < 4_500_000 ? b.ref : null;
    const prompt = `${style}. Scene: ${scene}. Characters: ${look}. ${ref ? "Keep the characters looking exactly as they do in the attached cover picture. " : ""}No text or letters anywhere in the picture.`;
    return { image: await image(prompt, "16:9", ref) };
  },

  async words(b) {
    const topic = clip(b.topic, 40), a = age(b.age);
    if (!topic) throw new Friendly("Type a topic first, like dinosaurs.");
    const len = a === "3-4" ? "3 or 4 letter words" : a === "5-6" ? "3 to 5 letter words" : "4 to 8 letter words";
    const r = await json(`List 6 simple words about "${topic}" that a child aged ${a} can read and write. Use ${len}, lowercase unless a proper noun.`,
      { type: "OBJECT", properties: { words: { type: "ARRAY", items: { type: "STRING" } } } });
    const words = (r.words || []).map(w => clip(w, 14).replace(/[^\p{L}\p{N}' -]/gu, "")).filter(Boolean).slice(0, 6);
    if (!words.length) throw new Friendly("No words came back. Try another topic.", 502);
    return { words };
  },
};

// ---------- http ----------
function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", "Cache-Control": "no-store" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > max) { reject(new Friendly("Request too large.", 413)); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); } catch { reject(new Friendly("Bad request.")); } });
    req.on("error", reject);
  });
}

const indexHtml = () => fs.readFileSync(path.join(PUBLIC, "index.html"));
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
  try {
    if (req.method === "GET" && url.pathname === "/healthz") return send(res, 200, { ok: true });
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-cache" });
      return res.end(indexHtml());
    }
    const m = /^\/api\/(coloring|story|illustration|words)$/.exec(url.pathname);
    if (m && req.method === "POST") {
      if (!String(req.headers["content-type"] || "").includes("application/json")) throw new Friendly("Bad request.", 415);
      const body = await readBody(req, m[1] === "illustration" ? 6_000_000 : 20_000);
      return send(res, 200, await routes[m[1]](body, ip));
    }
    send(res, 404, { error: "Not found" });
  } catch (e) {
    if (!(e instanceof Friendly)) console.error(e);
    send(res, e.status || 500, { error: e instanceof Friendly ? e.message : "Something went wrong. Please try again." });
  }
});
server.requestTimeout = 300e3;
server.listen(PORT, () => console.log(`LittleSpark on :${PORT} (image ${IMAGE_MODEL}, text ${TEXT_MODEL}, key ${KEY ? "set" : "MISSING"})`));
