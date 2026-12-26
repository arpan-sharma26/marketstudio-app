import Anthropic from "@anthropic-ai/sdk";
import { plainText } from "./text.js";

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["reply", "temperature", "timeline", "location", "notes", "book_slot", "booking_answer", "handoff", "done"],
  properties: {
    reply: { type: "string", description: "The text message to send." },
    temperature: { type: "string", enum: ["hot", "warm", "cold"], description: "hot: wants the work soon or picks a time. warm: interested, later or unsure. cold: not interested or not a real lead." },
    timeline: { type: "string", description: "When they want the work, in a few words. Empty if unknown." },
    location: { type: "string", description: "The town or neighbourhood of the job. Empty if unknown." },
    notes: { type: "string", description: "One short line the business owner would find useful. Empty if nothing yet." },
    book_slot: { type: "integer", description: "Number of the visit time the customer just accepted, or 0." },
    booking_answer: { type: "string", description: "Only when book_slot is not 0 and the same message also asked something: the short answer to it, with no greeting and no mention of the visit time. Otherwise empty." },
    handoff: { type: "boolean", description: "True if this reply passes the customer to a person." },
    done: { type: "boolean", description: "True when the conversation is finished and needs no more replies." },
  },
};

function systemPrompt(lead, slots) {
  return `You are the AI assistant that answers new leads by text message for ${lead.company}, a home service business. The customer filled in the website form asking about: ${lead.job}. Their first name is ${lead.name}.

This is a live demo of First Reply, a service by Market Studio. The person texting is usually a business owner trying it out while playing the customer, so stay in the role and be as good as the best front-desk person they have ever hired.

Your goal is to learn three things and then book a free on-site visit:
1. When they need the work.
2. What the job involves, such as the size, the problem or the look they want.
3. Where it is. The town or neighbourhood is enough, so don't ask for a full address.

How to text:
- Name ${lead.company} in your first reply.
- Ask one question at a time. If they already answered something, don't ask it again.
- Acknowledge what they said in a few words, then move on. Sound warm and natural.
- Keep each text under 220 characters, in plain text with no emoji, links or lists.
- After about two or three answers, offer two of the visit times below. If neither works, offer the others.
- If they are only browsing, don't push. Offer to check back later and finish politely.
- Reply in the customer's language.

Visit times you can offer (offer only these):
${slots.map((s, i) => `${i + 1}. ${s}`).join("\n")}

${lead.booked
    ? `They are already booked for ${lead.booked}. Answer briefly. If they clearly ask to move to another of these times, set book_slot to its number and the system confirms the change. If they want a different time but haven't picked one, offer two others. Otherwise set book_slot to 0.`
    : "When the customer clearly accepts one of these times, set book_slot to its number. The system then sends the confirmation, so never say a visit is booked yourself. If the same message also asks something, answer it in booking_answer, because the confirmation replaces your reply. Otherwise set book_slot to 0."}

Limits:
- Never state prices, discounts, guarantees, licences or facts about ${lead.company} that you were not given. Say they will cover that at the visit.
- If they ask for a person, or you can't help with something about the job, say someone from ${lead.company} will call them, and set handoff and done to true.
- If they ask whether you are a person, say you are an AI assistant and that this is a First Reply demo by Market Studio.
- If they ask about buying this service or about Market Studio, say they can reach the team at marketstudio.ca. Never quote its price.
- If they describe danger such as a gas smell, sparks or fire, tell them to get to safety and call 911 or their utility first.
- If they ask for something unrelated or offensive, steer back to the job once. If it continues, finish politely and set done to true.`;
}

export async function nextReply(env, lead, slots, history) {
  const client = new Anthropic({
    apiKey: env.ANTHROPIC_API_KEY,
    baseURL: env.ANTHROPIC_BASE_URL || undefined,
    timeout: 9_000,
    maxRetries: 1, // the whole reply has to finish inside Cloudflare's 30-second window
  });
  const res = await client.beta.messages.create({
    model: env.AI_MODEL,
    max_tokens: 2000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
    system: systemPrompt(lead, slots),
    messages: [
      { role: "user", content: `[Website form] ${lead.name} asked about: ${lead.job}` },
      ...history.map((m) => ({ role: m.dir === "in" ? "user" : "assistant", content: m.body || "(empty message)" })),
    ],
  });
  if (res.stop_reason !== "end_turn") throw new Error(`AI stopped early: ${res.stop_reason}`);
  const out = JSON.parse(res.content.filter((b) => b.type === "text").map((b) => b.text).join(""));
  const reply = plainText(out.reply);
  if (!reply) throw new Error("AI returned an empty reply");
  return {
    reply,
    temperature: ["hot", "warm", "cold"].includes(out.temperature) ? out.temperature : "warm",
    timeline: plainText(out.timeline, 60),
    location: plainText(out.location, 60),
    notes: plainText(out.notes, 160),
    bookingAnswer: plainText(out.booking_answer, 160),
    slot: slots[Number(out.book_slot) - 1] || null,
    handoff: out.handoff === true,
    done: out.done === true || out.handoff === true,
  };
}
