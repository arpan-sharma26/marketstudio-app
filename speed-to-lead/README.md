# First Reply demo

A working demo of First Reply, Market Studio's service for home service companies.
A visitor fills in a short form as if they were their own customer. They get a reply
in seconds, AI asks what the job is, where it is and when they need it, offers visit
times and books one, and their lead card updates on the page.

It runs in two ways:

- **On the page** (`SMS_ENABLED = "false"`): the same AI conversation in the phone on
  the page. Needs Cloudflare and a Claude API key only.
- **By text** (`SMS_ENABLED = "true"`): real texts to the visitor's phone. Also needs Twilio.

It is separate from the dashboard in the rest of this repo and deploys as its own
Cloudflare Worker. The dashboard's Pages project does not use this folder.

## Set up, on the page

1. **Claude API key**: platform.claude.com. Add credits, leave auto-reload off and create a key.
2. **Turnstile** (free bot check): dash.cloudflare.com > Turnstile > Add widget. Add the
   demo's `workers.dev` address as a hostname. Put the site key in `wrangler.toml`.
3. **Worker**: dash.cloudflare.com > Workers & Pages > Create > import this repository.
   Root directory `speed-to-lead`, deploy command `npx wrangler deploy`.
4. In the Worker's Settings > Variables and Secrets, add these as type **Secret**:

| Secret | What it is |
|---|---|
| `ANTHROPIC_API_KEY` | Claude API key |
| `TURNSTILE_SECRET` | Turnstile secret key |
| `ADMIN_PASSWORD` | At least 12 characters; opens `/admin`, the list of people who tried it (any user name) |

The demo stays switched off until the Claude key and both Turnstile keys are set.

## Add real texts

1. In Twilio, upgrade from the trial (a trial can't send our own wording), leave
   auto-recharge off, and buy a Canadian local number with SMS.
2. Messaging > Settings: turn on SMS Pumping Protection, and in Geo permissions allow
   Canada only.
3. On the number, set "A message comes in" to
   `https://<worker address>/twilio/inbound`, method POST.
4. Add the secrets `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_FROM`
   (the number, as `+1403...`).
5. Set `SMS_ENABLED = "true"` in `wrangler.toml` and deploy.

US numbers are refused until `ALLOW_US = "true"`. Turn that on only after Twilio
approves A2P 10DLC registration, and allow the US in Geo permissions.

## What stops abuse and surprise bills

- Bot check on every form, one text demo per number per day, three demos per visitor per day.
- Daily and monthly ceilings on texts and AI replies, set in `wrangler.toml`.
- The first text contains nothing free-form except one first name (letters only), so the
  form can't be used to send messages to strangers. The company name appears after they reply.
- Canadian numbers only; Caribbean, premium and toll-free `+1` numbers are always refused.
- Webhooks must carry Twilio's signature. Unknown numbers never get a reply.
- STOP is permanent until the person texts START.
- Incoming texts cost money even when ignored, so the prepaid balances with auto-recharge
  off are the final limit.

`DEMO_ENABLED = "false"` switches everything off; STOP still works.

Messages are deleted after 30 days and leads after 180. The default AI model requires
Anthropic to keep requests for 30 days.

## Run locally

```bash
npm install
cp .dev.vars.example .dev.vars   # add a Claude key
npm run dev
npm test                         # uses stand-ins for Claude, Twilio and Turnstile
```
