import { expect, it } from "vitest";
import { z } from "zod";
import { previewSrc } from "./ad-preview";
import { parseJson } from "./ai-text";
import { shownAnswer, suggestedIn } from "./campaign-chat/answer";
import { csvCell } from "./csv";
import { humaniseAnswer, mapConsents, mapLeadFields } from "./lead-fields";
import { linkify } from "./linkify";
import { parseSummary, parseTranscription } from "./openrouter";
import { signInGuard } from "./sign-in-guard";
import { mailName, memberName } from "./team";

// Text written by strangers (leads, call transcripts, answers of Meta, Zernio and the AI) must not hold the only thread:
// one unit repeated, and many different ones, each at least as long as we ever accept.
const N = 200_000;
const units = ["/", "\t", ";", "=", "; =", " ", "\n", ")", "(", "()", ".", "```", "``` ", "_", "a_", ", ", " ,", '"', " src=", ' src="', "https://a.pl/(", "https://a.pl/).", "ł", "\u00a0", "{", "\\", "\u0301\u0316", "\uff9e\u0316", "\u200d", "\ufe0f", "❤\ufe0f\u200d"];
const texts = [...units.flatMap((u) => [u.repeat(Math.ceil(N / u.length)), `x${u.repeat(Math.ceil(N / u.length))}x`, `https://a.pl/${u.repeat(Math.ceil(N / u.length))}`]), Array.from({ length: N / 8 }, (_, i) => `w${i}_a, `).join("")];

const readers: Record<string, (text: string) => unknown> = {
  "a member's name": (t) => memberName.safeParse(t),
  csvCell: (t) => csvCell(t),
  // Before any limit and without signing in.
  "an address of the sign-in API": (t) => signInGuard.onRequest(new Request(`https://x.example/api/auth/${encodeURI(t.slice(0, 50_000))}`)),
  linkify: (t) => linkify(t.slice(0, 50_000), "new tab"),
  parseJson: (t) => parseJson(t, z.object({})),
  "parseJson, fenced": (t) => parseJson(`\`\`\`json${t}\`\`\``, z.object({})),
  parseSummary: (t) => parseSummary({ choices: [{ message: { content: t } }] } as never),
  "transcript in words": (t) => parseTranscription({ text: t, words: [{ word: `a${t}b`, start: 0, end: 1, speaker: "s" }, ...t.slice(0, 20_000).split("").map((word, i) => ({ word: `${word}a`, start: i, end: i, speaker: `s${i % 900}` }))] } as never),
  mapLeadFields: (t) => mapLeadFields([{ name: t, values: [t, t] }, ...Array.from({ length: 20_000 }, (_, i) => ({ name: `q${i}`, values: [t.slice(0, 20)] }))]),
  mapConsents: (t) => mapConsents(Array.from({ length: 20_000 }, () => ({ checkbox_key: t.slice(0, 300), is_checked: 1 }))),
  humaniseAnswer: (t) => humaniseAnswer(t),
  previewSrc: (t) => previewSrc(`<iframe${t}`),
  // On every piece of a streamed answer.
  shownAnswer: (t) => shownAnswer(t, "ACTIONS-0a1b2c", false),
  "shownAnswer with a line of suggestions": (t) => shownAnswer(`${t}\nACTIONS-0a1b2c: ${t}`, "ACTIONS-0a1b2c", true),
  suggestedIn: (t) => suggestedIn(`ACTIONS-0a1b2c: ${t}`, "ACTIONS-0a1b2c", new Map()),
};

it.each(Object.entries(readers))("%s takes under a second whatever is sent", (_name, read) => {
  for (const text of texts) {
    const start = performance.now();
    read(text);
    expect(performance.now() - start, JSON.stringify(text.slice(0, 20))).toBeLessThan(1000);
  }
}, 60_000);

it("a name in mail to somebody outside makes no link, whatever its ending", () => {
  expect(["firma.dev", "Jan.Kowalski", "evil。com", "a．app/login"].map(mailName)).toEqual(["firma. dev", "Jan. Kowalski", "evil。 com", "a． app/login"]);
  expect(["Jan Kowalski", "Dr. Nowak", "J. K.", "v1.2"].map(mailName)).toEqual(["Jan Kowalski", "Dr. Nowak", "J. K.", "v1.2"]);
});
