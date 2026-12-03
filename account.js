// Sign in with HS Finest (optional): the shared account at accounts.hsfinest.com, which is Supabase
// Auth's OAuth 2.1 server in the HS Finest project, the same account as Stock Scanner.
//
// 1. GET /api/auth/hsf/start makes a PKCE verifier and a state, keeps them in a short-lived HttpOnly
//    cookie and sends the browser to Supabase's /oauth/authorize (accounts.hsfinest.com shows the page).
// 2. It comes back to GET /api/auth/hsf/callback. The server checks the state, swaps the code for a token
//    itself (PKCE + this app's client secret), reads who it is from /oauth/userinfo and sets a signed
//    session cookie. Nothing from the browser is trusted as an identity.
// 3. Signed in, the bookshelf and coloring books are kept in the HS Finest project (littlespark_items,
//    pictures in the private "littlespark" bucket) and pictures are counted per account per day.
//    Signed out, everything works as before: saved in the browser, limited per visitor (IP).
//
// No dependencies: Node's crypto and fetch only.
const crypto = require("node:crypto");

const env = k => String(process.env[k] || "").trim();
const cfg = {
  url: env("HSF_ACCOUNTS_SUPABASE_URL").replace(/\/+$/, ""),
  anonKey: env("HSF_ACCOUNTS_ANON_KEY"),          // publishable/anon key, sent as `apikey` to Auth
  secretKey: env("SUPABASE_SECRET_KEY"),          // secret/service-role key, for the tables and bucket
  clientId: env("HSF_OAUTH_CLIENT_ID"),
  clientSecret: env("HSF_OAUTH_CLIENT_SECRET"),   // empty for a public client
  redirectUri: env("HSF_OAUTH_REDIRECT_URI"),     // exactly as registered, e.g. https://studio.littlespark.hsfinest.com/api/auth/hsf/callback
  sessionSecret: env("SESSION_SECRET"),
  dailyImages: Number(process.env.ACCOUNT_DAILY_IMAGES || 60),
};
const enabled = /^https?:\/\//.test(cfg.url) && !!cfg.secretKey && !!cfg.clientId &&
  /^https?:\/\//.test(cfg.redirectUri) && cfg.sessionSecret.length >= 32;

const SESSION = "ls_session", PENDING = "ls_oauth";
const SESSION_DAYS = 30, PENDING_S = 600;
const BUCKET = "littlespark";
const KINDS = new Set(["book", "coloring"]);
const IMG_RE = /^\/api\/me\/img\/([a-f0-9]{64})\.(png|jpg|webp)$/;
const DATA_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/;
const MAX_ITEMS = { book: 300, coloring: 50 };

class AccountError extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

// ---------- cookies & session ----------
const b64u = b => Buffer.from(b).toString("base64url");
const sign = s => crypto.createHmac("sha256", cfg.sessionSecret).update(s).digest("base64url");
function sameText(a, b) { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); }
function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("="); if (i < 0) continue;
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore a broken cookie */ }
  }
  return out;
}
const secure = req => String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https" || cfg.redirectUri.startsWith("https://");
function cookie(req, name, value, maxAge) {
  return `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${Math.max(0, Math.floor(maxAge))}; HttpOnly; SameSite=Lax${secure(req) ? "; Secure" : ""}`;
}
function sealed(obj) { const body = b64u(JSON.stringify(obj)); return body + "." + sign(body); }
function unseal(raw) {
  if (!raw || !cfg.sessionSecret) return null;
  const i = raw.lastIndexOf("."); if (i < 1) return null;
  const body = raw.slice(0, i);
  if (!sameText(raw.slice(i + 1), sign(body))) return null;
  try { return JSON.parse(Buffer.from(body, "base64url").toString("utf8")); } catch { return null; }
}
/** The signed-in person ({id, email}) or null. */
function user(req) {
  if (!enabled) return null;
  const s = unseal(cookies(req)[SESSION]);
  if (!s || typeof s.sub !== "string" || !/^[0-9a-f-]{36}$/i.test(s.sub) || !(s.exp > Date.now() / 1000)) return null;
  return { id: s.sub.toLowerCase(), email: String(s.email || "") };
}
/** A same-site page made this request (cookies are SameSite=Lax too; this covers older browsers). */
function sameOrigin(req) {
  const o = req.headers.origin;
  if (!o) return true;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}
