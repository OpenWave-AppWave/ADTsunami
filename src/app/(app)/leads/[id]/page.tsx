import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import type { ReactNode } from "react";
import { CONTACT_KINDS, LEAD_STAGES } from "@/db/schema";
import { PageHeader } from "@/components/page-header";
import { Facts } from "@/components/facts";
import { Panel } from "@/components/panel";
import { TimelineList } from "@/components/timeline-list";
import { AdPreview } from "@/components/ad-preview";
import { AdScoreBadges } from "@/components/ad-score-badges";
import { adForTeam, mediaPositions } from "@/lib/ad-previews";
import { scoresFor } from "@/lib/ad-scores";
import { withoutQueryValues } from "@/lib/db";
import { answerInWords, formWords } from "@/lib/form-words";
import { leadDetail, type LeadHistoryEntry, leadOwners, meetingOutcomeDue } from "@/lib/leads";
import { linkify } from "@/lib/linkify";
import { listRecordings, openRouterStatus } from "@/lib/recordings";
import { APP_NAMES } from "@/lib/ocean-apps";
import { errorText } from "@/lib/error-text";
import { requireMember } from "@/lib/session";
import { LeadName, LeadThumb, STAGE_TONE, StagePathFor } from "../lead-parts";
import { Badge } from "@/components/ui/badge";
import { AutoRefresh } from "@/components/auto-refresh";
import { refusedForGood, sendStates } from "@/lib/connect/records";
import { activeConnection } from "@/lib/connect/connections";
import { erasureNotices } from "@/lib/connect/erasure";
import { leadEnrolments } from "@/lib/connect/enroll";
import { recordingStates } from "@/lib/connect/recordings";
import { hydrophone } from "@/lib/connect/send";
import { EnrolLead } from "./enroll-lead";
import { CountingControl, NotCountedBadge } from "../counting";
import { ResendErasure, ResendLead, SendToHydrophone } from "../send-leads";
import { DeleteLead, FollowUpForm, LeadControls, LogContactForm, MeetingForm, MeetingOutcome, NoteForm } from "./lead-controls";
import { Recordings } from "./recordings";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ transcript?: string | string[] }> };

const linkClass = "w-fit text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline";
// A value that is a link (mailto, tel): underlined as a link, set at the value's weight.
const valueLink = "underline decoration-text-decor underline-offset-4 hover:decoration-current";

// The lead's name is personal data: it stays out of the title (browser history, shared screens).
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("leads"))("title") };
}

