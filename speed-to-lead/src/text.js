// Phone numbers, text clean-up and message templates. No I/O in this file.

const CANADA = new Set(("204 226 236 249 250 257 263 289 306 343 354 365 367 368 382 387 403 416 418 428 431 437 " +
  "438 450 468 474 506 514 519 548 579 581 584 587 604 613 639 647 672 683 705 709 742 753 778 780 782 807 819 " +
  "825 867 873 879 902 905 942").split(" "));

// +1 numbers that are not in the US or Canada (Caribbean and Pacific; some cost far
// more to text), plus toll-free, premium and other non-mobile codes.
const BLOCKED = new Set(("242 246 264 268 284 340 345 441 473 649 658 664 670 671 684 721 758 767 784 787 809 829 " +
  "849 868 869 876 939 800 822 833 844 855 866 877 880 881 882 883 888 900 500 521 522 523 524 525 526 527 528 " +
  "529 532 533 544 566 577 588 600 622 700 710").split(" "));

// Returns { e164, country: "CA" | "US" } or null.
export function parsePhone(input) {
  let d = String(input || "").replace(/\D/g, "");
  if (d.length === 11 && d[0] === "1") d = d.slice(1);
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(d)) return null;
  const area = d.slice(0, 3);
  if (BLOCKED.has(area) || area.endsWith("11")) return null;
  return { e164: `+1${d}`, country: CANADA.has(area) ? "CA" : "US" };
}

// One word, letters only: the name goes into the first text, so it must not be able
// to carry a message or a link to someone else's phone.
export function cleanName(input) {
  const first = String(input || "").trim().split(/\s+/)[0] || "";
  return first.replace(/[^\p{L}'-]/gu, "").slice(0, 20);
}

export function cleanCompany(input) {
  return String(input || "").replace(/[^\p{L}\p{N}&' -]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 40);
}

// Plain characters keep a text at 160 characters a segment. One emoji or curly quote
// would drop that to 70 and double the cost.
export function plainText(input, max = 300) {
  const s = String(input || "")
    .replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-").replace(/\u2026/g, "...")
    .normalize("NFKD").replace(/[^\x20-\x7E\n]/g, "").replace(/[`^{}\[\]~|\\]/g, "")
    .replace(/[ \t]+/g, " ").trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  return end > max / 2 ? cut.slice(0, end + 1) : `${cut.slice(0, max - 3).trimEnd()}...`;
}

export function segments(text) {
  const s = String(text || "");
  if (/^[\x20-\x7E\n\r]*$/.test(s)) return s.length <= 160 ? 1 : Math.ceil(s.length / 153);
  return s.length <= 70 ? 1 : Math.ceil(s.length / 67);
}

const START = "When are you hoping to start?";
const SOON = "How soon do you need someone out?";
export const JOBS = {
  kitchen: { label: "Kitchen renovation", ask: START },
  bathroom: { label: "Bathroom renovation", ask: START },
  basement: { label: "Basement development", ask: START },
  roofing: { label: "Roofing", ask: SOON },
  plumbing: { label: "Plumbing", ask: SOON },
  hvac: { label: "Heating and cooling", ask: SOON },
  electrical: { label: "Electrical work", ask: SOON },
};

export const CONSENT = "Text me the demo. I'll get about 7 texts from Market Studio, written by AI. " +
  "This is my own number. Reply STOP any time.";

// Never includes the company name: until the person replies we don't know the number is theirs.
export function firstText(name, job) {
  return plainText(`First Reply demo by Market Studio, marketstudio.ca. Hi ${name}, thanks for your ` +
    `${job.label.toLowerCase()} request. ${job.ask} Reply STOP to end.`);
}

export function bookedText(slot, company, answer = "") {
  return plainText(`You're booked with ${company} for ${slot}. (This is a demo, so nobody is coming.)${answer ? ` ${answer}` : ""}`);
}

// Sent after the booking, to show what the business owner receives.
export function ownerText(lead, changed = false) {
  const details = [lead.job, lead.location, lead.timeline].filter(Boolean).join(", ");
  return plainText(`And this is the text you'd get as the owner: ${changed ? "Booking changed" : "New booking"}, ${lead.name}, ${lead.booked}. ` +
    `${details}. Want First Reply for ${lead.company}? marketstudio.ca`);
}

// STOP and START words Twilio acts on. Twilio also sends the reply for these and for HELP.
export function keyword(body) {
  const w = String(body || "").trim().toUpperCase().replace(/[.!]+$/, "");
  if (["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "REVOKE", "OPTOUT", "ARRET"].includes(
    w.normalize("NFKD").replace(/[^A-Z]/g, ""))) return "stop";
  if (["START", "UNSTOP"].includes(w)) return "start";
  if (["HELP", "INFO", "AIDE"].includes(w)) return "help";
  return null;
}

// Four visit times over the next working days, as labels only (nothing real is booked).
export function makeSlots(now = new Date(), timeZone = "America/Edmonton") {
  const out = [];
  const times = ["10:00 am", "4:00 pm", "9:00 am", "1:00 pm"];
  for (let i = 1; out.length < 4; i++) {
    const day = new Date(now.getTime() + i * 86400e3);
    const label = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric" }).format(day);
    if (/^Sun|Dec 2[56]$|Jan 1$|Jul 1$/.test(label)) continue;
    out.push(`${label} at ${times[out.length]}`);
  }
  return out;
}
