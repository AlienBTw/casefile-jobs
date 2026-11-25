import "server-only";

import { z } from "zod";

import { BYOK_PROVIDERS, loadByokKeys } from "@/lib/recruiter/byok";
import { saveRecruiterContacts } from "@/lib/recruiter/contacts-data";
import { inferCompanyDomainCandidates, mxRecordsOf } from "@/lib/recruiter/domain";
import { extractContacts, normaliseEmail } from "@/lib/recruiter/find-contacts";
import { guessEmailPatterns } from "@/lib/recruiter/patterns";
import { loadSettings } from "@/lib/settings-data";

import { RECRUITER_STEPS } from "./application-steps";
import { defineJob } from "./runner";

export const foundContactSchema = z.object({
  name: z.string(),
  role: z.string(),
  email: z.string(),
  source: z.string(),
  confidence: z.enum(["found", "guess"]),
  domain: z.string(),
});

export type FoundContact = z.infer<typeof foundContactSchema>;

function domainOfEmail(email: string): string {
  const at = email.lastIndexOf("@");
  return at >= 0 ? email.slice(at + 1).toLowerCase() : "";
}

function mergeContacts(items: readonly FoundContact[]): FoundContact[] {
  const byEmail = new Map<string, FoundContact>();
  for (const item of items) {
    const email = normaliseEmail(item.email);
    if (!email || !email.includes("@")) continue;
    const existing = byEmail.get(email);
    if (!existing) {
      byEmail.set(email, { ...item, email });
      continue;
    }
    if (!existing.name && item.name) existing.name = item.name;
    if (!existing.role && item.role) existing.role = item.role;
    if (existing.confidence === "guess" && item.confidence === "found") {
      existing.confidence = "found";
      existing.source = item.source;
    }
    if (!existing.domain && item.domain) existing.domain = item.domain;
  }
  return Array.from(byEmail.values());
}

/**
 * Finds recruiter and hiring contacts for a posting (Feature 5):
 * 1. Extracts named contacts and emails from the posting text (deterministic regex).
 * 2. Infers company domain candidates from posting URL, extracted emails, and company name.
 * 3. Verifies mail servers exist via DNS MX only (never SMTP mailbox probing).
 * 4. Generates common email pattern guesses if a domain has MX records.
 * 5. Queries configured BYOK providers (Hunter, Apollo) over public APIs.
 * Saves results idempotently to `RecruiterContact`.
 */
export const recruiterContactFinderJob = defineJob({
  type: "find-recruiter-contacts",
  input: z.object({
    posting: z.string().trim().min(1).max(100_000),
    company: z.string().trim().max(300).default(""),
    postingUrl: z.string().trim().max(2000).optional(),
    domain: z.string().trim().max(300).optional(),
  }),
  result: z.object({
    contacts: z.array(foundContactSchema),
    domain: z.string().nullable(),
  }),
  async run({ posting, company, postingUrl, domain }, { step, signal }) {
    await step(RECRUITER_STEPS[0]);
    signal.throwIfAborted();
    const extracted = extractContacts(posting);

    await step(RECRUITER_STEPS[1]);
    signal.throwIfAborted();
    const inferred = inferCompanyDomainCandidates(company, postingUrl ? [postingUrl] : [], extracted.emails);
    const candidates = Array.from(new Set([...(domain ? [domain.trim().toLowerCase()] : []), ...inferred].filter(Boolean)));

    await step(RECRUITER_STEPS[2]);
    let verifiedDomain: string | null = null;
    for (const candidate of candidates) {
      signal.throwIfAborted();
      const mx = await mxRecordsOf(candidate);
      if (mx) {
        verifiedDomain = candidate;
        break;
      }
    }

    await step(RECRUITER_STEPS[3]);
    signal.throwIfAborted();
    const names = extracted.contacts.map((c) => c.name).filter(Boolean);
    const patternEmails = verifiedDomain ? guessEmailPatterns(verifiedDomain, names) : [];

    await step(RECRUITER_STEPS[4]);
    signal.throwIfAborted();
    const byokContacts: FoundContact[] = [];
    if (verifiedDomain) {
      const keys = loadByokKeys(await loadSettings());
      for (const provider of BYOK_PROVIDERS) {
        const key = keys[provider.id];
        if (!key) continue;
        signal.throwIfAborted();
        const found = await provider.lookup(key, { domain: verifiedDomain }, signal);
        for (const contact of found) {
          byokContacts.push({
            name: contact.name,
            role: contact.role,
            email: contact.email,
            source: contact.source,
            confidence: contact.confidence,
            domain: contact.domain,
          });
        }
      }
    }

    const textContacts: FoundContact[] = extracted.contacts.map((c) => ({
      name: c.name,
      role: c.role,
      email: c.email,
      source: "text",
      confidence: "found",
      domain: verifiedDomain ?? domainOfEmail(c.email),
    }));

    const guessContacts: FoundContact[] = patternEmails.map((email) => ({
      name: "",
      role: "",
      email,
      source: "pattern",
      confidence: "guess",
      domain: verifiedDomain ?? "",
    }));

    const contacts = mergeContacts([...textContacts, ...byokContacts, ...guessContacts]);

    if (contacts.length > 0) {
      await saveRecruiterContacts(
        contacts.map((c) => ({
          company,
          name: c.name,
          role: c.role,
          email: c.email,
          source: c.source,
          confidence: c.confidence,
          domain: c.domain,
        })),
      );
    }

    return { contacts, domain: verifiedDomain };
  },
});

export type RecruiterContactFinderResult = z.infer<typeof recruiterContactFinderJob.result>;
