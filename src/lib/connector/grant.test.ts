import { describe, expect, it } from "vitest";

import { EXPORT_SCHEMA_VERSION } from "@/lib/data-export";

import {
  CHOOSE_PROFILES,
  NOT_BOTH,
  parseGrantChoice,
  parseStoredGrant,
  pickGrantedFit,
  TICK_ONE,
  type ScoreRow,
} from "./grant";

const ids = ["a", "b"];

function row(profileId: string, score: number, covered: boolean, sort: number): ScoreRow {
  return {
    profileId,
    score,
    reasons: [`reason ${profileId}`],
    redFlags: [],
    breakdown: { factors: [], cap: null, requirements: [{ text: "Figma", mustHave: true, covered, evidence: null }] },
    sort,
    createdAt: new Date("2026-10-23T09:00:00Z"),
  };
}

describe("parseStoredGrant", () => {
  it("treats SQL NULL as every profile, including ones that do not exist yet", () => {
    expect(parseStoredGrant(null, true, ids)).toEqual({ ok: true, profileIds: "all" });
    expect(parseStoredGrant(undefined, true, [])).toEqual({ ok: true, profileIds: "all" });
  });

  it("rejects empty, null, object, and mixed lists, and drops unknown ids", () => {
    expect(parseStoredGrant([], false, ids).ok).toBe(false);
    expect(parseStoredGrant(null, false, ids).ok).toBe(false);
    expect(parseStoredGrant({}, false, ids).ok).toBe(false);
    expect(parseStoredGrant(4, false, ids).ok).toBe(false);
    expect(parseStoredGrant(["a", 1], false, ids).ok).toBe(false);
    expect(parseStoredGrant(["missing"], false, ids).ok).toBe(false);
    expect(parseStoredGrant(["a", "missing", "a"], false, ids)).toEqual({ ok: true, profileIds: ["a"] });
    expect(parseStoredGrant('["b"]', false, ids)).toEqual({ ok: true, profileIds: ["b"] });
  });
});

describe("parseGrantChoice", () => {
  it("stores all profiles as SQL NULL only when no ids are sent with it", () => {
    expect(parseGrantChoice({ mode: "all" }, ids)).toEqual({ profileIds: null });
    expect(parseGrantChoice({ mode: "all", profileIds: null }, ids)).toEqual({ profileIds: null });
    expect(parseGrantChoice({ mode: "all", profileIds: undefined }, ids)).toEqual({ profileIds: null });
    expect(parseGrantChoice({ mode: "all", profileIds: [] }, ids)).toEqual({ profileIds: null });
    expect(parseGrantChoice({ mode: "all", profileIds: ["a"] }, ids)).toEqual({ error: NOT_BOTH });
    expect(parseGrantChoice({ mode: "all", profileIds: ["missing"] }, ids)).toEqual({ error: NOT_BOTH });
    expect(parseGrantChoice({ mode: "all", profileIds: "a" }, ids)).toEqual({ error: CHOOSE_PROFILES });
  });

  it("keeps a fixed list of profiles that exist, even when that is every profile", () => {
    expect(parseGrantChoice({ mode: "fixed", profileIds: ["b", "missing", "b", "a"] }, ids)).toEqual({ profileIds: ["b", "a"] });
    expect(parseGrantChoice({ mode: "fixed", profileIds: ["a", "b"] }, ids)).toEqual({ profileIds: ["a", "b"] });
    expect(parseGrantChoice({ mode: "fixed", profileIds: ["missing"] }, ids)).toEqual({ error: TICK_ONE });
    expect(parseGrantChoice({ mode: "fixed", profileIds: [] }, ids)).toEqual({ error: TICK_ONE });
    expect(parseGrantChoice({ mode: "fixed" }, ids)).toEqual({ error: CHOOSE_PROFILES });
    expect(parseGrantChoice({ mode: "chosen", profileIds: ["a"] }, ids)).toEqual({ error: CHOOSE_PROFILES });
  });
});

describe("pickGrantedFit", () => {
  it("returns the best coverage inside the grant as a score, and nothing that names a profile", () => {
    const rows = [row("a", 10, true, 0), row("b", 99, false, 1)];
    expect(pickGrantedFit(rows, { profileIds: ["a"] }, ids)).toEqual({ score: 10, reasons: ["reason a"], redFlags: [] });
    expect(pickGrantedFit(rows, { profileIds: ["b"] }, ids)).toEqual({ score: 99, reasons: ["reason b"], redFlags: [] });
    expect(pickGrantedFit(rows, { profileIds: "all" }, ids)?.score).toBe(10);
    expect(pickGrantedFit([row("b", 99, true, 1)], { profileIds: ["a"] }, ids)).toBeNull();
    expect(pickGrantedFit([row("a", 0, true, 0)], { profileIds: "all" }, ids)?.score).toBe(0);
  });
});

describe("the export", () => {
  it("stays on schema 21, because a grant is not part of an export", () => {
    expect(EXPORT_SCHEMA_VERSION).toBe(21);
  });
});
