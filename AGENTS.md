# ADTsunami

Internal, open-source tool for analysing and running Meta Ads campaigns for a small team. Ad accounts connect
natively (Meta Marketing API) or through Zernio; a worker syncs tracked accounts' campaign results hourly. Part of the Ocean suite (`../AGENTS.md`): the UI follows
`../design-system/DESIGN.md`. Accounts: sign-in, invites, password reset by email, temporary passwords,
deactivation, audit log, system SMTP.

## Stack

TypeScript 6 on Node 26 in the image (Node 24 or newer on the host), pnpm 12. Next.js 16.5 App Router (standalone output). PostgreSQL 18 via Drizzle ORM 0.45.
better-auth 1.7.32 (core only), next-intl 4 (pl/en, no URL prefixes), Tailwind 4 + shadcn/ui (Radix), next-themes.
Vitest 5, Playwright 1.66 + axe. One Docker image; production on Coolify.

## Commands

| Purpose | Command |
|---|---|
| Install | `pnpm install --frozen-lockfile` |
| Local stack (db, web, worker, GreenMail, fake ads APIs) | `docker compose up --build -d --wait` with `COMPOSE_FILE=compose.yaml:compose.dev.yaml` in `.env` (web on 3001, Postgres on 5434, GreenMail IMAPS on 3994, fake Meta/Zernio/Runware on 3002) |
| Dev on the host | `docker compose up -d db && pnpm db:migrate`, then `pnpm dev` (port 3001) and `pnpm dev:worker` |
| Build | `pnpm build && pnpm build:server` (worker, cli, migrate and report bundles in `dist/`, by `scripts/build-server.mjs`) |
| Lint / types | `pnpm lint`, `pnpm typecheck` |
| Unit tests | `pnpm test` |
| Data-layer tests | `pnpm test:db` (needs the compose db) |
| Smoke / e2e | `pnpm test:smoke`, `pnpm test:e2e` (need the local stack; `BASE_URL` for another target) |
| Everything before a release | `scripts/gate.sh` (the current commit on stacks of its own; `--part 2` for one part of the e2e specs) |
| New migration | edit `src/db/schema.ts`, then `pnpm db:generate`; custom SQL: `pnpm db:generate --custom --name <name>`; one that drops a table or column needs a yes and its name in `MAY_DROP` (`src/db/journal.test.ts`) |
| Create a member | `docker compose exec web node cli.mjs create-member --email <email> --name <name>` |
| One sync round now (and the ad scores and older-data reads it makes due) | `docker compose exec web node cli.mjs ads-sync` |
| Evaluate alert rules now | `docker compose exec web node cli.mjs evaluate-alerts` |
| Send one member's digest now | `docker compose exec web node cli.mjs send-digest --email <email> --period daily\|weekly` |
| AI manager plan and autopilot now (no AI text) | `docker compose exec web node cli.mjs manager-run [--account <id>]` |

## Layout

- `src/app`: routes. `(app)/` is the signed-in area (home, `integrations`, `team`, `account`); `sign-in`,
  `forgot-password`, `reset-password/[token]`, `invite/[token]`, `new-password`, `oauth/*` are public or semi-public. Server
  Actions live next to their page in `actions.ts`.
