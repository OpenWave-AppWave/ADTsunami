import { MAIL_LOGO_CID } from "@/lib/mail-logo";

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/**
 * A titled block under the paragraphs (reports): figures as label/value rows with a muted note (e.g. the change), and
 * list items with an optional inline image (`cid:` of an attachment sent with the message) and a muted detail line.
 */
export type MailSection = {
  title: string;
  rows?: { label: string; value: string; note?: string }[];
  items?: { title: string; detail: string; image?: string }[];
  lines?: string[];
};

export type SystemMailContent = {
  /** Shown by mail clients next to the subject. */
  preheader: string;
  heading: string;
  paragraphs: string[];
  sections?: MailSection[];
  button?: { label: string; url: string };
  /** Under the button, e.g. the link written out for clients that block buttons. */
  after?: string[];
  footer: string;
};

const CELL = "padding:7px 0;border-bottom:1px solid #e3e7ea;font-size:14px;line-height:1.4;vertical-align:middle";

function section(s: MailSection) {
  const rows = (s.rows ?? [])
    .map(
      (r) =>
        `<tr><td class="at-text" style="${CELL};color:#3a3f47">${escape(r.label)}</td>` +
        `<td class="at-heading" align="right" style="${CELL};padding-left:12px;font-weight:600;color:#0b0b10;font-variant-numeric:tabular-nums;white-space:nowrap">${escape(r.value)}</td>` +
        `<td class="at-muted" align="right" style="${CELL};padding-left:12px;font-size:12px;color:#6b7079;white-space:nowrap">${escape(r.note ?? "")}</td></tr>`,
    )
    .join("");
  const items = (s.items ?? [])
    .map(
      (i) =>
        `<tr>${i.image ? `<td width="60" style="${CELL};width:60px"><img src="cid:${escape(i.image)}" width="48" height="48" alt="" style="display:block;border:0;border-radius:6px;object-fit:cover"></td>` : ""}` +
        `<td colspan="${i.image ? 1 : 2}" style="${CELL}"><span class="at-heading" style="font-weight:600;color:#0b0b10">${escape(i.title)}</span><br><span class="at-muted" style="font-size:12px;color:#6b7079">${escape(i.detail)}</span></td></tr>`,
    )
    .join("");
  const table = (body: string) => (body ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 8px">${body}</table>` : "");
  return (
    `<h2 class="at-heading" style="margin:22px 0 8px;font-size:16px;line-height:1.3;font-weight:600;color:#0b0b10">${escape(s.title)}</h2>` +
    table(rows) +
    table(items) +
    (s.lines ?? []).map((l) => `<p class="at-text" style="margin:0 0 8px;font-size:14px;line-height:1.5;color:#3a3f47">${escape(l)}</p>`).join("")
  );
}

/**
 * The HTML part of ADTsunami's own mail (password reset, SMTP test, alerts, reports): table layout and inline styles,
 * which every client renders; dark colours for clients that follow the reader's theme. All text is escaped.
 */
export function systemMailHtml(c: SystemMailContent) {
  const p = (text: string, style: string) => `<p class="at-text" style="margin:0 0 14px;${style}">${escape(text)}</p>`;
  const button = c.button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0 18px"><tr><td class="at-btn" style="border-radius:8px;background:#0b0b10">` +
      `<a class="at-btn-link" href="${escape(c.button.url)}" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px">${escape(c.button.label)}</a>` +
      `</td></tr></table>`
    : "";
  return `<!doctype html>
<html lang="und">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escape(c.heading)}</title>
<style>
@media (prefers-color-scheme: dark) {
  .at-bg { background:#0b0b10 !important; }
  .at-card { background:#16171d !important; border-color:#26272e !important; }
  .at-heading, .at-wordmark { color:#ffffff !important; }
  .at-text { color:#c9ccd3 !important; }
  .at-muted { color:#8b8f98 !important; }
  .at-btn { background:#6ee7b7 !important; }
  .at-btn-link { color:#0b0b10 !important; }
}
</style>
</head>
<body class="at-bg" style="margin:0;padding:0;background:#eef2f4">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escape(c.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="at-bg" style="background:#eef2f4">
<tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;font-family:Inter,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<tr><td style="padding:0 4px 18px">
<table role="presentation" cellpadding="0" cellspacing="0"><tr>
<td style="padding-right:10px"><img src="cid:${MAIL_LOGO_CID}" width="32" height="32" alt="" style="display:block;border:0;border-radius:8px"></td>
<td class="at-wordmark" style="font-size:18px;font-weight:600;letter-spacing:-0.01em;color:#0b0b10">adtsunami</td>
</tr></table>
</td></tr>
<tr><td class="at-card" style="background:#ffffff;border:1px solid #e3e7ea;border-radius:14px;padding:28px 28px 14px">
<h1 class="at-heading" style="margin:0 0 14px;font-size:21px;line-height:1.3;font-weight:600;letter-spacing:-0.01em;color:#0b0b10">${escape(c.heading)}</h1>
${c.paragraphs.map((t) => p(t, "font-size:15px;line-height:1.6;color:#3a3f47")).join("\n")}
${(c.sections ?? []).map(section).join("\n")}
${button}
${(c.after ?? []).map((t) => `<p class="at-muted" style="margin:0 0 14px;font-size:13px;line-height:1.5;color:#6b7079;word-break:break-word;overflow-wrap:anywhere">${escape(t)}</p>`).join("\n")}
</td></tr>
<tr><td class="at-muted" style="padding:18px 6px 0;font-size:12px;line-height:1.5;color:#7a7f88">${escape(c.footer)}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}
