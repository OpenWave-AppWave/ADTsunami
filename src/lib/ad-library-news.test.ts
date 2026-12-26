import { createTranslator } from "next-intl";
import { expect, it } from "vitest";
import en from "../../messages/en.json";
import pl from "../../messages/pl.json";
import type { PageNews } from "./ad-library";
import { libraryNewsMail, libraryNewsSlack } from "./ad-library-news";

const t = createTranslator({ locale: "pl", messages: pl });
const page = (change: Partial<PageNews> = {}): PageNews => ({ id: "1", name: "Trawnik Pro", fresh: 7, lines: ["a", "b", "c", "d", "e"], ended: 2, ...change });

it("says in one mail what is new, with the ads that did not fit counted", () => {
  const mail = libraryNewsMail([page(), page({ id: "2", name: "Kuchnie\r\nBcc: x@y.example", fresh: 0, lines: [], ended: 1 })], t, "https://ads.example");
  expect(mail.subject).toBe("Konkurencja: 7 nowych reklam, 3 zakończone");
  expect(mail.html.sections).toEqual([
    { title: "Trawnik Pro: 7 nowych, 2 zakończone", lines: ["„a”", "„b”", "„c”", "„d”", "„e”", "i jeszcze 2 nowe"] },
    { title: "Kuchnie Bcc: x@y.example: 1 zakończona", lines: [] },
  ]);
  expect(mail.text).toContain("https://ads.example/inspirations/competitors");
});

it("reads as a sentence in both languages with only new or only ended ads", () => {
  const subject = (locale: "pl" | "en", change: Partial<PageNews>) => libraryNewsMail([page(change)], createTranslator({ locale, messages: { pl, en }[locale] }), "https://ads.example").subject;
  expect([subject("pl", { fresh: 1, ended: 0 }), subject("pl", { fresh: 0, ended: 5 })]).toEqual(["Konkurencja: 1 nowa reklama", "Konkurencja: 5 zakończonych"]);
  expect([subject("en", { fresh: 2, ended: 0 }), subject("en", { fresh: 0, ended: 1 }), subject("en", {})]).toEqual(["Competitors: 2 new ads", "Competitors: 1 ended", "Competitors: 7 new ads, 2 ended"]);
});

it("lets no stranger's text command Slack, and keeps a long list short", () => {
  const text = libraryNewsSlack([page({ name: "<!channel>", lines: ["<https://evil.example|bank> & co"] }), ...Array.from({ length: 20 }, (_, i) => page({ id: `${i}`, name: `Firma ${i}` }))], t, "https://ads.example");
  expect(text).toContain("&lt;!channel&gt;");
  expect(text).toContain("&lt;https://evil.example|bank&gt; &amp; co");
  expect(text).not.toMatch(/<(?!https:\/\/ads\.example\/)/);
  expect(text).toContain("Zmiany także u 6 innych firm");
});
