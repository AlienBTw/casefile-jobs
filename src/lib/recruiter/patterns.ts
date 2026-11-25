/**
 * Common corporate email pattern guesses for a verified domain (Feature 5).
 * Purely deterministic string generation — never performs SMTP mailbox probing.
 */

const MAX_GUESSES = 16;

const GENERIC_LOCAL_PARTS = ["jobs", "careers", "recruiting", "talent", "hr"] as const;

function normalisePart(value: string): string {
  return value
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

function splitName(source: string): { first: string; last: string } | null {
  const tokens = source
    .trim()
    .split(/\s+/)
    .map(normalisePart)
    .filter(Boolean);
  if (tokens.length < 2) return null;
  const first = tokens[0];
  const last = tokens[tokens.length - 1];
  if (!first || !last) return null;
  return { first, last };
}

/**
 * Generates common email pattern guesses for `domain` from a list of contact
 * names (e.g. `["Jane Doe"]`), plus generic recruiting inboxes as fallback.
 * Deduplicated and capped at 16 addresses.
 */
export function guessEmailPatterns(domain: string, names: readonly string[]): string[] {
  const cleanDomain = domain.trim().toLowerCase().replace(/^\.+|\.+$/g, "");
  if (!cleanDomain || !cleanDomain.includes(".")) return [];

  const guesses = new Set<string>();
  const add = (local: string) => {
    if (!local || guesses.size >= MAX_GUESSES) return;
    guesses.add(`${local}@${cleanDomain}`);
  };

  for (const rawName of names) {
    const parts = splitName(rawName);
    if (!parts) continue;
    const { first, last } = parts;
    const f = first[0];
    const l = last[0];
    add(`${first}.${last}`);
    add(`${f}${last}`);
    add(`${f}.${last}`);
    add(`${first}_${last}`);
    add(`${first}${last}`);
    add(`${first}`);
    add(`${l}.${first}`);
    add(`${last}`);
  }

  for (const generic of GENERIC_LOCAL_PARTS) {
    add(generic);
  }

  return Array.from(guesses);
}
