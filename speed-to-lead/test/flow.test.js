// Runs the real Worker locally against stand-ins for Claude, Twilio and Turnstile.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHmac } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = 8911, MOCK = 8912, TOKEN = "test-token", APP = `http://127.0.0.1:${PORT}`;
const sent = [], aiCalls = [];
let ai, aiDelay = 0, aiFail = false, smsFail = null, worker, mock, dir, sidN = 0, ipN = 0;
const plan = (over) => ({ reply: "Got it. Where is the job?", temperature: "warm", timeline: "", location: "", notes: "", book_slot: 0, booking_answer: "", handoff: false, done: false, ...over });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what) {
  for (let i = 0; i < 100; i++) { const v = await fn(); if (v) return v; await wait(50); }
  assert.fail(`timed out waiting for ${what}`);
}

const VARS = {
  DEV_MODE: "false", SMS_ENABLED: "true", ANTHROPIC_API_KEY: "k", ANTHROPIC_BASE_URL: `http://127.0.0.1:${MOCK}`,
  TWILIO_BASE: `http://127.0.0.1:${MOCK}`, TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: TOKEN, TWILIO_FROM: "+14035550100",
  TURNSTILE_URL: `http://127.0.0.1:${MOCK}/turnstile`, TURNSTILE_SECRET: "s", TURNSTILE_SITE_KEY: "site",
  ADMIN_PASSWORD: "a-long-password", MAX_DEMOS_PER_DAY: "12", MAX_REPLIES_PER_DEMO: "4",
};

before(async () => {
  mock = createServer(async (req, res) => {
    let body = ""; for await (const c of req) body += c;
    const reply = (code, data) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    if (req.url === "/turnstile") return reply(200, { success: new URLSearchParams(body).get("response") === "human" });
    if (req.url.endsWith("/Messages.json")) {
      if (smsFail) return reply(400, { code: smsFail });
      const sid = `SMout${++sidN}`; sent.push({ sid, ...Object.fromEntries(new URLSearchParams(body)) });
      return reply(201, { sid });
    }
    if (req.url.startsWith("/v1/messages")) {
      aiCalls.push(JSON.parse(body));
      if (aiFail) return reply(400, { type: "error", error: { type: "invalid_request_error", message: "no" } });
      const text = JSON.stringify(ai);
      await wait(aiDelay);
      return reply(200, { id: "m", type: "message", role: "assistant", model: "x", stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 1, output_tokens: 1 } });
    }
    reply(404, {});
  }).listen(MOCK, "127.0.0.1");
  dir = mkdtempSync(join(tmpdir(), "stl-"));
  writeFileSync(join(dir, "vars"), Object.entries(VARS).map(([k, v]) => `${k}="${v}"`).join("\n"));
  worker = spawn("npx", ["wrangler", "dev", "--port", PORT, "--ip", "127.0.0.1", "--persist-to", dir, "--env-file", join(dir, "vars")],
    { detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } });
  let log = ""; worker.stdout.on("data", (d) => (log += d)); worker.stderr.on("data", (d) => (log += d));
  for (let i = 0; i < 120; i++) { try { if ((await fetch(`${APP}/api/config`)).ok) return; } catch { /* not up yet */ } await wait(500); }
  throw new Error(`worker did not start\n${log}`);
});
after(() => { try { process.kill(-worker.pid); } catch { /* gone */ } mock.close(); rmSync(dir, { recursive: true, force: true }); });

const post = async (path, body, headers = {}) => {
  const r = await fetch(APP + path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: r.status, ...(await r.json()) };
};
const start = (over, ip = `10.0.0.${++ipN}`) => post("/api/start", {
  channel: "sms", name: "Sam", company: "Ridgeline", job: "kitchen", phone: "403 555 0199", consent: true, turnstile: "human", ...over,
}, { "CF-Connecting-IP": ip });
const view = async (id) => (await fetch(`${APP}/api/lead/${id}`)).json();
async function twilio(path, fields, { sign = true } = {}) {
  const url = APP + path;
  const data = url + Object.keys(fields).sort().map((k) => k + fields[k]).join("");
  const sig = createHmac("sha1", sign ? TOKEN : "wrong").update(data).digest("base64");
  return fetch(url, { method: "POST", headers: { "X-Twilio-Signature": sig }, body: new URLSearchParams(fields) });
}
const text = (from, body, sid = `SMin${++sidN}`) => twilio("/twilio/inbound", { From: from, Body: body, MessageSid: sid });

test("form to booked visit, over text", async () => {
  sent.length = 0;
  const { id } = await start();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].To, "+14035550199");
  assert.match(sent[0].Body, /^First Reply demo by Market Studio.*Hi Sam.*STOP/);
  assert.doesNotMatch(sent[0].Body, /Ridgeline/);

  ai = plan({ timeline: "next month" });
  assert.equal((await text("+14035550199", "Next month")).status, 200);
  await until(() => sent.length === 2, "the AI's reply");
  assert.equal((await view(id)).timeline, "next month");
  const call = aiCalls.at(-1);
  assert.equal(call.messages[0].role, "user");
  assert.equal(call.messages.at(-1).content, "Next month");

  ai = plan({ reply: "ignored", location: "Beltline", book_slot: 2 });
  await text("+14035550199", "Beltline, the second one works");
  await until(() => sent.length === 4, "the booking and owner texts");
  assert.match(sent[2].Body, /^You're booked with Ridgeline for .* at 4:00 pm/);
  assert.match(sent[3].Body, /as the owner: New booking, Sam.*Beltline, next month/);
  const v = await view(id);
  assert.match(v.booked, /4:00 pm/);
  assert.equal(v.temperature, "hot");
  assert.equal(v.messages, undefined, "texts are not shown on the page");
  assert.equal(v.phone, undefined);
});

