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

type ExtractContact = {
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

/** Words that show a capitalised phrase is a heading, a job title or a sign-off, not someone's name. */
const NON_NAME_WORDS = new Set(
  (
    "a acquisition and apply application applications bewerbung career careers center centre click company consultant contact cv " +
    "department designer developer director email e-mail engineer enquiries follow for general get hello here hiring hr human info " +
    "inquiries job jobs join junior karriere kind kontakt lead learn mail manager me meet more my now of office officer online open " +
    "operations opportunities or our partner people personal please position positions questions reach read recruiter recruiting " +
    "recruitment regards resources send senior specialist support talent team the to today us view we with write your " +
    "ansprechpartner ansprechpartnerin das der die ihr ihre personalabteilung sie unser unsere"
  ).split(" "),
);

/** Addresses that are never someone to write to about a job: images, examples, support and legal desks. */
const IGNORED_EMAIL_RE =
  /\.(png|jpe?g|gif|svg|webp|css|js)$|@(example|sentry|wixpress|sentry-next|domain|email)\.|^(no-?reply|donotreply|mailer-daemon|privacy|dpo|gdpr|datenschutz|abuse|legal|security|dmca|unsubscribe|support|help|billing|invoices?|accounts?|sales|press|media|partners?|marketing)@/i;

export function isIgnoredEmail(email: string): boolean {
  return IGNORED_EMAIL_RE.test(email);
}

export function normaliseEmail(raw: string): string {
  return raw
    .trim()
    .replace(/^mailto:/i, "")
    .replace(/[.,;:)>\]"']+$/, "")
    .toLowerCase();
}

/** `raw` when it reads like a person's name, else "". One non-name word ("Our Team") rules it out. */
export function cleanName(raw: string): string {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.length > 80) return "";
  const words = cleaned.split(" ");
  if (words.length > 4 || words.some((w) => NON_NAME_WORDS.has(w.toLowerCase()))) return "";
  return cleaned;
}

function fold(text: string): string {
  return text
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "");
}

/**
 * Whether the mailbox is spelled like the name (jane.doe@, jdoe@). Text that
 * only stands next to an address needs this to count as its owner's name.
 */
export function nameMatchesEmail(name: string, email: string): boolean {
  const local = fold(email.split("@")[0] ?? "").replace(/[^a-z]/g, "");
  return fold(name)
    .split(/[^a-z]+/)
    .some((word) => word.length > 0 && (word === local || (word.length >= 3 && local.includes(word))));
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
    // Mere adjacency: "Berlin Office jobs@…" names nobody.
    upsertContact(byEmail, match[2], nameMatchesEmail(match[1], normaliseEmail(match[2])) ? match[1] : "", "");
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
