# ADTsunami

Open-source tool for analysing and running Meta Ads campaigns, for a small team. Part of the Ocean suite; the UI
uses the shared Ocean design system (`../design-system`).

Today: team accounts (sign-in, invites, password reset by email); Meta ad accounts connected natively or through
Zernio, with results per campaign, ad set and ad refreshed every hour (and at once through Zernio webhooks); leads from
Meta lead forms with first-line handling (stages, owner, notes, CRM flag, CSV export); a statistics panel (CPL, cost per
qualified lead, CAC, ROAS, funnel, breakdowns); and an ad generator that writes Hormozi-style ads, image concepts and a
lead form proposal from an offer or a winning ad, with images from Runware.

## Run locally

```sh
cp .env.example .env   # fill POSTGRES_PASSWORD, BETTER_AUTH_SECRET, ENCRYPTION_KEYS, DATABASE_URL
                       # and uncomment COMPOSE_FILE for the local stack
docker compose up --build -d --wait
docker compose exec web node cli.mjs create-member --email you@example.com --name "Your Name"
```

The local stack (`compose.dev.yaml`) adds Postgres, GreenMail and fake Meta, Zernio and Runware APIs for development
and tests; real accounts connect on a deployment without it (for example Coolify with `compose.yaml` and a managed
Postgres).

Open http://localhost:3001 and sign in. Set up System mail in Integrations to turn on password reset and invites by
email.

## Connect Meta

**Natively** (your own Meta app; no app review needed for your own ad accounts):

1. In Meta for Developers create a Business-type app (Development mode is enough).
2. In Business Settings add an employee system user, give it the ad accounts to analyse, and generate a token for
   the app with `ads_read` and `ads_management`.
3. In the app's Advanced settings turn on "Require App Secret".
4. In ADTsunami → Integrations → Meta Ads paste the App ID, App secret and token. The token lasts 60 days; ADTsunami
   warns a week before it expires.

**Through Zernio** (Zernio's own Meta app): create a read-write API key in Zernio, save it in Integrations → Zernio,
then press "Connect with Meta via Zernio". Zernio charges after its free allowance.

On a deployment with a public https address, saving the Zernio key also sets up a webhook at Zernio (its own signing
secret, limited to this deployment): disconnections, ad account and campaign status changes arrive within seconds, and
every member gets an email when a connection needs reconnecting or a tracked ad account is disabled (configure System
mail for that). Integrations → Zernio → Webhooks shows its state and has Send test, Repair and Remove. Webhooks need a key
of the Zernio account owner or an admin.

Then open Ad accounts and track the accounts to sync.

## Leads

Leads come from Meta lead forms. Through Zernio they arrive within seconds (the Facebook Page must be connected in
Zernio); natively the token also needs `leads_retrieval`, `pages_show_list`, `pages_read_engagement` and
`pages_manage_ads`, and the app must be Live. Only leads of ad accounts this deployment reaches are kept. Deleting a
lead erases its personal data and keeps its dates, stage and value for the statistics.

## Ad generator

Save a Runware API key and a monthly budget (USD) in Integrations → Runware. A brief holds the offer (Value Equation
fields) and, optionally, a winning ad as reference. Copy (hooks, ads, form proposal, compliance notes) comes from a
Runware text model, images from the image model you pick per ad; generation stops when the month's budget is spent.
Nothing is published to Meta: copy the texts and download the images.

## Development

Conventions, commands and tests: see `AGENTS.md`.

## License

MIT
