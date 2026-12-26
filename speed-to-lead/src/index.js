import { CONSENT, JOBS, cleanCompany, cleanName, parsePhone } from "./text.js";
import { validSignature } from "./twilio.js";
import { adminPage } from "./admin.js";
export { Demo } from "./demo.js";

const json = (data, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const twiml = () => new Response("<Response/>", { headers: { "Content-Type": "text/xml" } });

const demoOn = (env) => env.DEMO_ENABLED === "true" && Boolean(env.ANTHROPIC_API_KEY) &&
  (Boolean(env.TURNSTILE_SECRET && env.TURNSTILE_SITE_KEY) || env.DEV_MODE === "true");
const smsOn = (env) => env.SMS_ENABLED === "true" &&
  Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && /^\+1\d{10}$/.test(env.TWILIO_FROM || ""));

async function sha256(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Cloudflare's bot check. Skipped only for local development.
async function human(env, token, ip) {
  if (!env.TURNSTILE_SECRET) return env.DEV_MODE === "true";
  if (!token) return false;
  const res = await fetch(env.TURNSTILE_URL || "https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: String(token), remoteip: ip }),
  });
  return (await res.json().catch(() => ({}))).success === true;
}

async function readJson(request) {
  const text = await request.text();
  if (text.length > 8000) return null;
  try { const v = JSON.parse(text); return v && typeof v === "object" ? v : null; } catch { return null; }
}

async function isAdmin(request, env) {
  if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 12) return false;
  const header = request.headers.get("Authorization") || "";
  let given = "";
  try { given = atob(header.replace(/^Basic /, "")).split(":").slice(1).join(":"); } catch { return false; }
  return (await sha256(given)) === (await sha256(env.ADMIN_PASSWORD));
}

async function start(request, env, demo, url) {
  if (!demoOn(env)) return json({ error: "The demo is switched off right now." }, 503);
  const b = await readJson(request);
  if (!b) return json({ error: "Bad request." }, 400);
  const name = cleanName(b.name), company = cleanCompany(b.company);
  if (!name) return json({ error: "Please enter your first name." }, 400);
  if (!company) return json({ error: "Please enter your company name." }, 400);
  if (!Object.hasOwn(JOBS, b.job)) return json({ error: "Please pick a job." }, 400);

  let phone = null;
  if (b.channel === "sms") {
    if (!smsOn(env)) return json({ error: "Texting is switched off right now." }, 503);
    const p = parsePhone(b.phone);
    if (!p) return json({ error: "Please enter a 10-digit Canadian mobile number." }, 400);
    if (p.country === "US" && env.ALLOW_US !== "true") {
      return json({ error: "We can only text Canadian numbers for now. Try it on this page instead.", useWeb: true }, 400);
    }
    if (b.consent !== true) return json({ error: "Please tick the box so we can text you." }, 400);
    phone = p.e164;
  }

  const ip = request.headers.get("CF-Connecting-IP") || "local";
  if (!(await human(env, b.turnstile, ip))) return json({ error: "The bot check didn't pass. Please try again." }, 403);
  const res = await demo.start({
    name, company, jobKey: b.job, phone, origin: url.origin,
    followUp: phone !== null && b.followUp === true,
    ip: (await sha256(`${env.TURNSTILE_SECRET || "dev"}:${ip}`)).slice(0, 24),
  });
  return res.error ? json({ error: res.error }, res.status) : json(res);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const post = request.method === "POST";
    const demo = env.DEMO.get(env.DEMO.idFromName("demo"));

    if (path === "/api/config") {
      return json({
        on: demoOn(env), sms: smsOn(env), siteKey: env.TURNSTILE_SITE_KEY || "", consent: CONSENT,
        jobs: Object.entries(JOBS).map(([key, j]) => ({ key, label: j.label })),
      });
    }
    if (path === "/api/start" && post) return start(request, env, demo, url);

    const m = path.match(/^\/api\/lead\/([0-9a-f-]{36})(\/message)?$/);
    if (m && !m[2] && !post) {
      const view = await demo.view(m[1]);
      return view ? json(view) : json({ error: "This demo has ended." }, 404);
    }
    if (m && m[2] && post) {
      if (!demoOn(env)) return json({ error: "The demo is switched off right now." }, 503);
      const text = String((await readJson(request))?.text || "").trim();
      if (!text) return json({ error: "Type a message first." }, 400);
      const res = await demo.inboundWeb(m[1], text);
      return res?.error ? json({ error: res.error }, res.status) : json(res);
    }

    if (path.startsWith("/twilio/") && post) {
      const params = new URLSearchParams(await request.text());
      if (!(await validSignature(env, request.url, params, request.headers.get("X-Twilio-Signature")))) {
        return new Response("Bad signature", { status: 403 });
      }
      const sid = params.get("MessageSid") || "";
      if (path === "/twilio/status") await demo.deliveryStatus(sid, params.get("MessageStatus") || "");
      if (path === "/twilio/inbound") {
        const msg = { from: params.get("From") || "", body: params.get("Body") || "", sid, origin: url.origin };
        // Answer Twilio right away and write the reply in the background. With the demo
        // switched off, only STOP and START are still handled.
        if (demoOn(env) && smsOn(env)) ctx.waitUntil(demo.inboundSms(msg));
        else await demo.optOutOnly(msg);
      }
      return twiml();
    }

    if (path === "/admin") {
      if (!(await isAdmin(request, env))) {
        return new Response("Sign in needed", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="Leads"' } });
      }
      return adminPage(await demo.adminData());
    }
    return json({ error: "Not found" }, 404);
  },
};
