import { z } from "zod";

export const MAX_EXCLUDE_TERMS = 25;
export const MAX_EXCLUDE_TERM_LENGTH = 50;
export const MAX_EXCLUDE_TOTAL_LENGTH = 1000;

export type ExcludablePosting = {
  title: string;
  company: string;
  place: string;
  description: string;
};

const HAS_ALNUM = /[\p{L}\p{N}]/u;
const NON_TOKEN_CHARS = /[^\p{L}\p{N}+#.]+/gu;

function normalizeText(value: string): string {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase();
}

/**
 * Splits text into symbol-preserving chunks (keeping `+`, `#`, and `.` inside/leading
 * tech tokens like `C++`, `C#`, `.NET`, `Node.js`), while stripping sentence dots and
 * multi-dot ellipses so `"salary..net"` never turns into `".net"`.
 */
function rawChunks(value: string): string[] {
  const cleaned = normalizeText(value).replace(/\.{2,}/g, " ");
  const chunks: string[] = [];
  for (const part of cleaned.split(NON_TOKEN_CHARS)) {
    const trimmed = part.replace(/\.+$/, "").replace(/^[+#]+/, "");
    if (trimmed && HAS_ALNUM.test(trimmed)) chunks.push(trimmed);
  }
  return chunks;
}

/** Tokenizes an exclude term or phrase into its exact contiguous token sequence. */
export function tokenizeExcludeTerm(term: string): string[] {
  return rawChunks(term);
}

/**
 * Builds per-position token sets for posting text so:
 * - `.NET` / `ASP.NET` / `C#.NET` match `.net`, while `net salary` and `internet` do not;
 * - `Node.js` matches both `node.js` and `node`, while `Node` only matches `node`;
 * - `C++` and `C#` stay distinct from `C` and from each other.
 */
function tokenSetsOfText(value: string): Set<string>[] {
  const chunks = rawChunks(value);
  return chunks.map((chunk) => {
    const tokens = new Set<string>([chunk]);
    if (!chunk.includes(".")) return tokens;
    if (chunk.startsWith(".")) {
      const parts = chunk.slice(1).split(".").filter(Boolean);
      for (let index = 0; index < parts.length; index++) {
        tokens.add(`.${parts[index]}`);
        tokens.add(`.${parts.slice(index).join(".")}`);
      }
      return tokens;
    }
    const parts = chunk.split(".").filter(Boolean);
    if (parts.length > 0) tokens.add(parts[0]);
    for (let index = 1; index < parts.length; index++) {
      tokens.add(parts.slice(0, index + 1).join("."));
      tokens.add(`.${parts[index]}`);
      tokens.add(`.${parts.slice(index).join(".")}`);
    }
    return tokens;
  });
}

function hasContiguousTokens(haystack: readonly Set<string>[], needle: readonly string[]): boolean {
  if (needle.length === 0 || haystack.length < needle.length) return false;
  const limit = haystack.length - needle.length;
  outer: for (let start = 0; start <= limit; start++) {
    for (let offset = 0; offset < needle.length; offset++) {
      if (!haystack[start + offset].has(needle[offset])) continue outer;
    }
    return true;
  }
  return false;
}

/** Pre-tokenizes exclude terms for repeated matching across many postings. */
export function compileExcludes(terms: readonly string[]): string[][] {
  const compiled: string[][] = [];
  for (const term of terms) {
    const tokens = tokenizeExcludeTerm(term);
    if (tokens.length > 0) compiled.push(tokens);
  }
  return compiled;
}

function isCompiled(value: readonly string[] | readonly (readonly string[])[]): value is readonly (readonly string[])[] {
  return value.length > 0 && Array.isArray(value[0]);
}

/**
 * Returns true if any exclude term/phrase appears as a whole token or contiguous
 * token sequence in the posting's title, company, place, or description.
 */
export function matchesExcluded(
  posting: ExcludablePosting,
  termsOrCompiled: readonly string[] | readonly (readonly string[])[],
): boolean {
  if (termsOrCompiled.length === 0) return false;
  const compiled = isCompiled(termsOrCompiled) ? termsOrCompiled : compileExcludes(termsOrCompiled);
  if (compiled.length === 0) return false;
  const fields = [posting.title, posting.company, posting.place, posting.description];
  for (const field of fields) {
    if (!field) continue;
    const tokens = tokenSetsOfText(field);
    if (tokens.length === 0) continue;
    for (const needle of compiled) {
      if (hasContiguousTokens(tokens, needle)) return true;
    }
  }
  return false;
}

/** Filters out excluded postings and returns both the kept list and the filtered count. */
export function filterExcludedPostings<T extends ExcludablePosting>(
  postings: readonly T[],
  terms: readonly string[],
): { kept: T[]; filtered: number } {
  const compiled = compileExcludes(terms);
  if (compiled.length === 0) return { kept: [...postings], filtered: 0 };
  const kept: T[] = [];
  let filtered = 0;
  for (const posting of postings) {
    if (matchesExcluded(posting, compiled)) filtered++;
    else kept.push(posting);
  }
  return { kept, filtered };
}

/**
 * Validates, trims, normalizes whitespace, and case-insensitively deduplicates exclude terms.
 * Enforces max 25 terms, max 50 chars per term, and max 1,000 chars total.
 */
export function validateExcludeKeywords(raw: readonly string[]): { ok: true; terms: string[] } | { ok: false; error: string } {
  if (raw.length > MAX_EXCLUDE_TERMS) {
    return { ok: false, error: `Use at most ${MAX_EXCLUDE_TERMS} exclude keywords. Remove extra terms and try again.` };
  }
  const seen = new Set<string>();
  const terms: string[] = [];
  let totalChars = 0;
  for (const item of raw) {
    const normalized = item.trim().replace(/\s+/g, " ");
    if (!normalized) {
      return { ok: false, error: "Exclude keywords cannot be empty. Remove blank entries or enter a word or phrase." };
    }
    if (normalized.length > MAX_EXCLUDE_TERM_LENGTH) {
      return { ok: false, error: `Each exclude keyword can be at most ${MAX_EXCLUDE_TERM_LENGTH} characters. Shorten it and try again.` };
    }
    if (tokenizeExcludeTerm(normalized).length === 0) {
      return { ok: false, error: "Exclude keywords must include a letter or number. Edit or remove invalid entries." };
    }
    const key = normalized.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    totalChars += normalized.length;
    if (totalChars > MAX_EXCLUDE_TOTAL_LENGTH) {
      return { ok: false, error: `Exclude keywords can total at most ${MAX_EXCLUDE_TOTAL_LENGTH.toLocaleString("en-US")} characters. Shorten or remove some terms.` };
    }
    terms.push(normalized);
  }
  return { ok: true, terms };
}

export const excludeKeywordsSchema = z.array(z.string()).transform((raw, ctx) => {
  const validated = validateExcludeKeywords(raw);
  if (!validated.ok) {
    ctx.addIssue({ code: "custom", message: validated.error });
    return z.NEVER;
  }
  return validated.terms;
});

/**
 * Parses comma- or newline-separated exclude input (never splitting by spaces so
 * multi-word phrases like `senior manager` stay intact) and merges with existing terms.
 */
export function parseExcludeInput(
  input: string,
  existing: readonly string[] = [],
): { ok: true; terms: string[] } | { ok: false; error: string } {
  if (input.trim() === "") {
    return { ok: false, error: "Exclude keywords cannot be empty. Enter a word or phrase." };
  }
  const segments = input
    .split(/[,\r\n]+/)
    .map((segment) => segment.trim().replace(/\s+/g, " "))
    .filter((segment) => segment.length > 0);
  if (segments.length === 0) {
    return { ok: false, error: "Exclude keywords cannot be empty. Enter a word or phrase." };
  }
  return validateExcludeKeywords([...existing, ...segments]);
}

/** Lenient parser for URL search parameters (`?not=...` or `?exclude=...`). */
export function parseExcludeParam(value: string | string[] | undefined): string[] {
  if (value === undefined) return [];
  const rawList = Array.isArray(value) ? value : [value];
  const seen = new Set<string>();
  const terms: string[] = [];
  let totalChars = 0;
  for (const entry of rawList) {
    for (const part of entry.split(",")) {
      const normalized = part.trim().replace(/\s+/g, " ");
      if (!normalized || normalized.length > MAX_EXCLUDE_TERM_LENGTH) continue;
      if (tokenizeExcludeTerm(normalized).length === 0) continue;
      const key = normalized.toLocaleLowerCase();
      if (seen.has(key)) continue;
      if (terms.length >= MAX_EXCLUDE_TERMS) return terms;
      if (totalChars + normalized.length > MAX_EXCLUDE_TOTAL_LENGTH) continue;
      seen.add(key);
      totalChars += normalized.length;
      terms.push(normalized);
    }
  }
  return terms;
}
