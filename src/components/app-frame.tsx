import { getFormatter, getTranslations } from "next-intl/server";
import { cookies } from "next/headers";
import Link from "next/link";
import type { ReactNode } from "react";
import { AppFrameShell } from "@/components/app-frame-shell";
import { SIDEBAR_COLLAPSED, SIDEBAR_COOKIE } from "@/components/sidebar-cookie";
import { ToastProvider } from "@/components/toast";
import { waitingErasures } from "@/lib/connect/erasure";
import { waitingProposals } from "@/lib/connect/proposals";
import { connectionWarnings } from "@/lib/connections";
import { newLeadCount } from "@/lib/leads";

/** ADTsunami's frame around every signed-in page: the design system's AppShell with this app's nav, data and banner. */
export async function AppFrame({ user, children }: { user: { id: string; name: string; email: string }; children: ReactNode }) {
  const [t, format, store, warnings, newLeads, proposals, erasures] = await Promise.all([getTranslations(), getFormatter(), cookies(), connectionWarnings(), newLeadCount(), waitingProposals(), waitingErasures()]);
  const toIntegrations = (chunks: ReactNode) => (
    <Link href="/integrations" className="font-medium text-foreground underline decoration-1 underline-offset-2">
      {chunks}
    </Link>
  );
  const broken = warnings.broken.length > 0;
  // A strip across the top of the content, closed by a hairline, on the content's own measure (1600 px, same side
  // padding) so its words start where the page's do. The status mark of StatusLine and Badge says how urgent (broken:
  // destructive, expiring: warning) and the words say the same; no tinted box, no icon beside a title that says it.
  const banner = (warnings.expiring.length > 0 || broken) && (
    <section aria-labelledby="connection-banner" className="shadow-[inset_0_-1px_0_var(--border)]">
      <div className="mx-auto grid w-full max-w-[1600px] gap-1 px-4 py-3 text-sm sm:px-6 lg:px-8">
        <h2 id="connection-banner" className="flex items-start gap-2 font-medium">
          <span aria-hidden="true" className="flex h-lh shrink-0 items-center">
            <span className={broken ? "size-1.5 bg-destructive" : "size-1.5 bg-warning"} />
          </span>
          {t("shell.banner.title")}
        </h2>
        <ul className="grid gap-0.5 pl-3.5 text-text-secondary">
          {warnings.broken.map((label) => (
            <li key={`broken-${label}`}>{t.rich("shell.banner.broken", { label, link: toIntegrations })}</li>
          ))}
          {warnings.expiring.map((w) => (
            <li key={`expiring-${w.label}`}>
              {t.rich("shell.banner.expiring", { label: w.label, date: format.dateTime(w.expiresAt, { dateStyle: "medium" }), link: toIntegrations })}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
  return (
    <ToastProvider>
      <AppFrameShell
        collapsed={store.get(SIDEBAR_COOKIE)?.value === SIDEBAR_COLLAPSED}
        user={{ name: user.name, email: user.email }}
        newLeads={newLeads}
        proposals={proposals + erasures}
        banner={banner || undefined}
      >
        {children}
      </AppFrameShell>
    </ToastProvider>
  );
}
