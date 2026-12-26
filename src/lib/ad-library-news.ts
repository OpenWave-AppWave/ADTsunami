import type { createTranslator } from "next-intl";
import type pl from "../../messages/pl.json";
import type { PageNews } from "@/lib/ad-library";
import { slackEscape } from "@/lib/slack";
import type { SystemMailContent } from "@/lib/system-mail-html";

type T = ReturnType<typeof createTranslator<typeof pl>>;

/** Pages one message names; the others are counted. */
const PAGES = 15;
// Names and texts are strangers': one short line each, escaped by the mail and by `slackEscape`.
const oneLine = (s: string) => s.replace(/\s+/g, " ").slice(0, 140);

const title = (t: T, { name, fresh, ended }: PageNews) => t("notifications.libraryNews.page", { name: oneLine(name), fresh, ended });
const rest = (t: T, pages: PageNews[]) => (pages.length > PAGES ? [t("notifications.libraryNews.more", { count: pages.length - PAGES })] : []);
const linesOf = (t: T, { fresh, lines }: PageNews) => [...lines.map((line) => t("notifications.libraryNews.line", { text: oneLine(line) })), ...(fresh > lines.length ? [t("notifications.libraryNews.moreAds", { count: fresh - lines.length })] : [])];

/** The daily email about the Pages a member follows. */
export function libraryNewsMail(pages: PageNews[], t: T, baseUrl: string): { subject: string; text: string; html: SystemMailContent } {
  const url = new URL("/inspirations/competitors", baseUrl).toString();
  const counts = { fresh: pages.reduce((n, p) => n + p.fresh, 0), ended: pages.reduce((n, p) => n + p.ended, 0) };
  const shown = pages.slice(0, PAGES);
  const subject = t("notifications.libraryNews.subject", counts);
  const intro = t("notifications.libraryNews.intro");
  return {
    subject,
    text: [intro, ...shown.map((p) => [title(t, p), ...linesOf(t, p)].join("\n")), ...rest(t, pages), `${t("notifications.libraryNews.button")}: ${url}`].join("\n\n"),
    html: {
      preheader: shown.map((p) => oneLine(p.name)).join(", ").slice(0, 200),
      heading: t("notifications.libraryNews.heading"),
      paragraphs: [intro],
      sections: [...shown.map((p) => ({ title: title(t, p), lines: linesOf(t, p) })), ...rest(t, pages).map((line) => ({ title: line }))],
      button: { label: t("notifications.libraryNews.button"), url },
      footer: t("notifications.libraryNews.footer"),
    },
  };
}

/** The same for the team's Slack, without the texts of the ads beyond the first. */
export function libraryNewsSlack(pages: PageNews[], t: T, baseUrl: string): string {
  const url = new URL("/inspirations/competitors", baseUrl).toString();
  return [
    `*${t("notifications.libraryNews.heading")}*`,
    ...pages.slice(0, PAGES).flatMap((p) => [`• ${slackEscape(title(t, p))}`, ...linesOf(t, { ...p, lines: p.lines.slice(0, 1), fresh: Math.min(p.fresh, 1) }).map((line) => `   ${slackEscape(line)}`)]),
    ...rest(t, pages),
    `<${url}|${t("notifications.libraryNews.button")}>`,
  ].join("\n");
}
