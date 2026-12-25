import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { accountEvent, appSetting } from "@/db/schema";
import { db } from "@/lib/db";
import { removeReportLogo, reportBrand, saveReportLogo, setReportColor } from "@/lib/report-brand";
import { createMember } from "@/lib/team";
import { sampleWebp } from "@/test/media-samples";
import { plainPng } from "@/test/report-sample";

// The team's logo and colour in PDF reports (feature 028).
let member: string;
const clean = () => db.delete(appSetting).where(eq(appSetting.name, "report_brand"));
const events = async () =>
  (await db.select({ type: accountEvent.type, detail: accountEvent.detail }).from(accountEvent).where(inArray(accountEvent.type, ["report_logo_saved", "report_logo_removed", "report_color_set"])).orderBy(accountEvent.createdAt)).map((e) => `${e.type} ${e.detail}`);

beforeAll(async () => {
  const made = await createMember(`brand.${randomBytes(4).toString("hex")}@db-test.example`, "Brand", "db-test-password-1234");
  if (!made.ok) throw new Error(made.error);
  member = made.userId;
});
beforeEach(clean);
afterAll(async () => {
  await clean();
  await db.$client.end();
});

it("keeps the logo and the colour apart, names who changed them and writes the history", async () => {
  expect(await reportBrand()).toEqual({ color: null, logo: null, updatedAt: null, updatedBy: null });
  // Both at once, with nothing saved yet: neither may undo the other.
  expect(await Promise.all([saveReportLogo(member, plainPng(300, 120)), setReportColor(member, "#1d4f91")])).toEqual([{ ok: true }, { ok: true }]);
  const saved = await reportBrand();
  expect(saved).toMatchObject({ color: "#1d4f91", logo: { type: "image/png", width: 300, height: 120 }, updatedBy: "Brand" });
  expect(saved.logo?.data.equals(plainPng(300, 120))).toBe(true);

  expect(await removeReportLogo(member)).toEqual({ ok: true });
  expect(await reportBrand()).toMatchObject({ color: "#1d4f91", logo: null });
  // Nothing to remove: nothing to tell.
  expect(await removeReportLogo(member)).toEqual({ ok: true });
  expect(await setReportColor(member, null)).toEqual({ ok: true });
  expect((await events()).sort()).toEqual(["report_color_set #1d4f91", "report_color_set null", "report_logo_removed null", "report_logo_saved 300 × 120"]);
});

it("decides by the bytes: no SVG, WEBP, broken or oversized picture, and no metadata", async () => {
  const png = plainPng(300, 120);
  const refused: [Buffer, string][] = [
    [Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"), "logo_invalid"],
    [sampleWebp(), "logo_invalid"],
    [png.subarray(0, 80), "logo_invalid"],
    [Buffer.concat([png, Buffer.alloc(500_000)]), "logo_too_large"],
    [plainPng(2001, 10), "logo_too_large"],
    [plainPng(100, 40), "logo_too_small"],
  ];
  // What a camera or an editor writes is taken; one cut in its rows or in a table is not, though ffmpeg lets the second pass.
  const jpeg = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "mandelbrot=size=400x160:rate=1", "-frames:v", "1", "-f", "mjpeg", "-"]);
  expect(await saveReportLogo(member, jpeg)).toEqual({ ok: true });
  await clean();
  const table = jpeg.indexOf(Buffer.from([0xff, 0xdb]));
  const length = jpeg.readUInt16BE(table + 2);
  refused.push(
    [Buffer.concat([jpeg.subarray(0, table + 2), Buffer.from([0, 30]), jpeg.subarray(table + 4, table + 32), jpeg.subarray(table + 2 + length)]), "logo_invalid"],
    [Buffer.concat([jpeg.subarray(0, Math.floor(jpeg.length / 2)), Buffer.from([0xff, 0xd9])]), "logo_invalid"],
  );
  for (const [file, error] of refused) expect(await saveReportLogo(member, file)).toEqual({ ok: false, error });
  expect((await reportBrand()).logo).toBeNull();

  const text = Buffer.from("Author\0SECRET-PERSON");
  const size = Buffer.alloc(4);
  size.writeUInt32BE(text.length);
  const marked = Buffer.concat([png.subarray(0, 33), size, Buffer.from("tEXt"), text, Buffer.alloc(4), png.subarray(33)]);
  expect(await saveReportLogo(member, marked)).toEqual({ ok: true });
  expect((await reportBrand()).logo?.data.includes("SECRET-PERSON")).toBe(false);
});
