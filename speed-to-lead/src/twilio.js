const enc = new TextEncoder();

export async function sendSms(env, to, body, statusCallback) {
  const base = env.TWILIO_BASE || "https://api.twilio.com";
  const res = await fetch(`${base}/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`)}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ To: to, From: env.TWILIO_FROM, Body: body, StatusCallback: statusCallback }),
    signal: AbortSignal.timeout(8000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`Twilio error ${data.code || res.status}`), { code: data.code });
  return data.sid;
}

// Twilio signs every webhook: HMAC-SHA1 over the URL plus the sorted form fields.
export async function validSignature(env, url, params, signature) {
  if (!signature || !env.TWILIO_AUTH_TOKEN) return false;
  const data = url + [...params.keys()].sort().map((k) => k + params.get(k)).join("");
  const key = await crypto.subtle.importKey("raw", enc.encode(env.TWILIO_AUTH_TOKEN), { name: "HMAC", hash: "SHA-1" }, false, ["verify"]);
  let sig;
  try { sig = Uint8Array.from(atob(signature), (c) => c.charCodeAt(0)); } catch { return false; }
  return crypto.subtle.verify("HMAC", key, sig, enc.encode(data));
}
