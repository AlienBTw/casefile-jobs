import { beforeEach, describe, expect, it, vi } from "vitest";

import { answerKey, forgetAllAnswers, forgetAnswer, keptAnswer, unsavedAnswer, withDbRetry } from "./db-retry";

const down = () => Promise.reject(new Error("db down"));

beforeEach(forgetAllAnswers);

describe("withDbRetry", () => {
  it("tries a failed write again", async () => {
    const write = vi.fn(async () => "saved").mockImplementationOnce(down);
    await expect(withDbRetry(write, [0, 0])).resolves.toBe("saved");
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("gives up with the last error", async () => {
    const write = vi.fn(down);
    await expect(withDbRetry(write, [0, 0])).rejects.toThrow("db down");
    expect(write).toHaveBeenCalledTimes(3);
  });
});

describe("keptAnswer", () => {
  it("asks once until the answer is forgotten", async () => {
    const ask = vi.fn(async () => "answer");
    await keptAnswer("k", ask);
    await expect(keptAnswer("k", ask)).resolves.toBe("answer");
    expect(ask).toHaveBeenCalledTimes(1);
    expect(unsavedAnswer("k")).toBe("answer");
    forgetAnswer("k");
    await keptAnswer("k", ask);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("keeps nothing from a call that failed, and keys on what was asked", async () => {
    await expect(keptAnswer("k", down)).rejects.toThrow("db down");
    expect(unsavedAnswer("k")).toBeUndefined();
    expect(answerKey("score", "a")).not.toBe(answerKey("score", "b"));
  });
});