export default async function LeadPage({ params, searchParams }: Props) {
  const { user } = await requireMember();
  const [{ id }, { transcript }] = await Promise.all([params, searchParams]);
  const [detail, owners, recordings, openRouter, crm, sends, mail, enrolments, notices, t, format] = await Promise.all([
    leadDetail(id),
    leadOwners(),
    withoutQueryValues(listRecordings(id)),
    openRouterStatus(),
    hydrophone(),
    sendStates(z.uuid().safeParse(id).success ? [id] : []),
    activeConnection("mailocean"),
    z.uuid().safeParse(id).success ? withoutQueryValues(leadEnrolments(id)) : [],
    z.uuid().safeParse(id).success ? erasureNotices(id) : [],
    getTranslations("leads"),
    getFormatter(),
  ]);
  if (!detail) notFound();
  const { lead, ad, adAccount, history } = detail;
  // The lead's ad as it looks (feature 008), when it is an ad of an ad account the team has.
  const [preview, words] = await Promise.all([lead.adId && adAccount ? withoutQueryValues(adForTeam(lead.adId)) : null, formWords(lead.formId)]);
  const [media, scores] = await Promise.all([preview?.creative ? mediaPositions(preview.id) : [], scoresFor(preview ? [preview.id] : [])]);
  const score = preview ? scores.get(preview.id) : undefined;
  const erased = lead.erasedAt !== null;
  const when = (date: Date) => format.dateTime(date, { dateStyle: "medium", timeStyle: "short" });
  // No ?, & or %: a lead's email must not pre-fill other fields (cc, bcc, body) in the member's mail client.
  const mailto = lead.email && /^[^\s@<>"?&%]+@[^\s@<>"?&%]+$/.test(lead.email) ? `mailto:${lead.email}` : null;
  const tel = lead.phone?.replace(/[^\d+]/g, "") || null;
  const now = new Date();
  const send = sends.get(lead.id);
  const texts = await getTranslations();
  const managed = send?.state === "sent";
  const remote = managed ? await recordingStates(recordings.map((r) => r.id)) : null;

  return (
    <div className="grid gap-10">
      <div className="grid gap-3">
        <Link href="/leads" className={linkClass}>
          {t("detail.back")}
        </Link>
        <PageHeader
          title={<LeadName lead={{ fullName: lead.fullName, email: lead.email, erased, contentMissing: lead.contentMissing }} />}
          description={
            <span className="grid gap-3">
              <StagePathFor lead={lead} />
              <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <time dateTime={lead.createdTime.toISOString()}>{t("detail.received", { date: when(lead.createdTime) })}</time>
                {lead.formName && <span>{t("detail.form", { name: lead.formName })}</span>}
                {lead.excludedAt && <NotCountedBadge />}
              </span>
            </span>
          }
        />
        {(erased || lead.contentMissing) && (
          <p className="max-w-prose text-sm text-text-secondary">{erased && lead.erasedAt ? t("detail.erasedNotice", { date: when(lead.erasedAt) }) : t("detail.contentMissing")}</p>
        )}
      </div>

      {!managed && meetingOutcomeDue(lead, now) && <MeetingOutcome key={lead.version} id={lead.id} version={lead.version} />}

      <div className="grid items-start gap-x-12 gap-y-10 @4xl/main:grid-cols-[minmax(0,1fr)_20rem] @4xl/main:grid-rows-[auto_1fr] @5xl/main:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="grid min-w-0 gap-10 @container">
          <Section surface id="lead-contact" title={t("detail.contactTitle")}>
            <Facts
              items={[
                { key: "name", label: t("detail.name"), value: lead.fullName ?? <Missing /> },
                {
                  key: "email",
                  label: t("detail.email"),
                  value: mailto ? (
                    <a href={mailto} className={valueLink}>
                      {lead.email}
                    </a>
                  ) : (
                    (lead.email ?? <Missing />)
                  ),
                },
                {
                  key: "phone",
                  label: t("detail.phone"),
                  value:
                    lead.phone && tel ? (
                      <a href={`tel:${tel}`} className={`tabular-nums ${valueLink}`}>
                        {lead.phone}
                      </a>
                    ) : (
                      (lead.phone ?? <Missing />)
                    ),
                },
                {
                  key: "firstContact",
                  label: t("detail.firstContact"),
                  value: lead.firstContactAt ? <time dateTime={lead.firstContactAt.toISOString()}>{when(lead.firstContactAt)}</time> : <span className="text-text-secondary">{t("detail.notContacted")}</span>,
                },
              ]}
            />
          </Section>
        </div>

        {/* Right after the contact on a phone, beside all of it on a wide page: first what follows a call, then the rest. */}
        <div className="grid min-w-0 gap-10 @4xl/main:col-start-2 @4xl/main:row-span-2 @4xl/main:row-start-1">
          {erased && notices.length > 0 && (
            <Section surface id="lead-erased-elsewhere" title={t("erasedElsewhere.title")}>
              <div className="grid justify-items-start gap-3 text-sm" aria-live="polite">
                {notices.some((n) => n.state === "sending") && <AutoRefresh everyMs={3000} />}
                <ul className="grid gap-1.5">
                  {notices.map((n) => (
                    <li key={n.app}>{t(`erasedElsewhere.${n.state}`, { app: APP_NAMES[n.app] })}</li>
                  ))}
                </ul>
                {notices.some((n) => n.state === "failed") && <ResendErasure id={lead.id} />}
              </div>
            </Section>
          )}
          <Section surface id="lead-log-contact" title={t("detail.contact.title")}>
            <LogContactForm id={lead.id} erased={erased} kinds={CONTACT_KINDS} />
          </Section>
          <Section surface id="lead-follow-up" title={t("detail.followUp.title")}>
            <div className="grid gap-5">
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                {lead.followUpAt ? (
                  <>
                    <time dateTime={lead.followUpAt.toISOString()}>{t("detail.followUp.current", { date: when(lead.followUpAt) })}</time>
                    {lead.followUpAt <= now && !lead.excludedAt && <Badge variant="warning">{t("detail.followUp.overdue")}</Badge>}
                  </>
                ) : (
                  <span className="text-text-secondary">{t("detail.followUp.none")}</span>
                )}
              </p>
              <FollowUpForm key={lead.version} id={lead.id} version={lead.version} planned={lead.followUpAt !== null} />
            </div>
          </Section>
          {(lead.stage === "meeting_booked" || lead.meetingAt) && (
            <Section surface id="lead-meeting" title={t("detail.meeting.title")}>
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
          <Section surface id="lead-work" title={t("detail.workTitle")}>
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
              managed={managed}
            />
          </Section>
          {!erased && (
            <Section surface id="lead-note" title={t("detail.note.title")}>
              <NoteForm id={lead.id} />
            </Section>
          )}
          {crm && !erased && (
            <Section surface id="lead-hydrophone" title={t("send.title1")}>
              <div className="grid justify-items-start gap-3 text-sm" aria-live="polite">
                {(!send || send.state === "deal_deleted") && (
                  <>
                    <p className="text-text-secondary">{t(send ? "send.dealDeleted" : "send.notSent")}</p>
                    {!send && <SendToHydrophone ids={[lead.id]} label={t("send.open")} />}
                  </>
                )}
                {send?.state === "sending" && (
                  <>
                    <Badge variant="neutral">{t("send.sending")}</Badge>
                    <p className="text-text-secondary">{t("send.sendingBody")}</p>
                    <AutoRefresh everyMs={3000} />
                  </>
                )}
                {send?.state === "failed" && (
                  <>
                    <Badge variant="warning">{t("send.failed")}</Badge>
                    <p className="text-text-secondary">{errorText(texts, send.error, "leads.send")}</p>
                    {refusedForGood(send) ? null : send.again ? <ResendLead id={lead.id} /> : <SendToHydrophone ids={[lead.id]} label={t("send.open")} />}
                  </>
                )}
                {send?.state === "sent" && (
                  <>
                    <Badge variant="success">{t("send.sent")}</Badge>
                    {send.deal && (
                      <p>
                        {t("send.dealStage", { stage: send.deal.stage })}
                        {send.deal.state !== "open" && ` (${t(`stages.${send.deal.state}`)})`}
                      </p>
                    )}
                    <p className="text-text-secondary">{t(send.deal?.problem ? "send.wonWithoutValue" : "send.sentBody")}</p>
                    {send.url && (
                      <a href={send.url} target="_blank" rel="noopener noreferrer" className={linkClass}>
                        {t("send.openDeal")}
                      </a>
                    )}
                  </>
                )}
              </div>
            </Section>
          )}
          {mail && !erased && (
            <Section surface id="lead-mailocean" title="MailOcean">
              <div className="grid justify-items-start gap-4 text-sm">
                {enrolments.some((e) => e.state === "sending") && <AutoRefresh everyMs={3000} />}
                {enrolments.length > 0 && (
                  <ul className="grid gap-4" aria-live="polite">
                    {enrolments.map((e) => (
                      <li key={e.id} className="grid justify-items-start gap-1.5">
                        <span className="font-medium [overflow-wrap:anywhere]">{e.campaign}</span>
                        <Badge variant={e.state === "failed" ? "warning" : e.state === "sending" ? "neutral" : "success"}>{t(`enroll.state.${e.state}`)}</Badge>
                        {e.error && <p className="text-text-secondary">{errorText(texts, e.error, "leads.enroll")}</p>}
                        <p className="text-xs text-muted-foreground">{t("enroll.confirmedBy", { name: e.by ?? t("detail.history.formerMember"), date: when(e.at) })}</p>
                        {e.url && (
                          <a href={e.url} target="_blank" rel="noopener noreferrer" className={linkClass}>
                            {t("enroll.openContact")}
                          </a>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {lead.email ? (
                  <>
                    {!enrolments.length && <p className="text-text-secondary">{t("enroll.intro")}</p>}
                    <EnrolLead id={lead.id} />
                  </>
                ) : (
                  <p className="text-text-secondary">{t("enroll.errors.no_email")}</p>
                )}
              </div>
            </Section>
          )}
          <Section surface id="lead-counting" title={t("counting.title")}>
            <CountingControl id={lead.id} excluded={lead.excludedAt !== null} />
          </Section>
        </div>

        <div className="grid min-w-0 gap-10 @container">
          {!erased && !lead.contentMissing && (
            <Section surface id="lead-answers" title={t("detail.answersTitle")}>
              {lead.answers.length === 0 ? (
                <p className="text-sm text-text-secondary">{t("detail.noAnswers")}</p>
              ) : (
                <Facts
                  items={lead.answers.map((a, i) => {
                    const { question, answer } = answerInWords(words, a);
                    return { key: `${a.key}-${i}`, label: question, value: <span className="whitespace-pre-wrap" title={answer === a.answer ? undefined : a.answer}>{answer}</span>, wide: answer.length > 60 };
                  })}
                />
              )}
            </Section>
          )}

          {lead.consents && lead.consents.length > 0 && (
            <Section surface id="lead-consents" title={t("detail.consentsTitle")}>
              <Facts items={lead.consents.map((c, i) => ({ key: `${c.key}-${i}`, label: words?.consents.get(c.key) ?? c.key, value: c.checked ? t("detail.consentGiven") : t("detail.consentNotGiven"), wide: true }))} />
            </Section>
          )}

          <Section id="lead-recordings" title={t("detail.recordings.title")}>
            <Recordings leadId={lead.id} recordings={recordings} configured={openRouter !== null} erased={erased} remote={remote} whole={typeof transcript === "string" ? transcript : null} />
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
                  <Facts
                    className="[&_dl]:grid-cols-1!"
                    items={[
                      {
                        key: "ad",
                        label: t("detail.ad"),
                        value: (
                          <>
                            {ad?.name ?? lead.adId ?? <Missing />}
                            <AdScoreBadges score={score} className="mt-1.5" />
                          </>
                        ),
                      },
                      { key: "adset", label: t("detail.adset"), value: ad?.adsetName ?? lead.adsetId ?? <Missing /> },
                      { key: "campaign", label: t("detail.campaign"), value: ad?.campaignName ?? lead.campaignId ?? <Missing /> },
                    ]}
                  />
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
          {!erased && (
            // Erasing personal data is rare and final: it sits at the end, away from the daily work.
            <div className="-mx-3 w-fit">
              <DeleteLead id={lead.id} />
            </div>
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
    const actor = e.originKind ? t(`detail.history.origin.${e.originKind}`, { name: e.originName ?? "" }) : e.actorName ?? t(e.type === "imported" ? "detail.history.system" : "detail.history.formerMember");
    switch (e.type) {
      case "stage":
        return t("detail.history.stage", { actor, from: stage(e.fromValue), to: stage(e.toValue) });
      case "owner":
        if (!e.actorId && !e.originKind && e.toValue) return t("detail.history.ownerAuto", { to: e.toName ?? t("detail.history.formerMember") });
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
      case "counted":
        return t(e.toValue === "true" ? "detail.history.countedAgain" : "detail.history.notCounted", { actor });
      case "sent":
        return t(e.toValue === "mailocean" ? "detail.history.enrolled" : "detail.history.sent", { actor });
      case "recording":
        return e.toValue === "uploaded" ? t("detail.history.recordingUploaded", { actor }) : e.toValue === "transcribed" ? t("detail.history.recordingTranscribed") : t("detail.history.recordingFailed");
    }
  };
  const marker = (e: LeadHistoryEntry) => {
    if (e.type === "stage" && e.toValue && e.toValue in STAGE_TONE) return STAGE_TONE[e.toValue as keyof typeof STAGE_TONE];
    if (e.type === "contact") return "contact" as const;
    if (e.type === "note") return "note" as const;
    return "system" as const;
  };
  if (entries.length === 0) return <p className="max-w-prose text-sm text-text-secondary">{t("detail.history.none")}</p>;
  // Newest first, read from the top: what happened and when, and what a person wrote framed as their words.
  return (
    <TimelineList
      label={t("detail.history.title")}
      items={[...entries].reverse().map((e) => ({
        id: e.id,
        at: e.createdAt.toISOString(),
        time: format.dateTime(e.createdAt, { dateStyle: "medium", timeStyle: "short" }),
        marker: marker(e),
        title: sentence(e),
        comment: e.body ? linkify(e.body, t("detail.newTab")) : undefined,
      }))}
    />
  );
}

/** One region of the lead page, its heading the region's name: a work unit on the card (`surface`), else plain. */
function Section({ id, title, surface, children }: { id: string; title: string; surface?: boolean; children: ReactNode }) {
  return (
    <Panel variant={surface ? "surface" : "plain"} aria-labelledby={`${id}-title`} title={<span id={`${id}-title`}>{title}</span>}>
      {children}
    </Panel>
  );
}

/** A field the lead left empty: a dash in the muted tier, so it reads as absent, not as a value. */
function Missing() {
  return <span className="text-muted-foreground">—</span>;
}
