import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { TiredReasons } from "@/components/ad-score-badges";
import { LeadsUnreadNote } from "@/components/leads-unread";
import { Panel } from "@/components/panel";
import { Badge } from "@/components/ui/badge";
import type { AnalysisPanel, Attention } from "@/lib/analysis-panel";
import { attentionText } from "@/lib/analysis-panel-text";

const SHOWN = 5;
const TONE = { over: "danger", noLeads: "danger", rejected: "danger", tired: "warning" } as const;

/** FR-4: what to look at first, each with why and a way to it. Nothing is changed from here. */
export async function AttentionPanel({ panel: { account, attention, unread, whole, failed, changedAds }, className }: { panel: AnalysisPanel; className?: string }) {
  const [t, format] = await Promise.all([getTranslations("analysis"), getFormatter()]);
  const say = { t, format, currency: account.currency };
  const line = (a: Attention) => (
    <li key={`${a.kind}:${a.id}`} className="grid justify-items-start gap-1 px-3 py-2.5 hover:bg-accent">
      <span className="flex max-w-full flex-wrap items-center gap-x-2 gap-y-1">
        <Badge variant={TONE[a.kind]}>{t(`attention.kinds.${a.kind}`)}</Badge>
        <Link href={a.type === "ad" ? `/ads/${a.id}` : `/campaigns/${a.id}`} className="line-clamp-2 max-w-full text-sm font-medium break-words underline-offset-4 hover:underline">
          {a.name}
        </Link>
      </span>
      <span className="text-sm text-text-secondary">{a.kind === "tired" ? <TiredReasons reasons={a.reasons} currency={account.currency} /> : attentionText(say, a)}</span>
      {a.campaign && <span className="max-w-full truncate text-xs text-muted-foreground">{a.campaign}</span>}
    </li>
  );
  const list = "divide-y divide-border";
  const rest = attention.slice(SHOWN);
  return (
    <Panel variant="plain" aria-labelledby="panel-attention" title={<span id="panel-attention">{t("attention.title")}</span>} description={t("attention.intro")} className={className} bodyClassName="grid gap-3">
      {unread && <LeadsUnreadNote unread={unread} />}
      {(["rejected", "tired"] as const).map(
        (part) =>
          failed.includes(part) && (
            <p key={part} role="status" className="text-sm text-destructive">
              {t(`failed.${part}`)}
            </p>
          ),
      )}
      {attention.length === 0 ? (
        // Nothing to do is said only when everything was looked at.
        !(whole.now && (failed.includes("rejected") || failed.includes("tired"))) && <p className="text-sm text-text-secondary">{whole.now && changedAds ? `${t("attention.noneOfJudged")} ${t("ads.changed", { count: changedAds })}` : t(whole.now ? "attention.none" : "attention.notJudged")}</p>
      ) : (
        <div className="glass-dense">
          <ol className={list}>{attention.slice(0, SHOWN).map(line)}</ol>
          {rest.length > 0 && (
            <details className="border-t border-border">
              <summary className="min-h-10 cursor-pointer px-3 py-2.5 text-sm text-text-secondary hover:text-foreground">{t("attention.more", { count: rest.length })}</summary>
              <ol className={`${list} border-t border-border`}>{rest.map(line)}</ol>
            </details>
          )}
        </div>
      )}
    </Panel>
  );
}
