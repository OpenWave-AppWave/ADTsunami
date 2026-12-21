## What and why

<!-- One or two sentences. Link the issue: Closes #123 -->

## How it was checked

<!-- Commands you ran, or a screenshot for UI changes (test data only) -->

## Checklist

- [ ] PR title follows Conventional Commits (`feat(scope): ...`, `!` for a breaking change)
- [ ] `pnpm lint && pnpm typecheck && pnpm test` pass, plus `pnpm test:db` and smoke where AGENTS.md asks for them
- [ ] `README.md`, `README.pl.md` and `.env.example` updated in this PR
- [ ] New or changed environment variable is documented in both README tables
- [ ] Database migration made with `pnpm db:generate` is included and runs on an existing database
- [ ] No secrets, tokens or real customer data in code, tests or screenshots
