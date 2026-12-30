import { beforeEach, describe, expect, it } from "vitest";

import {
  ABANDONED_MS,
  ALLOW_PAUSE_MS,
  answerApproval,
  APPROVAL_LIFETIME_MS,
  approvalToShow,
  collectApproval,
  MAX_REFUSALS,
  MAX_WAITING,
  pendingApproval,
  QUIET_MS,
  queueApproval,
  REFUSAL_WINDOW_MS,
  resetApprovals,
} from "./desktop-approval";

const T = 1_000_000;
const queue = (now = T) => queueApproval({ client_id: "c" }, now)!;

beforeEach(resetApprovals);

describe("waiting approval requests", () => {
  it("hands the answer only to the browser with the secret, once", () => {
    const { id, secret } = queue();
    const other = queue();
    expect(collectApproval(id, secret, T)).toEqual({ status: "waiting" });
    expect(answerApproval(id, "https://app.example/cb?code=1", true, T)).toBe(true);
    for (const wrong of [undefined, "", "guess", other.secret]) expect(collectApproval(id, wrong, T)).toEqual({ status: "gone" });
    expect(collectApproval(id, secret, T)).toEqual({ status: "done", url: "https://app.example/cb?code=1" });
    expect(collectApproval(id, secret, T)).toEqual({ status: "gone" });
  });

  it("takes one answer per request", () => {
    const { id } = queue();
    expect(answerApproval(id, "https://app.example/first", true, T)).toBe(true);
    expect(answerApproval(id, "https://app.example/second", true, T)).toBe(false);
    expect(pendingApproval(id, T)).toBeNull();
  });

  it("expires requests, and answers that aren't collected", () => {
    const late = queue();
    const end = T + APPROVAL_LIFETIME_MS;
    expect(pendingApproval(late.id, end)).toBeNull();
    expect(answerApproval(late.id, "https://app.example/cb", true, end)).toBe(false);
    expect(collectApproval(late.id, late.secret, end)).toEqual({ status: "gone" });

    const uncollected = queue(end);
    answerApproval(uncollected.id, "https://app.example/cb", true, end);
    expect(collectApproval(uncollected.id, uncollected.secret, end + 61_000)).toEqual({ status: "gone" });
  });

  it("refuses new requests when full, keeping the ones already waiting", () => {
    const first = queue();
    for (let i = 1; i < MAX_WAITING; i++) queue();
    expect(queueApproval({ client_id: "c" }, T)).toBeNull();
    expect(pendingApproval(first.id, T)).not.toBeNull();
  });

  it("keeps showing the same request until it's answered, then the next", () => {
    const first = queue();
    const second = queue();
    expect(approvalToShow(T)).toBe(first.id);
    expect(approvalToShow(T + 1000)).toBe(first.id);
    answerApproval(first.id, "https://app.example/cb", true, T);
    expect(approvalToShow(T + ALLOW_PAUSE_MS - 1)).toBeNull();
    expect(approvalToShow(T + ALLOW_PAUSE_MS)).toBe(second.id);
  });

  it("drops a request whose browser stopped asking, and keeps one that still asks", () => {
    const closed = queue();
    const open = queue();
    expect(approvalToShow(T)).toBe(closed.id);
    collectApproval(open.id, open.secret, T + ABANDONED_MS - 1);
    // A wrong secret doesn't keep a request alive.
    collectApproval(closed.id, open.secret, T + ABANDONED_MS - 1);
    expect(pendingApproval(closed.id, T + ABANDONED_MS)).toBeNull();
    expect(pendingApproval(open.id, T + ABANDONED_MS)).not.toBeNull();
    expect(approvalToShow(T + ABANDONED_MS + QUIET_MS)).toBe(open.id);
  });

  it("tells a waiting browser when nothing more will show for now", () => {
    for (let i = 0; i < MAX_REFUSALS; i++) answerShown(T + i * QUIET_MS);
    const now = T + MAX_REFUSALS * QUIET_MS;
    const { id, secret } = queue(now);
    expect(collectApproval(id, secret, now)).toEqual({ status: "paused" });
  });

  it("stays quiet for a while after a Deny, and stops showing after several", () => {
    let now = T;
    for (let i = 0; i < MAX_REFUSALS; i++) {
      const { id } = queue(now);
      expect(approvalToShow(now)).toBe(id);
      answerApproval(id, "https://app.example/cb?error=access_denied", false, now);
      queue(now);
      expect(approvalToShow(now + QUIET_MS - 1)).toBeNull();
      now += QUIET_MS;
      resetWaiting(now);
    }
    queue(now);
    expect(approvalToShow(now)).toBeNull();
    const later = now + REFUSAL_WINDOW_MS;
    const { id } = queue(later);
    expect(approvalToShow(later)).toBe(id);
  });

  it("counts a request that ran out on screen like a Deny", () => {
    const first = queue();
    approvalToShow(T);
    const end = T + APPROVAL_LIFETIME_MS;
    // Its tab stays open the whole time.
    for (let at = T; at < end; at += 60_000) collectApproval(first.id, first.secret, at);
    queue(end - 1);
    expect(approvalToShow(end)).toBeNull();
    expect(approvalToShow(end + QUIET_MS)).not.toBeNull();
  });
});

/** Queues a request, shows it and denies it. */
function answerShown(now: number) {
  const { id } = queue(now);
  expect(approvalToShow(now)).toBe(id);
  answerApproval(id, null, false, now);
}

/** Drops the request queued behind a denied one, so the next round starts clean. */
function resetWaiting(now: number) {
  const id = approvalToShow(now);
  // Answered before the pause an Allow starts, so the next round isn't held up.
  if (id) answerApproval(id, null, true, now - ALLOW_PAUSE_MS);
}
