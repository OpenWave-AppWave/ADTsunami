import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { linkify } from "./linkify";

type Link = ReactElement<{ href: string; children: string }>;
/** Text parts as strings, links as [href, visible text]. */
const shape = (text: string) => linkify(text, "new tab").map((n) => (typeof n === "string" ? n : [(n as Link).props.href, (n as Link).props.children]));

describe("linkify", () => {
  it("turns http(s) addresses into links and leaves the sentence's punctuation outside", () => {
    expect(shape("See https://example.com/x, then call.")).toEqual(["See ", ["https://example.com/x", "https://example.com/x"], ", then call."]);
    expect(shape("(http://a.example/b?c=1&d=2).")).toEqual(["(", ["http://a.example/b?c=1&d=2", "http://a.example/b?c=1&d=2"], ")."]);
    expect(shape("https://en.wikipedia.org/wiki/Foo_(bar)")).toEqual([["https://en.wikipedia.org/wiki/Foo_(bar)", "https://en.wikipedia.org/wiki/Foo_(bar)"]]);
    expect(shape("(https://a.example/Foo_(bar)).)")).toEqual(["(", ["https://a.example/Foo_(bar)", "https://a.example/Foo_(bar)"], ").)"]);
  });

  it("opens links in a new tab without the opener or referrer, and says so to screen readers", () => {
    const html = renderToStaticMarkup(linkify("https://example.com/a", "opens in a new tab"));
    expect(html).toContain('href="https://example.com/a" target="_blank" rel="noopener noreferrer nofollow"');
    expect(html).toContain('<span class="sr-only">https://example.com/a (opens in a new tab)</span>');
  });

  it("leaves other schemes and markup as plain text", () => {
    expect(shape("javascript:alert(1) <b>hi</b> ftp://x.example mailto:a@b.c")).toEqual(["javascript:alert(1) <b>hi</b> ftp://x.example mailto:a@b.c"]);
    expect(shape('x https://example.com/"onmouseover=alert(1) y')).toEqual(["x ", ["https://example.com/", "https://example.com/"], '"onmouseover=alert(1) y']);
    expect(shape("")).toEqual([]);
  });
});
