import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { createMember, expect, newUserPage, signIn, test } from "./fixtures";

const WCAG_21_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const VARIANTS = [
  { colorScheme: "light", locale: "en-US" },
  { colorScheme: "dark", locale: "en-US" },
  { colorScheme: "light", locale: "pl-PL" },
  { colorScheme: "dark", locale: "pl-PL" },
] as const;

async function audit(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  expect(violations, `${path}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
}

for (const variant of VARIANTS) {
  test(`pages have no WCAG 2.1 AA violations (${variant.colorScheme}, ${variant.locale})`, async ({ browser }) => {
    test.setTimeout(120_000);
    const visitor = await newUserPage(browser, variant);
    await audit(visitor, "/sign-in");
    await audit(visitor, "/invite/not-a-real-token");
    await audit(visitor, "/forgot-password");
    await audit(visitor, "/reset-password/not-a-real-token");

    const member = createMember("a11y");
    const page = await newUserPage(browser, variant);
    await signIn(page, member);
    await expect(page).toHaveURL(/\/$/);
    for (const path of ["/", "/team", "/account", "/integrations", "/settings/leads", "/accounts", "/analysis/reports"]) await audit(page, path);
    // An ad account page, when the local database has one (meta-connection.spec.ts creates them).
    const account = await page.locator('main a[href^="/accounts/"]').first().getAttribute("href", { timeout: 2_000 }).catch(() => null);
    if (account) await audit(page, account);
    await audit(page, "/leads");
    // A lead's page, when the local database has one (leads.spec.ts creates them).
    const lead = await page.locator('main a[href^="/leads/"]').first().getAttribute("href", { timeout: 2_000 }).catch(() => null);
    if (lead) await audit(page, lead);
    // The statistics panel: its empty state, or the tiles, funnel and breakdown when an ad account is tracked.
    await audit(page, "/stats");
    await audit(page, "/analysis");
    await audit(page, "/analysis/details");
    // The comparison: its pick prompt or empty state (compare.spec.ts audits a full comparison).
    await audit(page, "/compare");
    await audit(page, "/alerts");
    await audit(page, "/changes");
    await audit(page, "/approvals");
    for (const path of ["/inspirations", "/inspirations/competitors", "/inspirations/saved"]) await audit(page, path);
    await audit(page, "/generator/new");
    await audit(page, "/generator");
    // An ad at its step, when the local database has one (generator.spec.ts creates them).
    const brief = await page.locator('main a[href^="/generator/"]:not([href="/generator/new"])').first().getAttribute("href", { timeout: 2_000 }).catch(() => null);
    if (brief) await audit(page, brief);
  });
}
