/**
 * Display helpers for recruiter and hiring contacts (Feature 5).
 * Keeps stored contact data minimal while labelling role/general inboxes clearly.
 */

const GENERAL_INBOX_LOCAL_PARTS = new Set([
  "admin",
  "apply",
  "application",
  "applications",
  "career",
  "careers",
  "contact",
  "contacts",
  "cv",
  "enquiries",
  "hello",
  "hiring",
  "hr",
  "humanresources",
  "info",
  "inquiries",
  "job",
  "jobs",
  "mail",
  "noreply",
  "no-reply",
  "office",
  "people",
  "peopleops",
  "recruiter",
  "recruiting",
  "recruitment",
  "resume",
  "support",
  "talent",
  "talentacquisition",
  "team",
]);

const NON_PERSON_NAME_WORDS = new Set([
  ...GENERAL_INBOX_LOCAL_PARTS,
  "acquisition",
  "company",
  "department",
  "general",
  "human",
  "inbox",
  "operations",
  "ops",
  "resources",
  "staffing",
]);

function normalizeLocalPart(localPart: string): string {
  return localPart.trim().toLowerCase().replace(/[._+-]+/g, "");
}

function hasRealPersonName(name: string): boolean {
  const cleaned = name.replace(/\s+/g, " ").trim();
  if (!cleaned) return false;
  const words = cleaned
    .toLowerCase()
    .split(/[\s._-]+/)
    .filter(Boolean);
  if (words.length === 0) return false;
  return !words.every((w) => NON_PERSON_NAME_WORDS.has(w));
}

export function isGeneralInboxEmail(email: string): boolean {
  const at = email.indexOf("@");
  const local = (at >= 0 ? email.slice(0, at) : email).trim().toLowerCase();
  if (!local) return false;
  if (GENERAL_INBOX_LOCAL_PARTS.has(local)) return true;
  return GENERAL_INBOX_LOCAL_PARTS.has(normalizeLocalPart(local));
}

/**
 * Returns the display name for a recruiter contact.
 * Preserves real person names, labels role/general inboxes without a real
 * person name as "General inbox", and falls back to the mailbox local part
 * for unnamed personal addresses.
 */
export function contactDisplayName(contact: { name: string; email: string }): string {
  const trimmedName = contact.name.trim();
  if (hasRealPersonName(trimmedName)) {
    return trimmedName;
  }
  if (isGeneralInboxEmail(contact.email)) {
    return "General inbox";
  }
  const localPart = contact.email.split("@")[0]?.trim();
  return localPart || "Hiring contact";
}
