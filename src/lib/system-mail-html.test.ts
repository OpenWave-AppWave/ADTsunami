import { describe, expect, it } from "vitest";
import { systemMailHtml } from "./system-mail-html";

describe("systemMailHtml", () => {
  it("escapes every text and the link, and refers to the inline logo", () => {
    const html = systemMailHtml({
      preheader: "<b>pre</b>",
      heading: "Reset <script>alert(1)</script>",
      paragraphs: ['Tom & "Jerry"'],
      button: { label: "Go", url: 'https://app.test/reset-password/abc"><img src=x>' },
      after: ["https://app.test/x?a=1&b=2"],
      footer: "<i>f</i>",
    });
    expect(html).not.toMatch(/<script>|<b>pre|<i>f|<img src=x/);
    expect(html).toContain("Reset &lt;script&gt;");
    expect(html).toContain("Tom &amp; &quot;Jerry&quot;");
    expect(html).toContain('href="https://app.test/reset-password/abc&quot;&gt;&lt;img src=x&gt;"');
    expect(html).toContain("a=1&amp;b=2");
    expect(html).toContain('src="cid:adtsunami-logo"');
  });
});
