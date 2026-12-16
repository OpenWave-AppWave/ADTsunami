# ADTsunami

Open-source tool for analysing and running Meta Ads campaigns, for a small team. Part of the Ocean suite; the UI
uses the shared Ocean design system (`../design-system`).

Today: team accounts (sign-in, invites, password reset by email), Meta ad accounts connected natively or through
Zernio, and the last 30 days of campaign results per tracked account, refreshed every hour.

## Run locally

```sh
cp .env.example .env   # fill POSTGRES_PASSWORD, BETTER_AUTH_SECRET, ENCRYPTION_KEYS, DATABASE_URL
docker compose up --build -d --wait
docker compose exec web node cli.mjs create-member --email you@example.com --name "Your Name"
```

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

Then open Ad accounts and track the accounts to sync.

## Development

Conventions, commands and tests: see `AGENTS.md`.

## License

MIT
