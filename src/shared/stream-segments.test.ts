import { describe, expect, it } from "vitest";
import { admitSegmentDelta, admitSegmentSeal, segmentStamp, suffixPrefixOverlap } from "./stream-segments";

describe("stream segments (official segment-identity rules)", () => {
  it("reads only a complete stamp", () => {
    expect(segmentStamp({ turn_id: "t", segment: 0, offset: 2 })).toEqual({ turnId: "t", segment: 0, offset: 2 });
    expect(segmentStamp({ turn_id: "t", segment: 1 })).toEqual({ turnId: "t", segment: 1 });
    expect(segmentStamp({ turn_id: "t", segment: -1 })).toBeNull();
    expect(segmentStamp({ segment: 0 })).toBeNull();
    expect(segmentStamp({ turn_id: "t", segment: 0, offset: 1.5 })).toEqual({ turnId: "t", segment: 0 });
  });

  it("admits new text, drops re-sends, keeps only an overlap's tail and applies a gap whole", () => {
    const first = admitSegmentDelta(undefined, { turnId: "t", segment: 0, offset: 0 }, "abc");
    expect(first).toEqual({ cursor: { turnId: "t", segment: 0, end: 3 }, text: "abc" });
    expect(admitSegmentDelta(first.cursor, { turnId: "t", segment: 0, offset: 0 }, "abc").text).toBe("");
    const overlap = admitSegmentDelta(first.cursor, { turnId: "t", segment: 0, offset: 1 }, "bcd");
    expect(overlap).toEqual({ cursor: { turnId: "t", segment: 0, end: 4 }, text: "d" });
    expect(admitSegmentDelta(overlap.cursor, { turnId: "t", segment: 0, offset: 6 }, "gh").text).toBe("gh");
    expect(admitSegmentDelta(first.cursor, { turnId: "u", segment: 0, offset: 0 }, "x").text).toBe("x");
  });

  it("counts UTF-16 units like the server", () => {
    const first = admitSegmentDelta(undefined, { turnId: "t", segment: 0, offset: 0 }, "🙂");
    expect(first.cursor.end).toBe(2);
    expect(admitSegmentDelta(first.cursor, { turnId: "t", segment: 0, offset: 0 }, "🙂a").text).toBe("a");
  });

  it("opens a seal once and drops deltas of a sealed segment", () => {
    const delta = admitSegmentDelta(undefined, { turnId: "t", segment: 0, offset: 0 }, "a");
    const seal = admitSegmentSeal(delta.cursor, { turnId: "t", segment: 0 });
    expect(seal).toEqual({ cursor: { turnId: "t", segment: 1, end: 0 }, fresh: true });
    expect(admitSegmentSeal(seal.cursor, { turnId: "t", segment: 0 }).fresh).toBe(false);
    expect(admitSegmentDelta(seal.cursor, { turnId: "t", segment: 0, offset: 0 }, "a").text).toBe("");
  });
});

describe("suffixPrefixOverlap (resume snapshot overlap)", () => {
  it("returns 0 for empty input", () => {
    expect(suffixPrefixOverlap("", "abc")).toBe(0);
    expect(suffixPrefixOverlap("abc", "")).toBe(0);
    expect(suffixPrefixOverlap("", "")).toBe(0);
  });

  it("returns the full length when pending is wholly contained at the snapshot's end", () => {
    expect(suffixPrefixOverlap("hello world", "world")).toBe(5);
    expect(suffixPrefixOverlap("abc", "abc")).toBe(3);
  });

  it("returns the longest partial suffix-prefix overlap", () => {
    expect(suffixPrefixOverlap("hello wor", "world")).toBe(3);
    expect(suffixPrefixOverlap("aab", "abab")).toBe(2);
  });

  it("returns 0 when there is no overlap", () => {
    expect(suffixPrefixOverlap("hello", "xyz")).toBe(0);
    expect(suffixPrefixOverlap("abc", "xbcd")).toBe(0);
  });
});
