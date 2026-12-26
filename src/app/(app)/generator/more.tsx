import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";
import { buttonVariants } from "@/components/ui/button";
import type { BriefDetail } from "@/lib/ad-generator/service";
import { Fold } from "./parts";

type Version = BriefDetail["versions"][number];
const label = "text-xs text-muted-foreground";

function Text({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-0.5 text-sm">
      <h4 className={label}>{title}</h4>
      <p className="whitespace-pre-line [overflow-wrap:anywhere]">{children}</p>
    </div>
  );
}

/** Everything else about an ad's texts, behind one word: earlier versions, the file to download, and the whole package. */
export async function More({ id, versions, shown }: { id: string; versions: Version[]; shown: Version }) {
  const [t, tg, format] = await Promise.all([getTranslations("newAd.more"), getTranslations("generator"), getFormatter()]);
  const { pkg, flags } = shown;
  const usd = (value: number) => format.number(value, { style: "currency", currency: "USD" });
  return (
    <div>
      <Fold title={t("title")}>
        <div className="grid gap-2">
          <h3 className="text-sm font-medium">{t("versions")}</h3>
          <ol className="grid max-h-60 max-w-xl overflow-y-auto">
            {versions.map((v) => (
              <li key={v.id}>
                <Link
                  href={`/generator/${id}?step=text&v=${v.id}`}
                  scroll={false}
                  aria-current={v.id === shown.id ? "true" : undefined}
                  className="flex min-h-10 flex-wrap items-center justify-between gap-x-4 px-2 py-1.5 text-sm hover:bg-accent focus-visible:outline-offset-[-2px] aria-[current=true]:font-medium aria-[current=true]:shadow-[inset_2px_0_0_var(--foreground)]"
                >
                  <span>{t(v.edited ? "versionEdited" : "version", { n: v.n })}</span>
                  <span className="flex gap-4 text-xs font-normal text-text-secondary tabular-nums">
                    {v.createdBy && <span>{v.createdBy}</span>}
                    <time dateTime={v.createdAt.toISOString()}>{format.dateTime(v.createdAt, { dateStyle: "medium", timeStyle: "short" })}</time>
                    {v.cost > 0 && <span>{usd(v.cost)}</span>}
                  </span>
                </Link>
              </li>
            ))}
          </ol>
        </div>
        <a href={`/api/generator/versions/${shown.id}/export`} download className={buttonVariants({ variant: "secondary", className: "w-fit" })}>
          {t("export")}
        </a>
        {flags.length > 0 && (
          <ul className="grid gap-1 text-sm text-text-secondary">
            {/* One text may have the same remark many times over. */}
            {[...new Set(flags.map((f) => (f.ad === null ? t(`flags.${f.message}`) : t("flagOf", { n: f.ad + 1, what: t(`flags.${f.message}`) }))))].map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        {pkg.analysis && (
          <div className="grid gap-3">
            <h3 className="text-sm font-medium">{t("analysis")}</h3>
            <Text title={t("callout")}>{pkg.analysis.callout}</Text>
            <Text title={t("angle")}>{pkg.analysis.angle}</Text>
            <Text title={t("why")}>{pkg.analysis.whyItWorks}</Text>
          </div>
        )}
        {pkg.hooks.length > 0 && (
          <div className="grid gap-2">
            <h3 className="text-sm font-medium">{t("openings")}</h3>
            <ol className="grid max-w-prose list-decimal gap-1.5 pl-5 text-sm">
              {pkg.hooks.map((hook, i) => (
                <li key={i} className="[overflow-wrap:anywhere]">
                  {hook.text}
                </li>
              ))}
            </ol>
          </div>
        )}
        <div className="grid gap-3">
          <h3 className="text-sm font-medium">{t("pictures")}</h3>
          {pkg.ads.map((ad, i) => (
            <Text key={i} title={t("pictureOf", { n: i + 1 })}>
              {[ad.image.concept, ad.image.onImageText && `„${ad.image.onImageText}”`].filter(Boolean).join("\n")}
            </Text>
          ))}
        </div>
        {pkg.form && (
          <div className="grid gap-3">
            <h3 className="text-sm font-medium">{t("form")}</h3>
            <Text title={t("intro")}>{`${pkg.form.intro.headline}\n${pkg.form.intro.text}`}</Text>
            <Text title={t("asks")}>{[...pkg.form.prefill.map((f) => tg(`prefill.${f}`)), ...pkg.form.questions.map((q) => (q.options.length ? `${q.text} (${format.list(q.options, { type: "disjunction" })})` : q.text))].join("\n")}</Text>
            {pkg.form.reason && <Text title={t(`formTypes.${pkg.form.type}`)}>{pkg.form.reason}</Text>}
            {pkg.form.privacyNote && <Text title={t("privacy")}>{pkg.form.privacyNote}</Text>}
            <Text title={t("thanks")}>{`${pkg.form.thankYou.headline}\n${pkg.form.thankYou.text}\n${pkg.form.thankYou.cta}`}</Text>
          </div>
        )}
      </Fold>
    </div>
  );
}
