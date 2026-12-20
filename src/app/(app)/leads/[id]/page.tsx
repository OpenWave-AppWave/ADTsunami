import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { CONTACT_KINDS, LEAD_STAGES } from "@/db/schema";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { AdPreview } from "@/components/ad-preview";
import { AdScoreBadges } from "@/components/ad-score-badges";
import { adForTeam, mediaPositions } from "@/lib/ad-previews";
import { scoresFor } from "@/lib/ad-scores";
import { withoutQueryValues } from "@/lib/db";
import { leadDetail, type LeadHistoryEntry, leadOwners, meetingOutcomeDue } from "@/lib/leads";
import { linkify } from "@/lib/linkify";
import { listRecordings, openRouterStatus } from "@/lib/recordings";
import { requireMember } from "@/lib/session";
import { LeadName, LeadThumb, StageBadge } from "../lead-parts";
import { Badge } from "@/components/ui/badge";
import { DeleteLead, FollowUpForm, LeadControls, LogContactForm, MeetingForm, MeetingOutcome, NoteForm } from "./lead-controls";
import { Recordings } from "./recordings";

type Props = { params: Promise<{ id: string }> };

const linkClass = "w-fit text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline";
// A value that is a link (mailto, tel): underlined as a link, set at the value's weight.
const valueLink = "underline decoration-text-decor underline-offset-4 hover:decoration-current";

// The lead's name is personal data: it stays out of the title (browser history, shared screens).
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("leads"))("title") };
}

