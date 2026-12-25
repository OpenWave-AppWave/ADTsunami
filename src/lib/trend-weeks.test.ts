import { expect, it } from "vitest";
import { bucket } from "@/components/day-bars";
import { DAYS_DRAWN, evened, lackingDays } from "./trend-weeks";

it("draws days up to 45 and then weeks that end on the last day, as the chart of the design system counts them", () => {
  for (let n = 1; n <= DAYS_DRAWN + 15; n++) {
    const days = Array.from({ length: n }, (_, i) => ({ label: `d${i + 1}`, value: i + 1 }));
    const { points, weekly, todayIndex } = bucket(evened(days), lackingDays(n) + n - 1);
    expect(weekly, `${n} days`).toBe(n > 45);
    if (!weekly) {
      expect(points).toEqual(days);
      continue;
    }
    const last = days.slice(-7);
    expect(points.at(-1), `${n} days`).toEqual({ label: last[0].label, value: last.reduce((all, d) => all + d.value, 0) });
    expect(points[0].label).toBe("d1");
    expect(points).toHaveLength(Math.ceil(n / 7));
    expect(todayIndex).toBe(points.length - 1);
    expect(points.reduce((all, p) => all + p.value, 0)).toBe((n * (n + 1)) / 2);
  }
});
