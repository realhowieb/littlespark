// Starts a fake Gemini API and the app, then checks every /api route. No real key needed.
const http = require("node:http"), { spawn } = require("node:child_process"), path = require("node:path");
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
let lastText = "", lastImageText = "";
// A fake HS Finest project: Supabase Auth's OAuth server, PostgREST and Storage, in memory.
const USER = "0f8b2c4e-1111-4a2b-9c3d-123456789abc", CLIENT = "ls-client", SECRET = "ls-secret";
const items = new Map(), objects = new Map(), usage = new Map();
const supa = http.createServer((req, res) => {
  const chunks = []; req.on("data", c => chunks.push(c)); req.on("end", () => {
    const raw = Buffer.concat(chunks), u = new URL(req.url, "http://x"), out = (s, j) => { res.writeHead(s, { "Content-Type": "application/json" }); res.end(j === undefined ? "" : JSON.stringify(j)); };
    const eq = k => (u.searchParams.get(k) || "").replace(/^eq\./, "");
    if (u.pathname === "/auth/v1/oauth/token") {
      const f = new URLSearchParams(raw.toString());
      const okAuth = req.headers.authorization === "Basic " + Buffer.from(`${CLIENT}:${SECRET}`).toString("base64");
      return okAuth && f.get("code") === "good" && f.get("code_verifier")?.length >= 43 && f.get("redirect_uri") === "http://127.0.0.1:3999/api/auth/hsf/callback" ? out(200, { access_token: "at" }) : out(400, { error: "invalid_grant" });
    }
    if (u.pathname === "/auth/v1/oauth/userinfo") return req.headers.authorization === "Bearer at" ? out(200, { sub: USER, email: "Parent@Example.com" }) : out(401, {});
    if (req.headers.apikey !== "sb_secret_test") return out(401, { message: "bad key" });
    if (u.pathname === "/rest/v1/rpc/littlespark_take_image") { const b = JSON.parse(raw); const n = usage.get(b.p_user) || 0; if (n >= b.p_limit) return out(200, -1); usage.set(b.p_user, n + 1); return out(200, n + 1); }
    if (u.pathname === "/rest/v1/littlespark_usage") return out(200, usage.has(eq("user_id")) ? [{ images: usage.get(eq("user_id")) }] : []);
    if (u.pathname === "/rest/v1/littlespark_items") {
      const key = r => `${r.user_id}|${r.kind}|${r.item_id}`;
      if (req.method === "POST") { const r = JSON.parse(raw); if (/ignore/.test(req.headers.prefer) && items.has(key(r))) return out(201); items.set(key(r), r); return out(201); }
      const match = [...items.values()].filter(r => r.user_id === eq("user_id") && r.kind === eq("kind") && (!u.searchParams.has("item_id") || r.item_id === eq("item_id")));
      if (req.method === "DELETE") { match.forEach(r => items.delete(key(r))); return out(204); }
      return out(200, match.map(r => ({ data: r.data, item_id: r.item_id })));
    }
    let m;
    if (req.method === "POST" && (m = /^\/storage\/v1\/object\/littlespark\/(.+)$/.exec(u.pathname))) { objects.set(m[1], raw); return out(200, { Key: m[1] }); }
    if ((m = /^\/storage\/v1\/object\/authenticated\/littlespark\/(.+)$/.exec(u.pathname))) { if (!objects.has(m[1])) return out(404, {}); res.writeHead(200, { "Content-Type": "image/png" }); return res.end(objects.get(m[1])); }
    out(404, {});
  });
});
const fake = http.createServer((req, res) => {
  let b = ""; req.on("data", c => b += c); req.on("end", () => {
    const body = JSON.parse(b), text = body.contents[0].parts[0].text; lastText = text; if (body.generationConfig?.responseModalities) lastImageText = text;
    if (req.headers["x-goog-api-key"] !== "test-key") { res.writeHead(403); return res.end("{}"); }
    let parts;
    if (body.generationConfig?.responseModalities) parts = [{ inlineData: { mimeType: "image/png", data: PNG } }];
    else if (text.includes("bedtime")) parts = [{ text: JSON.stringify({ title: "Moon Boat", look: "Sade in purple pajamas; a small grey cat", cover_scene: "c", pages: [{ text: "One.", scene: "a" }, { text: "Two.", scene: "b" }], reflection: "What made you smile?" }) }];
    else if (text.includes("List 6")) parts = [{ text: JSON.stringify({ words: ["cat", "sun", "<b>x</b>"] }) }];
    else parts = [{ text: JSON.stringify({ title: "Space Cat", fact: "Fun fact: cats nap a lot." }) }];
    res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ candidates: [{ content: { parts } }] }));
  });
}).listen(0, () => supa.listen(0, async () => {
  const app = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, PORT: "3999", GEMINI_API_KEY: "test-key", GEMINI_API_BASE: `http://127.0.0.1:${fake.address().port}/`, HOURLY_IMAGES_PER_IP: "4",
    HSF_ACCOUNTS_SUPABASE_URL: `http://127.0.0.1:${supa.address().port}`, HSF_ACCOUNTS_ANON_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test", HSF_OAUTH_CLIENT_ID: CLIENT, HSF_OAUTH_CLIENT_SECRET: SECRET,
    HSF_OAUTH_REDIRECT_URI: "http://127.0.0.1:3999/api/auth/hsf/callback", SESSION_SECRET: "x".repeat(40), ACCOUNT_DAILY_IMAGES: "2" }, stdio: "inherit" });
  await new Promise(r => setTimeout(r, 600));
  const post = (p, b) => fetch("http://127.0.0.1:3999/api/" + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) }).then(async r => [r.status, await r.json()]);
  const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) process.exitCode = 1; };
  try {
    const home = await fetch("http://127.0.0.1:3999/"); ok(home.status === 200 && (await home.text()).includes("LittleSpark"), "serves the page");
    let [s, j] = await post("coloring", { prompt: "astronaut cat", age: "3-4" }); ok(s === 200 && j.image.startsWith("data:image/png;base64,") && j.title === "Space Cat", "coloring returns image + title");
    await post("coloring", { prompt: "a puppy fire truck with Sade", age: "3-4", name: "Sade", childLook: "two hair puffs" });
    ok(/Sade is a child who looks like this[^.]*: two hair puffs/.test(lastImageText), "coloring uses the child's look when named");
    await post("coloring", { prompt: "a dinosaur", age: "3-4", name: "Sade", childLook: "two hair puffs" });
    ok(!/hair puffs/.test(lastImageText), "coloring leaves the look out when the child isn't in the picture");
    [s, j] = await post("coloring", { prompt: "" }); ok(s === 400 && /Describe/.test(j.error), "empty prompt is rejected");
    [s, j] = await post("story", { name: "Sade", age: "3-4", character: "a cat", theme: "moon" }); ok(s === 200 && j.pages.length === 2 && j.character === "a cat", "story returns pages");
    [s, j] = await post("story", { name: "Ada", age: "7-8", character: "a fox", theme: "woods", childLook: "red braids, freckles", pronoun: "she" });
    ok(s === 200 && /she\/her/.test(lastText) && /red braids, freckles/.test(lastText) && /exactly 6 pages/.test(lastText) && /70 to 100 words/.test(lastText), "story uses look, pronouns and age-group guide");
    ok(/red braids/.test(j.look), "character look keeps the child's description");
    [s, j] = await post("story", { name: "Bo", age: "3-4" }); ok(/use the name Bo instead/.test(lastText) && /refrain/.test(lastText) && /exactly 4 pages/.test(lastText), "toddler stories avoid pronouns and use a refrain");
    [s, j] = await post("illustration", { scene: "a", look: "x", style: "line", ref: "data:image/png;base64," + PNG }); ok(s === 200 && j.image, "illustration with reference image");
    [s, j] = await post("words", { topic: "pets", age: "5-6" }); ok(s === 200 && j.words.join() === "cat,sun,bxb", "words are cleaned");
    for (let i = 0; i < 3; i++) [s, j] = await post("illustration", { scene: "a" }); ok(s === 429, "per-hour picture limit kicks in");
    [s, j] = await post("nope", {}); ok(s === 404, "unknown route is 404");

    // ---- Sign in with HS Finest ----
    const B = "http://127.0.0.1:3999", get = (p, h = {}) => fetch(B + p, { headers: h, redirect: "manual" });
    const jar = r => r.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
    let r = await get("/api/me"); j = await r.json(); ok(j.available === true && j.signedIn === false, "signed out: sign-in offered");
    r = await get("/api/me/items/book"); ok(r.status === 401, "account items need sign-in");
    r = await get("/api/auth/hsf/start?next=/"); const loc = new URL(r.headers.get("location")), pending = jar(r);
    ok(r.status === 302 && loc.pathname === "/auth/v1/oauth/authorize" && loc.searchParams.get("client_id") === CLIENT && loc.searchParams.get("code_challenge_method") === "S256" && /ls_oauth=/.test(pending), "start sends the browser to HS Finest with PKCE");
    const state = loc.searchParams.get("state");
    r = await get(`/api/auth/hsf/callback?code=good&state=wrong`, { cookie: pending }); ok(r.status === 302 && /hsf_error=/.test(r.headers.get("location")) && !/ls_session=[^;]/.test(jar(r)), "callback refuses a wrong state");
    r = await get(`/api/auth/hsf/callback?code=bad&state=${state}`, { cookie: pending }); ok(/hsf_error=/.test(r.headers.get("location")), "callback refuses a bad code");
    r = await get(`/api/auth/hsf/callback?code=good&state=${state}`, { cookie: pending });
    const session = r.headers.getSetCookie().map(c => c.split(";")[0]).find(c => c.startsWith("ls_session=")) || "";
    ok(r.status === 302 && r.headers.get("location") === "/" && session.length > 20, "callback signs in");
    ok(/HttpOnly/.test(r.headers.getSetCookie().find(c => c.startsWith("ls_session=")) || ""), "session cookie is HttpOnly");
    r = await get("/api/me", { cookie: session }); j = await r.json(); ok(j.signedIn && j.email === "parent@example.com" && j.pictures.limit === 2, "signed in: email and picture limit");
    r = await get("/api/me", { cookie: session.replace(/.$/, c => (c === "A" ? "B" : "A")) }); j = await r.json(); ok(j.signedIn === false, "a tampered session is ignored");
    const authed = (p, b, method = "POST", h = {}) => fetch(B + p, { method, headers: { "Content-Type": "application/json", cookie: session, ...h }, body: b === undefined ? undefined : JSON.stringify(b) }).then(async r => [r.status, await r.json()]);
    [s, j] = await authed("/api/coloring", { prompt: "a whale", age: "3-4" }); ok(s === 200 && j.pictures.used === 1, "pictures counted per account");
    [s, j] = await authed("/api/illustration", { scene: "a" }); ok(s === 200 && j.pictures.used === 2, "story pictures count too");
    [s, j] = await authed("/api/illustration", { scene: "a" }); ok(s === 429 && /all 2 pictures/.test(j.error), "account daily limit kicks in");
    const story = { id: 1700000000000, title: "Moon Boat", name: "Sade", cover: { scene: "c", svg: "data:image/png;base64," + PNG }, pages: [{ text: "One.", scene: "a", svg: "data:image/png;base64," + PNG, err: "x" }] };
    [s, j] = await authed("/api/me/items/book/1700000000000", { item: story }, "PUT");
    const pic = j.item?.cover?.svg || "";
    ok(s === 200 && /^\/api\/me\/img\/[a-f0-9]{64}\.png$/.test(pic) && j.item.pages[0].svg === pic && j.item.pages[0].err === undefined, "saving a story keeps pictures in the account");
    [s, j] = await authed("/api/me/items/book", undefined, "GET"); ok(s === 200 && j.items.length === 1 && j.items[0].title === "Moon Boat", "bookshelf lists from the account");
    r = await get(pic, { cookie: session }); ok(r.status === 200 && r.headers.get("content-type") === "image/png" && Buffer.from(await r.arrayBuffer()).equals(Buffer.from(PNG, "base64")), "saved picture is served back");
    r = await get(pic); ok(r.status === 401, "saved pictures need sign-in");
    [s, j] = await authed("/api/me/items/book/1700000000000", { item: { ...story, title: "Other" }, ifAbsent: true }, "PUT");
    [s, j] = await authed("/api/me/items/book", undefined, "GET"); ok(j.items[0].title === "Moon Boat", "copying from the device doesn't overwrite the account");
    [s, j] = await authed("/api/me/items/coloring/" + encodeURIComponent("cb:sade"), { item: { id: "cb:sade", name: "Sade", pages: [{ id: 1, title: "Whale", svg: "data:image/png;base64," + PNG }] } }, "PUT");
    [s, j] = await authed("/api/me/items/coloring/" + encodeURIComponent("cb:sade"), undefined, "GET"); ok(s === 200 && j.item.pages[0].svg === pic, "coloring book saved to the account");
    [s, j] = await authed("/api/me/items/book/1700000000000", undefined, "DELETE", { origin: "https://evil.example" }); ok(s === 403, "cross-site writes are refused");
    [s, j] = await authed("/api/me/items/book/1700000000000", undefined, "DELETE"); [s, j] = await authed("/api/me/items/book", undefined, "GET"); ok(j.items.length === 0, "deleting a story");
    r = await fetch(B + "/api/auth/logout", { method: "POST", headers: { cookie: session } }); ok(r.status === 200 && /ls_session=;.*Max-Age=0/.test(r.headers.getSetCookie().join("\n")), "sign out clears the session");
  } finally { app.kill(); fake.close(); supa.close(); }
}));