const safeNext = n => (typeof n === "string" && /^\/(?!\/)[\w\-./?=&%#]*$/.test(n) && n.length < 200 ? n : "/");

function redirect(res, location, setCookies = []) {
  res.writeHead(302, { Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "Set-Cookie": setCookies });
  res.end();
}

// ---------- talking to Supabase ----------
async function call(path, { method = "GET", headers = {}, body, auth = "secret", timeout = 20e3 } = {}) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeout);
  const key = auth === "secret" ? cfg.secretKey : cfg.anonKey;
  const h = { ...headers };
  if (key) {
    h.apikey = key;
    // Legacy JWT keys also go in Authorization; the new sb_secret_/sb_publishable_ keys must not.
    if (auth === "secret" && key.startsWith("eyJ")) h.Authorization = `Bearer ${key}`;
  }
  try {
    return await fetch(cfg.url + path, { method, headers: h, body, signal: ctl.signal });
  } catch (e) {
    throw new AccountError(e.name === "AbortError" ? "Your account took too long to answer. Please try again." : "Couldn't reach your account right now. Please try again.", 502);
  } finally { clearTimeout(t); }
}
async function rest(path, opts) {
  const r = await call("/rest/v1/" + path, opts);
  if (!r.ok) {
    console.error(`supabase ${opts?.method || "GET"} ${path.split("?")[0]}: ${r.status} ${(await r.text().catch(() => "")).slice(0, 200)}`);
    throw new AccountError("Your account couldn't be reached just now. Please try again.", 502);
  }
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}
const q = v => encodeURIComponent(v);

// ---------- sign in ----------
function start(req, res, url) {
  if (!enabled) return redirect(res, "/?hsf_error=" + q("Sign in isn't available right now."));
  const state = b64u(crypto.randomBytes(24));
  const verifier = b64u(crypto.randomBytes(48));
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const pending = sealed({ s: state, v: verifier, n: safeNext(url.searchParams.get("next")), exp: Math.floor(Date.now() / 1000) + PENDING_S });
  const p = new URLSearchParams({
    client_id: cfg.clientId, redirect_uri: cfg.redirectUri, response_type: "code", scope: "openid email",
    state, code_challenge: challenge, code_challenge_method: "S256",
  });
  redirect(res, `${cfg.url}/auth/v1/oauth/authorize?${p}`, [cookie(req, PENDING, pending, PENDING_S)]);
}

async function identify(code, verifier) {
  const form = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: cfg.redirectUri, code_verifier: verifier });
  const headers = { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" };
  if (cfg.clientSecret) headers.Authorization = "Basic " + Buffer.from(`${encodeURIComponent(cfg.clientId)}:${encodeURIComponent(cfg.clientSecret)}`).toString("base64");
  else form.set("client_id", cfg.clientId);
  const tok = await call("/auth/v1/oauth/token", { method: "POST", headers, body: form.toString(), auth: "anon" });
  const tj = await tok.json().catch(() => ({}));
  if (!tok.ok || !tj.access_token) {
    console.error(`hsf token: ${tok.status} ${JSON.stringify(tj).slice(0, 200)}`);
    throw new AccountError("That sign-in expired or was already used. Please sign in again.");
  }
  const info = await call("/auth/v1/oauth/userinfo", { headers: { Authorization: `Bearer ${tj.access_token}`, Accept: "application/json" }, auth: "anon" });
  const ij = info.ok ? await info.json().catch(() => ({})) : {};
  const sub = String(ij.sub || ""), email = String(ij.email || "").trim().toLowerCase();
  if (!/^[0-9a-f-]{36}$/i.test(sub)) throw new AccountError("HS Finest didn't finish the sign-in. Please try again.", 502);
  return { sub: sub.toLowerCase(), email };
}

async function callback(req, res, url) {
  const clear = cookie(req, PENDING, "", 0);
  const fail = msg => redirect(res, "/?hsf_error=" + q(msg), [clear]);
  if (!enabled) return fail("Sign in isn't available right now.");
  const err = url.searchParams.get("error");
  if (err) return fail(err === "access_denied" ? "Sign in was cancelled." : "Sign in didn't finish. Please try again.");
  const pending = unseal(cookies(req)[PENDING]);
  const code = url.searchParams.get("code") || "", state = url.searchParams.get("state") || "";
  if (!pending || !(pending.exp > Date.now() / 1000) || !code || code.length > 1024 || !state || !sameText(state, pending.s)) {
    return fail("This sign-in expired. Please sign in again.");
  }
  try {
    const who = await identify(code, pending.v);
    const session = sealed({ sub: who.sub, email: who.email, exp: Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400 });
    console.log("hsf sign-in ok");
    redirect(res, pending.n || "/", [clear, cookie(req, SESSION, session, SESSION_DAYS * 86400)]);
  } catch (e) {
    console.error("hsf sign-in failed:", e.message);
    fail(e instanceof AccountError ? e.message : "Sign in didn't finish. Please try again.");
  }
}

