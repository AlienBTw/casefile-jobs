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
  confidence: string;
  domain: string;
  foundAt: Date;
};

export type SaveRecruiterContactInput = {
  company: string;
  name: string;
  role?: string;
  email: string;
  source: string;
  confidence: "found" | "guess";
  domain: string;
};

export async function loadSavedRecruiterContacts(company?: string): Promise<RecruiterContactView[]> {
  const trimmed = company?.trim();
  return prisma.recruiterContact.findMany({
    where: trimmed ? { company: trimmed } : undefined,
    orderBy: [{ confidence: "asc" }, { foundAt: "desc" }],
    select: {
      id: true,
      company: true,
      name: true,
      role: true,
      email: true,
      source: true,
      confidence: true,
      domain: true,
      foundAt: true,
    },
  });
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
  const deduped = new Map<string, SaveRecruiterContactInput & { role: string }>();
  for (const item of contacts) {
    const email = normaliseEmail(item.email);
    if (!email || !email.includes("@")) continue;
    const company = item.company.trim();
    const key = `${company}\0${email}`;
    const existing = deduped.get(key);
    if (!existing) {
      deduped.set(key, {
        company,
        name: item.name.trim(),
        role: item.role?.trim() ?? "",
        email,
        source: item.source.trim(),
        confidence: item.confidence,
        domain: item.domain.trim().toLowerCase(),
      });
      continue;
    }
    if (!existing.name && item.name.trim()) existing.name = item.name.trim();
    if (!existing.role && item.role?.trim()) existing.role = item.role.trim();
    if (existing.confidence === "guess" && item.confidence === "found") {
      existing.confidence = "found";
      existing.source = item.source.trim();
    }
    if (!existing.domain && item.domain.trim()) existing.domain = item.domain.trim().toLowerCase();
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
          confidence: item.confidence,
          domain: item.domain,
          foundAt: now,
        },
      });
      continue;
    }
    const upgradeConfidence = existing.confidence === "guess" && item.confidence === "found";
    await prisma.recruiterContact.update({
      where: { id: existing.id },
      data: {
        name: existing.name || item.name,
        role: existing.role || item.role,
        source: upgradeConfidence ? item.source : existing.source || item.source,
        confidence: upgradeConfidence ? "found" : existing.confidence,
        domain: existing.domain || item.domain,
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
