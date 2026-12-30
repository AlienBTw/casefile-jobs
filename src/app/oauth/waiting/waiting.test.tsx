import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Waiting } from "./waiting";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Waiting", () => {
  it("says the window won't show the request while paused, and keeps asking", async () => {
    let status = "paused";
    const fetch = vi.fn(async () => Response.json({ status }));
    vi.stubGlobal("fetch", fetch);
    render(<Waiting request="abc" />);

    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(screen.getByRole("heading")).toHaveTextContent("won't show this yet");

    status = "waiting";
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(screen.getByRole("heading")).toHaveTextContent("Approve this in the Casefile Jobs window");
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
