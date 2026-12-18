import { NextIntlClientProvider } from "next-intl";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import messages from "../../messages/pl.json";
import { AdPreview } from "./ad-preview";

const creative = { format: "carousel" as const, title: null, body: null, description: null, cta: null, linkUrl: null, pageId: null, leadFormId: null, cards: [{ title: null, body: null, linkUrl: null }], videoId: null, bodies: [], titles: [] };
const render = (version: Date | null) =>
  renderToStaticMarkup(
    // The provider's props type requires children (a .ts test file has no JSX).
    // eslint-disable-next-line react/no-children-prop
    createElement(NextIntlClientProvider, {
      locale: "pl",
      messages,
      children: createElement(AdPreview, { adId: "11", name: "Ad", advertiser: "Account", creative, media: [0, 1], hasThumbnail: true, version }),
    }),
  );

describe("AdPreview", () => {
  it("puts the read time into stored image addresses, so a refreshed image is not served from the browser cache", () => {
    const version = new Date("2026-12-16T12:00:00Z");
    expect(render(version)).toContain(`src="/api/ads/11/media/1?v=${version.getTime()}"`);
    expect(render(new Date(version.getTime() + 1))).toContain(`src="/api/ads/11/media/1?v=${version.getTime() + 1}"`);
  });
});
