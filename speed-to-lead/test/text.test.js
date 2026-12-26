import test from "node:test";
import assert from "node:assert/strict";
import * as t from "../src/text.js";

test("phone numbers: Canada and US pass, costly or odd +1 numbers don't", () => {
  assert.deepEqual(t.parsePhone("(403) 555-0123"), { e164: "+14035550123", country: "CA" });
  assert.deepEqual(t.parsePhone("+1 212 555 0123"), { e164: "+12125550123", country: "US" });
  for (const bad of ["876 555 0123", "900 555 0123", "800 555 0123", "+44 7700 900123", "403555", "911 555 0123", "403 055 0123", ""]) {
    assert.equal(t.parsePhone(bad), null, bad);
  }
});

test("the first text can't carry a message or link from the form", () => {
  assert.equal(t.cleanName("Sam visit evil.com"), "Sam");
  assert.equal(t.cleanName("evil.com/x1"), "evilcomx");
  assert.equal(t.cleanName("Zoë"), "Zoë");
  assert.equal(t.cleanCompany("Bob's <b>Pipes</b> http://x.co"), "Bob's b Pipes b http x co");
});

test("first texts are plain characters and mostly one segment", () => {
  for (const job of Object.values(t.JOBS)) {
    const s = t.firstText("Daniel", job);
    assert.equal(t.segments(s), 1, `${s.length}: ${s}`);
    assert.match(s, /Market Studio.*STOP/);
  }
});

test("plain text removes emoji and curly quotes and trims at a sentence", () => {
  assert.equal(t.plainText("It\u2019s great \u{1F600} \u2014 really\u2026"), "It's great - really...");
  const long = t.plainText("One sentence here. ".repeat(30));
  assert.ok(long.length <= 300 && long.endsWith("."));
  assert.equal(t.segments("\u{1F600}".repeat(40)), 2);
});

test("opt-out words in English and French", () => {
  for (const w of ["STOP", "stop.", " Unsubscribe ", "ARRÊT", "arret"]) assert.equal(t.keyword(w), "stop", w);
  assert.equal(t.keyword("start"), "start");
  assert.equal(t.keyword("Help"), "help");
  assert.equal(t.keyword("please stop by on Friday"), null);
});

test("visit times skip Sundays and holidays", () => {
  const slots = t.makeSlots(new Date("2026-12-24T19:00:00Z"));
  assert.deepEqual(slots, ["Mon, Dec 28 at 10:00 am", "Tue, Dec 29 at 4:00 pm", "Wed, Dec 30 at 9:00 am", "Thu, Dec 31 at 1:00 pm"]);
});
