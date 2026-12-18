import { getFormatter, getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ObjectSetup } from "@/lib/ad-object";
import { money } from "@/lib/ad-change-text";
import { humaniseCta } from "@/lib/ad-preview";
import { liveSetup } from "@/lib/ad-changes";
import { type CompareObject, storedSetup } from "@/lib/compare";
import { withoutQueryValues } from "@/lib/db";

const CAMPAIGN_ROWS = ["objective", "buyingType", "bidStrategy", "budget", "start", "end"] as const;
const ADSET_ROWS = ["optimizationGoal", "billingEvent", "bidStrategy", "budget", "start", "end", "countries", "age", "genders", "placements", "customAudiences"] as const;
type RowKey = (typeof CAMPAIGN_ROWS)[number] | (typeof ADSET_ROWS)[number];

/** How a side is set up: read live (rate-limited like the campaign page), else our stored copy; ads compare their ad sets. */
async function setupOf(o: CompareObject, memberId: string): Promise<{ setup: ObjectSetup | null; live: boolean }> {
  const type = o.kind === "campaign" ? "campaign" : "adset";
  const id = o.kind === "ad" ? o.adsetId : o.id;
  const live = id ? await liveSetup(memberId, type, id).catch(() => null) : null;
  return live ? { setup: live, live: true } : { setup: await withoutQueryValues(storedSetup(o)), live: false };
}

/**
 * Setup differences (feature 016): objective, buying type, bid strategy, budget, schedule, and for ad sets the
 * targeting summary, rows that differ first; the rest behind "show all". Reads only.
 */
export async function CompareSetup({ a, b, memberId }: { a: CompareObject; b: CompareObject; memberId: string }) {
  const [t, format, sa, sb] = await Promise.all([getTranslations("compare.setup"), getFormatter(), setupOf(a, memberId), setupOf(b, memberId)]);
  const keys: readonly RowKey[] = a.kind === "campaign" ? CAMPAIGN_ROWS : ADSET_ROWS;
  const code = (v: string | null) => (v ? humaniseCta(v) : "—");
  const when = (iso: string | null, none: string) => {
    if (!iso) return none;
    const at = Date.parse(iso.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
    return Number.isNaN(at) ? iso : format.dateTime(new Date(at), { dateStyle: "medium" });
  };
  const value = (s: ObjectSetup, key: RowKey, currency: string): string => {
    const g = s.targeting;
    switch (key) {
      case "objective":
        return code(s.objective);
      case "buyingType":
        return code(s.buyingType);
      case "bidStrategy":
        return code(s.bidStrategy);
      case "optimizationGoal":
        return code(s.optimizationGoal);
      case "billingEvent":
        return code(s.billingEvent);
      case "budget":
        return s.dailyBudget !== null
          ? t("budget.daily", { amount: money(format, s.dailyBudget, currency) })
          : s.lifetimeBudget !== null
            ? t("budget.lifetime", { amount: money(format, s.lifetimeBudget, currency) })
            : t("budget.none");
      case "start":
        return when(s.start, "—");
      case "end":
        return when(s.end, t("noEnd"));
      case "countries":
        return g?.countries.length ? g.countries.join(", ") : "—";
      case "age":
        return g && (g.ageMin !== null || g.ageMax !== null) ? `${g.ageMin ?? "—"}–${g.ageMax ?? "—"}` : "—";
      case "genders":
        return g ? t(`genders.${g.genders}`) : "—";
      case "placements":
        return g ? t(`placements.${g.placements}`) : "—";
      case "customAudiences":
        return g ? format.number(g.customAudiences) : "—";
    }
  };
  const rows = keys.map((key) => {
    const va = sa.setup ? value(sa.setup, key, a.currency) : "—";
    const vb = sb.setup ? value(sb.setup, key, b.currency) : "—";
    return { key, va, vb, differs: va !== vb };
  });
  const differing = rows.filter((r) => r.differs);
  const alike = rows.filter((r) => !r.differs);
  const table = (list: typeof rows, caption: string) => (
    <Table>
      <TableCaption className="caption-top mt-0 mb-2 text-left text-xs">{caption}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>{t("setting")}</TableHead>
          <TableHead>A</TableHead>
          <TableHead>B</TableHead>
          <TableHead className="hidden @md:table-cell">{t("compared")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {list.map((r) => (
          <TableRow key={r.key}>
            <TableHead scope="row" className="font-medium text-foreground">
              {/* Caps sit inside the cells (a cell's max-width is undefined): on a phone the values wrap and the label keeps the rest. */}
              <span className="block max-w-[min(16rem,100cqw_-_12.5rem)] break-words whitespace-normal">{t(`fields.${r.key}`)}</span>
            </TableHead>
            <TableCell className="whitespace-normal">
              <div className="max-w-64 min-w-12 wrap-anywhere">{r.va}</div>
            </TableCell>
            <TableCell className="whitespace-normal">
              <div className="max-w-64 min-w-12 wrap-anywhere">{r.vb}</div>
            </TableCell>
            <TableCell className="hidden @md:table-cell">{r.differs ? <Badge variant="info">{t("differs")}</Badge> : <span className="text-xs text-text-secondary">{t("same")}</span>}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );

  return (
    <section aria-labelledby="compare-setup-title" className="glass-dense grid gap-3 rounded-lg p-5">
      <h2 id="compare-setup-title" className="text-base font-semibold">
        {t(a.kind === "ad" ? "adsetTitle" : "title")}
      </h2>
      <p className="text-xs text-muted-foreground">{t(sa.live && sb.live ? "live" : "cached")}</p>
      {!sa.setup && !sb.setup ? (
        <p className="text-sm text-text-secondary">{t("unavailable")}</p>
      ) : (
        <>
          {differing.length ? table(differing, t("differingCaption")) : <p className="text-sm text-text-secondary">{t("allSame")}</p>}
          {alike.length > 0 && (
            <details>
              <summary className="w-fit cursor-pointer rounded-md text-sm font-medium text-text-secondary hover:text-foreground">{t("showAll", { count: alike.length })}</summary>
              <div className="mt-2">{table(alike, t("sameCaption"))}</div>
            </details>
          )}
        </>
      )}
    </section>
  );
}
