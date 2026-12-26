import { createMember, expect, signIn, test } from "./fixtures";
import { compose } from "./mail";

// The page never scrolls sideways (DESIGN.md §5): every main page at six widths. Scroll boxes inside it (tables, tab rows,
// carousels) may; the document may not. Runs last in the shared ads chain, so leads, ads, campaigns, new ads and
// publishes exist for the detail pages; a page whose record is missing is left out rather than failing.
test.describe.configure({ mode: "serial" });

const WIDTHS = [320, 390, 768, 1024, 1440, 1920];
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();

function pages() {
  const one = (statement: string) => value(statement).split("\n")[0] || null;
  const lead = one("select id from lead where erased_at is null order by received_at desc limit 1");
  const account = one("select id from ad_account order by tracked desc, id limit 1");
  const ad = one("select id from ad order by id limit 1");
  const [campaign, other] = value("select id from campaign order by id limit 2").split("\n");
  const brief = one("select brief_id from ad_publish where brief_id is not null order by created_at desc limit 1");
  const publish = one("select id from ad_publish order by created_at desc limit 1");
  const detail = (path: string, id: string | null | undefined) => (id ? [path.replace(":id", id)] : []);
  return [
    "/",
    "/leads",
    "/leads?view=meetings",
    ...detail("/leads/:id", lead),
    "/campaigns",
    "/campaigns?level=ad",
    "/campaigns?level=ad&view=cards",
    "/campaigns?view=cards",
    "/campaigns/forms",
    "/campaigns/forms/new",
    "/accounts",
    ...detail("/accounts/:id", account),
    "/analysis",
    // The ad analysis (feature 020): lanes, quadrant and the table by default; the same ads as cards.
    "/analysis/details",
    "/analysis/details?view=cards",
    ...detail("/ads/:id", ad),
    ...detail("/campaigns/:id", campaign),
    "/stats",
    campaign && other ? `/compare?a=${campaign}&b=${other}` : "/compare",
    "/manager",
    "/manager?tab=tests",
    "/manager?tab=offer",
    "/manager?tab=settings",
    "/winners",
    "/alerts",
    "/changes",
    "/approvals",
    "/generator",
    "/generator/new",
    // A step an ad has not reached shows the one it has.
    ...["offer", "text", "image", "place", "check"].flatMap((step) => detail(`/generator/:id?step=${step}`, brief)),
    ...detail("/generator/publish/:id", publish),
    "/inspirations",
    "/inspirations/competitors",
    "/inspirations/saved",
    "/integrations",
    "/settings/leads",
    "/team",
    "/account",
  ];
}

test("no page scrolls sideways at any width", async ({ page, browser }) => {
  test.setTimeout(15 * 60_000);
  await signIn(page, createMember("responsive"));
  const wide: string[] = [];
  const check = async (target: typeof page, path: string) => {
    for (const width of WIDTHS) {
      await target.setViewportSize({ width, height: width < 768 ? 844 : 900 });
      await target.goto(path);
      await target.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
      const over = await target.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (over > 0) wide.push(`${path} @${width}px: ${over}px wider`);
    }
  };
  for (const path of pages()) await check(page, path);
  const signedOut = await browser.newPage();
  for (const path of ["/sign-in", "/forgot-password"]) await check(signedOut, path);
  await signedOut.close();
  expect(wide).toEqual([]);
});
