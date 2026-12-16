# ADTsunami

Open-source tool for analysing and running Meta Ads campaigns, for a small team. Part of the Ocean suite; the UI
uses the shared Ocean design system (`../design-system`).

Status: the account system is in place (sign-in, invites, password reset by email, temporary passwords,
deactivation, account history, system mail server). Connecting Meta ad accounts, natively or through Zernio, is next.

## Run locally

```sh
cp .env.example .env   # fill POSTGRES_PASSWORD, BETTER_AUTH_SECRET, ENCRYPTION_KEYS, DATABASE_URL
docker compose up --build -d --wait
docker compose exec web node cli.mjs create-member --email you@example.com --name "Your Name"
```

Open http://localhost:3001 and sign in. Set up System mail in Integrations to turn on password reset and invites by
email.

## Development

Conventions, commands and tests: see `AGENTS.md`.

## License

MIT
