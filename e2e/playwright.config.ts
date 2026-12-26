import { defineConfig } from "@playwright/test";
import { APP } from "./stack";

// Specs that touch nothing the others share: they run in parallel, beside the first part.
export const BESIDE = [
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
// others; on one stack the parts follow each other. mail-server.spec.ts stops the one system mail server: never in the
// first part, whose neighbours above send mail.
export const PARTS = [
  [
    // Connections and leads: Zernio's webhooks, the lead pages, recordings, the other Ocean apps, figures, alerts.
    "meta-connection.spec.ts",
    "zernio-webhooks.spec.ts",
    "leads.spec.ts",
    "recordings.spec.ts",
    "approvals.spec.ts",
    "ocean.spec.ts",
    "stats.spec.ts",
    "ad-previews.spec.ts",
    "speed-to-lead.spec.ts",
    "alerts.spec.ts",
    "dashboard.spec.ts",
  ],
  [
    // Campaigns and new ads: changes, editing, forms, the generator, publishing, texts written live.
    "winners.spec.ts",
    "campaign-control.spec.ts",
    "campaigns.spec.ts",
    "ad-edit.spec.ts",
    "lead-forms.spec.ts",
    "generator.spec.ts",
    "publish.spec.ts",
    "live-writing.spec.ts",
    "ad-goals.spec.ts",
  ],
  [
    // Films, comparisons, analysis, reports, the AI manager; the mail server, and every page at six widths.
    "own-videos.spec.ts",
    "compare.spec.ts",
    "meetings.spec.ts",
    "ad-analysis.spec.ts",
    "analysis.spec.ts",
    "reports.spec.ts",
    "manager.spec.ts",
    "manager-builder.spec.ts",
    "mail-server.spec.ts",
    "responsive.spec.ts",
  ],
];

// E2E_PART=<1, 2, …> runs that part alone, the first with the specs beside it.
const part = Number(process.env.E2E_PART ?? 0);
if (part && !PARTS[part - 1]) throw new Error(`E2E_PART=${part}: there are ${PARTS.length} parts`);
const chain = part ? PARTS[part - 1] : PARTS.flat();

// Lives with the specs to keep the project root for files tools require there.
export default defineConfig({
  testDir: ".",
  // Emptied at every start, so each part has its own.
  outputDir: part ? `./results/part-${part}` : "./results",
  globalSetup: "./global-setup.ts",
  // The whole stack (web, worker, Postgres, GreenMail, fake APIs) runs on the same machine as the browsers: more
  // parallel browsers only slow the server past the 5 s expectations (sign-in hashing, SMTP round trips).
  workers: 4,
  use: { baseURL: APP },
  projects: [
    ...(part > 1 ? [] : [{ name: "app", testMatch: BESIDE }]),
    ...chain.map((file, i) => ({ name: file, testMatch: file, dependencies: i ? [chain[i - 1]] : [] })),
  ],
});
