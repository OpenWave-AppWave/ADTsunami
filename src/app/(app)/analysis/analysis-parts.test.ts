import { NextIntlClientProvider } from "next-intl";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DEFAULT_SCORE_RULES } from "@/lib/ad-score-rules";
import { verdict } from "@/lib/ad-verdict";
import pl from "../../../../messages/pl.json";
import { LaneBadge } from "./analysis-parts";

/** The words of the verdict on a row of an account with a target of 40 and 400 for a qualified lead. */
const said = (row: { spend: number; leads: number; qualified: number }, off = false) => {
  const badge = createElement(LaneBadge, { verdict: verdict(row, { kind: "target", cpl: 40 }, 400, DEFAULT_SCORE_RULES), off });
  const page = { locale: "pl", messages: pl, timeZone: "UTC", children: badge };
  return renderToStaticMarkup(createElement(NextIntlClientProvider, page)).replace(/<[^>]+>/g, "|");
};

it("says that a good verdict comes from qualified leads when the cost of a lead alone would not give it", () => {
  // 42 for a lead, 5% above the target, and 210 for a qualified one.
  const row = { spend: 420, leads: 10, qualified: 2 };
  expect(said(row)).toMatch(/Skaluj.*Tani zakwalifikowany lead/);
  expect(said(row, true)).toMatch(/Wynik był dobry.*Tani zakwalifikowany lead/);
  // Cheap by both, or by the lead alone: nothing beside it needs explaining.
  expect(said({ spend: 300, leads: 10, qualified: 2 })).not.toContain("zakwalifikowany");
  expect(said({ spend: 420, leads: 10, qualified: 0 })).toMatch(/Obserwuj/);
  expect(said({ spend: 420, leads: 10, qualified: 0 })).not.toContain("zakwalifikowany");
});
