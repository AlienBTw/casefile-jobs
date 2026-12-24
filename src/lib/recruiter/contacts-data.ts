import "server-only";

import { prisma } from "@/lib/prisma";

import { normaliseEmail } from "./find-contacts";

export type RecruiterContactView = {
  id: string;
  company: string;
  name: string;
  role: string;
  email: string;
  source: string;
  sourceUrl: string;
  confidence: string;
  domain: string;
  mxStatus: string;
  foundAt: Date;
  /** Why a saved address can't be shown as found, when a guess badge alone would mislead. */
  unverifiedReason?: string;
};

export type SaveRecruiterContactInput = {
  company: string;
  name: string;
  role?: string;
  email: string;
  source: string;
  sourceUrl?: string;
  confidence: "found" | "guess";
  domain: string;
  mxStatus?: string;
};

/**
 * Older lookups saved every Hunter address as "found", inferred ones too, with
 * Hunter's homepage as the source. That pair can't be trusted until a new lookup
 * finds the address again.
 */
function isUnprovenHunter(row: { source: string; sourceUrl: string }): boolean {
  return row.source === "hunter" && row.sourceUrl === "https://hunter.io";
}

export async function loadSavedRecruiterContacts(company?: string): Promise<RecruiterContactView[]> {
  const trimmed = company?.trim();
  const rows = await prisma.recruiterContact.findMany({
    where: trimmed ? { company: trimmed } : undefined,
    orderBy: [{ confidence: "asc" }, { foundAt: "desc" }],
    select: {
      id: true,
      company: true,
      name: true,
      role: true,
      email: true,
      source: true,
      sourceUrl: true,
      confidence: true,
      domain: true,
      mxStatus: true,
      foundAt: true,
    },
  });
  // Only the view changes: reading never rewrites what's saved.
  return rows.map((row) =>
    isUnprovenHunter(row)
      ? { ...row, confidence: "guess", unverifiedReason: "An older lookup saved this without checking whether Hunter had seen it published." }
      : { ...row, confidence: row.source === "pattern" ? "guess" : row.confidence },
  );
}

export async function countRecruiterContacts(): Promise<number> {
  return prisma.recruiterContact.count();
}

/**
 * Idempotently saves recruiter contacts by `(company, email)`.
 * Deduplicates the incoming batch and upgrades `"guess"` to `"found"` when
 * a stronger source arrives, preserving non-empty names and roles.
 */
export async function saveRecruiterContacts(contacts: readonly SaveRecruiterContactInput[]): Promise<void> {
  const deduped = new Map<string, SaveRecruiterContactInput & { role: string; sourceUrl: string; mxStatus: string }>();
  for (const item of contacts) {
    const email = normaliseEmail(item.email);
    if (!email || !email.includes("@")) continue;
    const company = item.company.trim();
    const key = `${company}\0${email}`;
    const source = item.source.trim();
    const confidence = source === "pattern" ? "guess" : item.confidence;
    const sourceUrl = item.sourceUrl?.trim() ?? "";
    const mxStatus = item.mxStatus?.trim() ?? "";
    const existing = deduped.get(key);
    if (!existing) {
      deduped.set(key, {
        company,
        name: item.name.trim(),
        role: item.role?.trim() ?? "",
        email,
        source,
        sourceUrl,
        confidence,
        domain: item.domain.trim().toLowerCase(),
        mxStatus,
      });
      continue;
    }
    if (!existing.name && item.name.trim()) existing.name = item.name.trim();
    if (!existing.role && item.role?.trim()) existing.role = item.role.trim();
    if (existing.confidence === "guess" && confidence === "found") {
      existing.confidence = "found";
      existing.source = source;
      if (sourceUrl) existing.sourceUrl = sourceUrl;
    } else if (!existing.sourceUrl && sourceUrl) {
      existing.sourceUrl = sourceUrl;
    }
    if (!existing.domain && item.domain.trim()) existing.domain = item.domain.trim().toLowerCase();
    if (!existing.mxStatus && mxStatus) existing.mxStatus = mxStatus;
  }

  const now = new Date();
  for (const item of deduped.values()) {
    const existing = await prisma.recruiterContact.findUnique({
      where: { company_email: { company: item.company, email: item.email } },
    });
    if (!existing) {
      await prisma.recruiterContact.create({
        data: {
          company: item.company,
          name: item.name,
          role: item.role,
          email: item.email,
          source: item.source,
          sourceUrl: item.sourceUrl,
          confidence: item.confidence,
          domain: item.domain,
          mxStatus: item.mxStatus,
          foundAt: now,
        },
      });
      continue;
    }
    // An untrusted Hunter row is replaced like a guess, even by a find that names no page.
    const existingIsGuess = existing.confidence === "guess" || existing.source === "pattern" || isUnprovenHunter(existing);
    const upgradeConfidence = existingIsGuess && item.confidence === "found";
    await prisma.recruiterContact.update({
      where: { id: existing.id },
      data: {
        name: existing.name || item.name,
        role: existing.role || item.role,
        source: upgradeConfidence ? item.source : existing.source || item.source,
        sourceUrl: upgradeConfidence ? item.sourceUrl : existing.sourceUrl || item.sourceUrl,
        confidence: upgradeConfidence ? "found" : existingIsGuess ? "guess" : existing.confidence,
        domain: existing.domain || item.domain,
        mxStatus: item.mxStatus || existing.mxStatus,
        foundAt: now,
      },
    });
  }
}

export async function deleteRecruiterContacts(ids: readonly string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const result = await prisma.recruiterContact.deleteMany({
    where: { id: { in: [...ids] } },
  });
  return result.count;
}

export async function deleteAllRecruiterContacts(): Promise<number> {
  const result = await prisma.recruiterContact.deleteMany();
  return result.count;
}