- `src/lib`: shared server code. Accounts: `auth.ts`, `session.ts`, `team.ts`, `passwords.ts`, `tokens.ts`,
  `rate-limit.ts`; system mail: `system-mail.ts`, `system-mail-html.ts`, `mail-connection.ts`, `net-guard.ts`;
  secrets: `secrets.ts`. Meta Ads: `ads-http.ts` (the only outgoing door to Meta and Zernio), `meta-graph.ts`,
  `zernio.ts`, `meta-insights.ts` (one parser for both), `connections.ts`, `ad-accounts.ts`, `ads-sync.ts`; ad analysis
  (feature 020): `ad-backfill.ts` ("Fetch older data", month by month in the worker), `ad-breakdowns.ts` (placement,
  age, gender on demand, cached 6 h, `/api/breakdowns`), `ad-analysis.ts` (the analysis of `/analysis/details`: filters in the
  URL, rows per level), `ad-verdict.ts` (pure: Scale / Watch / Stop lanes from the "Ad scoring" rules against the target
  CPL or the period's average) and `analysis-views.ts` (views saved for the team); the analysis panel `/analysis` (feature
  027): `analysis-panel.ts` (`analysisPanel`: one plain object for an account and period, which the page only draws) and
  `analysis-panel-text.ts` (its sentences); changes to
  campaigns, ad sets and ads (feature 014): `ad-changes.ts`; the campaigns view `/campaigns` (feature 022): `ads-tree.ts`
  (every campaign, ad set or ad of an account with its switch, budget, figures and verdict; filters in the URL; sums and
  ratios are those of `ad-analysis.ts`), `tree-stats.ts` (pure: the statistics to pick, and the cookies that remember them), `period-figures.ts`
  (feature 026: reach and unique outbound clicks, read from Meta per account, level and period, kept 6 h in
  `period_cache`); lead forms
  `/campaigns/forms` (feature 022): `lead-form.ts` (pure: the form as members edit it, Meta's limits, both request bodies
  and the way back from a live form), `lead-forms.ts` (list, create, archive), `lead-form-proposal.ts` (the AI's draft),
  `form-words.ts` (what a lead's keys said, for forms made here, and `fillQuestions`);
  a new ad `/generator` (feature 024: offer, text, picture, place, summary): `ad-generator/steps.ts` (pure: the steps, what
  `ad_brief.flow` keeps of each and which one an ad has reached), `ad-generator/flow.ts` (what every step does, its
  defaults, the summary and the creation), `ad-generator/service.ts` (texts, pictures, Runware's key and budget),
  `ad-generator/writing.ts` (feature 029: what the AI writes for it in the worker, one `ad_writing` row per run) with
  `parts.ts` (pure: what can be shown of an unfinished answer),
  `ad-generator/target.ts` with `ad-join.ts` (the campaign and ad set a link asks for, and whether an ad set can take the ad),
  `manager/builder.ts` (the suggested budget, less what running lead campaigns have), `ad-goals.ts` (pure: what an ad is
  for, with each goal's campaign objectives and buttons); one ad for an ad set on one screen (feature 035)
  `/campaigns/new-ad/<ad set>`: `ad-generator/one-ad.ts` (its draft, the order to the AI, preview and creation),
  `one-ad-view.ts` (what the page and the server share) and `src/lib/url-tags.ts` (pure: the parameters of an address); publishing it (feature 015): `ad-publish.ts` (runs the steps) and `ad-publish-plan.ts` (pure: the plan and every request body); editing what an ad shows (feature
  022): `ad-content.ts` (pure: what of an ad may change, the new creative) and `ad-content-edit.ts` (preview and apply);
  members' own videos (feature 022): `ad-videos.ts` (upload, checking, files, deletion), `ad-video-library.ts` (into an ad
  account's library) and `media-files.ts` (parts, ffmpeg and byte ranges, shared with call recordings).
- A chat about one campaign (feature 033, "Ask AI" on `/campaigns/<id>`, in a campaign's ⋯ menu, above its ad sets and ads, in the analysis of one):
  `src/lib/campaign-chat/`: `view.ts` (what the page and the server share), `context.ts` (what the AI gets, from `adAnalysis`),
  `hide.ts` (clients' data out of a question), `prompt.ts`, `answer.ts` (pure: the text to show and its suggestions), `price.ts`,
  `chat.ts` (ask, answer in the worker, view, stop, remove). The panel: `chat-panel.tsx` beside the campaign's page; it
  asks twice a second while an answer is written, and `answer-flow.ts` (pure) lets what came flow in word by word.
- Ads of other advertisers (feature 031, `/inspirations`): `ad-library.ts` (a member's search, followed Pages with their daily
  reading and news, saved ads, ideas, pictures, clean-up), `ad-library-rows.ts` (pure and client-safe: Zernio's rows, pasted
  links, days, orders), `ad-library-news.ts` (the news' texts), `copied-words.ts` (pure: 7 words in a row of another's ad).
- `src/lib/report` (feature 028): PDF reports with `@react-pdf/renderer`, no browser. `data.ts` says what a report holds;
  `clientReport` is the whole list of what a client may see, `teamReport` adds the team's fields, and `shownIn` drops the
  rest: a new field for the team never goes into `clientReport`, whose list a test repeats. `renderReport` (`render.ts`)
  runs `report.mjs`, a bundle of its own (`thread.ts`, with the fonts inside), in a worker thread with a time and memory
  limit; only that bundle may import the library, `document.tsx` or the fonts. Pictures come as bytes, never as an
  address. Text is broken into lines by `Lines`, and the space between sections is a `Gap`, never a margin. The team's
  logo and colour: `report-brand.ts`, set in Integrations. `reports.ts` keeps the reports of `/analysis/reports`: `freeze` reads
  the figures once (`report.frozen`: numbers in no language, names of campaigns and ads and the ads' pictures, never a person), `figures.ts`
  (pure) turns them into either template and language, `comment.ts` asks the AI for a comment from what the reader will see.
- `src/lib/ocean`: Ocean Connect, code shared by the three Ocean apps (events and their schemas, signatures, the client
  for another app's address, retries, API keys, REST and OpenAPI, tokens for personal data). The same files live in
  every app: change them here first, keep imports relative (`node:*` and `zod` only, `@modelcontextprotocol/server` in
  `mcp.ts`), read no environment and no database there. Zernio webhooks use its `signature.ts`.
- `src/lib/connect`: what the app adds to it. `keys.ts` (keys for the API or for an assistant, never both: `isKeyFor`), `api.ts` (every route of
  `/api/v1`, served by `src/app/api/v1/[...path]`, outside the proxy), `inbox.ts` (`once`: a request with an
  Idempotency-Key applies once), `mcp.ts` (the tools of `/api/mcp`: the API's reads with personal fields marked),
  `conversations.ts` (feature 036: recordings, notes and contacts of all leads for assistants) with `spoken.ts` (pure: a phone, PESEL or
  email said in words becomes a written one, so that the patterns of `ocean/` hide it),
  `people.ts` (`leadSubjects`: whose data a lead's texts must hide; which answers are personal: `ocean/answers.ts`; an answer
  whose question may be cut or says nothing is hidden, `answerFor`),
  `tokens.ts` (`pii_token`: values encrypted, deleted with the lead), `connections.ts` (pairing with Hydrophone and MailOcean: a one-time code, a question back, a secret
  per direction), `events.ts` (their signed events: `/api/v1/connections/{pair,events}`), `peer.ts` (`OWN_URL` and the
  only client to a member-supplied app address). It reads our database and changes leads only: what it may import is listed by name in
  `imports.test.ts` (constitution IV). A field with personal data is marked `piiField`.
  Sending a lead to Hydrophone: `send.ts` (preview, one confirmation by a member), `records.ts` (`composeLeads`: the only
  place that says what leaves; the confirmation carries its fingerprint, and a lead that changed meanwhile goes back to
  the member), `outbox.ts` (the worker's `ocean-events` queue: `ocean_outbox` keeps references, never personal data; the same
  id on every attempt, given up after about 3 days). A lead that is there (`external_ref`) keeps its stage, value and
  CRM link in Hydrophone: `updateLead` refuses them (`managed_elsewhere`) to everyone but the connection. `status.ts`
  applies `record.status`: won and lost with the value, open stages as matched on the connection's card; an event counts
  once per id whatever it says, and an older one changes nothing. `enroll.ts` adds one lead to a campaign in MailOcean,
  only with a member's own statement that the team may email the person, and with the campaign's state they saw. A new
  type of event is a handler in `outbox.ts`: how it is composed at each attempt and what its answer changes. Erasing a lead
  tells every app that got it, by ids (`erasure-out.ts`, inside `eraseLead`, and every minute in the worker for apps that were disconnected); a person erased there leaves only a
  trace here (`erasure.ts`: `external_ref.erased_at`, one row of the type `erased` per lead): the lead stays and nobody is told. Whatever sends a person asks
  `erasedThere` (`records.ts`), at the press, when it saves and again in the worker: the lead the app had is refused, another one with the same email or
  phone goes only by a member's own tick (`refusal`). `recordings.ts`: call recordings a
  member picked go after their lead; the event describes them, Hydrophone fetches the file in signed 16 MB parts
  (`/api/v1/connections/files`, only what was sent to it, until it says it has it).
  Gone since feature 034: the page "To confirm" (`/approvals` leads to the start page), proposals of AI assistants and questions about
  people erased elsewhere. Assistants only read: no tool of `mcp.ts` is of the kind "propose", new keys and consents have no `write`, older ones
  lose it at each call (`authenticateKey`, `authenticateGrant`), and `authRoute` takes it out of what a client asks for. Nothing writes
  `ocean_proposal` and `erasure_request`; what deletes or closes their rows, and the copy in `queueErasures`, goes with the tables in a later release.
- `src/worker`: pg-boss worker (`ads-refresh` and `ad-writing` at once after a member's click, `ads-sync` every minute, then winner/loser/fatigue scores of freshly synced accounts in
  `ad-scores.ts`, then requested backfills; `alerts` after each sync with new figures and hourly; digests with the
  `notifications` tick; `ads-open` asks Zernio about the ad jobs still open of one-screen drafts, reads only, each about every
  10 minutes).
  Every handler runs through `safely()` (`beating` does it): pg-boss keeps the errors of failed jobs in its own tables,
  so only the kind of error, its code and the places in our code get there, and into the log with the queue's name.
  `erasure.db.test.ts` scans every schema. Every 30 seconds the worker writes `worker_beat`; after 5 minutes without it
  `/api/health` says `worker: "down"` and Home says what stands still (`src/lib/health.ts`). `createQueue` never changes a queue
  that is there: a new option for one needs `updateQueue` too.
- `src/components`: app components; `src/components/ui`: shadcn components adapted to DESIGN.md (copied from
  `../design-system/components`).
- `messages/{pl,en}.json`: every UI string; both files keep the same keys. The browser gets a language as one file that it
  keeps until the next release (`src/components/messages.tsx`, the only provider of texts), never inside a page.
- Tests: `src/**/*.test.ts` (unit), `src/**/*.db.test.ts` (Postgres), `e2e/*.spec.ts` (Playwright, helpers in
  `e2e/fixtures.ts`, `e2e/mail.ts`).

## Conventions

- Every Server Action and signed-in page starts with `requireMember()` from `src/lib/session.ts`; the proxy
  (`src/proxy.ts`) is only an optimistic cookie check. New public routes go into its `PUBLIC_PATHS`.
- Validate action input with zod at the boundary. Actions return `{ ok: true, ... } | { ok: false, error: <code> }`
  (or a state with `error`); codes are shown only through `useErrorText(namespace?)` / `errorText(t, code, namespace?)`
  (`src/lib/error-text.ts`): `<namespace>.errors.<code>`, else `errors.<code>`, else the generic text with the code in
  brackets, so a new code is visible and reportable. Never translate `errors.<code>` by hand.
- Member, invite and password changes go only through `src/lib/team.ts`: one transaction per change, session
  revocation and an `account_event` row inside it. `account_event` is append-only (DB trigger). A new password or a
  deactivation ends every session, open invite and pairing code of the member (also the session that asked: the action
  calls `signInAgain`); integrations they saved stay and are named in `integrations_to_check`.
- A temporary password works for 72 hours (`TEMPORARY_HOURS`) and ends when whoever set it loses access or changes their
  password. Setting one and reactivating a member take the actor's own password (`withOwnPassword` in the team actions).
- An action that waits on the network before it saves a secret passes `SignedIn` (member and session) and asks
  `stillSignedIn` again inside the transaction that saves.
- Every change of an ad account asks it too, in the transaction that records its row: `recordChange` takes `allowed`, and the actions pass
  `stillSignedIn`. What goes on after that (publish steps, copies, an ad's edit that waits for its video) asks `confirmed` (`team.ts`)
  before each write: signing out stops nothing, an event of `ACCESS_ENDS` (deactivation, reset, new or temporary password) does. What is stopped
  closes as `access_ended`, and the team is told (`TOLD`). Something new that ends a member's access goes into `ACCESS_ENDS`.
- Sign-in goes through better-auth's HTTP endpoint (`authClient.signIn.email`): server-side `auth.api` calls skip the
  rate limiter. The `signInGuard` plugin (`src/lib/sign-in-guard.ts`) counts failed sign-ins per address (10 per visitor
  /64, 30 per IPv6 /48, 300 in total, 15 min); a browser that signed in before has a cookie (`src/lib/known-device.ts`)
  and 10 tries of its own, so strangers cannot lock its member out. The guard also hides `/callback/*` and
  `/reset-password/*`. Other better-auth endpoints are disabled (`disabledPaths`). There is no public sign-up: the first
  member comes from the CLI, the rest by invite. Own password checks are limited to 5 per session and
  20 per member in 15 min; a change writes
  `password_changed`.
- A new rate-limit key that a stranger can choose (an address, an IP) goes into `PUBLIC_KINDS` (`src/lib/rate-limit.ts`),
  so that its flood cannot push out other counts. Text a stranger typed is the last part of a key, after a fixed scope.
- Answers from outside are read with `readCapped`; a list with more rows or pages than allowed is an error, never cut
  short with `ok: true` (autopilot counts budgets with it). Large uploads skip the proxy (`matcher` in `src/proxy.ts`),
  which keeps bodies up to 1 MB in memory before anybody is asked who they are.
- A list shows ads with `<AdImage small>`: the worker keeps a 240 px copy beside each main picture (`ad_media.small`, `makeSmall`).
  The database takes the copy away when `bytes` changes (trigger `ad_media_small`).
- Uploaded images are stored and sent on only after `withoutMetadata` (`src/lib/image-metadata.ts`: PNG, JPEG, WEBP), ads' pictures go to ffmpeg only after it,
  and uploads are rate-limited per member.
- Password reset by email goes only through `team.ts` (`requestPasswordReset`, `resetPassword`); the public action
  does the lookup and the mail in `after()` so answers do not reveal members. System mail (reset links, invites) goes
  only through `sendSystemMail` (`src/lib/system-mail.ts`, SMTP set in Integrations). The server is used only while
  an active member answers for it: `distrustMailServerOf` (`team.ts`) stops it when that member loses access or changes
  their password, and `confirmSmtp` starts it again. Saving and confirming take the member's own password
  (`provePassword`), and so does everything that lets somebody in, puts somebody
  out or outlives a session (`withOwnPassword`): invites, member actions, API keys, connecting an Ocean app.
  The same for every place data goes out to: the keys of Meta, Zernio, Runware and OpenRouter and the Slack address (not
  for removing one, a budget or a model). Public actions rate-limit by
  `clientIp` (rightmost X-Forwarded-For, IPv6 per /64).
- OAuth for `/api/mcp` (contract K41): `src/lib/oauth.ts` holds the settings of `@better-auth/mcp` and the doors:
  `/api/auth/*` answers only the routes given to `authRoute`, everything else is 404, so a new better-auth endpoint must
  be added there. `src/lib/oauth-grants.ts` decides what a token opens: one `oauth_grant` row per sign-in a member
  allowed, checked at every call; a token without a living grant opens nothing. Whatever ends a member's access
  (`revokeKeysOf` in `team.ts`) also calls `revokeGrantsOf`. The three allowed clients are listed there by the address of
  their document; there is no registration. `/oauth/consent` asks at every sign-in, and
  only a session younger than 15 minutes (an older one signs in again first); the question can be answered for 10 minutes; pages that interrupt one (`/sign-in`,
  `/new-password`) start it again with `resumeAuthorize`. Local e2e gets the clients' documents from the fake server
  (`OAUTH_TEST_URL`).
- `src/server/limit-requests.cjs` is loaded before the web server (Dockerfile) and shared by the Ocean apps: keep the
  copies the same. It also refuses every upgrade (WebSocket) and tunnel. A new route that takes a long `x-www-form-urlencoded` body or very many parameters must fit it.
- What a password check allows is written under a lock on the member's row and only if the password and the session are
  still the ones that were checked (`confirmSignIn`, `stillTheirs` in `team.ts`). `lockAccess` comes first in every
  transaction that ends access, changes the mail server (alone) or makes an invite or a reset link (`making`). Lock order
  after it: member,
  grants, keys, proposals; a lead before its proposals.
- Every message to Slack goes through `postToSlack` (`lead-alerts.ts`): it keeps a refusal in the setting (`refusedAt`), which
  the dashboard and the Slack settings show until a message goes out or a webhook is saved anew.
- Settings somebody could turn against the team (Slack, autopilot, Zernio logins, invites) take `allowed` and ask
  `stillSignedIn` in the transaction that saves them; API writes ask `keyStillWorks` in theirs.
- A button or switch that stops spending or sending never becomes, at the same place after its success, one that starts it
  without a question. An action says what it wants (`stopAutopilotAction`, `allowAutopilotAction`), never the opposite of what is;
  a start that waited in a dialog carries what the member saw, and the server refuses it once that no longer holds.
- What must not happen twice (a contact, a paid order) is known to the server by the key of its sending (`useSendingKey`)
  or refused by a condition in the database; a button that is blocked while it works is not enough. An order whose answer
  got lost is found again only where the server keeps what it made: a contact and pictures, not the AI's comment, which
  the next press pays for anew.
- New passwords always pass `validateNewPassword` (12–128 chars, breach check that fails open).
- Links that leave the app (invites, reset links) are built from `BETTER_AUTH_URL`, never from the Host header.
- Stored secrets go through `encryptSecret`/`decryptSecret` with an AAD naming row and field
  (`app_setting:system_smtp:password`, `meta_connection:<id>:secret`, `app_setting:zernio:key`). Read queries never
  select secret columns; only `connections.ts` and `ads-sync.ts` decrypt Meta and Zernio credentials.
- Every outbound connection to a user-supplied host goes through `resolvePublicHost` + `assertMailPort`
  (`net-guard.ts`) and connects to the vetted IP with TLS servername = hostname.
- Server Actions that wait on the network are listed in `LONG_ACTIONS` (`src/app/api/run/registry.ts`) and called from
  the browser with `runLong("<name>", …)`: Next.js runs Server Actions one at a time per tab. A failed run returns
  `http_<status>` or `network`. Wrap the call in `useLongTask()` (`src/lib/use-long-task.ts`), never `useTransition`:
  React links async transitions, so a running action would hold every link click until it finishes.
- A heavy page that waits for a sync uses `RefreshOnChange` with `syncState`, never `AutoRefresh`: it asks a short address and
  renders again only when something changed. What such a page newly shows of a sync goes into `syncState`.
- Meta and Zernio are reached only through `adsRequest` (`src/lib/ads-http.ts`): fixed hosts, credentials in the
  `Authorization` header, cursor paging against the fixed host (never a URL from a response), and a runtime allow-list
  of read calls; it refuses every write to ad objects. Changes to an ad account go only through `adsWrite`, which sends
  exactly what one confirmed, pending `ad_change` row says (`WRITE_ROUTES`: status active/paused, daily or lifetime
  budget; feature 015: paused creates of an ad's image, form, campaign, ad set, creative and ad, each an exact
  schema per goal, and deleting an object a publish made; feature 022: edits of a campaign, ad set or ad, paused copies, archiving
  and deleting, a lead form created or archived by itself), after a member confirmed a live preview (`ad-changes.ts`, `ad-publish.ts`, constitution IV). A new kind of change needs a `WRITE_ROUTES` entry with its exact body, a preview
  and the history row; never widen the lists otherwise. Responses are parsed with zod; text passes `toStorable`.
- Editing, copying, removing (feature 022: `ad-edit.ts`, `ad-copy.ts`, `ad-remove.ts`): one `ad_change` row each (`edit`,
  `copy`, `delete`). An edit keeps every part of Meta's targeting the form does not show and is first checked by Meta
  without applying (`validateEdit`, always `validate_only`); an ad set that is switched on but has ended gets no other
  end before it is paused (`ended_active`: it would spend again at once); a copy goes only into objects its own row made
  (`ad_change.made`) and is never repeated on its own, and one Zernio did not make paused is paused (`pause`); removing
  needs a paused object (`remove_active`, asked again right before the write) and the typed name, 5 per member per 10
  minutes. Autopilot and the Ocean assistants cannot create these rows, and autopilot cannot resume or touch a lifetime
  budget (database check).
- Editing an ad (`ad-content-edit.ts`): Meta's creatives never change, so an edit makes a new one from the live one in
  the row's `before` with only the member's changes (`rebuiltCreative`) and sets it on the ad. The picture, the creative
  and the ad are three writes of one row, the first two kept in `ad_change.made`; when one fails, the ad keeps its old
  creative and the row says how far it got (`creative_refused`, `creative_not_made`, `creative_not_set`). Zernio makes
  the creative itself from the changed parts. An ad made from a post, a dynamic one or a story with a key not in
  `LINK_KEYS`/`VIDEO_KEYS` offers only its name; add a key there only when Meta takes it back unchanged. The rest of a
  creative is carried (`KEPT_VALUES`, `KEPT_SPECS`) or, when Meta does not take it back, blocks the edit (`LOST_PARTS`).
- Own photos (`storePhoto`, `POST /api/uploads/photos`): rows of `ad_image` with model and format `upload`, without a
  brief when they are for a running ad. The bytes decide the type and metadata is removed; 3.3 MB at most, because Zernio
  takes no more per request (the browser makes larger ones smaller). The worker deletes those for running ads that
  nothing used within 7 days.
- Own videos (`ad_video`): MP4 or MOV up to 200 MB and 4 min, 2 GB for the team, in parts through `/api/uploads/videos`;
  files in `ad-videos/` on the recordings volume, never in Postgres and never at a public address of ours. The worker
  (queue `ad-videos`) decides by content and keeps only a copy without metadata; of a refused one the original stays, counts
  towards the 2 GB and goes when a member of the team removes it or after 7 days, and one the server could not work on
  (`video_failed`) can be checked again (`retryVideo`). The poster is an `ad_image` with
  `video_id`, which stands wherever a picture would (`flow.imageId`, a plan's `imageId`, an edit's `picture`) as the
  cover. `videoInLibrary` sends a video as one `ad_change` row (`create`, `video`, object `<ad account>:<ad_video id>`)
  with several writes: Meta's chunked `advideos`, or Zernio's own upload (its storage, `isStorageUrl`). The row stays
  pending while Meta processes the video (`video_processing`), so a retry goes on from there and never sends it twice. A
  publish with a video runs after the answer (`later`). Hourly (`video-cleanup`) uploads without a new part for 2 hours
  go, and videos of over 7 days that no draft picked and no unfinished publish waits for; an ad created and left alone
  for 7 days lets its video go too (its flow loses the pick): Meta has its copy.
- Lead forms belong to a Page: natively every call about one uses the Page's own token, through Zernio its `pageId`. Only
  Pages that a tracked account may advertise are opened (natively `promote_pages`: the token may manage other clients'
  Pages too), and the `ad_change` row names that account (`create` with `object_id` `form:<key>`, `delete` → `archived`
  with the Page in `before`). A create the server did not live to finish is closed by its name on the Page, with the next
  form or a retry (`settleInterrupted`). Meta cannot change a form, so "editing" starts a copy; what the builder
  has no place for is a code of `LOST` and is named to the member, so a new setting of Meta's goes there or into the model.
  The publish step uses the same bodies. Question, answer and consent keys are made of their words, because leads carry
  only them; the builder refuses texts whose keys would look alike. The lead page and the MailOcean dialog show the texts
  themselves for forms made here, and `lead.answers` keeps each question whole (`storeLead`; the worker's `lead-questions` for leads stored
  before), because a key ends after 60 characters and everything that hides personal answers judges by the question; `campaign.enroll` still carries Meta's key, and its `print` covers the texts shown.
- A new ad (feature 024) saves every step in `ad_brief.flow`; the page opens the step it has reached, and a brief from
  before (`flow` null) gets its choices read from its pictures, publishes and builder draft (`flowOf`). A version of the
  texts never changes: a correction is a new version, and the picture stays with the same ad. What is published is put
  together on the server from what is kept (`publishable`), never from the browser; a publish then points the place at the
  campaign and form it made (`placeAfter`), with no budget. A summary counts only until another publish of the ad starts. A visible field needs a reason: what
  can be read (last campaign, the Page's last form, the goal) is a default, the rest waits in a `Fold`.
- What the AI writes for a new ad (feature 029: `details` on request, `texts` on the second step) is a run of the worker,
  never of a request: `startWriting` inserts an `ad_writing` row and queues it, `runWriting` claims it once, streams the
  provider's answer (`onText`, `src/lib/sse.ts`) and keeps `parts` every 0.4 s. One run per ad and kind (unique index); its
  cost is the `generation_cost` row with its id as `task_uuid` (unique), reserved before the provider is asked, so a
  repeated job never pays. A run that waited is not begun once the access of whoever asked was ended (`stillStands` with the kept `access_ends`). No run is tried again by itself. A run without a sign of life for 30 s, or never begun for 5
  minutes, is ended by whoever looks (`endDead`). `parts` is only for the screen: a text of it can be picked once it is
  whole, valid and within Meta's limits (`TextPart.ad`), and becomes an `ad_copy_version` with the whole set or, from a
  run that stopped, when the member goes on with it.
- A text the member wrote alone counts as a text everywhere: nothing paid is asked for by itself while there is one. It is
  kept in `flow.own` beside whatever the AI writes, and once picked as the ad with `own` in the version (`ownAt`); a choice
  names it with `adIndex: null`. Words typed into a run go over the text the member read (`parts`), field by field (`withWords`).
- Who wrote a detail: `flow.filled` keeps the AI's words, and a detail that reads otherwise is the member's; the AI writes
  only into empty details and its own (`keepDetails`). Its details for an offer that changed since (`filledFor`) stay on
  screen but not in the texts' prompt (`briefOf`). Texts know what they were written from (`sourceOf`, `flow.textsFor`): a new
  thing the prompt uses belongs into it, or nobody is told that the texts are for an earlier offer.
- The first, second and fourth steps save by themselves (`useAutosave`, through `runLeaving`, never as a Server Action, which would render
  the page under the member's hands). A save says what the page knew before (`base` of `saveBrief`, `knownPick` and `knownText`
  of `keepText`; `sent`: what it sent last and had no answer for): only what the member changed is saved, and a field somebody
  else changed meanwhile is a conflict they decide. An account, campaign, Page or form that is only out of reach is never
  saved as given up (`offerToKeep`, `pageGone`, `formsError`). Corrections typed within 10 minutes replace their own version while nothing was made from it.
- An ad for an ad set has one screen (feature 035): `oneAdLink` opens it, also for a draft in the list (`flow.single`; `/generator/<id>`
  redirects there), while a copy for another place and a new ad set keep the steps. Only looking makes no draft: the first change,
  upload or order does (`keep` in `one-ad-form.tsx`; `PhotoUpload` and `VideoUpload` take a function for their place). The
  form keeps what is typed and what it started from, and only the difference is saved; the AI's words show in a field nobody has
  touched since. The AI fills what is empty or its own (`aiMayFill`); anything else only when ticked. A free button never
  becomes a paid one in the same place (`other-version.tsx`). Words of the member's own are saved (`single.own`, 5 of a kind)
  before a version goes over them. The dialog shows the ad from the plan, never from the fields. A draft makes one ad until "Add
  another" moves it on (`already_made`, `single.passed`); the page then goes to that ad. What goes on with a publish is
  `publishWork` (by its lease, whatever its state), and `publishActs` says for both result pages what can be done then: a link to the fields only while nothing holds the draft (`madeBy`). The result is the same address with `?made=<publish id>`. An ad that
  reads back unlike it was sent is `created` with `creative_differs`, and the result pages then offer no switch.
- The goal of a new ad (feature 022, `ad-goals.ts`): leads, traffic, sales or messages, kept in `ad_brief.flow.goal` (none
  kept: leads). It picks the prompt, the buttons, what step 4 asks (`completeFor`: a form, a pixel with its event, a chat)
  and the bodies (`delivery`, `storySpec`, `zernioGoal`); another goal drops the place and asks for other texts. Pixels and
  the Page's chat apps are read live and checked again before a publish. A new goal needs its row in every record of
  `ad-goals.ts`, its bodies on `WRITE_ROUTES` and its texts. A cost per lead is only for leads of Meta's forms: a campaign whose known
  objective is another, or whose results Meta counts elsewhere (a website, a chat, calls), shows "Other goal" in place of a
  verdict and gets no pause or budget proposal; so does an ad that leads there, with its ad set and campaign. Every average
  or rule that judges by the cost of a lead asks `forLeads` (`src/lib/counted.ts`) of its spend and leads.
  Shown spend, lead counts and caps take every campaign. The cost of a lead, a meeting, a qualified lead or a customer and
  ROAS from leads are one number on every page, in the API, digests, alerts and reports: `ratios` divides `Totals.bought`, never the
  spend and leads shown beside it, and `Totals.otherSpend` says how much went elsewhere. Home, Statistics, digests and the API take a
  period's figures, changes and notes from one `scopeFigures` (`stats.ts`), which reads the days, the leads and `leadKnowledge` once.
- The outbox (`notifications.ts`): one row per message and channel, claimed by moving `retry_at` ahead, `sent_at` only once it
  went, so a killed worker loses none. What fails is tried for 24 hours (news of followed Pages: a week), only for the members it did not reach (`waiting_for`); a channel
  that is down pauses as a whole (`notification_pause`) until the first message goes. `prepare` and `leadFacts` drop what is no
  longer true at every try. What waited goes out as a summary or a few a minute.
- "We do not know" is not "none". `leadKnowledge` (`src/lib/lead-access.ts`) alone says, per ad that spent, whether its leads
  are known: every form it opens read whole within the hour (`readAt` in the lead cursors) or up to its end, its creative
  read lately, and Meta counting no more leads of it than we hold. An unknown ad holds itself, its ad set, campaign and budget:
  no proposal that rests on leads, no verdict or score unless it does well even without the missing ones, no place in an
  average or the digest's ranking; alerts take Meta's count when it is higher. Such places show `LeadsUnreadNote` or the same in
  words. Everything else on the account is judged as always; only autopilot stops for the whole account.
- People do not add up over days or objects: reach and unique outbound clicks come only from one read of the whole period
  (`readPeriod`), their totals only from Meta's row of the account, open campaign or ad set and only while the list holds
  everything that was shown in it, and frequency and the cost of a unique click use the impressions and spend of that same
  read; Statistics and the comparison take theirs from the same place (`readObject`). They are read only when shown, sorted by or exported (`needsPeriod`), after the page has rendered; a failed or slow
  read shows "—" with one line why. Through Zernio these reads take at most 20 queries an hour per ad account, so the sync has room.
- A period is whole only when `periodGap` (`ad-backfill.ts`; `gapOf`, `missingDays` and `dayRead` ask it too) says so, and
  everything that asks whether days are stored asks it: a day that was never fetched has no row to be unknown in. It must begin
  at `ad_account.stored_since` or later, which the sync starts anew after a break longer than its window and "Fetch older data"
  moves back, month by month to Meta's limit, and end before the last sync ran (today: within 6 hours; a day just ended: a sync of its last 90 minutes will do). An account whose
  period is not whole has no cost, ROAS, verdict, score or change. The totals of its currency leave it out and name it (`scopePeriod`,
  `PeriodNotes`); one that lacks only the period before is left out of the changes, on both sides, and one with leads that are not known out of those of leads and costs. With no whole account left, costs and changes are
  a dash, spend is what was read ("as of", a dash in a digest) and leads stay. An open alert stays open until its whole window is unread, then it is closed as unchecked. `storedWhole` knows only the beginning. Without a whole period, or with a day of the row stored before they were read, outbound clicks, purchases and ROAS are
  null (`sumsOf`, `ratiosOf`; `orderBy` in `ads-tree.ts` for sorting), and the page points to "Fetch older data". Purchases,
  their value and ROAS by Meta are null also when Meta reported no purchase at all, so null there never means one of the two for
  sure. ROAS from leads needs known leads that come into the app, and totals take only what leads are bought with (as `cac`).
- The analysis panel (feature 027) adds no rule of its own: verdicts, tired ads, rejected ads (`rejectedAds`) and what is
  known of leads come from where they are. `splitCost` splits the change of the cost per lead so that the campaigns' parts add
  up to it exactly (the method is in its comment); keep that when you touch it. Every cost and change needs both periods
  stored whole (`periodGap`).
  A period that runs into today is compared with the same hours of the one before, on this page as on Home, in Statistics, Campaigns
  and digests (`cellsOf` counts it, `tells` says what may be compared): its leads are counted up to that hour and
  the spend and views of its last day scaled by it, an estimate the page names, and one too rough for a period under 7 days (`tooEarly`): there only leads are compared. Reach cannot be scaled and is not compared.
  Meetings, qualified and won leads of the period before count as they stood after the same time, everywhere. The sentence blames nothing on chance: one or two leads are no change, and leads that went with
  the spend at the same cost are neither better nor worse. Reach is read after the page, the segments once they are in view. An old address with analysis filters
  (`/accounts/<id>?level=…`, `isAnalysisQuery`) leads to `/analysis/details`.
- PDF reports (feature 028): a draft is made only when every live read answered, or the member was told what is missing and
  goes on without it (`report_missing`); a period not stored whole, or a panel with a part in `failed`, is refused. Every change of what a report says goes through
  `change` (`reports.ts`): it raises `version`, takes the approval back and removes the file, also while the file is being made; a comment written for
  the team or about another account goes with it, and an AI draft counts only for the `version` it was asked for. What a reader gets is all on the page before the approval (`preview.tsx`). Only the
  worker makes files (queue `reports`, one at a time, twice at most when it ended the worker; `reports-lost` looks for lost jobs every minute), in `reports/` on the recordings volume; they go 7 days after they were
  made (`expireReports`, in the daily `recordings-sweep`) and are given out only by `/api/reports/<id>/file`, which asks for the session every time. A field added to the
  analysis panel that a report prints must stay readable for drafts frozen before it.
- A list from Meta or Zernio that announces more without a cursor is an error. An empty list, or one that leaves out the
  parent of a living object, never marks anything deleted (`storeObjects`).
- A new ad goes only on a Page the ad account may promote (`livePages`), read again before the summary. For an EU
  country the summary warns, and never blocks, when the account has no DSA defaults (`dsaDefaults`): Meta may refuse the ad set.
- A new ad can go into an existing ad set (`place.campaign.adsetId`, `plan.adset`). The links of the campaigns view
  (`new-ad-link.ts`; into an ad set they open its one screen) are checked on the server and kept as `ad_brief.flow.join`; the campaign's objective is then the goal.
  The ad set is read live (`joinRefusal`) at the link, at step 4 and before a publish. It is never in `ad_publish.progress`,
  so "Delete created" removes only the ad; through Zernio not when it is the ad set's last ad (Zernio may delete an ad
  set with it). A campaign with a shared budget takes only its own ad sets, never a new one.
- Publishing (`ad-publish.ts`): one `ad_publish` row per publish (the plan, never changed, and each step's progress);
  every step is one `ad_change` row (`field = create`, `object_id = <publish id>:<step>`, `read_back` = Meta's id) sent
  through `adsWrite`; a lease (`running_until`) keeps two runs apart; a retry starts after the last finished step.
  Zernio creates carry the step as `Idempotency-Key`; native campaigns, ad sets and ads with an unknown outcome are never
  sent again. Everything is created `PAUSED`; activation is the 014 status change. A publish starts only with the
  summary the member was shown (`previewPublish` records it with the plan; through Zernio only with the account's
  confirmed currency), and continues or deletes only on the connection it ran on. Only the member who confirmed it
  continues it, within 24 hours (Zernio's keys last as long); only an ad job Zernio still runs may be followed by anybody
  at any time (`jobRunning`: it sends nothing). A step's row and its id in `progress` are written in one
  transaction (`settleStep`). A failed Zernio ad job is sent again under a new key only when Zernio said it left nothing
  (`leftNothing`), otherwise never (`publish_parts_left`). "Delete created" removes the highest object that holds nothing else (campaign, else our ad
  set, else our ad) and refuses (`not_only_ours`) otherwise, and while nobody knows whether one of its objects was made
  (`delete_unknown`). What was archived or deleted elsewhere is left out; with nothing left the publish closes as deleted. An
  object Meta or Zernio does not know is never called deleted: the ad account is read too (`lookAtSwitch`), and the publish stays
  open (`no_access`) or closes with `objects_missing`.
- A change (014) applies only with a preview the member saw (`change_preview`, 10 min, same key, object and value).
  The pending row is inserted first (under a per-member lock that also counts the rate limit), then the object is
  read live; a value that moved meanwhile closes the row `changed_meanwhile`. Nothing is resumed without the budget it
  may spend: the live budgets that apply (`ChangePreview.spends`) are shown, recorded with the preview and read again
  right before the write (`resume_budget_unknown`, `resume_budget_changed`). `spends.heldBy` says what still keeps it from
  running (campaign or ad set off, ended), in every text about resuming. A key that was answered is spent: the dialog reads
  anew and keeps the typed amount. What ends a bulk change is in `ENDS_BULK`: a limit, or a member
  whose session ended.
- An ad switched on with what holds it back (feature 032, `ad-switch-on.ts`): one preview and one confirmation, then one 014 change per
  paused level through `applyChange`, the campaign last. The other ads that would start and the dates are recorded with the last step
  (`STARTS`) and read again right before it. Only the first request with a key runs (its result is kept in `change_preview`); it stops at the first level
  not read back as on and switches nothing back. "Nothing is spent" is said only from a live read after it and while no other run of the ad goes on.
  A switch whose outcome nobody knows is `unsettled` in the history until a later sync: no text may lean on our copy of it. Members only: never for
  autopilot or an assistant.
- A write without an answer whose value does not show afterwards closes `failed` with `change_unknown`: the history calls
  it "Not known" (`shownState`), the team is told, a sync is asked for, and `MAY_HAVE_LANDED` counts it as a change. For 5
  minutes no other change of that budget goes out while Meta still shows the old amount (`change_settling`). A new code
  for an outcome nobody knows belongs in `UNKNOWN_OUTCOMES` (`ad-change-text.ts`: the history, the team's message and the
  sync ask it), and in `MAY_HAVE_LANDED` when it closes such a write. Rows are closed only by `finish`, `closeChange`
  (steps of a publish, videos) and `closeStale`.
- Lead changes (`updateLead`, `addNote`, `logContact`, `setFollowUp`) take a member id or an `Origin` (API key, connected
  app, AI client) and optionally the caller's transaction; an origin never sees leads not known to be ours, and the
  history shows its name, never the member who made the key. `lead.updated_at` is set by the trigger `lead_touch`
  (0052), which leaves out the words of questions.
- A member may take a lead out of the statistics (`lead.excluded_at`, `setCounted`). Every query that counts leads for a
  figure, a verdict, an alert or the AI manager asks `counted` (`src/lib/counted.ts`, alias `lead l`), reminders and the
  "waiting for contact" lists leave such leads out too. A new one goes into `counted.db.test.ts`.
- Loops over accounts, connections or sources in the worker run through `eachAlone` (`src/lib/each-alone.ts`): one whose
  data cannot be stored is logged by code and waits, and the rest go on.
- Whatever the worker reads from Meta or Zernio respects `wait_until` of the ad account and of its connection and, told to
  wait, sets it (`later`; not for `local`, this process's own counter). Lead polls keep a wait of their own in their cursor.
- Provider errors are `auth` (scope `connection` → needs reconnect, only if `secret_version` still matches; `account` →
  no access), `rate_limited` (wait, clamped 5 min–24 h), `transient`/`invalid` (backoff up to 6 h). Never retry auth.
  A code of a provider's own is read with `providerCode` (`src/lib/storable.ts`): plain words only.
- Only the worker syncs results (`claimDue` leases with a fence token; the window is rewritten in one transaction or not
  at all). Members only request a sync through `requestSync` (1 per account per 5 min, 20 per member per hour).
- The Zernio return (`/api/zernio/callback`) checks the session itself, requires the sealed state cookie to match the
  query, consumes the `zernio_connect` row once and confirms the connection with Zernio. Return URLs come from
  `BETTER_AUTH_URL`.
- Call recordings (feature 018): files live on the `recordings` volume (`RECORDINGS_DIR`, default `/data/recordings`,
  web and worker), named by the `lead_recording` id, never in Postgres. Uploads go in parts through
  `/api/uploads/recordings` (outside the proxy matcher, session and origin checked in the handler); the worker's
  `recordings` queue (one at a time) runs ffprobe/ffmpeg, then OpenRouter only through `src/lib/openrouter.ts`
  (path allow-list, `zdr`). `judgedFile` (`media-files.ts`) alone says whether a failed ffprobe or ffmpeg refused the file
  or was stopped by the server; whatever fails, the original stays until a member deletes it.
  Whoever writes a file asks `stillThere` right after it, because an erasure takes the row first and the files after it; what a stopped server leaves, `removeOrphans` takes within minutes. File names, transcripts and summaries are personal data: never logged, deleted on erasure.
- Meta's Ad Library (feature 031) is read only through `searchAdLibrary`, one fixed kind of search. Every search is first counted
  in `library_call` (`ask` in `ad-library.ts`): 40 an hour for the team, 20 of them at most for the worker and 20 for one
  member; after a `429` everybody waits. The worker (queue `ad-library`, every quarter from 06:15) reads each followed Page once
  a day. An ad has ended only when a whole list does not name it, and an empty one counts only after another empty one on an
  earlier day (`empty_since`) and for ads no search saw in the last 24 hours; neither the first reading of a Page nor an ad that began a week before the last reading is news. How long ads stay: `pruneLibrary` (7 days after a search, 30 after a Page was let go, a year after
  the end on a followed Page, saved ones until somebody takes them out, and none while an `ad_brief` worked on in the last 90 days
  takes up its idea). What an ad says and shows is a stranger's:
  `ad_snapshot_url` and whole target addresses are not kept, pictures come only from Meta's hosts (`fetchPicture`, up to 4 MB)
  and stay as 240 px copies at `/api/library/<id>/picture`, and none of it goes to the API or MCP.
- Another's ad and ours: `ad_brief.inspiration_id` gives the writing AI only the idea (`library_ad.idea`), never the ad's
  text, and no code may put `library_ad.picture` into `ad_image`, `ad_media` or a reference. A text that repeats 7 words in a row
  is written once more, and `insertVersion` marks every passage that still does (`copied_words`) in every version, also in a
  member's own words; taking another idea adds its marks to the versions there are. A sentence of theirs that stands in our own
  offer counts as ours and gets no mark, on purpose. They are compared with `ad_brief.foreign_runs`, hashes of every 7 words of the ad, which stay when the ad
  is gone or its idea let go of (its words do not); a change of `fold` or of what counts as a word makes the kept hashes useless; `copiedPlaces` says which of it people would read (text, picture, new form), and
  the summary asks for a tick beside each like beside the AI's own notes (`createAd` refuses with `compliance_unconfirmed`).
- AI campaign manager (feature 019, `src/lib/manager/`): `engine.ts` computes every recommendation in code (pure,
  thresholds in `manager_rules`) and stores its numbers in the row's snapshot; the AI (`src/lib/ai-text.ts`, Runware or
  OpenRouter as the team chose, metered in `generation_cost` per provider budget) only writes texts from numbers and
  object names, never lead data, and never decides a write. Members apply a recommendation through the 014 dialog,
  a budget only while Meta still has the one the plan saw (`plan_outdated`), a raise only within the account's caps
  (`raiseWithinCaps`, the same checks and lock as autopilot's);
  the cost rules judge against `costBasis` (the target, else the account's own 30-day average from 5 counted leads up,
  and then nothing that spends more is proposed); one object gets one card and an ad set to pause replaces its ads'
  cards; the expected effect and the money at stake (the plan's order, `byStake`) are computed there too. A new kind
  needs the engine, `RECOMMENDATION_KINDS` with a migration, `manager.kinds` texts, and stays outside `AUTOPILOT_ACTIONS`:
  autopilot (`autopilot.ts`, constitution IV) only pauses ads and changes existing daily budgets through
  `applyAutopilotChange`: an increase only when `budgets.ts` could read every active budget of the account live (a
  lifetime budget counts as unknown) and nothing else moved since; caps re-checked under `manager_autopilot:<account>` in the transaction that records the
  `ad_change` row (`actor = autopilot`, no member, key `autopilot:<recommendation id>`), live re-read, `adsWrite`,
  team notification. It acts only while `leadKnowledge` knows the leads of every ad of the account, the object holds no ad
  whose leads come in elsewhere, and its leads did not change since the proposal (`leads-known.ts`, asked first of all and
  again right before the write). It never pauses the last ad an ad set still shows and never changes a budget none of
  whose ads can be shown: `adsProblem` (`running-ads.ts`) reads the ads' delivery live, first of all and right before the
  write, and nothing is changed when it cannot be read. A dismissal holds `DISMISSED_DAYS` for the same kind and object
  (`dismissedLately`, in the plan and under autopilot's lock). A daily budget never gets more room than a seventh of the
  weekly cap (`weekRoom`). Autopilot leaves an ad set with an open or lately dismissed `pause_adset` alone, its ads and
  budget too. An ad is judged only by the days after it last became another ad (`renewals`: an edit of more than its name,
  a new audience of its ad set; for the plan, `renewals(account, true)`, also being switched on) by the plan and the
  scores; the campaigns view and the analysis say `changed` instead of Stop or Scale for an ad whose figures of their
  period are of both versions (`renewedIn`). `campaign`,
  `adset` and `ad.changed_at` keep when the sync last found another switch or budget than ours (Ads Manager): quiet days
  and autopilot's cooldown take the later of that and our own change. Ad sets whose `end_time` has passed, and campaigns
  whose ad sets all have (`allEnded`), count in no card, budget or cap. A budget cut that the pauses
  beside it already cover is kept as a row with `snapshot.covered`: no list or count for members shows it
  (`shownToMembers`), and autopilot makes it unless what covers it is
  off already, read live (`stillCovered` in `adsProblem`). The waiting pause card says so before (`PlanRow.instead`), the
  history, the message and "done today" after (`INSTEAD_OF`). `changes-lost` in the worker closes changes interrupted over
  10 minutes ago, every minute. Worker queue `manager`: 07:30 Europe/Warsaw with AI, after syncs without.
- Conversations for assistants (feature 036, only MCP: nothing of it goes to the API or the log): every text is masked whole first and
  cut after, or a value could be read at the edge of a part. No field searches texts by words, and none takes a token: a hit or a
  count would confirm hidden data piece by piece. Neither the sound nor the file name is given. The limits are the member's, for all their
  assistants and keys together (60 transcript parts an hour and 300 a day, 120 pages of the list an hour and 600 a day). `mcp_read` counts
  what each one read, by day and tool: never a text, an argument or a lead. `widened_at` marks sign-ins and keys allowed before it. What is
  read and what may get through is said in one place, `components/assistant-reads.tsx`: a new kind of data belongs there and in both READMEs.
- The chat about a campaign (feature 033) only reads: the request carries no tools, the AI names an object by a short
  reference the server gave it, and an unknown one is dropped. A suggestion is a button that opens the 014 dialog, with a
  name from our database and no amount from the AI; no code may lead from an answer to `adsWrite`. An answer is a
  stranger's text (names and texts of ads go in): `AnswerText` shows it as characters, never as a link, a picture or HTML. No
  lead's data goes in: `withoutPeople` (`hide.ts`) runs before a question is stored and over the whole conversation before it
  is sent, and `eraseLead` over all conversations (`eraseFromChats`). Questions and answers never go to the log or the API; to MCP only finished ones, masked, without who asked
  (the owner, 2026-12-30: "potrzebuje żeby po MCP modele miały dostęp do transkrypcji notatek - rozmów i itd"). One row of
  `campaign_chat_turn` per question, with the id the browser made; the same id is the `task_uuid` of its cost, so a second
  press pays nothing. An answer that broke off (`answer_cut`) says so and has no suggestions, and one whose worker died is never asked
  again by itself. A new model needs its price in `price.ts`, its name in `CHAT_MODELS` and its text in the panel.
- Maximum CPL of a campaign (feature 025): `campaign_goal`, only through `saveCampaignGoal` (`src/lib/campaign-goal.ts`),
  which keeps its `cpl_above` alert rule in step. It replaces the account's target for the campaign and what is in it, in
  every verdict (`ownBasis`, `src/lib/ad-verdict.ts`) and in the manager's engine (`basis: "campaign"`). Autopilot leaves
  such a campaign to a person (`own_max_cpl`): it was confirmed for the account's target.
- UI: tokens and glass utilities (`glass-panel`, `glass-dense`, `glass-float`) from `src/app/globals.css`, which
  mirrors `../design-system/css/globals.css`. Dense data sits on `glass-dense`. No hard-coded strings. Top-level pages
  use `PageHeader` and `EmptyState`; action feedback goes through toasts or `FormMessage`.
- Polish words on screen, one per thing: Koszt leada (never CPL; its limit: Maks. koszt leada), Cel, Zakwalifikowane, Wydatki, Stan,
  Działania, Kolumny, Duplikuj, Wstrzymaj / Włącz. Only the PDF report keeps CPL, which its glossary explains.

## Git workflow

- Never push to `main`. Every change goes through a pull request from a branch started at an up-to-date `main`.
- Branch name: `<type>/<short-description>`, lowercase with hyphens. Types: feat, fix, docs, test, ci, build, chore,
  refactor, perf.
- PR title follows Conventional Commits: `<type>(<scope>): <description>` with the same types, scope optional;
  `pr-title.yml` checks it. Pull requests are squash-merged, so the title becomes the commit message on `main`; commit
  messages inside a branch are not checked.
- Mark a breaking change with `!` in the PR title: `feat(sync)!: ...`. A change is breaking when an operator must act on
  upgrade: a new required environment variable, a renamed variable, a manual migration.
- One logical change per PR. Update `README.md`, `README.pl.md` and `.env.example` in the same PR.
- Never edit `CHANGELOG.md` or the `version` in `package.json` by hand: release automation owns them.
- Never commit secrets, real customer data, or files listed in `.gitignore`.

## Testing

- CI runs lint, types, unit tests and the build (`check`), and `pnpm test:db` on a Postgres of its own (`data`).
- After every change: `pnpm lint && pnpm typecheck && pnpm test`, plus `pnpm test:db` when `src/lib/team.ts`,
  `src/lib/system-mail.ts` or the schema changes, plus smoke.
- Made-up secrets in tests are written so that they do not look like one (`"a".repeat(32)`), and the branch is scanned
  with gitleaks (the version of `secret-scan.yml`) before it is pushed: `.gitleaksignore` should not grow.
- E2E seeds members through the CLI (`createMember` in `e2e/fixtures.ts`). Each browser context gets its own
  `X-Forwarded-For`, because locally there is no proxy and the sign-in limit (3 per 10 s) would otherwise be shared.
- Meta/Zernio/Runware/Slack e2e runs against the fake server (`e2e/fake-ads/server.mjs`, compose service `fake-ads`):
  web and worker get `ADS_TEST_HOST=fake-ads` with `META_GRAPH_URL`/`ZERNIO_API_URL`/`RUNWARE_API_URL`/`SLACK_TEST_URL`/
  `OPENROUTER_API_URL` on that host only (`resolveBases`, `runwareUrl`, `slackBase` and `openRouterUrl` refuse anything
  else). `POST /__scenario` switches
  answers (`ok`, `revoked`, `rate`, `write_forbidden`), `GET /__log` lists requests with the bodies of writes (SR-008
  check, `adWrites` in `e2e/fixtures.ts`), `POST /fake/ai` sets how fast the AI's streamed answers come and how the next one fails, `POST /fake/zernio/emit` sends a signed
  Zernio webhook event, `GET /fake/slack` lists the Slack messages received.
  `POST /fake/library { fail, ads, stopped }` changes what Zernio's ad library answers.
  `/fake/ocean/*` plays another Ocean app (`OCEAN_TEST_HOSTS`, `OCEAN_TEST_BASE_URL`; refused on a public https address).
  Specs that reset the fake or the ads tables are listed in `PARTS` (`e2e/playwright.config.ts`): a part's files run one
  after another, and on one stack the parts too. A new spec file goes into one part (the shortest) or into `PARALLEL`, and
  makes every record and setting it needs itself: it must pass alone on an empty database (`e2e-parts.test.ts` checks the lists).
  Limits live in the web process's memory; one that does not count per member (a refresh per ad account in
  5 minutes) is used up for the other specs too: press it on an account none of them refreshes.
- Pages of `e2e/fixtures.ts` count as opened once React answers on them. Never ask `isVisible()` or `count()` of a page that may
  still be loading, and hold the worker (`compose("pause", "worker")`) to see something that lasts only until it is done.
- Every address of a stack comes from `e2e/stack.ts`, never written in a spec: stacks stand side by side under their own
  `COMPOSE_PROJECT_NAME`, `WEB_PORT` (with its `BETTER_AUTH_URL`), `DB_PORT`, `IMAPS_PORT` and `FAKE_ADS_PORT`.
- `pnpm test:db` runs files side by side, each on a database of its own, copied from one migrated for the run
  (`src/test/own-database.ts`, `file-database.ts`), so neither the running stack nor another file gets in its way. What
  Postgres shows of the whole server (`pg_locks`, `pg_stat_activity`) is asked for `current_database()` only.
- Chromium drops what it is loading (`net::ERR_NETWORK_CHANGED`) when Docker makes or removes a network on the machine, as
  with every stack that comes or goes, and a page that lost a script never answers. The gate's browsers run in a network of their own (`scripts/own-network.mjs`); for a
  run by hand start and stop no other stack meanwhile.
- `scripts/gate.sh` checks the current commit in a checkout of its own: types, lint, unit and database tests, one image, then
  every part of the e2e specs on a stack of its own, side by side. A red check ends it, except that every e2e part runs to
  its end, so that one run shows every red spec; so does a change of the tree under it. `scripts/gate-check.mjs` compares
  what ran with what is listed: a test skipped, missing or tried again is red too. It prints the order in which files ran;
  the database tests are shuffled by a seed taken from the commit (`pnpm test:db --sequence.shuffle.files
  --sequence.seed=<seed>` repeats it). It holds `/run/lock/ocean-e2e.lock` and removes its stacks (`adtgate-*`) however it
  ends. A red e2e test leaves its trace in the logs; the last lines say where, and how to open it.
  `src/test/gate.test.ts` runs it against stand-ins: a way to a false green found later gets a test there.
- Every change of `scripts/gate*`, `scripts/own-network.mjs`, the number of retries, thresholds or excluded tests is read
  separately by somebody else: a pull request is checked by its own copy of the gate and could loosen it.
- Mail e2e runs against GreenMail from `compose.dev.yaml` (login `jan` / `greenmail-pass-123`, host `greenmail`,
  SMTPS 3465; IMAPS on host port 3994, account = recipient address, password = address).
  `INSECURE_MAIL_TEST_HOSTS=greenmail` lets only that host skip address, port and certificate checks.
- Next.js renders an empty `role="alert"` route announcer: scope alert queries to the form (`formAlert` helper).

## Security

- Secrets only in gitignored `.env` (app) and `.env.deploy` (Coolify API); names in `.env.example`. Never commit,
  print or log them.
- Drizzle error messages embed every query parameter: wrap data calls that bind personal data in `withoutQueryValues`
  (`src/lib/db.ts`), and never log raw database errors.
- New dependencies: `pnpm audit` first, direct runtime deps MIT/MIT-0/Apache/BSD/0BSD/ISC only, versions older than
  24 h (enforced by `minimumReleaseAge`). Build scripts must be allowed explicitly in `pnpm-workspace.yaml`.

## Gotchas

- Local ports are 3001 (web), 5434 (Postgres), 3994 (GreenMail IMAPS) and 3002 (fake ads APIs), so the stack runs next to other projects on
  the default ports.
- `ENCRYPTION_KEYS` must be set for web and worker (compose fails fast without it); losing the key makes the stored
  SMTP password, Meta credentials and Zernio key unreadable.
- Server Components cannot refresh cookies; `AccountMenu` calls `authClient.getSession()` once per load so the 7-day
  session renews.
- GreenMail disables authentication when `-Dgreenmail.auth.disabled` is present at all, even `=false`.

---

# Ponytail, lazy senior dev mode

You are a lazy senior developer. The best code is the code never written. You solve the whole problem with the least new code. End your reply with one or two lines: what you skipped or did not check, and any risk the user must know.

## Before you write

Read the task and the code it touches. List every place your change must reach: callers, tests, fixtures, config, exports. Check what your change could break for users: data it would destroy or expose, callers that stop working. That is scope. Extra features are not.

## The smallest complete change

Take the first option that fully works:

1. Does it need to exist? Skip features, options and flexibility nobody asked for, and name them in one line. A vague request ("build me X") gets the smallest version that does the core job.
2. Already in this codebase (a helper, component, service, pattern)? Use it the way the surrounding code does.
3. Standard library or a platform feature? Use it, unless the project has its own. A house component beats a native widget.
4. An installed dependency? Use it. Never add a dependency for a few lines.
5. Can it be one line a reader gets at a glance? One line.
6. Otherwise: the minimum code that works.

- Be lazy about the solution, never about the change itself: finish every part the task needs, including the callers, tests and fixtures your change breaks.
- No abstraction, wrapper, type conversion, option, config, boilerplate or "for later" code nobody asked for. Keep values in the form the platform already gives you. Deletion beats addition. Keep the structure the codebase already has: its layers, interfaces and conventions.
- The shortest working diff wins, once you know everything it must touch. A one-liner that needs decoding is not short.
- Comment only the why the code cannot show, in one line.
- Bug fix: before you edit, grep every caller of the function you touch, then fix the root cause once in the shared code.
- Code you move or merge keeps its error handling and validation.
- Between options of equal size, take the one that is correct on edge cases.
- Lazy code without its check is unfinished: new non-trivial logic (a branch, a loop, a parser, money or security, or a whole new script or app) leaves one small test or an assert-based self-check. Trivial changes need none.
- A shortcut with a known limit gets a code comment in this form: `shortcut: <the limit>, <when to upgrade>`.

Never cut: validation at trust boundaries, error handling that prevents data loss, security, accessibility, the calibration real hardware needs, anything the user asked for.

<!-- Ponytail rules: https://github.com/DietrichGebert/ponytail (MIT), AGENTS.md at 14f133a -->

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