export default async function LeadPage({ params }: Props) {
  const { user } = await requireMember();
  const { id } = await params;
  const [detail, owners, recordings, openRouter, t, format] = await Promise.all([
    leadDetail(id),
    leadOwners(),
    withoutQueryValues(listRecordings(id)),
    openRouterStatus(),
    getTranslations("leads"),
    getFormatter(),
  ]);
  if (!detail) notFound();
  const { lead, ad, adAccount, history } = detail;
  // The lead's ad as it looks (feature 008), when it is an ad of an ad account the team has.
  const preview = lead.adId && adAccount ? await withoutQueryValues(adForTeam(lead.adId)) : null;
  const [media, scores] = await Promise.all([preview?.creative ? mediaPositions(preview.id) : [], scoresFor(preview ? [preview.id] : [])]);
  const score = preview ? scores.get(preview.id) : undefined;
  const erased = lead.erasedAt !== null;
  const when = (date: Date) => format.dateTime(date, { dateStyle: "medium", timeStyle: "short" });
  // No ?, & or %: a lead's email must not pre-fill other fields (cc, bcc, body) in the member's mail client.
  const mailto = lead.email && /^[^\s@<>"?&%]+@[^\s@<>"?&%]+$/.test(lead.email) ? `mailto:${lead.email}` : null;
  const tel = lead.phone?.replace(/[^\d+]/g, "") || null;
  const now = new Date();

  return (
    <div className="grid gap-10">
      <div className="grid gap-3">
        <Link href="/leads" className={linkClass}>
          {t("detail.back")}
        </Link>
        <PageHeader
          title={<LeadName lead={{ fullName: lead.fullName, email: lead.email, erased, contentMissing: lead.contentMissing }} />}
          description={
            <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <StageBadge stage={lead.stage} />
              <time dateTime={lead.createdTime.toISOString()}>{t("detail.received", { date: when(lead.createdTime) })}</time>
              {lead.formName && <span>{t("detail.form", { name: lead.formName })}</span>}
            </span>
          }
          actions={
            !erased && (
              // The ghost button's own padding would indent its text; this lines the word up with the page edge whether it sits beside or under the title.
              <div className="-mx-3">
                <DeleteLead id={lead.id} />
              </div>
            )
          }
        />
        {(erased || lead.contentMissing) && (
          <p className="max-w-prose text-sm text-text-secondary">{erased && lead.erasedAt ? t("detail.erasedNotice", { date: when(lead.erasedAt) }) : t("detail.contentMissing")}</p>
        )}
      </div>

      {meetingOutcomeDue(lead, now) && <MeetingOutcome key={lead.version} id={lead.id} version={lead.version} />}

      <div className="grid items-start gap-x-12 gap-y-10 @4xl/main:grid-cols-[minmax(0,1fr)_20rem] @5xl/main:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="grid min-w-0 gap-10 @container">
          <Section id="lead-contact" title={t("detail.contactTitle")}>
            <dl className="grid gap-x-8 gap-y-4 text-sm @2xl:grid-cols-2 *:min-w-0">
              <Item label={t("detail.name")}>{lead.fullName ?? <Missing />}</Item>
              <Item label={t("detail.email")}>
                {mailto ? (
                  <a href={mailto} className={`[overflow-wrap:anywhere] ${valueLink}`}>
                    {lead.email}
                  </a>
                ) : (
                  (lead.email ?? <Missing />)
                )}
              </Item>
              <Item label={t("detail.phone")}>
                {lead.phone && tel ? (
                  <a href={`tel:${tel}`} className={`tabular-nums ${valueLink}`}>
                    {lead.phone}
                  </a>
                ) : (
                  (lead.phone ?? <Missing />)
                )}
              </Item>
              <Item label={t("detail.firstContact")}>
                {lead.firstContactAt ? <time dateTime={lead.firstContactAt.toISOString()}>{when(lead.firstContactAt)}</time> : <span className="text-text-secondary">{t("detail.notContacted")}</span>}
              </Item>
            </dl>
          </Section>

          {!erased && !lead.contentMissing && (
            <Section id="lead-answers" title={t("detail.answersTitle")}>
              {lead.answers.length === 0 ? (
                <p className="text-sm text-text-secondary">{t("detail.noAnswers")}</p>
              ) : (
                <dl className="grid gap-4 text-sm">
                  {lead.answers.map((a, i) => (
                    <Item key={`${a.key}-${i}`} label={a.question || a.key}>
                      <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{a.answer}</span>
                    </Item>
                  ))}
                </dl>
              )}
            </Section>
          )}

          {lead.consents && lead.consents.length > 0 && (
            <Section id="lead-consents" title={t("detail.consentsTitle")}>
              <dl className="grid gap-4 text-sm">
                {lead.consents.map((c, i) => (
                  <Item key={`${c.key}-${i}`} label={c.key}>
                    {c.checked ? t("detail.consentGiven") : t("detail.consentNotGiven")}
                  </Item>
                ))}
              </dl>
            </Section>
          )}

          <Section id="lead-recordings" title={t("detail.recordings.title")}>
            <Recordings leadId={lead.id} recordings={recordings} configured={openRouter !== null} erased={erased} />
          </Section>

          <Section id="lead-source" title={t("detail.sourceTitle")}>
            {lead.organic ? (
              <p className="max-w-prose text-sm text-text-secondary">{t("detail.organicSource")}</p>
            ) : (
              <div className="flex flex-wrap items-start gap-x-8 gap-y-5">
                {preview?.creative ? (
                  <AdPreview adId={preview.id} name={preview.name ?? preview.id} advertiser={preview.adAccountName} creative={preview.creative} media={media} hasThumbnail={preview.hasThumbnail} version={preview.creativeFetchedAt} className="max-w-xs" />
                ) : (
                  <LeadThumb adId={lead.adId} adName={ad?.name ?? null} hasThumbnail={ad?.hasThumbnail ?? false} organic={false} size={160} />
                )}
                <div className="grid min-w-0 flex-[1_1_14rem] content-start gap-5 text-sm">
                  <dl className="grid gap-4">
                    <Item label={t("detail.ad")}>
                      <span className="[overflow-wrap:anywhere]">{ad?.name ?? lead.adId ?? <Missing />}</span>
                      <AdScoreBadges score={score} className="mt-1.5" />
                    </Item>
                    <Item label={t("detail.adset")}>
                      <span className="[overflow-wrap:anywhere]">{ad?.adsetName ?? lead.adsetId ?? <Missing />}</span>
                    </Item>
                    <Item label={t("detail.campaign")}>
                      <span className="[overflow-wrap:anywhere]">{ad?.campaignName ?? lead.campaignId ?? <Missing />}</span>
                    </Item>
                  </dl>
                  {!ad?.fetched && <p className="text-xs text-muted-foreground">{t("detail.adPending")}</p>}
                  {(preview || adAccount) && (
                    <div className="grid gap-1.5">
                      {preview && (
                        <Link href={`/ads/${preview.id}`} className={linkClass}>
                          {t("detail.openAd")}
                        </Link>
                      )}
                      {adAccount && (
                        <Link href={`/accounts/${adAccount.id}`} className={linkClass}>
                          {t("detail.openAccount", { name: adAccount.name })}
                        </Link>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </Section>

          <Section id="lead-history" title={t("detail.history.title")}>
            <History entries={history} />
          </Section>
        </div>

        <div className="grid min-w-0 gap-10">
          <Section id="lead-work" title={t("detail.workTitle")}>
            <LeadControls
              key={lead.version}
              id={lead.id}
              stages={LEAD_STAGES}
              version={lead.version}
              stage={lead.stage}
              ownerId={lead.ownerId}
              ownerName={detail.owner?.name ?? null}
              owners={owners}
              memberId={user.id}
              inCrm={lead.inCrm}
              crmRef={lead.crmRef}
              value={lead.value}
              currency={lead.currency}
              defaultCurrency={adAccount?.currency ?? null}
              erased={erased}
            />
          </Section>
          {(lead.stage === "meeting_booked" || lead.meetingAt) && (
            <Section id="lead-meeting" title={t("detail.meeting.title")}>
              <div className="grid gap-5">
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  {lead.meetingAt ? (
                    <>
                      <time dateTime={lead.meetingAt.toISOString()}>{t("detail.meeting.current", { date: when(lead.meetingAt) })}</time>
                      {lead.meetingAt <= now && <Badge variant="neutral">{t("detail.meeting.passed")}</Badge>}
                    </>
                  ) : (
                    <span className="text-text-secondary">{t("detail.meeting.none")}</span>
                  )}
                </p>
                <MeetingForm key={lead.version} id={lead.id} version={lead.version} booked={lead.meetingAt !== null} />
              </div>
            </Section>
          )}
          <Section id="lead-follow-up" title={t("detail.followUp.title")}>
            <div className="grid gap-5">
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                {lead.followUpAt ? (
                  <>
                    <time dateTime={lead.followUpAt.toISOString()}>{t("detail.followUp.current", { date: when(lead.followUpAt) })}</time>
                    {lead.followUpAt <= now && <Badge variant="warning">{t("detail.followUp.overdue")}</Badge>}
                  </>
                ) : (
                  <span className="text-text-secondary">{t("detail.followUp.none")}</span>
                )}
              </p>
              <FollowUpForm key={lead.version} id={lead.id} version={lead.version} planned={lead.followUpAt !== null} />
            </div>
          </Section>
          <Section id="lead-log-contact" title={t("detail.contact.title")}>
            <LogContactForm id={lead.id} erased={erased} kinds={CONTACT_KINDS} />
          </Section>
          {!erased && (
            <Section id="lead-note" title={t("detail.note.title")}>
              <NoteForm id={lead.id} />
            </Section>
          )}
        </div>
      </div>
    </div>
  );
}

async function History({ entries }: { entries: LeadHistoryEntry[] }) {
  const [t, format] = await Promise.all([getTranslations("leads"), getFormatter()]);
  const money = (text: string) => {
    const match = /^(\d+(?:\.\d+)?) ([A-Z]{3})$/.exec(text);
    return match ? format.number(Number(match[1]), { style: "currency", currency: match[2] }) : text;
  };
  const stage = (value: string | null) => (value && t.has(`stages.${value}`) ? t(`stages.${value}`) : (value ?? "—"));
  const sentence = (e: LeadHistoryEntry) => {
    const actor = e.actorName ?? t(e.type === "imported" ? "detail.history.system" : "detail.history.formerMember");
    switch (e.type) {
      case "stage":
        return t("detail.history.stage", { actor, from: stage(e.fromValue), to: stage(e.toValue) });
      case "owner":
        if (!e.actorId && e.toValue) return t("detail.history.ownerAuto", { to: e.toName ?? t("detail.history.formerMember") });
        return e.toValue ? t("detail.history.ownerSet", { actor, to: e.toName ?? t("detail.history.formerMember") }) : t("detail.history.ownerCleared", { actor });
      case "crm":
        return t(e.toValue === "true" ? "detail.history.crmOn" : "detail.history.crmOff", { actor });
      case "value":
        return e.toValue ? t("detail.history.valueSet", { actor, value: money(e.toValue) }) : t("detail.history.valueCleared", { actor });
      case "note":
        return t("detail.history.note", { actor });
      case "contact":
        return t("detail.history.contact", { actor, kind: e.contactKind ? t(`detail.contact.kinds.${e.contactKind}`) : "—" });
      case "erased":
        return t("detail.history.erased", { actor });
      case "imported":
        return t("detail.history.imported");
      case "follow_up":
        return e.toValue ? t("detail.history.followUpSet", { actor, date: format.dateTime(new Date(e.toValue), { dateStyle: "medium", timeStyle: "short" }) }) : t("detail.history.followUpCleared", { actor });
      case "meeting":
        return e.toValue ? t("detail.history.meetingSet", { actor, date: format.dateTime(new Date(e.toValue), { dateStyle: "medium", timeStyle: "short" }) }) : t("detail.history.meetingCleared", { actor });
      case "recording":
        return e.toValue === "uploaded" ? t("detail.history.recordingUploaded", { actor }) : e.toValue === "transcribed" ? t("detail.history.recordingTranscribed") : t("detail.history.recordingFailed");
    }
  };
  // Newest first, as a ledger read from the top: the time in its own column, the event, then what was written.
  return (
    <ol className="grid gap-5 text-sm">
      {[...entries].reverse().map((e) => (
        <li key={e.id} className="grid gap-x-6 gap-y-1 @lg:grid-cols-[10rem_minmax(0,1fr)]">
          <time dateTime={e.createdAt.toISOString()} className="text-xs leading-5 text-muted-foreground tabular-nums @lg:text-sm">
            {format.dateTime(e.createdAt, { dateStyle: "medium", timeStyle: "short" })}
          </time>
          <div className="grid min-w-0 gap-1">
            <p>{sentence(e)}</p>
            {e.body && <p className="max-w-prose whitespace-pre-wrap text-text-secondary [overflow-wrap:anywhere]">{linkify(e.body, t("detail.newTab"))}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** One region of the lead page: a plain Panel (no box), its heading the region's name. */
function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <Panel variant="plain" aria-labelledby={`${id}-title`} title={<span id={`${id}-title`}>{title}</span>}>
      {children}
    </Panel>
  );
}

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid content-start gap-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** A field the lead left empty: a dash in the muted tier, so it reads as absent, not as a value. */
function Missing() {
  return <span className="text-muted-foreground">—</span>;
}
