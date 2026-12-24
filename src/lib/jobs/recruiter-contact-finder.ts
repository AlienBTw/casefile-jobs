import "server-only";

import { z } from "zod";

import { logServerWarning } from "@/lib/log";
import { BYOK_PROVIDERS, loadByokKeys } from "@/lib/recruiter/byok";
import { saveRecruiterContacts } from "@/lib/recruiter/contacts-data";
import { checkMxStatus, type MxStatus, rankCompanyDomainCandidates } from "@/lib/recruiter/domain";
import { extractContacts, isIgnoredEmail, normaliseEmail } from "@/lib/recruiter/find-contacts";
import { lookUpCompanySite } from "@/lib/recruiter/site-lookup";
import { loadSettings } from "@/lib/settings-data";

import { RECRUITER_STEPS } from "./application-steps";
import { defineJob } from "./runner";

const foundContactSchema = z.object({
  name: z.string(),
  role: z.string(),
  email: z.string(),
  source: z.string(),
  sourceUrl: z.string().default(""),
  confidence: z.enum(["found", "guess"]),
  domain: z.string(),
  mxStatus: z.enum(["valid", "none", "unknown", ""]).default(""),
});

export type FoundContact = z.infer<typeof foundContactSchema>;

function domainOfEmail(email: string): string {
  const at = email.lastIndexOf("@");
  return at >= 0 ? email.slice(at + 1).toLowerCase() : "";
}

function mergeFoundContacts(items: readonly FoundContact[]): FoundContact[] {
  const byEmail = new Map<string, FoundContact>();
  for (const item of items) {
    if (item.confidence !== "found") continue;
    const email = normaliseEmail(item.email);
    if (!email || !email.includes("@") || isIgnoredEmail(email)) continue;
    const existing = byEmail.get(email);
    if (!existing) {
      byEmail.set(email, { ...item, email });
      continue;
    }
    if (!existing.name && item.name) existing.name = item.name;
    if (!existing.role && item.role) existing.role = item.role;
    if (!existing.sourceUrl && item.sourceUrl) existing.sourceUrl = item.sourceUrl;
    if (!existing.domain && item.domain) existing.domain = item.domain;
    if (!existing.mxStatus && item.mxStatus) existing.mxStatus = item.mxStatus;
  }
  return Array.from(byEmail.values());
}

function mergeGuesses(items: readonly FoundContact[], foundEmails: ReadonlySet<string>): FoundContact[] {
  const byEmail = new Map<string, FoundContact>();
  for (const item of items) {
    const email = normaliseEmail(item.email);
    if (!email || !email.includes("@") || isIgnoredEmail(email) || foundEmails.has(email) || byEmail.has(email)) continue;
    byEmail.set(email, { ...item, email, confidence: "guess" });
  }
  return Array.from(byEmail.values());
}

