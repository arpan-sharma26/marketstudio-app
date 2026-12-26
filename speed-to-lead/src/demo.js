import { DurableObject } from "cloudflare:workers";
import { nextReply } from "./ai.js";
import { sendSms } from "./twilio.js";
import { CONSENT, JOBS, bookedText, firstText, keyword, makeSlots, ownerText, segments } from "./text.js";

const DAY = 86400e3;
const KEEP_MESSAGES = 30 * DAY;
const KEEP_LEADS = 180 * DAY;
const SNAG = "Sorry, the demo hit a snag. Please text again in a minute.";

const fail = (error, status = 429) => ({ error, status });

// One instance holds everything, so the spending limits are counted in one place.
export class Demo extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.queue = new Map(); // lead id -> promise, so one lead gets one reply at a time
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS leads (
        id TEXT PRIMARY KEY, created INTEGER, channel TEXT, name TEXT, phone TEXT, company TEXT, job TEXT,
        status TEXT, temperature TEXT DEFAULT 'new', timeline TEXT DEFAULT '', location TEXT DEFAULT '',
        notes TEXT DEFAULT '', slots TEXT, booked TEXT, follow_up INTEGER, consent TEXT,
        replies INTEGER DEFAULT 0, closed INTEGER DEFAULT 0, first_ms INTEGER);
      CREATE INDEX IF NOT EXISTS leads_phone ON leads (phone, created);
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id TEXT, dir TEXT, body TEXT, at INTEGER, sid TEXT UNIQUE, status TEXT);
      CREATE INDEX IF NOT EXISTS messages_lead ON messages (lead_id, id);
      CREATE TABLE IF NOT EXISTS optouts (phone TEXT PRIMARY KEY, at INTEGER);
      CREATE TABLE IF NOT EXISTS counters (key TEXT PRIMARY KEY, n INTEGER, expires INTEGER);`);
  }

  one(query, ...args) { return this.sql.exec(query, ...args).toArray()[0] || null; }
  limit(name) { const n = Number(this.env[name]); return Number.isFinite(n) ? n : 0; }

  // Checks every limit first and only then counts, so a refused request uses nothing up.
  spend(items) {
    const now = Date.now();
    const iso = new Date(now).toISOString();
    const rows = items.map(([name, period, max, n = 1]) => ({
      key: `${name}:${period === "month" ? iso.slice(0, 7) : iso.slice(0, 10)}`, max, n,
      expires: now + (period === "month" ? 32 : 2) * DAY,
    }));
    for (const r of rows) {
      if ((this.one("SELECT n FROM counters WHERE key = ?", r.key)?.n || 0) + r.n > r.max) return false;
    }
    for (const r of rows) {
      this.sql.exec("INSERT INTO counters VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET n = n + excluded.n", r.key, r.n, r.expires);
    }
    return true;
  }

  spendSms(n) { return this.spend([["sms", "day", this.limit("MAX_SMS_PER_DAY"), n], ["sms-m", "month", this.limit("MAX_SMS_PER_MONTH"), n]]); }
  spendAi() { return this.spend([["ai", "day", this.limit("MAX_AI_PER_DAY")], ["ai-m", "month", this.limit("MAX_AI_PER_MONTH")]]); }

  async start({ name, company, jobKey, phone, followUp, ip, origin }) {
    const started = Date.now();
    const channel = phone ? "sms" : "web";
    const job = JOBS[jobKey];
    const text = firstText(name, job);

    if (phone) {
      if (this.one("SELECT 1 FROM optouts WHERE phone = ?", phone)) return fail("This number opted out of texts. Text START to our number to opt back in.", 403);
      if (this.one("SELECT 1 FROM leads WHERE phone = ? AND created > ?", phone, started - DAY)) return fail("This number already tried the demo today. Please try again tomorrow.");
    }
    if (!this.spend([
      [`ip:${ip}`, "day", this.limit("MAX_DEMOS_PER_IP_PER_DAY")],
      ["demos", "day", this.limit("MAX_DEMOS_PER_DAY")],
    ])) return fail("The demo has reached its limit for today. Please try again tomorrow.");
    if (phone && !this.spendSms(segments(text))) return fail("The demo has reached its texting limit. Please try again later.");

    const id = crypto.randomUUID();
    this.sql.exec(
      "INSERT INTO leads (id, created, channel, name, phone, company, job, status, slots, follow_up, consent) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      id, started, channel, name, phone, company, job.label, "Texting now", JSON.stringify(makeSlots()), followUp ? 1 : 0, phone ? CONSENT : null);
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(started + DAY);

    try {
      await this.deliver(this.lead(id), text, origin);
    } catch (err) {
      console.error("first text failed", err.message);
      this.sql.exec("DELETE FROM leads WHERE id = ?", id); // so they can fix the number and retry
      return fail("We couldn't text that number. Please check it's a mobile number and try again.", 502);
    }
    this.sql.exec("UPDATE leads SET status = 'Waiting for a reply', first_ms = ? WHERE id = ?", Date.now() - started, id);
    return { id };
  }

  lead(id) { return this.one("SELECT * FROM leads WHERE id = ?", id); }

  async deliver(lead, body, origin) {
    const sid = lead.channel === "sms" ? await sendSms(this.env, lead.phone, body, `${origin}/twilio/status`) : null;
    this.sql.exec("INSERT INTO messages (lead_id, dir, body, at, sid, status) VALUES (?, 'out', ?, ?, ?, 'sent')", lead.id, body, Date.now(), sid);
  }

  async say(lead, text, origin) {
    if (this.one("SELECT 1 FROM optouts WHERE phone = ?", lead.phone || "")) return;
    if (lead.channel === "sms" && !this.spendSms(segments(text))) return this.close(lead.id);
    await this.deliver(lead, text, origin);
  }

  // A text from Twilio.
  async inboundSms({ from, body, sid, origin }) {
    if (this.one("SELECT 1 FROM messages WHERE sid = ?", sid)) return; // Twilio retried the webhook
    if (this.optOutOnly({ from, body })) return;
    if (this.one("SELECT 1 FROM optouts WHERE phone = ?", from)) return;
    const lead = this.one("SELECT * FROM leads WHERE phone = ? AND created > ? ORDER BY created DESC", from, Date.now() - DAY);
    if (!lead || lead.closed) return; // unknown and finished numbers get no reply, so they cost nothing more
    if (!this.spendSms(segments(body))) return;
    await this.receive(lead, body, sid, origin);
  }

  // Handles STOP, START and HELP. Returns true if the text was one of those.
  optOutOnly({ from, body }) {
    const word = keyword(body);
    if (word === "stop") {
      this.sql.exec("INSERT OR REPLACE INTO optouts VALUES (?, ?)", from, Date.now());
      this.sql.exec("UPDATE leads SET closed = 1, status = 'Opted out', follow_up = 0 WHERE phone = ?", from);
    }
    if (word === "start") this.sql.exec("DELETE FROM optouts WHERE phone = ?", from);
    return word !== null;
  }

  // A message typed on the page, when texting is off.
  async inboundWeb(id, body) {
    const lead = this.lead(id);
    if (!lead || lead.channel !== "web" || lead.created < Date.now() - DAY) return fail("This demo has ended.", 404);
    if (lead.closed) return fail("This demo has ended.", 409);
    await this.receive(lead, body, null, "");
    return this.view(id);
  }

  async receive(lead, body, sid, origin) {
    this.sql.exec("INSERT INTO messages (lead_id, dir, body, at, sid, status) VALUES (?, 'in', ?, ?, ?, 'received')",
      lead.id, String(body).slice(0, 500), Date.now(), sid);
    const run = (this.queue.get(lead.id) || Promise.resolve()).then(() => this.respond(lead.id, origin))
      .catch((err) => console.error("reply failed", err.message));
    this.queue.set(lead.id, run);
    await run;
    if (this.queue.get(lead.id) === run) this.queue.delete(lead.id);
  }

  async respond(id, origin) {
    const lead = this.lead(id);
    if (!lead || lead.closed) return;
    const history = this.sql.exec("SELECT dir, body FROM messages WHERE lead_id = ? ORDER BY id", id).toArray();
    if (history.at(-1).dir !== "in") return; // several quick texts were already answered together
    if (lead.replies >= this.limit("MAX_REPLIES_PER_DEMO") || !this.spendAi()) return this.close(id);

    let out;
    try {
      out = await nextReply(this.env, lead, JSON.parse(lead.slots), history);
    } catch (err) {
      console.error("AI failed", err.message);
      out = null;
    }
    // They may have texted STOP while the AI was writing.
    if (this.lead(id)?.closed) return;

    const booked = out && out.slot !== lead.booked ? out.slot : null; // a first booking or a changed time
    const text = !out ? SNAG : booked ? bookedText(booked, lead.company, out.bookingAnswer) : out.reply;
    const last = lead.replies + 1 >= this.limit("MAX_REPLIES_PER_DEMO");
    this.sql.exec("UPDATE leads SET replies = replies + 1 WHERE id = ?", id);
    if (out) {
      const status = booked || lead.booked ? `Booked ${booked || lead.booked}` : out.handoff ? "Wants a person to call" : out.done ? "Follow up later" : "Chatting";
      this.sql.exec("UPDATE leads SET temperature = ?, timeline = ?, location = ?, notes = ?, booked = ?, status = ?, closed = ? WHERE id = ?",
        booked || lead.booked ? "hot" : out.temperature, out.timeline || lead.timeline, out.location || lead.location, out.notes || lead.notes,
        booked || lead.booked, status, out.done && !booked ? 1 : last ? 1 : 0, id);
    }
    await this.say(lead, text, origin);
    if (booked) await this.say(lead, ownerText(this.lead(id), !!lead.booked), origin);
  }

  close(id) { this.sql.exec("UPDATE leads SET closed = 1 WHERE id = ?", id); }

  deliveryStatus(sid, status) {
    const row = this.one("UPDATE messages SET status = ? WHERE sid = ? RETURNING lead_id", status, sid);
    if (row && (status === "undelivered" || status === "failed")) {
      this.sql.exec("UPDATE leads SET status = 'Text not delivered' WHERE id = ? AND replies = 0", row.lead_id);
    }
  }

  // What the visitor's page may see. For real texts the conversation stays on the phone:
  // whoever filled in the form might not be the person holding it.
  view(id) {
    const lead = this.lead(id);
    if (!lead || lead.created < Date.now() - DAY) return null;
    const { channel, name, company, job, status, temperature, timeline, location, booked, closed, first_ms } = lead;
    const out = { channel, name, company, job, status, temperature, timeline, location, booked, closed: !!closed, firstMs: first_ms };
    if (channel === "web") {
      out.messages = this.sql.exec("SELECT dir, body FROM messages WHERE lead_id = ? ORDER BY id", id).toArray();
    }
    return out;
  }

  adminData() {
    const iso = new Date().toISOString();
    const n = (key) => this.one("SELECT n FROM counters WHERE key = ?", key)?.n || 0;
    return {
      leads: this.sql.exec("SELECT * FROM leads ORDER BY created DESC LIMIT 200").toArray(),
      usage: {
        demosToday: n(`demos:${iso.slice(0, 10)}`),
        smsMonth: n(`sms-m:${iso.slice(0, 7)}`), smsMax: this.limit("MAX_SMS_PER_MONTH"),
        aiMonth: n(`ai-m:${iso.slice(0, 7)}`), aiMax: this.limit("MAX_AI_PER_MONTH"),
      },
    };
  }

  // Daily clean-up of old data. Opt-outs are kept for good.
  async alarm() {
    const now = Date.now();
    this.sql.exec("DELETE FROM messages WHERE at < ?", now - KEEP_MESSAGES);
    this.sql.exec("DELETE FROM leads WHERE created < ?", now - KEEP_LEADS);
    this.sql.exec("DELETE FROM counters WHERE expires < ?", now);
    await this.ctx.storage.setAlarm(now + DAY);
  }
}
