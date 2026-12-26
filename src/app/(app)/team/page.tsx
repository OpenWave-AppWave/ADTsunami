import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { BlobAvatar } from "@/components/blob-avatar";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { isUnknown } from "@/lib/ad-change-text";
import { requireMember } from "@/lib/session";
import { smtpConfigured } from "@/lib/system-mail";
import { getTeam, TEMPORARY_HOURS } from "@/lib/team";
import { revokeInviteAction } from "./actions";
import { InviteForm } from "./invite-form";
import { MemberActions, RevokeInviteButton } from "./member-actions";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("team"))("title") };
}

// Deactivated members shown before "Show all": a long-lived team keeps every former member (history refers to them).
const RECENT_DEACTIVATED = 20;

const linkClass = "text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline";

export default async function TeamPage({ searchParams }: { searchParams: Promise<{ inactive?: string }> }) {
  const [{ user }, team, canEmail, t, format, { inactive }] = await Promise.all([
    requireMember(),
    getTeam(),
    smtpConfigured(),
    getTranslations(),
    getFormatter(),
    searchParams,
  ]);
  const when = (date: Date) => format.dateTime(date, { dateStyle: "medium", timeStyle: "short" });
  const active = team.members.filter((m) => !m.deactivatedAt);
  const deactivated = team.members
    .filter((m) => m.deactivatedAt)
    .sort((a, b) => (b.deactivatedAt?.getTime() ?? 0) - (a.deactivatedAt?.getTime() ?? 0));
  const shownDeactivated = inactive === "all" ? deactivated : deactivated.slice(0, RECENT_DEACTIVATED);
  const memberTable = (members: typeof team.members) => (
    <Table containerClassName="max-h-[70dvh]">
      <TableHeader>
        <TableRow>
          <TableHead>{t("team.members.name")}</TableHead>
          <TableHead className="hidden @md:table-cell">{t("team.members.status")}</TableHead>
          <TableHead className="hidden @xl:table-cell">{t("team.members.lastSignIn")}</TableHead>
          <TableHead className="w-12">
            <span className="sr-only">{t("team.members.actions")}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {members.map((member) => (
          <TableRow key={member.id}>
            <TableCell>
              <div className="flex max-w-[min(18rem,100cqw_-_5rem)] min-w-0 items-center gap-3">
                <BlobAvatar seed={member.email} label={member.name} />
                <div className="grid min-w-0">
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="truncate font-medium">{member.name}</span>
                    {member.id === user.id && <span className="shrink-0 text-xs text-muted-foreground">({t("common.you")})</span>}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">{member.email}</span>
                  {member.needsPassword && !member.deactivatedAt && <span className="text-xs text-warning">{t("team.members.needsPassword")}</span>}
                </div>
              </div>
            </TableCell>
            <TableCell className="hidden @md:table-cell">
              {member.deactivatedAt ? <Badge variant="neutral">{t("team.members.deactivated")}</Badge> : <Badge variant="success">{t("team.members.active")}</Badge>}
            </TableCell>
            <TableCell className="hidden text-text-secondary @xl:table-cell">{member.lastSignInAt ? when(member.lastSignInAt) : t("team.members.never")}</TableCell>
            <TableCell className="text-right">{member.id !== user.id && <MemberActions id={member.id} name={member.name} deactivated={Boolean(member.deactivatedAt)} hours={TEMPORARY_HOURS} />}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );

  return (
    <div className="grid gap-10">
      <PageHeader title={t("team.title")} />

      <Panel variant="plain" aria-labelledby="invite-title" title={<span id="invite-title">{t("team.invite.title")}</span>} bodyClassName="grid gap-5">
        <p className="max-w-prose text-sm text-text-secondary">
          {canEmail
            ? t("team.invite.helpMail")
            : t.rich("team.invite.help", {
                link: (chunks) => (
                  <Link href="/integrations#mail" className="text-foreground underline decoration-text-decor underline-offset-4 hover:decoration-current">
                    {chunks}
                  </Link>
                ),
              })}
        </p>
        <InviteForm canEmail={canEmail} />
      </Panel>

      <Panel variant="plain" aria-labelledby="members-title" title={<span id="members-title">{t("team.members.title")}</span>}>
        {memberTable(active)}
      </Panel>

      {deactivated.length > 0 && (
        <Panel
          variant="plain"
          aria-labelledby="deactivated-title"
          title={<span id="deactivated-title">{t("team.members.deactivatedTitle", { count: deactivated.length })}</span>}
          description={shownDeactivated.length < deactivated.length ? t("team.members.deactivatedRecent", { shown: shownDeactivated.length, count: deactivated.length }) : undefined}
          action={
            shownDeactivated.length < deactivated.length && (
              <Link href="/team?inactive=all" className={linkClass}>
                {t("team.members.showAllDeactivated", { count: deactivated.length })}
              </Link>
            )
          }
        >
          {memberTable(shownDeactivated)}
        </Panel>
      )}

      <Panel variant="plain" aria-labelledby="invites-title" title={<span id="invites-title">{t("team.invites.title")}</span>}>
        {team.invites.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("team.invites.empty")}</p>
        ) : (
          <Table containerClassName="max-h-[70dvh]">
            <TableHeader>
              <TableRow>
                <TableHead>{t("team.invites.email")}</TableHead>
                <TableHead>{t("team.invites.createdBy")}</TableHead>
                <TableHead>{t("team.invites.expires")}</TableHead>
                <TableHead>
                  <span className="sr-only">{t("team.invites.revoke")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {team.invites.map((invite) => (
                <TableRow key={invite.id}>
                  <TableCell>
                    <span className="font-medium">{invite.email}</span>
                  </TableCell>
                  <TableCell className="text-text-secondary">{invite.createdBy}</TableCell>
                  <TableCell className="text-text-secondary">{when(invite.expiresAt)}</TableCell>
                  <TableCell className="text-right">
                    <form action={revokeInviteAction}>
                      <input type="hidden" name="inviteId" value={invite.id} />
                      <RevokeInviteButton label={t("team.invites.revoke")} ariaLabel={t("team.invites.revokeFor", { email: invite.email })} />
                    </form>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Panel>

      <Panel variant="plain" aria-labelledby="events-title" title={<span id="events-title">{t("team.events.title")}</span>}>
        {team.events.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("team.events.empty")}</p>
        ) : (
          <Table containerClassName="max-h-[70dvh]">
            <TableHeader>
              <TableRow>
                <TableHead>{t("team.events.event")}</TableHead>
                <TableHead>{t("team.events.actor")}</TableHead>
                <TableHead>{t("team.events.target")}</TableHead>
                <TableHead>{t("team.events.when")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {team.events.map((event) => (
                <TableRow key={event.id}>
                  <TableCell>
                    {/* The code ends the detail (`finish`): nobody knows whether this one was made. */}
                    {t(`team.events.types.${event.type === "ad_change_failed" && isUnknown(event.detail?.split(" · ").at(-1)) ? "ad_change_unknown" : event.type}`)}
                  </TableCell>
                  <TableCell className="text-text-secondary">
                    {event.actor ?? (event.type === "password_reset_requested" || event.type === "meta_connection_broken" ? t("team.events.system") : t("team.events.cli"))}
                    {event.actorEmail && <div className="text-xs text-muted-foreground">{event.actorEmail}</div>}
                  </TableCell>
                  <TableCell className="text-text-secondary">
                    {event.target ?? event.email ?? event.detail}
                    {event.targetEmail && <div className="text-xs text-muted-foreground">{event.targetEmail}</div>}
                    {(event.type === "integrations_to_check" || event.type === "accounts_to_check") && <div className="[overflow-wrap:anywhere]">{event.detail}</div>}
                  </TableCell>
                  <TableCell className="text-text-secondary">{when(event.createdAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Panel>
    </div>
  );
}
