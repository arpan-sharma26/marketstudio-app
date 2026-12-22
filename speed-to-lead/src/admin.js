const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function adminPage({ leads, usage }) {
  const when = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Edmonton", dateStyle: "medium", timeStyle: "short" });
  const rows = leads.map((l) => `<tr>
    <td>${esc(when.format(new Date(l.created)))}</td>
    <td><b>${esc(l.name)}</b><br>${esc(l.company)}</td>
    <td>${l.phone ? esc(l.phone) : "On the page"}</td>
    <td>${esc(l.job)}</td><td>${esc(l.status)}</td>
    <td>${l.follow_up ? "Yes" : "No"}</td></tr>`).join("");
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta name="robots" content="noindex"><title>Demo leads</title><link rel="stylesheet" href="/style.css">
<body class="admin"><img src="/logo.svg" alt="market studio." height="26"><h1>Who tried First Reply</h1>
<p>${usage.demosToday} today. This month: ${usage.smsMonth} of ${usage.smsMax} texts, ${usage.aiMonth} of ${usage.aiMax} AI replies.</p>
<p>Only contact people marked Yes under "OK to follow up".</p>
<div class="table"><table><tr><th>When</th><th>Who</th><th>Phone</th><th>Job</th><th>Status</th><th>OK to follow up</th></tr>
${rows || '<tr><td colspan="6">Nobody yet.</td></tr>'}</table></div></body></html>`, {
    headers: {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'none'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self'",
    },
  });
}
