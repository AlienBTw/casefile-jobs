import { beforeEach, describe, expect, it, vi } from "vitest";

const { getSessionMock, revalidatePathMock, lookupPostingUrlMock, resolveCanonicalPostingMock, prismaMock } = vi.hoisted(() => ({
  getSessionMock: vi.fn(),
  revalidatePathMock: vi.fn(),
  lookupPostingUrlMock: vi.fn(),
  resolveCanonicalPostingMock: vi.fn(),
  prismaMock: {
    postingFind: { findFirst: vi.fn() },
    posting: { update: vi.fn(), updateMany: vi.fn() },
    agentCandidate: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
  },
}));

vi.mock("next/cache", () => ({ revalidatePath: revalidatePathMock }));
vi.mock("@/lib/auth/session", () => ({ getSession: getSessionMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/postings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/postings")>();
  return { ...actual, resolveCanonicalPosting: resolveCanonicalPostingMock };
});
vi.mock("@/lib/posting-lookup", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/posting-lookup")>();
  return { ...actual, lookupPostingUrl: lookupPostingUrlMock };
});

import { lookupCandidateLink } from "../agent/actions";
import { lookupPostingLink } from "./actions";

describe("lookupPostingLink & lookupCandidateLink actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSessionMock.mockResolvedValue({ persistent: true, issuedAt: new Date(), expiresAt: new Date(Date.now() + 60_000) });
  });

  it("rejects unauthenticated callers on both actions without running lookup or saving", async () => {
    getSessionMock.mockResolvedValue(null);

    const r1 = await lookupPostingLink({ source: "JSEARCH", externalId: "job-1" });
    const r2 = await lookupCandidateLink({ candidateId: "cand-1" });

    expect(r1).toMatchObject({ ok: false });
    expect(r2).toMatchObject({ ok: false });
    expect(lookupPostingUrlMock).not.toHaveBeenCalled();
    expect(prismaMock.posting.update).not.toHaveBeenCalled();
    expect(prismaMock.agentCandidate.update).not.toHaveBeenCalled();
  });

  it("does not save Posting.url when verification fails", async () => {
    resolveCanonicalPostingMock.mockResolvedValue({
      id: "post-1",
      source: "JSEARCH",
      externalId: "job-1",
      title: "Frontend Engineer",
      company: "Acme",
      place: "Berlin",
      description: "",
      url: "",
    });
    prismaMock.postingFind.findFirst.mockResolvedValue({ search: { query: { country: "de" } } });
    lookupPostingUrlMock.mockResolvedValue({ ok: false, reason: "not-found", message: "Not found" });

    const result = await lookupPostingLink({ source: "JSEARCH", externalId: "job-1" });

    expect(result).toEqual({ ok: true, data: { found: false, message: "Not found" } });
    expect(prismaMock.posting.update).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("saves Posting.url and syncs AgentCandidate.url only after verification succeeds", async () => {
    resolveCanonicalPostingMock.mockResolvedValue({
      id: "post-1",
      source: "JSEARCH",
      externalId: "job-1",
      title: "Frontend Engineer",
      company: "Acme",
      place: "Berlin",
      description: "",
      url: "",
    });
    prismaMock.postingFind.findFirst.mockResolvedValue(null);
    lookupPostingUrlMock.mockResolvedValue({ ok: true, url: "https://boards.greenhouse.io/acme/jobs/42" });

    const result = await lookupPostingLink({ source: "JSEARCH", externalId: "job-1" });

    expect(result).toEqual({
      ok: true,
      data: { found: true, url: "https://boards.greenhouse.io/acme/jobs/42" },
      toast: "Posting link saved.",
    });
    expect(prismaMock.posting.update).toHaveBeenCalledWith({
      where: { id: "post-1" },
      data: { url: "https://boards.greenhouse.io/acme/jobs/42" },
    });
    expect(prismaMock.agentCandidate.updateMany).toHaveBeenCalledWith({
      where: { source: "JSEARCH", externalId: "job-1", url: "" },
      data: { url: "https://boards.greenhouse.io/acme/jobs/42" },
    });
  });

  it("saves AgentCandidate.url and syncs Posting.url on lookupCandidateLink", async () => {
    prismaMock.agentCandidate.findUnique.mockResolvedValue({
      id: "cand-1",
      source: "FREEHIRE",
      externalId: "fh-1",
      title: "Backend Engineer",
      company: "Acme",
      place: "Munich",
      description: "",
      url: "",
    });
    lookupPostingUrlMock.mockResolvedValue({ ok: true, url: "https://jobs.lever.co/acme/99" });

    const result = await lookupCandidateLink({ candidateId: "cand-1" });

    expect(result).toEqual({
      ok: true,
      data: { found: true, url: "https://jobs.lever.co/acme/99" },
      toast: "Posting link saved.",
    });
    expect(prismaMock.agentCandidate.update).toHaveBeenCalledWith({
      where: { id: "cand-1" },
      data: { url: "https://jobs.lever.co/acme/99" },
    });
    expect(prismaMock.posting.updateMany).toHaveBeenCalledWith({
      where: { source: "FREEHIRE", externalId: "fh-1", url: "" },
      data: { url: "https://jobs.lever.co/acme/99" },
    });
  });
});
