const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const x = document.createElement(tag); if (cls) x.className = cls; if (text) x.textContent = text; return x; };

let config, sms = false, lead = null, widget = null, timer = 0, startedAt = 0, sending = false;

async function api(path, body) {
  const res = await fetch(path, body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || "Something went wrong. Please try again."), data);
  return data;
}

function showError(text) { $("error").textContent = text || ""; $("error").hidden = !text; }

function setMode(useSms) {
  sms = useSms;
  $("smsFields").hidden = !sms;
  $("go").textContent = sms ? "Text me" : "Send request";
  $("lede").textContent = sms
    ? "Fill in the form and get a text on your own phone in seconds."
    : "Fill in the form and see how fast your business could reply.";
  $("switch").hidden = !config.sms;
  $("switch").textContent = sms ? "Try it on this page instead" : "Get it by text instead";
  showError();
}

function loadTurnstile() {
  if (!config.siteKey) return;
  window.onTurnstile = () => { widget = window.turnstile.render("#turnstile", { sitekey: config.siteKey }); };
  const s = el("script");
  s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onTurnstile";
  document.head.append(s);
}

function chat(messages, typing) {
  $("chat").replaceChildren(...messages.map((m) => el("p", `msg ${m.dir}`, m.body)));
  if (typing) $("chat").append(el("p", "msg out", "..."));
  $("chat").scrollTop = $("chat").scrollHeight;
}

function render(v) {
  const secs = Math.max(1, Math.round((v.firstMs || 0) / 1000));
  if (v.firstMs !== null) $("timer").textContent = `Replied in ${secs} second${secs === 1 ? "" : "s"}`;
  if (v.channel === "web") {
    if (!sending) chat(v.messages);
    $("say").hidden = v.closed;
  } else if (!$("chat").querySelector("b")) {
    const p = el("p", "empty");
    p.append(el("b", "", "Check your phone"), "Reply to the text as if you were the customer. Your lead updates here.");
    $("chat").replaceChildren(p);
  }

  let row = $("rows").querySelector(".mine");
  if (!row) { row = el("li", "mine"); $("rows").prepend(row); }
  const tag = v.temperature === "new" ? "New" : v.temperature[0].toUpperCase() + v.temperature.slice(1);
  row.replaceChildren(el("b", "", v.name), el("i", `tag ${v.temperature}`, tag), el("small", "", v.job));
  for (const line of [v.timeline && `When: ${v.timeline}`, v.location && `Where: ${v.location}`, v.status]) if (line) row.append(el("small", "", line));

  if (v.booked) $("alert").textContent = `Booked: ${v.name}, ${v.booked}`;
  else if (v.temperature === "hot") $("alert").textContent = `Hot lead: ${v.name}, ${v.job.toLowerCase()}`;
  $("alert").hidden = !(v.booked || v.temperature === "hot");
  $("cta").hidden = !(v.booked || v.closed);
}

// Only real texts need polling: on the page, each reply comes back with the request.
async function poll() {
  const age = Date.now() - startedAt;
  if (!lead || age > 20 * 60e3) return;
  if (!document.hidden) {
    try { const v = await api(`/api/lead/${lead}`); render(v); if (v.closed) return; } catch { /* try again next time */ }
  }
  timer = setTimeout(poll, age < 3 * 60e3 ? 2000 : 5000);
}

$("form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  showError();
  $("go").disabled = true;
  clearTimeout(timer);
  try {
    const { id } = await api("/api/start", {
      channel: sms ? "sms" : "web", name: $("name").value, company: $("company").value, job: $("job").value,
      phone: $("phone").value, consent: $("consent").checked, followUp: $("followUp").checked,
      turnstile: widget !== null ? window.turnstile.getResponse(widget) : "",
    });
    lead = id;
    startedAt = Date.now();
    $("biz").textContent = $("company").value.trim();
    $("chat").replaceChildren();
    $("rows").querySelector(".mine")?.remove();
    const v = await api(`/api/lead/${id}`);
    render(v);
    document.querySelector(".phone").scrollIntoView({ block: "nearest" });
    if (v.channel === "web") $("text").focus({ preventScroll: true });
    else timer = setTimeout(poll, 2000);
  } catch (err) {
    if (err.useWeb) setMode(false);
    showError(err.message);
  }
  if (widget !== null) window.turnstile.reset(widget);
  $("go").disabled = false;
});

$("say").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const text = $("text").value.trim();
  if (!text || sending) return;
  const current = lead;
  const before = [...$("chat").querySelectorAll(".msg")].map((p) => ({ dir: p.classList[1], body: p.textContent }));
  sending = true;
  $("text").value = "";
  chat([...before, { dir: "in", body: text }], true);
  try {
    const v = await api(`/api/lead/${current}/message`, { text });
    sending = false;
    if (current === lead) render(v);
  } catch (err) {
    sending = false;
    if (current === lead) { chat(before); $("text").value = text; $("timer").textContent = err.message; }
  }
});

$("switch").addEventListener("click", () => setMode(!sms));

try {
  config = await api("/api/config");
  $("job").append(...config.jobs.map((j) => { const o = el("option", "", j.label); o.value = j.key; return o; }));
  $("consentText").textContent = config.consent;
  setMode(config.sms);
  if (config.on) { loadTurnstile(); $("go").disabled = false; } else showError("The demo is switched off right now.");
} catch (err) { showError(err.message); }
