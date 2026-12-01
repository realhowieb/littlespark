// Starts a fake Gemini API and the app, then checks every /api route. No real key needed.
const http = require("node:http"), { spawn } = require("node:child_process"), path = require("node:path");
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
let lastText = "", lastImageText = "";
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
}).listen(0, async () => {
  const app = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, PORT: "3999", GEMINI_API_KEY: "test-key", GEMINI_API_BASE: `http://127.0.0.1:${fake.address().port}/`, HOURLY_IMAGES_PER_IP: "4" }, stdio: "inherit" });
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
  } finally { app.kill(); fake.close(); }
});