test("a booking also answers a question, and the time can be changed", async () => {
  const { id } = await start({ channel: "web" });
  ai = plan({ reply: "ignored", book_slot: 1, booking_answer: "I'm an AI assistant." });
  let v = await post(`/api/lead/${id}/message`, { text: "The first one. Are you a person?" });
  const first = v.booked;
  assert.match(v.messages.at(-2).body, /^You're booked .*nobody is coming\.\) I'm an AI assistant\.$/);
  ai = plan({ reply: "ignored", book_slot: 2 });
  v = await post(`/api/lead/${id}/message`, { text: "Can we do the second one instead?" });
  assert.notEqual(v.booked, first);
  assert.match(v.messages.at(-1).body, /as the owner: Booking changed, Sam/);
  const changed = v.booked;
  ai = plan({ reply: "See you then." });
  v = await post(`/api/lead/${id}/message`, { text: "Thanks" });
  assert.equal(v.messages.at(-1).body, "See you then.");
  assert.equal(v.booked, changed);
});

test("one demo per number per day", async () => assert.equal((await start()).status, 429));

test("forged and repeated webhooks do nothing", async () => {
  const n = sent.length;
  assert.equal((await twilio("/twilio/inbound", { From: "+14035550199", Body: "hi", MessageSid: "SMx" }, { sign: false })).status, 403);
  await start({ phone: "403 555 0142" });
  ai = plan();
  await text("+14035550142", "hello", "SMsame"); await text("+14035550142", "hello", "SMsame");
  await wait(600);
  assert.equal(sent.length, n + 2);
});

test("several quick texts get one more reply, not one each", async () => {
  await start({ phone: "403 555 0143" });
  const n = sent.length;
  aiDelay = 400; ai = plan();
  await Promise.all(["a", "b", "c", "d"].map((b) => text("+14035550143", b)));
  await wait(1800); aiDelay = 0;
  assert.ok(sent.length - n <= 2, `${sent.length - n} replies`);
});

test("STOP ends it, even while the AI is writing, and blocks new demos", async () => {
  const { id } = await start({ phone: "403 555 0144", followUp: true });
  const n = sent.length;
  aiDelay = 500; ai = plan();
  await text("+14035550144", "hello"); await wait(100); await text("+14035550144", "Stop");
  await wait(900); aiDelay = 0;
  assert.equal(sent.length, n);
  assert.equal((await view(id)).status, "Opted out");
  assert.equal((await start({ phone: "403 555 0144" })).status, 403);
});

test("asking for a person hands over and ends", async () => {
  const { id } = await start({ phone: "403 555 0145" });
  ai = plan({ reply: "Someone from Ridgeline will call you.", handoff: true });
  await text("+14035550145", "can I talk to someone");
  const v = await until(async () => { const x = await view(id); return x.closed && x; }, "handover");
  assert.equal(v.status, "Wants a person to call");
});

test("AI failure sends an apology, and replies are capped", async () => {
  await start({ phone: "403 555 0146" });
  const n = sent.length;
  aiFail = true; await text("+14035550146", "hi"); await until(() => sent.length === n + 1, "apology"); aiFail = false;
  assert.match(sent.at(-1).Body, /snag/);
  ai = plan();
  for (let i = 0; i < 6; i++) { await text("+14035550146", `msg ${i}`); await wait(250); }
  assert.equal(sent.length, n + 4);
});

test("strangers who text the number get no reply", async () => {
  const n = sent.length, calls = aiCalls.length;
  await text("+14035559999", "hello?"); await wait(400);
  assert.equal(sent.length, n); assert.equal(aiCalls.length, calls);
});

test("bad requests are refused before anything is sent", async () => {
  const n = sent.length;
  assert.equal((await start({ turnstile: "bot" })).status, 403);
  assert.equal((await start({ consent: false, phone: "403 555 0150" })).status, 400);
  assert.equal((await start({ phone: "212 555 0123" })).useWeb, true);
  assert.equal((await start({ phone: "876 555 0123" })).status, 400);
  assert.equal((await start({ job: "constructor" })).status, 400);
  assert.equal(sent.length, n);
});

test("a number Twilio rejects can be corrected and retried", async () => {
  smsFail = 21211; assert.equal((await start({ phone: "403 555 0151" })).status, 502); smsFail = null;
  assert.ok((await start({ phone: "403 555 0151" })).id);
});

test("on-page chat works without a phone and sends no texts", async () => {
  const n = sent.length;
  const { id } = await start({ channel: "web", phone: "" });
  ai = plan();
  const v = await post(`/api/lead/${id}/message`, { text: "Next week <b>please</b>" });
  assert.deepEqual(v.messages.map((m) => m.dir), ["out", "in", "out"]);
  assert.equal(sent.length, n);
});

test("limits: per visitor, then per day", async () => {
  const codes = [];
  for (let i = 0; i < 4; i++) codes.push((await start({ channel: "web" }, "10.9.9.9")).status);
  assert.equal(codes.at(-1), 429);
  for (let i = 0; i < 6; i++) codes.push((await start({ channel: "web" })).status);
  assert.equal(codes.at(-1), 429);
});

test("lead list needs the password", async () => {
  const get = (pw) => fetch(`${APP}/admin`, { headers: { Authorization: `Basic ${btoa(`x:${pw}`)}` } });
  assert.equal((await get("nope")).status, 401);
  const html = await (await get("a-long-password")).text();
  assert.match(html, /Ridgeline/);
});
