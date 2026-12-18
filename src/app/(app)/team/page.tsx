import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireMember } from "@/lib/session";
import { smtpConfigured } from "@/lib/system-mail";
import { getTeam } from "@/lib/team";
import { revokeInviteAction } from "./actions";
import { InviteForm } from "./invite-form";
import { MemberActions } from "./member-actions";
import { BlobAvatar } from "@/components/blob-avatar";
import { PageHeader } from "@/components/page-header";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("team"))("title") };
}

// Deactivated members shown before "Show all": a long-lived team keeps every former member (history refers to them).
const RECENT_DEACTIVATED = 20;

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
              <div className="flex max-w-[min(16rem,100cqw_-_5rem)] min-w-0 items-center gap-3">
                <BlobAvatar seed={member.email} label={member.name} />
                <div className="min-w-0">
                  <div className="truncate font-medium">
                    {member.name}
                    {member.id === user.id && <span className="ml-2 text-xs text-muted-foreground">({t("common.you")})</span>}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">{member.email}</div>
                </div>
              </div>
            </TableCell>
            <TableCell className="hidden @md:table-cell">
              {member.deactivatedAt ? <Badge variant="neutral">{t("team.members.deactivated")}</Badge> : <Badge variant="success">{t("team.members.active")}</Badge>}
            </TableCell>
            <TableCell className="hidden text-sm text-text-secondary tabular-nums @xl:table-cell">{member.lastSignInAt ? when(member.lastSignInAt) : t("common.never")}</TableCell>
            <TableCell>{member.id !== user.id && <MemberActions id={member.id} name={member.name} deactivated={Boolean(member.deactivatedAt)} />}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );

  return (
    <div className="grid gap-6">
      <PageHeader title={t("team.title")} description={t("pageHeader.team")} />

      <section aria-labelledby="invite-title" className="glass-dense grid gap-3 rounded-lg p-5">
        <div className="grid gap-1">
          <h2 id="invite-title" className="text-base font-semibold">
            {t("team.invite.title")}
          </h2>
          <p className="text-sm text-text-secondary">{canEmail ? t("team.invite.helpMail") : t("team.invite.help")}</p>
        </div>
        <InviteForm canEmail={canEmail} />
      </section>

      <section aria-labelledby="members-title" className="glass-dense grid gap-3 rounded-lg p-5">
        <h2 id="members-title" className="text-base font-semibold">
          {t("team.members.title")}
        </h2>
        {memberTable(active)}
      </section>

      {deactivated.length > 0 && (
        <section aria-labelledby="deactivated-title" className="glass-dense grid gap-3 rounded-lg p-5">
          <div className="grid gap-1">
            <h2 id="deactivated-title" className="text-base font-semibold">
              {t("team.members.deactivatedTitle", { count: deactivated.length })}
            </h2>
            {shownDeactivated.length < deactivated.length && (
              <p className="text-sm text-text-secondary">{t("team.members.deactivatedRecent", { shown: shownDeactivated.length, count: deactivated.length })}</p>
            )}
          </div>
          {memberTable(shownDeactivated)}
          {shownDeactivated.length < deactivated.length && (
            <Link href="/team?inactive=all" className="text-sm font-medium underline-offset-4 hover:underline">
              {t("team.members.showAllDeactivated", { count: deactivated.length })}
            </Link>
          )}
        </section>
      )}

      <section aria-labelledby="invites-title" className="glass-dense grid gap-3 rounded-lg p-5">
        <h2 id="invites-title" className="text-base font-semibold">
          {t("team.invites.title")}
        </h2>
        {team.invites.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("team.invites.empty")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("team.invites.email")}</TableHead>
                <TableHead>{t("team.invites.createdBy")}</TableHead>
                <TableHead>{t("team.invites.expires")}</TableHead>
                <TableHead className="w-12">
                  <span className="sr-only">{t("team.invites.revoke")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {team.invites.map((invite) => (
                <TableRow key={invite.id}>
                  <TableCell className="font-medium">{invite.email}</TableCell>
                  <TableCell className="text-text-secondary">{invite.createdBy}</TableCell>
                  <TableCell className="text-text-secondary tabular-nums">{when(invite.expiresAt)}</TableCell>
                  <TableCell>
                    <form action={revokeInviteAction}>
                      <input type="hidden" name="inviteId" value={invite.id} />
                      <Button type="submit" variant="ghost" size="sm" aria-label={t("team.invites.revokeFor", { email: invite.email })}>
                        {t("team.invites.revoke")}
                      </Button>
                    </form>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      <section aria-labelledby="events-title" className="glass-dense grid gap-3 rounded-lg p-5">
        <h2 id="events-title" className="text-base font-semibold">
          {t("team.events.title")}
        </h2>
        {team.events.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("team.events.empty")}</p>
        ) : (
          <Table>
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
                  <TableCell>{t(`team.events.types.${event.type}`)}</TableCell>
                  <TableCell className="text-text-secondary">
                    {event.actor ?? (event.type === "password_reset_requested" || event.type === "meta_connection_broken" ? t("team.events.system") : t("team.events.cli"))}
                    {event.actorEmail && <div className="text-xs text-muted-foreground">{event.actorEmail}</div>}
                  </TableCell>
                  <TableCell className="text-text-secondary">
                    {event.target ?? event.email ?? event.detail}
                    {event.targetEmail && <div className="text-xs text-muted-foreground">{event.targetEmail}</div>}
                  </TableCell>
                  <TableCell className="text-text-secondary tabular-nums">{when(event.createdAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  );
}
