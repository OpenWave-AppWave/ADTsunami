import { createFormatter } from "next-intl";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DeltaChange } from "./delta-change";

const shown = (d: number) => renderToStaticMarkup(createElement(DeltaChange, { d, better: "down", words: (key, values) => `${key}${values ? ` ${values.value}` : ""}`, format: createFormatter({ locale: "en" }) }));

it("says that nothing changed when the change rounds to zero, without an arrow or a verdict", () => {
  for (const d of [0, 0.0004, -0.0004]) {
    expect(shown(d)).toContain("same");
    expect(shown(d)).not.toMatch(/svg|better|worse|%/);
  }
  expect(shown(-0.0005)).toMatch(/svg.*−0\.1%.*better/);
  expect(shown(0.0005)).toMatch(/svg.*\+0\.1%.*worse/);
});
