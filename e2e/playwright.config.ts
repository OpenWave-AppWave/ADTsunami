import { defineConfig } from "@playwright/test";
import { APP } from "./stack";

// Specs that touch nothing the others share: they run in parallel, before the first part.
export const PARALLEL = [
  "a11y.spec.ts",
  "account.spec.ts",
  "api-keys.spec.ts",
  "assistants.spec.ts",
  "auth.spec.ts",
  "invite.spec.ts",
  "navigation.spec.ts",
  "password-reset.spec.ts",
  "protection.spec.ts",
  "rate-limit.spec.ts",
  "report-brand.spec.ts",
  "smoke.spec.ts",
  "team.spec.ts",
];

// Specs that reset the fake ads server and the ads tables of their stack run one after another. Every file makes the
// records it needs, so each part stands on a stack of its own in the gate (scripts/gate.sh) and takes about as long as the
// others; on one stack the parts follow each other.
export const PARTS = [
  [
    // Campaigns: scores, changes, the campaigns view, questions to the AI, one ad for an ad set, editing, lead forms; the start page.
    "winners.spec.ts",
    "campaign-control.spec.ts",
    "campaigns.spec.ts",
    "campaign-chat.spec.ts",
    "one-ad.spec.ts",
    "ad-edit.spec.ts",
    "lead-forms.spec.ts",
    "dashboard.spec.ts",
  ],
  [
    // Connections and leads: Zernio's webhooks, the lead pages, recordings, the other Ocean apps, figures, previews; ads of
    // others.
    "meta-connection.spec.ts",
    "zernio-webhooks.spec.ts",
    "leads.spec.ts",
    "recordings.spec.ts",
    "ocean.spec.ts",
    "stats.spec.ts",
    "ad-previews.spec.ts",
    "speed-to-lead.spec.ts",
    "inspirations.spec.ts",
  ],
  [
    // Alerts, the AI manager, and new ads: generator, publishing, texts written live, goals, films.
    "alerts.spec.ts",
    "manager.spec.ts",
    "generator.spec.ts",
    "publish.spec.ts",
    "live-writing.spec.ts",
    "ad-goals.spec.ts",
    "own-videos.spec.ts",
  ],
  [
    // Comparisons, meetings, analysis, reports, the offer; the mail server, and every page at six widths.
    "compare.spec.ts",
    "meetings.spec.ts",
    "ad-analysis.spec.ts",
    "analysis.spec.ts",
    "reports.spec.ts",
    "manager-builder.spec.ts",
    "mail-server.spec.ts",
    "responsive.spec.ts",
  ],
];

// For the gate: E2E_PART=<1, 2, …> runs that part alone, 0 the parallel specs alone. A part's files still follow each other
// (one worker), but none waits for the one before it to be green: a red run shows everything that is wrong.
const { E2E_PART } = process.env;
const part = E2E_PART ? Number(E2E_PART) : undefined;
if (part && !PARTS[part - 1]) throw new Error(`E2E_PART=${part}: there are ${PARTS.length} parts`);
const chain = part === undefined ? PARTS.flat() : part ? PARTS[part - 1] : [];

// Lives with the specs to keep the project root for files tools require there.
export default defineConfig({
  testDir: ".",
  // Emptied at every start, so each part has its own.
  outputDir: part === undefined ? "./results" : `./results/part-${part}`,
  globalSetup: "./global-setup.ts",
  // The whole stack (web, worker, Postgres, GreenMail, fake APIs) runs on the same machine as the browsers: more
  // parallel browsers only slow the server past the 5 s expectations (sign-in hashing, SMTP round trips). A fourth would save
  // nothing: a11y.spec.ts alone takes as long as two workers need for the other parallel specs.
  workers: part ? 1 : 3,
  use: { baseURL: APP },
  projects: [
    ...(part ? [] : [{ name: "app", testMatch: PARALLEL }]),
    // Playwright starts nothing that depends on a project before every project beside that one is done, so the parallel
    // specs are the chain's first link rather than its neighbours.
    ...chain.map((file, i) => ({ name: file, testMatch: file, dependencies: part ? [] : [chain[i - 1] ?? "app"] })),
  ],
});
