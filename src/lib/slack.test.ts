import { describe, expect, it } from "vitest";
import { slackBase, slackEscape, slackWebhookUrl } from "./slack";

describe("slackWebhookUrl", () => {
  it("accepts only https://hooks.slack.com/services/… addresses", () => {
    expect(slackWebhookUrl(" https://hooks.slack.com/services/T0001/B0002/abcDEF123 ")).toBe("https://hooks.slack.com/services/T0001/B0002/abcDEF123");
    for (const bad of [
      "http://hooks.slack.com/services/T0001/B0002/abc",
      "https://hooks.slack.com.evil.test/services/T0001/B0002/abc",
      "https://evil.test/services/T0001/B0002/abc",
      "https://hooks.slack.com:8443/services/T0001/B0002/abc",
      "https://user:pass@hooks.slack.com/services/T0001/B0002/abc",
      "https://hooks.slack.com/services/T0001/B0002/abc?redirect=x",
      "https://hooks.slack.com/services/T0001/B0002/abc#x",
      "https://hooks.slack.com/workflows/T0001/B0002/abc",
      "https://hooks.slack.com/services/T0001/../../abc",
      "https://hooks.slack.com/services/T0001/B0002",
      "not a url",
    ]) {
      expect(slackWebhookUrl(bad), bad).toBeNull();
    }
  });
});

describe("slackBase", () => {
  it("is Slack's host unless a test URL on ADS_TEST_HOST replaces it", () => {
    expect(slackBase({})).toBe("https://hooks.slack.com");
    expect(slackBase({ SLACK_TEST_URL: "http://fake-ads:3002/slack/", ADS_TEST_HOST: "fake-ads" })).toBe("http://fake-ads:3002/slack");
    expect(() => slackBase({ SLACK_TEST_URL: "http://evil.test/slack" })).toThrow();
    expect(() => slackBase({ SLACK_TEST_URL: "http://evil.test/slack", ADS_TEST_HOST: "fake-ads" })).toThrow();
  });
});

it("slackEscape neutralises mrkdwn links and mentions", () => {
  expect(slackEscape("<!channel> & <https://x.test|y>")).toBe("&lt;!channel&gt; &amp; &lt;https://x.test|y&gt;");
});