/**
 * Finds real recruiter and hiring contacts for a posting (Feature 5):
 * 1. Extracts published contacts and emails from the posting text.
 * 2. Ranks candidate company domains and verifies all but a typed-in one
 *    against the live website before trusting them.
 * 3. Politely scans public company pages (respecting robots.txt, SSRF guards,
 *    page caps, and 403/429 backoff) for published emails and JSON-LD contacts.
 * 4. Checks DNS MX records strictly as a confidence signal (never proof, never SMTP).
 * 5. Queries configured BYOK providers (Hunter) over public APIs.
 * Saves only published (`"found"`) contacts to `RecruiterContact`. No address
 * is ever made up here; ones Hunter inferred are returned separately as
 * unverified guesses and never saved.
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
    guesses: z.array(foundContactSchema).default([]),
    domain: z.string().nullable(),
    mxStatus: z.enum(["valid", "none", "unknown"]).default("unknown"),
    /** Says Hunter couldn't be searched, when other addresses were found without it. */
    hunterError: z.string().default(""),
  }),
  async run({ posting, company, postingUrl, domain }, { step, signal }) {
    await step(RECRUITER_STEPS[0]);
    signal.throwIfAborted();
    const extracted = extractContacts(posting);

    await step(RECRUITER_STEPS[1]);
    signal.throwIfAborted();
    const candidates = rankCompanyDomainCandidates({
      company,
      explicitDomain: domain,
      urls: postingUrl ? [postingUrl] : [],
      emails: extracted.emails,
    });

    await step(RECRUITER_STEPS[2]);
    let verifiedDomain: string | null = null;
    const rawSiteContacts: FoundContact[] = [];
    for (const candidate of candidates) {
      signal.throwIfAborted();
      const site = await lookUpCompanySite({
        domain: candidate.domain,
        company,
        requireBrandMatch: candidate.requireBrandMatch,
        origin: candidate.origin,
        signal,
      });
      if (!site.verified) continue;
      verifiedDomain = site.domain;
      for (const c of site.contacts) {
        rawSiteContacts.push({
          name: c.name,
          role: c.role,
          email: c.email,
          source: "site",
          sourceUrl: c.sourceUrl,
          confidence: "found",
          domain: c.domain,
          mxStatus: "",
        });
      }
      break;
    }

    await step(RECRUITER_STEPS[3]);
    signal.throwIfAborted();
    const mxStatus: MxStatus = verifiedDomain ? await checkMxStatus(verifiedDomain) : "unknown";

    await step(RECRUITER_STEPS[4]);
    signal.throwIfAborted();
    const byokFound: FoundContact[] = [];
    const byokGuesses: FoundContact[] = [];
    let hunterError = "";
    let hunterFailure: unknown;
    if (verifiedDomain) {
      const keys = loadByokKeys(await loadSettings());
      for (const provider of BYOK_PROVIDERS) {
        const key = keys[provider.id];
        if (!key) continue;
        signal.throwIfAborted();
        let found: Awaited<ReturnType<typeof provider.lookup>>;
        try {
          found = await provider.lookup(key, { domain: verifiedDomain }, signal);
        } catch (error) {
          // Cancelling isn't Hunter failing.
          signal.throwIfAborted();
          // Only the status is repeated: a fetch error's text could hold the request's address, with the key in it.
          const status = error instanceof Error ? /API error \((\d{3})\)/.exec(error.message)?.[1] : undefined;
          hunterError = `${provider.name} couldn't be searched${status ? ` (error ${status})` : ""}. This lookup only used the posting and the company website.`;
          hunterFailure = error;
          logServerWarning("find-recruiter-contacts", `${provider.name} lookup failed${status ? ` (${status})` : ""}`);
          continue;
        }
        for (const contact of found) {
          const item: FoundContact = {
            name: contact.name,
            role: contact.role,
            email: contact.email,
            source: contact.source,
            sourceUrl: contact.sourceUrl,
            confidence: contact.confidence,
            domain: contact.domain,
            mxStatus,
          };
          if (item.confidence === "found") {
            byokFound.push(item);
          } else {
            byokGuesses.push(item);
          }
        }
      }
    }

    let postingSourceUrl = "";
    if (postingUrl && URL.canParse(postingUrl)) {
      const protocol = new URL(postingUrl).protocol;
      if (protocol === "http:" || protocol === "https:") {
        postingSourceUrl = postingUrl;
      }
    }
    const textContacts: FoundContact[] = extracted.contacts.map((c) => {
      const emailDomain = domainOfEmail(c.email);
      return {
        name: c.name,
        role: c.role,
        email: c.email,
        source: "text",
        sourceUrl: postingSourceUrl,
        confidence: "found",
        domain: emailDomain,
        mxStatus: verifiedDomain && emailDomain === verifiedDomain ? mxStatus : "",
      };
    });

    for (const c of rawSiteContacts) {
      c.mxStatus = mxStatus;
    }

    const contacts = mergeFoundContacts([...textContacts, ...rawSiteContacts, ...byokFound]);
    const foundEmails = new Set(contacts.map((c) => c.email));

    const guesses = mergeGuesses(byokGuesses, foundEmails);
    // With nothing to show instead, the lookup fails and offers Retry.
    if (hunterFailure && contacts.length === 0) throw hunterFailure;

    if (contacts.length > 0) {
      await saveRecruiterContacts(
        contacts.map((c) => ({
          company,
          name: c.name,
          role: c.role,
          email: c.email,
          source: c.source,
          sourceUrl: c.sourceUrl,
          confidence: "found" as const,
          domain: c.domain,
          mxStatus: c.mxStatus,
        })),
      );
    }

    return { contacts, guesses, domain: verifiedDomain, mxStatus, hunterError };
  },
});

export type RecruiterContactFinderResult = z.infer<typeof recruiterContactFinderJob.result>;
