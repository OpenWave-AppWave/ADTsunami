const HOST = "https://hooks.slack.com";
// Slack's incoming webhook addresses: /services/<team>/<channel>/<secret>.
const PATH = /^\/services\/[A-Za-z0-9]{1,40}\/[A-Za-z0-9]{1,40}\/[A-Za-z0-9]{1,80}$/;
const TIMEOUT_MS = 10_000;

/** A Slack incoming webhook URL (https, host hooks.slack.com, /services/… path only, nothing else), or null. */
export function slackWebhookUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  const exact = url.protocol === "https:" && url.hostname === "hooks.slack.com" && !url.port && !url.username && !url.password && !url.search && !url.hash;
  return exact && PATH.test(url.pathname) ? `${HOST}${url.pathname}` : null;
}

/** Local tests only: `SLACK_TEST_URL` replaces hooks.slack.com and must point at ADS_TEST_HOST (as `resolveBases`). */
export function slackBase(env: Record<string, string | undefined> = process.env): string {
  const { SLACK_TEST_URL: url, ADS_TEST_HOST: host } = env;
  if (!url) return HOST;
  if (!host || new URL(url).hostname !== host) throw new Error("SLACK_TEST_URL must point at ADS_TEST_HOST");
  return url.replace(/\/$/, "");
}

export type SlackError = "slack_refused" | "slack_unavailable";

/**
 * Posts one message to a stored webhook URL (fixed host, JSON, 10 s, no redirects; Slack's answer is not read). `refused`:
 * Slack says the webhook is gone or invalid (not worth retrying). Errors carry codes only, never the URL.
 */
export async function postSlack(webhookUrl: string, text: string, base = slackBase()): Promise<SlackError | null> {
  const valid = slackWebhookUrl(webhookUrl);
  if (!valid) return "slack_refused";
  try {
    const response = await fetch(`${base}${new URL(valid).pathname}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await response.body?.cancel();
    if (response.ok) return null;
    return [400, 403, 404, 410].includes(response.status) ? "slack_refused" : "slack_unavailable";
  } catch {
    return "slack_unavailable";
  }
}

/** Text for Slack's mrkdwn: &, < and > are its control characters. */
export const slackEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
