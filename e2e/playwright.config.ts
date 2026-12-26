import { defineConfig } from "@playwright/test";

// Specs that reset the fake ads server and the ads tables share that state: they run one after another, in this order,
// while the other specs run in parallel. The generator spec joins them because publishing uses its Runware key.
const SHARED_ADS_STATE = [
  "meta-connection.spec.ts",
  "zernio-webhooks.spec.ts",
  "leads.spec.ts",
  // Adds its own lead; the leads spec before it empties the table.
  "recordings.spec.ts",
  "approvals.spec.ts",
  // Connections with the other Ocean apps (feature 021), played by the fake.
  "ocean.spec.ts",
  "stats.spec.ts",
  "ad-previews.spec.ts",
  "speed-to-lead.spec.ts",
  "alerts.spec.ts",
  "dashboard.spec.ts",
  "winners.spec.ts",
  "campaign-control.spec.ts",
  // The campaigns view (feature 022) with its own native connection.
  "campaigns.spec.ts",
  // Editing what an ad shows (feature 022), native and through Zernio, with connections of its own.
  "ad-edit.spec.ts",
  // Lead forms (feature 022) with their own native connection; the AI's setting is taken away again.
  "lead-forms.spec.ts",
  "generator.spec.ts",
  "publish.spec.ts",
  // Texts and details written live (feature 029), with the key the publish spec leaves; sets how the fake AI writes.
  "live-writing.spec.ts",
  // Ads of others (feature 031): the team's limits and followed Pages, and a new ad from an idea; saves the keys it needs.
  "inspirations.spec.ts",
  // Ads for visits, sales and messages (feature 022); leaves no campaign for them behind.
  "ad-goals.spec.ts",
  // Members' own videos (feature 022) in a new ad and in one that runs, natively and through Zernio.
  "own-videos.spec.ts",
  "compare.spec.ts",
  "meetings.spec.ts",
  // Ad analysis (feature 020): new metrics, breakdowns and older data; resets the ad accounts (not leads) and the fake.
  "ad-analysis.spec.ts",
  // The analysis panel (feature 027) with its own native connection; takes away the campaign it adds.
  "analysis.spec.ts",
  // PDF reports (feature 028) from the analysis, with a connection of their own.
  "reports.spec.ts",
  // The AI manager (feature 019): its own fake scenario, a campaign whose ids change every run.
  "manager.spec.ts",
  // Phase B: the offer audit and a new ad from the offer, publishing a paused campaign to the fake Meta through 015.
  "manager-builder.spec.ts",
  // Stops and starts the one system mail server that the alert and meeting specs send through.
  "mail-server.spec.ts",
  // Last: every kind of record exists by now for the detail pages it checks at six widths.
  "responsive.spec.ts",
];

// Lives with the specs to keep the project root for files tools require there.
export default defineConfig({
  testDir: ".",
  outputDir: "./results",
  globalSetup: "./global-setup.ts",
  // The whole stack (web, worker, Postgres, GreenMail, fake APIs) runs on the same machine as the browsers: more
  // parallel browsers only slow the server past the 5 s expectations (sign-in hashing, SMTP round trips).
  workers: 4,
  use: { baseURL: process.env.BASE_URL ?? "http://localhost:3001" },
  projects: [
    { name: "app", testIgnore: SHARED_ADS_STATE },
    ...SHARED_ADS_STATE.map((file, i) => ({ name: file, testMatch: file, dependencies: i ? [SHARED_ADS_STATE[i - 1]] : [] })),
  ],
});
