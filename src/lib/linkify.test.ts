import type { ReactElement, ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { linkify } from "./linkify";

type Link = ReactElement<{ href: string; target: string; rel: string; children: ReactNode[] }>;
/** Text parts as strings, links as [href, visible text]. */
const shape = (text: string) => linkify(text, "new tab").map((n) => (typeof n === "string" ? n : [(n as Link).props.href, (n as Link).props.children[0]]));

describe("linkify", () => {
  it("turns http(s) addresses into links and leaves the sentence's punctuation outside", () => {
    expect(shape("See https://example.com/x, then call.")).toEqual(["See ", ["https://example.com/x", "https://example.com/x"], ", then call."]);
    expect(shape("(http://a.example/b?c=1&d=2).")).toEqual(["(", ["http://a.example/b?c=1&d=2", "http://a.example/b?c=1&d=2"], ")."]);
    expect(shape("https://en.wikipedia.org/wiki/Foo_(bar)")).toEqual([["https://en.wikipedia.org/wiki/Foo_(bar)", "https://en.wikipedia.org/wiki/Foo_(bar)"]]);
  });

  it("opens links in a new tab without the opener or referrer, and says so to screen readers", () => {
    const [link] = linkify("https://example.com", "opens in a new tab") as Link[];
    expect(link.props).toMatchObject({ target: "_blank", rel: "noopener noreferrer nofollow" });
    expect((link.props.children[1] as ReactElement<{ className: string; children: string[] }>).props).toMatchObject({ className: "sr-only", children: [" (", "opens in a new tab", ")"] });
  });

  it("leaves other schemes and markup as plain text", () => {
    expect(shape("javascript:alert(1) <b>hi</b> ftp://x.example mailto:a@b.c")).toEqual(["javascript:alert(1) <b>hi</b> ftp://x.example mailto:a@b.c"]);
    expect(shape('x https://example.com/"onmouseover=alert(1) y')).toEqual(["x ", ["https://example.com/", "https://example.com/"], '"onmouseover=alert(1) y']);
    expect(shape("")).toEqual([]);
  });
});
