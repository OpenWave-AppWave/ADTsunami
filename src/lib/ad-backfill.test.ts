import { describe, expect, it } from "vitest";
import { backfillChunk, backfillLimit } from "./ad-backfill";

describe("backfillLimit (37 calendar months, within Meta's insights limit)", () => {
  it("is the first day of the month 36 months back, across year ends", () => {
    expect(backfillLimit("2026-12-20")).toBe("2023-12-01");
    expect(backfillLimit("2027-01-01")).toBe("2024-01-01");
    expect(backfillLimit("2026-03-31")).toBe("2023-03-01");
  });
});

describe("backfillChunk", () => {
  const limit = "2023-12-01";

  it("reads from the first day of the month of `until`; a part of a month is not whole", () => {
    expect(backfillChunk("2026-11-20", limit)).toEqual({ since: "2026-11-01", until: "2026-11-20", whole: false });
    expect(backfillChunk("2026-10-31", limit)).toEqual({ since: "2026-10-01", until: "2026-10-31", whole: true });
    expect(backfillChunk("2024-02-29", limit)).toEqual({ since: "2024-02-01", until: "2024-02-29", whole: true });
  });

  it("stops at the limit", () => {
    expect(backfillChunk("2023-12-31", limit)).toEqual({ since: "2023-12-01", until: "2023-12-31", whole: true });
    expect(backfillChunk("2023-11-30", limit)).toBeNull();
    expect(backfillChunk("2023-12-01", limit)).toEqual({ since: "2023-12-01", until: "2023-12-01", whole: false });
  });
});