function logout(req, res) {
  if (!sameOrigin(req)) throw new AccountError("Bad request.", 403);
  res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Set-Cookie": [cookie(req, SESSION, "", 0)] });
  res.end(JSON.stringify({ ok: true }));
}

// ---------- picture limits ----------
const today = () => new Date().toISOString().slice(0, 10);
/** Counts one picture for this account. Returns null when allowed, or a friendly message. */
async function takeImage(u) {
  const n = await rest("rpc/littlespark_take_image", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ p_user: u.id, p_limit: cfg.dailyImages }) });
  if (typeof n === "number" && n < 0) return `You've made all ${cfg.dailyImages} pictures for today. Come back tomorrow for more!`;
  return null;
}
async function usage(u) {
  const rows = await rest(`littlespark_usage?select=images&user_id=eq.${q(u.id)}&day=eq.${today()}`).catch(() => null);
  return { used: rows?.[0]?.images || 0, limit: cfg.dailyImages };
}

async function me(req) {
  const u = user(req);
  if (!u) return { available: enabled, signedIn: false };
  return { available: true, signedIn: true, email: u.email, pictures: await usage(u) };
}

// ---------- saved stories and coloring books ----------
const extOf = { png: "png", jpeg: "jpg", webp: "webp" }, typeOf = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" };
async function putPicture(u, mime, b64) {
  const buf = Buffer.from(b64, "base64");
  if (buf.length > 10 * 1024 * 1024) throw new AccountError("One of the pictures is too large to save.", 413);
  const sha = crypto.createHash("sha256").update(buf).digest("hex"), ext = extOf[mime];
  const r = await call(`/storage/v1/object/${BUCKET}/${u.id}/${sha}.${ext}`, {
    method: "POST", headers: { "Content-Type": typeOf[ext], "x-upsert": "true", "Cache-Control": "31536000" }, body: buf, timeout: 60e3,
  });
  if (!r.ok) {
    console.error(`storage upload: ${r.status} ${(await r.text().catch(() => "")).slice(0, 200)}`);
    throw new AccountError("A picture couldn't be saved to your account. Please try again.", 502);
  }
  return `/api/me/img/${sha}.${ext}`;
}
// Swap every picture (data URL) inside the item for a link to the copy kept in the account.
async function storePictures(u, v, depth = 0) {
  if (depth > 6) return null;
  if (typeof v === "string") {
    const m = DATA_RE.exec(v);
    if (m) return putPicture(u, m[1], m[2]);
    if (v.startsWith("data:")) return null;           // anything else that looks like a file is dropped
    return v.length > 60000 ? v.slice(0, 60000) : v;  // built-in SVG scenes are a few KB
  }
  if (Array.isArray(v)) { const out = []; for (const x of v.slice(0, 200)) out.push(await storePictures(u, x, depth + 1)); return out; }
  if (v && typeof v === "object") {
    const out = {};
    for (const [k, x] of Object.entries(v).slice(0, 60)) if (k !== "err" && k !== "failed") out[k.slice(0, 40)] = await storePictures(u, x, depth + 1);
    return out;
  }
  return typeof v === "number" || typeof v === "boolean" ? v : null;
}
function itemKey(kind, id) {
  if (!KINDS.has(kind)) throw new AccountError("Not found.", 404);
  const s = String(id ?? "").replace(/[\u0000-\u001f]/g, "").trim();
  if (!s || s.length > 80) throw new AccountError("Bad request.");
  return s;
}
async function listItems(u, kind) {
  itemKey(kind, "x");
  const rows = await rest(`littlespark_items?select=data&user_id=eq.${q(u.id)}&kind=eq.${kind}&order=updated_at.desc&limit=${MAX_ITEMS[kind]}`);
  return { items: rows.map(r => r.data) };
}
async function getItem(u, kind, id) {
  const key = itemKey(kind, id);
  const rows = await rest(`littlespark_items?select=data&user_id=eq.${q(u.id)}&kind=eq.${kind}&item_id=eq.${q(key)}`);
  return { item: rows[0]?.data || null };
}
async function putItem(u, kind, id, body) {
  const key = itemKey(kind, id);
  const data = body && typeof body.item === "object" && !Array.isArray(body.item) ? body.item : null;
  if (!data) throw new AccountError("Bad request.");
  const rows = await rest(`littlespark_items?select=item_id&user_id=eq.${q(u.id)}&kind=eq.${kind}&limit=${MAX_ITEMS[kind] + 1}`);
  if (rows.length >= MAX_ITEMS[kind] && !rows.some(r => r.item_id === key)) {
    throw new AccountError(kind === "book" ? `Your bookshelf is full (${MAX_ITEMS.book} stories). Delete an old story to save a new one.` : "You have too many coloring books. Delete one to start another.", 409);
  }
  const clean = await storePictures(u, data);
  clean.id = typeof data.id === "number" ? data.id : key;
  const json = JSON.stringify(clean);
  if (json.length > 1_500_000) throw new AccountError("This is too big to save to your account.", 413);
  const ifAbsent = body.ifAbsent === true;
  await rest(`littlespark_items${ifAbsent ? "?on_conflict=user_id,kind,item_id" : ""}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Prefer: `resolution=${ifAbsent ? "ignore" : "merge"}-duplicates,return=minimal` },
    body: JSON.stringify({ user_id: u.id, kind, item_id: key, title: String(clean.title || clean.name || "").slice(0, 120) || null, data: clean, updated_at: new Date().toISOString() }),
  });
  return { item: clean };
}
async function deleteItem(u, kind, id) {
  const key = itemKey(kind, id);
  await rest(`littlespark_items?user_id=eq.${q(u.id)}&kind=eq.${kind}&item_id=eq.${q(key)}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
  return { ok: true };
}
async function picture(req, res, u, name) {
  const m = IMG_RE.exec("/api/me/img/" + name);
  if (!m) throw new AccountError("Not found.", 404);
  const r = await call(`/storage/v1/object/authenticated/${BUCKET}/${u.id}/${m[1]}.${m[2]}`, { timeout: 30e3 });
  if (!r.ok) throw new AccountError("Not found.", 404);
  const buf = Buffer.from(await r.arrayBuffer());
  res.writeHead(200, { "Content-Type": typeOf[m[2]], "Content-Length": buf.length, "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" });
  res.end(buf);
}

/** Handles /api/auth/* and /api/me*. Returns false for any other path. */
async function handle(req, res, url, { send, readBody }) {
  const p = url.pathname;
  if (req.method === "GET" && p === "/api/auth/hsf/start") { start(req, res, url); return true; }
  if (req.method === "GET" && p === "/api/auth/hsf/callback") { await callback(req, res, url); return true; }
  if (req.method === "POST" && p === "/api/auth/logout") { logout(req, res); return true; }
  if (req.method === "GET" && p === "/api/me") { send(res, 200, await me(req)); return true; }
  if (!p.startsWith("/api/me/")) return false;
  const u = user(req);
  if (!u) throw new AccountError("Please sign in again.", 401);
  let m;
  if (req.method === "GET" && (m = /^\/api\/me\/img\/([^/]+)$/.exec(p))) { await picture(req, res, u, m[1]); return true; }
  if ((m = /^\/api\/me\/items\/(book|coloring)(?:\/([^/]+))?$/.exec(p))) {
    const kind = m[1];
    let id = null;
    if (m[2]) { try { id = decodeURIComponent(m[2]); } catch { throw new AccountError("Bad request."); } }
    if (req.method !== "GET" && !sameOrigin(req)) throw new AccountError("Bad request.", 403);
    if (req.method === "GET" && id == null) { send(res, 200, await listItems(u, kind)); return true; }
    if (req.method === "GET") { send(res, 200, await getItem(u, kind, id)); return true; }
    if (req.method === "PUT" && id != null) {
      if (!String(req.headers["content-type"] || "").includes("application/json")) throw new AccountError("Bad request.", 415);
      send(res, 200, await putItem(u, kind, id, await readBody(req, 40_000_000))); return true;
    }
    if (req.method === "DELETE" && id != null) { send(res, 200, await deleteItem(u, kind, id)); return true; }
  }
  throw new AccountError("Not found.", 404);
}

module.exports = { enabled, user, takeImage, usage, handle, AccountError, config: cfg };
