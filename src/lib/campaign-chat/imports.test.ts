import { globSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

// SR-002: no way from an answer of the AI to an ad account. Whatever could write there is not within reach of this folder.
const READS: Record<string, string[]> = {
  "@/lib/ad-changes": ["accessFor", "campaignForPage", "changeHistory"],
  "@/lib/ad-previews": ["mediaFor"],
  "@/lib/ad-generator/service": ["runwareSetting"],
  "@/lib/jobs": ["queueChat"],
  "@/lib/runware": ["messages"],
};
const FORBIDDEN = /^@\/lib\/(ads-http|meta-graph|zernio|connections|ad-edit|ad-publish|ad-remove|ad-copy|ad-switch-on|ad-content-edit|ad-videos|ad-video-library|lead-forms|leads|manager\/|connect\/|openrouter)/;

it("the chat takes nothing that changes an ad account, reads a client's data for the AI or talks to another provider", () => {
  const files = globSync("src/lib/campaign-chat/*.ts").filter((f) => !f.endsWith(".test.ts"));
  expect(files.length).toBeGreaterThan(5);
  const unexpected: string[] = [];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    if (/\bimport\s*\(|\brequire\s*\(|\bfetch\s*\(/.test(source)) unexpected.push(`${file}: use a plain import`);
    for (const [, typeOnly, names, from] of source.matchAll(/^import\s+(type\s+)?([^;]*?)\s+from\s+"([^"]+)";/gm)) {
      if (typeOnly) continue;
      if (FORBIDDEN.test(from)) unexpected.push(`${file}: ${from}`);
      const taken = names.replace(/[{}]/g, "").split(",").map((n) => n.trim()).filter((n) => n && !n.startsWith("type "));
      for (const name of taken) if (READS[from] && !READS[from].includes(name)) unexpected.push(`${file}: ${name} from ${from}`);
    }
    // Leads are read in one place, to be taken out of questions.
    if (!file.endsWith("hide.ts") && /\blead\b[^;]*from "@\/db\/schema"/.test(source)) unexpected.push(`${file}: the leads themselves`);
  }
  expect(unexpected).toEqual([]);
});
