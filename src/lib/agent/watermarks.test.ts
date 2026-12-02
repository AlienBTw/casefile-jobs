import { describe, expect, it } from "vitest";

import { isOlderThanWatermark, narrowPostedWithin, WATERMARK_SKEW_BUFFER_MS } from "./watermarks";

const now = new Date("2026-10-20T12:00:00Z");
const min = 60 * 1000;
const hour = 60 * min;
const day = 24 * hour;

describe("narrowPostedWithin", () => {
  it("keeps the configured window on the first run", () => {
    expect(narrowPostedWithin("any", null, now)).toBe("any");
    expect(narrowPostedWithin("week", null, now)).toBe("week");
    expect(narrowPostedWithin("day", null, now)).toBe("day");
  });

  it("narrows to the smallest bucket covering elapsed time plus skew buffer", () => {
    expect(narrowPostedWithin("any", new Date(now.getTime() - 2 * hour), now)).toBe("day");
    expect(narrowPostedWithin("any", new Date(now.getTime() - 2 * day), now)).toBe("3days");
    expect(narrowPostedWithin("any", new Date(now.getTime() - 5 * day), now)).toBe("week");
    expect(narrowPostedWithin("any", new Date(now.getTime() - 14 * day), now)).toBe("month");
    expect(narrowPostedWithin("any", new Date(now.getTime() - 40 * day), now)).toBe("any");
  });

  it("never widens past the search's configured postedWithin", () => {
    expect(narrowPostedWithin("day", new Date(now.getTime() - 10 * day), now)).toBe("day");
    expect(narrowPostedWithin("3days", new Date(now.getTime() - 10 * day), now)).toBe("3days");
  });
});

describe("isOlderThanWatermark", () => {
  const watermark = new Date("2026-10-20T10:00:00Z");

  it("never drops on first run or when postedAt is null", () => {
    expect(isOlderThanWatermark("2026-10-01T00:00:00Z", null)).toBe(false);
    expect(isOlderThanWatermark(null, watermark)).toBe(false);
  });

  it("drops postings at or before watermark minus skew buffer and keeps newer ones", () => {
    const cutoff = new Date(watermark.getTime() - WATERMARK_SKEW_BUFFER_MS);
    expect(isOlderThanWatermark(cutoff.toISOString(), watermark)).toBe(true);
    expect(isOlderThanWatermark(new Date(cutoff.getTime() - min).toISOString(), watermark)).toBe(true);
    expect(isOlderThanWatermark(new Date(cutoff.getTime() + min).toISOString(), watermark)).toBe(false);
    expect(isOlderThanWatermark(new Date(watermark.getTime() + min).toISOString(), watermark)).toBe(false);
  });
});
