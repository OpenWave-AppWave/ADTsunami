import { expect, it } from "vitest";
import { fold, LOOKALIKES } from "./fold";

it("finds a name typed on any keyboard", () => {
  expect(fold("Pompy ciepła – „Czyste Powietrze”")).toBe('pompy ciepla - "czyste powietrze"');
  expect(fold("ŁÓDŹ, Zażółć GĘŚLĄ")).toBe("lodz, zazolc gesla");
  // The same letters written with combining marks, as macOS names files.
  expect(fold("ciepła łódź".normalize("NFD"))).toBe("ciepla lodz");
});

it("gives Postgres one letter for one letter", () => {
  expect([...LOOKALIKES.from]).toHaveLength([...LOOKALIKES.to].length);
});
