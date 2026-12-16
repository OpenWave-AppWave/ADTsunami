import { describe, expect, it } from "vitest";
import { csvCell, csvRow } from "./csv";

describe("csv (SR-002)", () => {
  it.each(["=HYPERLINK(\"http://x\")", "+1+1", "-2+3", "@SUM(A1)", "\tcmd", "\rcmd"])("neutralises formula-like cell %j", (value) => {
    expect(csvCell(value).startsWith(`"'`)).toBe(true);
  });

  it("quotes text, doubles quotes and keeps commas and new lines inside the cell", () => {
    expect(csvCell('Anna "AN" Nowak, Kraków\nline 2')).toBe('"Anna ""AN"" Nowak, Kraków\nline 2"');
    expect(csvCell("+48 600 100 200")).toBe(`"'+48 600 100 200"`);
  });

  it("writes empty, numbers, booleans and dates plainly", () => {
    expect(csvRow([null, undefined, 12.5, true, new Date("2026-12-16T10:00:00Z"), ""])).toBe(',,12.5,true,2026-12-16T10:00:00.000Z,""\r\n');
  });
});
