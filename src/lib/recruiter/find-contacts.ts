/**
 * Deterministic, regex-based extraction of email addresses and named contacts
 * from job posting text (Feature 5). No AI and no network requests.
 *
 * Heuristics:
 * 1. Explicit "Name <email>" pairs.
 * 2. Action phrases like "Contact Jane Doe at jane@acme.de" or "Reach out to Max Mustermann (max@acme.de)".
 * 3. Role-labelled lines like "Recruiter: Jane Doe - jane@acme.de" or "Jane Doe, Talent Acquisition".
 * 4. Standalone email addresses anywhere in the text.
 *
 * All emails are lowercased, stripped of `mailto:` and trailing punctuation,
 * deduplicated by normalised email (preferring entries that have a name/role),
 * and capped at MAX_CONTACTS.
 */

export type ExtractContact = {
  name: string;
  email: string;
  role: string;
};

export type ExtractResult = {
  contacts: ExtractContact[];
  emails: string[];
};

const MAX_CONTACTS = 25;

const NAME_PART = String.raw`[A-ZÄÖÜ][a-zäöüß'-]+(?:\s+[A-ZÄÖÜ][a-zäöüß'-]+){0,3}`;
const MULTI_NAME_PART = String.raw`[A-ZÄÖÜ][a-zäöüß'-]+(?:\s+[A-ZÄÖÜ][a-zäöüß'-]+){1,3}`;
const EMAIL_PART = String.raw`(?:mailto:)?([A-Za-z0-9][A-Za-z0-9._%+-]*@[A-Za-z0-9.-]+\.[A-Za-z]{2,})`;

const EMAIL_RE = /\b(?:mailto:)?([A-Za-z0-9][A-Za-z0-9._%+-]*@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/gi;
const NAME_ANGLE_EMAIL_RE = new RegExp(`(${MULTI_NAME_PART})\\s*<\\s*${EMAIL_PART}\\s*>`, "g");
const ACTION_CONTACT_RE = new RegExp(
  `\\b(?:[Rr]each(?:\\s+out\\s+to)?|[Cc]ontact|[Mm]ail|[Ee]mail|[Ww]rite(?:\\s+to)?|[Aa]sk|[Ss]end\\s+(?:your\\s+)?(?:application|CV|cv|resume)\\s+to)\\s+(${NAME_PART})\\s*(?:(?:at|by|via|through|on)\\s+|[:,(\\-\\u2013\\u2014]\\s*)${EMAIL_PART}`,
  "g",
);
const ROLE_EMAIL_RE = new RegExp(
  `\\b([Rr]ecruiter|[Tt]alent\\s+[Aa]cquisition(?:\\s+(?:[Pp]artner|[Mm]anager|[Ll]ead|[Ss]pecialist))?|[Hh][Rr](?:\\s+(?:[Mm]anager|[Pp]artner|[Ll]ead|[Tt]eam))?|[Hh]iring\\s+[Mm]anager|[Pp]eople\\s+(?:[Pp]artner|[Oo]perations|[Tt]eam))\\s*[:\\-\\u2013\\u2014|·]\\s*(${NAME_PART})?\\s*(?:[,(\\-\\u2013\\u2014|·:]\\s*|\\s+)${EMAIL_PART}`,
  "g",
);
const NEAR_EMAIL_NAME_RE = new RegExp(`(${MULTI_NAME_PART})\\s*(?:[,(\\-\\u2013\\u2014|]\\s*|\\s+)${EMAIL_PART}`, "g");

const NON_NAME_WORDS = new Set([
  "apply",
  "application",
  "careers",
  "company",
  "contact",
  "email",
  "hello",
  "hiring",
  "hr",
  "info",
  "jobs",
  "mail",
  "please",
  "reach",
  "recruiter",
  "recruiting",
  "send",
  "talent",
  "team",
  "the",
  "your",
]);

export function normaliseEmail(raw: string): string {
  return raw
    .trim()
    .replace(/^mailto:/i, "")
    .replace(/[.,;:)>\]"']+$/, "")
    .toLowerCase();
}

function cleanName(raw: string): string {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.length > 80) return "";
  const words = cleaned.split(" ");
  if (words.every((w) => NON_NAME_WORDS.has(w.toLowerCase()))) return "";
  return cleaned;
}

function upsertContact(map: Map<string, ExtractContact>, email: string, name: string, role: string): void {
  const norm = normaliseEmail(email);
  if (!norm || !norm.includes("@")) return;
  const existing = map.get(norm);
  if (!existing) {
    if (map.size >= MAX_CONTACTS) return;
    map.set(norm, { name: cleanName(name), email: norm, role: role.trim() });
    return;
  }
  const nextName = cleanName(name);
  if (!existing.name && nextName) existing.name = nextName;
  if (!existing.role && role.trim()) existing.role = role.trim();
}

export function extractContacts(text: string): ExtractResult {
  const byEmail = new Map<string, ExtractContact>();
  if (!text.trim()) return { contacts: [], emails: [] };

  for (const match of text.matchAll(NAME_ANGLE_EMAIL_RE)) {
    upsertContact(byEmail, match[2], match[1], "");
  }
  for (const match of text.matchAll(ROLE_EMAIL_RE)) {
    upsertContact(byEmail, match[3], match[2] ?? "", match[1]);
  }
  for (const match of text.matchAll(ACTION_CONTACT_RE)) {
    upsertContact(byEmail, match[2], match[1], "");
  }
  for (const match of text.matchAll(NEAR_EMAIL_NAME_RE)) {
    upsertContact(byEmail, match[2], match[1], "");
  }
  for (const match of text.matchAll(EMAIL_RE)) {
    upsertContact(byEmail, match[1], "", "");
  }

  const contacts = Array.from(byEmail.values());
  return {
    contacts,
    emails: contacts.map((c) => c.email),
  };
}
