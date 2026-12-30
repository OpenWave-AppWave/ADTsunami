# ADTsunami

English | [Polski](README.pl.md)

[![CI](https://github.com/OpenWave-AppWave/ADTsunami/actions/workflows/ci.yml/badge.svg)](https://github.com/OpenWave-AppWave/ADTsunami/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/github/license/OpenWave-AppWave/ADTsunami)](LICENSE)

ADTsunami is an open-source, self-hosted panel for analysing and running Meta Ads (Facebook and Instagram) for a
small team. You connect your ad accounts once. ADTsunami then keeps campaign results up to date, collects the leads
from Meta lead forms, and shows in one place what each lead and each won client really cost. Changes to campaigns
are made only after a member confirms them.

It is part of the Ocean suite of apps and uses the shared Ocean design system (Sea Glass).

## What it does

**Ad accounts and results**
- Ad accounts connect natively through your own Meta app, or through [Zernio](https://zernio.com) (business
  portfolios and personal ad accounts). Several connections can work side by side.
- A worker syncs every tracked account every hour: spend, impressions, clicks, results, CPL and more for each
  campaign, ad set and ad. Through Zernio, webhooks report status changes and disconnections within seconds.
- Ad previews: a gallery of creatives per account, a page for each ad with video playback, and Meta's own preview.

**Leads (a mini-CRM for the first line)**
- Leads from Meta lead forms arrive through Zernio within seconds, or through the native connection.
- Stages: new, contacted, meeting booked, no-show, qualified, won, unreachable, disqualified, lost. Each lead has an
  owner, notes, a contact log, follow-ups and a CRM flag. Leads export to CSV.
- Speed to lead: time to first contact, and alerts about new leads and planned contacts by email and Slack.
- Booked meetings with reminders before the meeting and a "did it take place?" prompt afterwards.
- Trolls and tests: "Do not count in statistics" on a lead, or on several in the list. Such a lead leaves every figure, ad
  score, alert and AI manager decision and reminds nobody, stays on the list marked, and comes back with one click.
- Call recordings: upload a call to a lead (audio or video, up to 1 GB and 2 hours) and get a transcript with speakers and a
  summary with what was agreed and what comes next, through [OpenRouter](https://openrouter.ai).
- Deleting a lead erases its personal data but keeps the dates, stage and value for the statistics.

**Analysis**
- Home dashboard: key numbers, daily trend, leads waiting for contact, best and worst ads, alerts and sync status.
- Analysis: one ad account against the period before. One sentence says whether it is better or worse, then come the
  campaigns that changed the number and the cost of leads (their parts add up to the account's change), what needs
  attention, the funnel, the best and weakest ads, and placements, age and gender. Its second tab holds every ad, ad set
  and campaign with filters, verdicts and views saved for the team.
- PDF reports: from Analysis you make a report for the client or for the team, in Polish or English. "PDF report" keeps the
  period's figures in a draft, you add a comment (the AI can draft it), approve it and download the file. The client's
  version has no verdicts, max CPL, targets or anything about people. Every change takes the approval back. The file goes
  after 7 days; the report stays and can be made again from the same figures. Set the team's logo (PNG or JPEG) and colour
  once in Integrations → PDF reports.
- Statistics: CPL, cost per qualified lead, cost per meeting, CAC, ROAS, the lead funnel and breakdowns. Costs count only
  campaigns for leads. An account with days missing is left out and named.
- Comparison: two campaigns, ad sets or ads side by side, in one period or each in its own, with a test of whether
  the difference is real. Exports to CSV and can be shared as a link.
- Winners and creative fatigue: ads well below the account's average cost, and tired creatives to refresh.
- Alerts and reports: rules such as "CPL above X" or "cost per meeting above X", sent by email and Slack, plus daily
  or weekly digests.

**Campaign control**
- One view of an ad account: its campaigns, the ad sets inside a campaign and the ads inside an ad set, each with its
  switch, budget, results and verdict, as a table or as cards with the creatives. You pick the statistics, among them reach,
  frequency, unique outbound clicks, purchases, and ROAS both as Meta counts it and from your won leads. The main figures
  show the change against the period before. Up to 20 can be paused or resumed at once.
- Set the most a lead of a campaign may cost: customer value or gross profit × marketing budget % × lead-to-customer
  conversion %. It shows beside the campaign's cost per lead, verdicts and the AI manager judge the campaign by it, and the
  team can be notified when it is passed.
- Edit the name, dates, bid strategy, audience and placements, duplicate a campaign, ad set or ad (the copy starts
  paused), archive or delete it after typing its name.
- Edit an ad's texts, button, link, form, picture (one of the generated images or your own photo) and video next to
  a live preview. The review shows the old and the new version before anything is sent to Meta.
- Lead forms: every Instant Form of your Pages with its leads. Build one from an offer with the AI's help or by hand, with a
  live preview: intro, contact details, your own questions, consents and a thank-you screen. Correct one as a copy, or
  archive it.
- Pause and resume campaigns, ad sets and ads, and change budgets. Every change shows a live preview from Meta first,
  needs a member's confirmation and is recorded in the change history.
- Ask the AI about one campaign, in your own words: "Ask AI" on the campaign's page, in the ⋯ menu of its row under
  **Campaigns**, above its ad sets and ads there, and in the analysis opened on one campaign. Claude Opus 5.6 (or another
  model you pick) gets the figures the app shows for 7, 30 or 90 days, budgets, the last changes, the texts of the ads and
  the pictures of the 4 that spent most. The answer appears word by word and goes on being written when you leave. Under
  it: what it cost, its period and the time of its data.
- The AI changes nothing. A button under an answer (pause, change a budget) opens the usual question with the live
  preview. The team sees every conversation, can go on with one or remove it.
- Turn on an ad together with the ad set and campaign that hold it back, with one button. The dialog names every budget
  and other ad that starts with it, and the campaign goes on last.

**AI manager**
- One daily plan for all your accounts, most money at stake first: which ads and whole ad sets to pause, which budgets
  to raise or cut, which ready ad to switch on in place of a tired one, which ads Meta rejected, what to test this
  week, and when the problem is lead handling rather than the ads. Every proposal says why and what it should change.
  Code computes the numbers against your target cost per lead, or against the account's own 30-day average until you
  set one; the AI (Runware or OpenRouter, model of your choice) only explains them and sets the focus of the day.
- Apply a proposal through the usual preview and confirmation. An optional autopilot for a
  chosen account pauses losing ads and changes existing budgets within hard caps (step, cooldown, changes per day,
  daily and weekly spend ceilings), with a kill switch and a notification for every change. It raises a budget only when
  it can read every active daily budget of the account.
- A weekly A/B test log and an offer audit on the value equation. A saved offer becomes an ad in one click.

**New ad**
- From a description of your offer to a finished ad in five short steps: the offer, the text, the picture, the
  budget, the summary. Every step is saved, so you can stop and come back.
- Choose what the ad should bring: leads from a form, website visits, sales on a website (counted by your Meta pixel) or
  messages in Messenger, on Instagram or on WhatsApp, with a greeting and ready questions.
- The AI writes three texts to choose from (for leads also an Instant Form), from the offer alone or on the model of one of your
  winning ads. Pictures come from [Runware](https://runware.ai), within a monthly budget you set; you can also use your
  own photo or video (MP4 or MOV, up to 200 MB and 4 minutes) or a picture from another ad.
- You can always write the text yourself. It stays yours to pick, also when you let the AI write a few versions beside it.
- You see the words as the AI writes them. A finished text can be picked and corrected while the others are still written, and
  leaving the page stops nothing: the list of ads says when the texts are ready.
- "Fill in with AI" describes the offer in detail for you. What you typed or corrected stays as it is.
- What you type is saved by itself. When two people change the same field, the app asks whose words should stay.
- The Page, the audience, the form and the daily budget are filled in from your last campaign and your lead goal.
- One more ad for an ad set takes a single screen, opened from the campaigns view. Type the text and the headline, add a
  picture and create it, or say in two sentences what you advertise and let the AI fill the empty fields. The Page, the form,
  the button and the address come from the ad set's newest ad. The ad shares the ad set's budget, audience and dates.
- "Another version" goes through the texts the AI has already written, at no cost; your own stay among them. New ones are a separate button with its price.
- Tracking parameters (UTM) for ads that lead to a website: the usual set with one press, or your own, and the whole address
  before you create the ad.
- Add an ad set to a campaign straight from the campaigns view.
- Campaigns for another goal than leads are not judged by the cost per lead: no verdict and no proposal to pause them.
- The ad is created in Meta paused. It spends nothing until you turn it on.

**Inspirations and competitors**
- Search Meta's Ad Library by words or by a company's Page: what an ad shows and says, where it leads, how long it has
  been running and how many people in the EU it reached. Only ads shown in the EU or the UK are there, for a year after
  they ran. Nobody can see what others spend or how many leads they get; a long run is a hint, not a proof.
- Follow up to 50 Pages. The worker reads them once a day and shows which ads are new, which ended and which have been
  running for over 30 days. News comes in one email a day and, if the team wants it, on Slack.
- Save ads with a note for the whole team. A saved ad stays after it leaves Meta's library.
- "Break down the idea": the AI names the hook, the promise, the proof and what is worth taking over. Start your own ad from
  it with one click. Its picture never goes into yours. A text that repeats 7 words in a row is written again; if it still does,
  the passage is marked, and you tick it before the ad is made.

**Team**
- Sign-in with email and password, invites, password reset by email, temporary passwords, deactivation and an audit
  log. The interface is in Polish and English.

**API and AI assistants**
- A REST API for your other tools: results, ad analysis, alerts, change history and leads. Keys have scopes and an
  expiry date; without a separate permission a key gets no personal data. The API can work on leads, never on
  campaigns, budgets or settings.
- An MCP server for Claude and other assistants. They read results, leads, whole call transcripts and notes, so you can ask
  what the clients of a campaign wanted to know. Names and contact details are replaced with tokens, which your team turns
  back in the panel; in conversations some may get through. They only read and cannot change anything.

## How it works

```mermaid
flowchart LR
    browser["Browser"] --> web["web<br/>Next.js"]
    web --> db[("PostgreSQL")]
    web --> files[("recordings volume")]
    worker["worker<br/>pg-boss jobs"] --> db
    worker --> files
    web --> apis["Meta Graph API<br/>Zernio<br/>Runware<br/>OpenRouter"]
    worker --> apis
    zernio["Zernio webhooks"] --> web
    worker --> notify["Email (SMTP)<br/>Slack"]
```

- One Docker image runs both services: `web` (the app and its API) and `worker` (syncs, alerts, reminders, digests, the AI
  manager, the AI's texts and pictures, checking videos, transcribing calls, PDF reports).
- PostgreSQL holds the data. Large files are not in it: call recordings, your own videos and the PDF reports are on the
  `recordings` volume, which both services use. The web container applies database migrations when it starts.
- Every call to Meta and Zernio goes through one module with a fixed list of allowed hosts and requests. Calls that
  change an ad account are refused unless they match a change a member has just confirmed, or one an account's
  autopilot made within its stored caps.
- Access tokens, API keys, the SMTP password and the Slack webhook are stored encrypted with `ENCRYPTION_KEYS`. They
  never reach the browser or the logs.

Stack: TypeScript, Next.js 16 (App Router), React 19, PostgreSQL 18 with Drizzle ORM, pg-boss, better-auth,
next-intl, Tailwind CSS 4 with shadcn/ui. Tests use Vitest and Playwright with axe.

## Requirements

- Docker with Docker Compose v2. This is enough to run ADTsunami.
- For development on the host: Node.js 24 or newer (the image uses Node 26) and pnpm 12 (`corepack enable`).
- To connect real accounts, at least one of:
  - a Meta Business app with a system user token,
  - a Zernio account.
- For texts and pictures by the AI in new ads: a Runware account (OpenRouter can write the texts too).
- For call recordings: an OpenRouter account.

## Run locally

The local stack runs ADTsunami together with Postgres, a test mail server (GreenMail) and a fake Meta, Zernio,
Runware and Slack server. It is the stack the tests use. You can click through the whole app without any real
account.

1. Clone the repository and create the env file:

   ```sh
   git clone https://github.com/OpenWave-AppWave/ADTsunami.git
   cd ADTsunami
   cp .env.example .env
   ```

2. Fill in `.env`:

   ```sh
   openssl rand -hex 24                # POSTGRES_PASSWORD, then put it in DATABASE_URL in place of <POSTGRES_PASSWORD>
   openssl rand -base64 32             # BETTER_AUTH_SECRET
   echo "k1:$(openssl rand -base64 32)"   # ENCRYPTION_KEYS
   ```

   Then uncomment `COMPOSE_FILE=compose.yaml:compose.dev.yaml`.

3. Start the stack and create the first member:

   ```sh
   docker compose up --build -d --wait
   docker compose exec web node cli.mjs create-member --email you@example.org --name "Your Name"
   ```

   You are asked for the password twice. It is never passed as an argument.

4. Open http://localhost:3001 and sign in.

| Service | Address |
|---|---|
| ADTsunami | http://localhost:3001 |
| PostgreSQL | `localhost:5434` |
| GreenMail (IMAPS) | `localhost:3994` |
| Fake Meta, Zernio, Runware and Slack APIs | http://localhost:3002 |

There is no public sign-up. Further members are invited from **Team**. To send invites and password reset links by
email, set up **Integrations → System mail (SMTP)**.

Every password reset link goes through that server, so saving it asks for your ADTsunami password, and the team gets a
mail about each change through the previous server. When the person who saved or confirmed the server loses access or
changes their password, system mail stops until an active member confirms the server in Integrations. If nobody can sign
in, create a member with `create-member` (see below), sign in as that member, and confirm or replace the server.

> [!IMPORTANT]
> With `compose.dev.yaml`, every call to Meta, Zernio, Runware and Slack goes to the fake server. Real accounts do
> not work in this stack. Never use `compose.dev.yaml` on a server.

### Development with real accounts

Run the database in Docker and the app on your machine, with the same `.env`. The app then talks to the real Meta,
Zernio and Runware APIs:

```sh
docker compose up -d db
pnpm install --frozen-lockfile
pnpm db:migrate
pnpm dev                 # http://localhost:3001
pnpm dev:worker          # in a second terminal: syncs, alerts, reminders
pnpm cli create-member --email you@example.org --name "Your Name"
```

The worker also needs ffmpeg (with ffprobe, version 6 or newer) on your machine, and both need a folder for files that you can
write to: uncomment `RECORDINGS_DIR` in `.env`. Without it uploads and PDF reports fail, because the default
`/data/recordings` belongs to the container.

The native Meta connection works on localhost. The Zernio login and Zernio webhooks need a public https address, so
test them on a deployment.

## Connecting accounts

### Meta, natively (your own Meta app)

No Meta app review is needed for your own ad accounts.

1. In [Meta for Developers](https://developers.facebook.com/) create a **Business** app. Development mode is enough.
2. In Business Settings, add a system user with the **Employee** role and give it the ad accounts to analyse.
3. Generate a token for the app with these permissions:
   - `ads_read`, to read results,
   - `ads_management`, to pause, change budgets and create ads.

   For leads, also add `leads_retrieval`, `pages_show_list`, `pages_read_engagement` and `pages_manage_ads`, give the
   system user the Facebook Pages that run lead ads, and switch the app to Live.
4. In the app's advanced settings, turn on **Require App Secret**.
5. In ADTsunami, go to **Integrations → Meta Ads** and paste the App ID, the App secret and the token. ADTsunami
   warns a week before the token expires.

### Meta through Zernio

Zernio connects through its own Meta app, so you need no Meta app of your own. Zernio charges after its free
allowance.

1. Create a read-write API key in Zernio and save it in **Integrations → Zernio**.
2. Press **Connect a business account** for ad accounts in a business portfolio, or **Connect a personal account**
   for ad accounts set up on your own Facebook profile. Each login is a separate connection.
3. For leads, the Facebook Page must also be connected in Zernio.

On a deployment with a public https address, saving the key also sets up a signed webhook at Zernio. Disconnections,
status changes and new leads then arrive within seconds. **Integrations → Zernio → Webhooks** shows the webhook's
state and has Send test, Repair and Remove webhooks. Setting up webhooks needs a key of the Zernio account owner or an
admin.

The Ad Library (**Inspirations**) also works through this key, without any connected account. Zernio wants a payment card on
file for it, though the searches are free. ADTsunami makes at most 40 an hour for the whole team, 20 of them for reading the
followed Pages. All of Zernio's customers share one quota at Meta, so Zernio may ask to wait before that.

### After connecting

Open **Ad accounts** and track the accounts you want to sync. An account you no longer need can be removed there.

### Runware (new ads, questions about campaigns)

Save a Runware API key and a monthly budget in USD in **Integrations → Runware**. Generation stops once the month's
budget is spent.

Questions about a campaign ("Ask AI") go through this key and count towards the same budget. A conversation ends at
2 USD, and a member can ask 30 questions an hour. No lead's data is sent: emails, phone numbers, addresses, PESEL and
account numbers, and the names of the ad account's newest 5,000 leads are replaced in a question before it is saved or
sent. The app removes what it recognises, not everything: a name it does not know, a nickname or a tax number stays, so
leave clients' data out. Erasing a lead also takes them out of earlier conversations. Runware does not train models on what it gets through
its API, but its zero retention does not cover Claude: questions, figures and pictures of ads may be kept there for some
time. Conversations are deleted 12 months after their last question.

### OpenRouter (call recordings, AI texts)

Save an OpenRouter API key in **Integrations → OpenRouter**. Without it call recordings cannot be uploaded. There you also
choose the model that transcribes and the one that summarises, and set a monthly budget in USD for the AI's texts.
Transcribing calls does not count towards it: set a limit for that on the key in OpenRouter.

### API keys

Create a key in **Integrations → API and MCP**; it is shown once. Every request carries it:

```sh
curl -H "Authorization: Bearer ocn_adtsunami_…" "https://ads.example.com/api/v1/stats?currency=PLN"
```

- `GET /api/v1/openapi.json` describes every route (no key needed).
- Amounts are whole numbers in the currency's smallest unit by ISO 4217 (`spendMinor`; 1,900.00 HUF is 190000), dates
  are ISO in UTC, lists continue with `nextCursor`.
- `POST` needs an `Idempotency-Key` header: the same request sent again applies once. `PATCH /leads/{id}` needs the
  `version` you read; `409` means the lead changed meanwhile.
- `GET /ad-accounts/{id}/analysis` says what cost per lead its verdicts compare with in `basis`: `target` (the account's
  target) or `average` (the account's own average of the period). An item whose campaign has its own maximum carries it in
  `maxCostPerLeadMinor` and is judged by that instead; `null` means the campaign has none.
- In the same answer `roasLeads` is the amounts of won leads (`revenueMinor`) divided by spend, and `roasMeta` the
  purchases Meta credits to the ads (`purchaseValueMinor`) divided by spend. `purchases`, `purchaseValueMinor` and
  `roasMeta` are `null` when Meta reported no purchase in the period, and also when some of its days are not known: the
  two are not told apart. `outboundClicks` is `null` only when days are not known. `roasLeads` is `null` when days or leads
  are not known, when the campaign or ad is not for leads that come into the app, when no won lead has an amount in the
  account's currency, and without spend.
- Costs count only campaigns for leads that come into the app; `otherGoalsSpendMinor` is what was spent on anything else.
- `complete` is `false` when some days of the period are not synced. `incompleteAdAccounts` names the accounts, and the figures
  leave them out. If no other account is left, costs and ROAS are `null`. So is the `spendMinor` of a day that is not
  synced in `GET /stats/trend`.
- To follow changes, ask `GET /leads` with `updatedSince` set to a minute before your previous round began, and skip an
  `id` and `updatedAt` you already have.
- A key can make 120 requests a minute. Deactivating a member, resetting their password by email or giving them a
  temporary one revokes their keys.

### AI assistants (MCP)

Give your assistant the address `https://<your address>/api/mcp`. Claude, Claude Code and ChatGPT open ADTsunami, where
you sign in and allow the connection. In Claude Code:

```sh
claude mcp add --transport http adtsunami https://ads.example.com/api/mcp
```

Then run `/mcp` in Claude Code and choose to sign in. Your address must be public and use https; at a plain `http`
address assistants connect with a key only.

- You are asked every time an assistant connects. It can only read.
- **Integrations → Connected assistants** lists them all; any member can disconnect any of them, at once. Resetting a
  member's password or deactivating them disconnects theirs.
- Other assistants use a key: create one for **An AI assistant (MCP)** and send it as `Authorization: Bearer ocn_adtsunami_…`.

- An assistant reads results, alerts and leads; the transcripts and summaries of recorded calls, notes and logged contacts of
  all leads; the questions and answers of **Ask AI**; and the AI manager's plan. It never gets a recording itself or its
  file name.
- Names, emails, phones, addresses, PESEL and account numbers are replaced with tokens such as `[OSOBA_7F3K2Q]`, also
  inside transcripts, notes and form answers, and also a phone, a PESEL or an email said aloud. **Decode tokens** on the same
  page turns them back.
- This does not catch everything, least of all in speech. What may get through: another person's name, an address said
  without "ul.", a number dictated in pieces with somebody else's words between, an account number said in words, and a
  nickname or web address with only a part of the lead's name.
- Assistants and keys from before this version read conversations and notes too. **Integrations** says so beside them, and
  shows how many conversations each read in the last 7 days.
- A key for assistants opens only `/api/mcp`, and an API key does not open it. Do not give an API key to an assistant:
  with it, the assistant can see people's real data.
- To find a person the assistant must give a whole name, email or phone, or a token.
- Assistants change nothing: not leads, campaigns, budgets or settings. Keys and assistants that could propose changes to
  leads in an earlier version go on working, for reading.
- Deleting a lead's personal data deletes its tokens.

### Other Ocean apps

ADTsunami can talk to Hydrophone (CRM) and MailOcean (email outreach) when your team runs them. Connect each once, in
**Integrations → Ocean apps**: in one app give the other's address and create a code, then paste the code in the other
with the first app's address. The code works once, for that address only, within 15 minutes.

- Both apps need a public https address. ADTsunami checks that the address is public and asks the other app back before
  it trusts it.
- Every message is signed with a secret of that connection; the secrets are stored encrypted and deleted when you
  disconnect.
- Nothing is sent by itself: a lead goes to another app only when someone sends it.
- **Send to Hydrophone** (on a lead, or for up to 50 leads chosen in the list) shows exactly what leaves and asks for the
  pipeline, stage and owner. Hydrophone adds the person and a deal; from then on the stage and value are kept there, and
  the lead links to the deal. If Hydrophone does not answer, ADTsunami keeps trying for about 3 days.
- When the deal is won or lost in Hydrophone, the lead follows, with the deal's value, so the statistics show clients and
  revenue. **Match stages** on Hydrophone's card says what its other stages mean here.
- **Add to a campaign** (on a lead with an email address) adds the person to a campaign in MailOcean. The dialog shows
  the campaign's state, the consents from the form and what leaves; whoever sends it must confirm that the team has a
  basis for emailing this person. MailOcean takes people only when that is turned on there, and refuses blocked addresses.
- Call recordings go to Hydrophone only when picked, in the sending dialog or one by one at the recording, with their
  transcript and summary. Hydrophone fetches the file and keeps its own copy.
- **Erase personal data** on a lead also tells the apps that got it, and someone decides there. A person erased in
  Hydrophone or MailOcean stays a lead here, and nobody is told. Whoever sends them there again sees when they were
  erased: that app does not take the same lead back, and another lead with the same email or phone goes only if you tick it, as
  long as the first lead's data are still here.

### Slack and notifications

In **Lead handling** you set:
- who gets new leads,
- the meeting reminder,
- a Slack Incoming Webhook for the team channel.

Each member chooses which emails they get on the **Account** page.

## Commands

| Purpose | Command |
|---|---|
| Install dependencies | `pnpm install --frozen-lockfile` |
| Dev server / worker | `pnpm dev`, `pnpm dev:worker` |
| Build | `pnpm build && pnpm build:server` |
| Lint / types | `pnpm lint`, `pnpm typecheck` |
| Unit tests | `pnpm test` |
| Database tests (local stack running) | `pnpm test:db` |
| Smoke / end-to-end tests (local stack running) | `pnpm test:smoke`, `pnpm test:e2e` |
| Every check of the current commit, on containers of its own | `scripts/gate.sh` |
| New migration after editing `src/db/schema.ts` | `pnpm db:generate` |
| Create a member | `docker compose exec web node cli.mjs create-member --email <email> --name <name>` |
| Run one sync round now | `docker compose exec web node cli.mjs ads-sync` |
| Make the AI manager's plan now, without the AI's texts, and run autopilot | `docker compose exec web node cli.mjs manager-run [--account <id>]` |
| Evaluate alert rules now | `docker compose exec web node cli.mjs evaluate-alerts` |
| Send a member's digest now | `docker compose exec web node cli.mjs send-digest --email <email> --period daily` |

End-to-end tests run against the local stack. Set `BASE_URL` to test another address. `scripts/gate.sh` needs no running
stack: it builds the image, starts one stack for each part of the end-to-end tests, runs all checks side by side and ends
red when one of them fails. It takes Linux, Docker, ffmpeg and about 9 GB of free memory, and removes its containers at the end.

Conventions and the code
layout for contributors are in [AGENTS.md](AGENTS.md).

## Deploy

On a server, `compose.yaml` alone is the production stack: `web` and `worker` from one image, with health checks.
It needs an existing PostgreSQL 18 database and the environment variables below.

1. Create a PostgreSQL database and turn on regular backups. The database holds the leads.
   Back up the `recordings` volume too: call recordings and your own videos are only there, and a database backup brings
   back their transcripts but no files. Give it room: a recording takes up to 1 GB, the team's videos up to 2 GB, and 1 GB
   always stays free. Below that, uploads and PDF reports are refused.
   Restore the database before you start the worker, which removes files the database does not know; it keeps them, and says
   so in its log once a day, only while there is no lead or when they belong to more than 20 recordings.
   Before you restore an older database, copy the volume: the recordings made since then are unknown to it. Once you are
   sure that no newer database comes back, delete by hand the files the log speaks of: the app no longer reaches them,
   also when somebody asks to have their data erased.
   A restored backup also brings back the people whose personal data was erased after it was made: erase them again.
2. Set `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` and `ENCRYPTION_KEYS`.
3. Deploy `compose.yaml`. Put a reverse proxy with https in front of `web` (port 3000 in the container).
4. Create the first member in the web container: `node cli.mjs create-member --email <email> --name <name>`.
5. Check `https://<your-domain>/api/health`. It returns `{"ok":true,"db":"up","worker":"up"}`. `"worker":"down"` means that
   the worker gave no sign of life for 5 minutes: results, alerts, reports and the AI's texts stand still, and its log says
   why. The status stays 200, because the site itself works; let your monitoring look for `"worker":"up"`.

The reference deployment runs on [Coolify](https://coolify.io):
- the Docker Compose build pack with `/compose.yaml`,
- a Coolify-managed Postgres with daily backups,
- the variables set in the app's environment, and the first member created from the web container's Terminal.

## Environment variables

| Name | Meaning |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string for web and worker. |
| `BETTER_AUTH_SECRET` | Session signing secret, at least 32 random characters (web only). |
| `BETTER_AUTH_URL` | Public URL of the app. Invite and reset links, webhook and return addresses, and cookie security derive from it. |
| `ENCRYPTION_KEYS` | Keys for stored secrets, as `<id>:<base64 of 32 bytes>`, comma-separated, newest first. To rotate, add a new key in front and keep the old ones. |
| `RECORDINGS_DIR` | Folder for call recordings, own videos and PDF reports, for web and worker. Default `/data/recordings`, the volume of `compose.yaml`. Set it only when you run the app outside Docker. |
| `POSTGRES_PASSWORD` | Local stack only: password of the bundled Postgres (hex or alphanumerics; it is embedded in `DATABASE_URL`). |
| `COMPOSE_FILE` | Local stack only: `compose.yaml:compose.dev.yaml`. Leave it out on a server. |

`compose.dev.yaml` also sets test-only variables (`ADS_TEST_HOST`, `META_GRAPH_URL`, `ZERNIO_API_URL`,
`RUNWARE_API_URL`, `OPENROUTER_API_URL`, `OAUTH_TEST_URL`, `SLACK_TEST_URL`, `INSECURE_MAIL_TEST_HOSTS`,
`OCEAN_TEST_HOSTS`, `OCEAN_TEST_BASE_URL`). They point the app at the fake server and are never
set in production.

## Project status

ADTsunami is under active development by the OpenWave-AppWave team. Versions follow Semantic Versioning; before 1.0.0 a
minor version may change behaviour. Releases are listed on the [Releases](https://github.com/OpenWave-AppWave/ADTsunami/releases) page and, from the first
release on, in `CHANGELOG.md`.

Releases are made by [release-please](https://github.com/googleapis/release-please) from the Conventional
Commit titles of merged pull requests. A release pull request collects the changes since the last version; merging it
tags the new version and writes `CHANGELOG.md`.

## Contributing

ADTsunami is open source, not open contribution: you may use, modify and fork it under the MIT license, but it is
developed by the OpenWave-AppWave team only, and pull requests from outside the team are closed without review. Report
bugs and suggest features with the [issue forms](https://github.com/OpenWave-AppWave/ADTsunami/issues/new/choose), and ask questions in
[Discussions](https://github.com/OpenWave-AppWave/ADTsunami/discussions). Details: [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

Report vulnerabilities privately through [private vulnerability reporting](https://github.com/OpenWave-AppWave/ADTsunami/security/advisories/new), never in a
public issue or discussion. We confirm receipt within 5 working days. Details: [SECURITY.md](.github/SECURITY.md).

## License

[MIT](LICENSE)
