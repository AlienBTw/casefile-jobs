import { citationText } from "@/lib/citation";
import { sameName } from "@/lib/profile";

// Which entry of a profile an imported one repeats. The merge and the review
// screen both ask here, so what's marked "already there" is what's merged.

/** Names that differ only in capitals or spacing are the same. */
export function sameText(a: string, b: string): boolean {
  const squash = (value: string) => value.replace(/\s+/g, " ");
  return sameName(squash(a), squash(b));
}

/** Skills and languages, by name. */
export function findNamed<T extends { name: string }>(entries: readonly T[], entry: { name: string }): T | undefined {
  return entries.find((known) => sameText(known.name, entry.name));
}

/** The row an imported entry is merged into, or the earlier entry it repeats; neither means it's new. */
export type Pair<R> = { row?: R; repeatOf?: number };

type Part = string | number | boolean | null;

const samePart = (a: Part, b: Part) => (typeof a === "string" && typeof b === "string" ? sameText(a, b) : a === b);

/**
 * Pairs a section's imported entries with the profile's rows. Only an exact
 * repeat (the same `identity`: what names it, and its dates) counts as an
 * earlier entry again. Every other entry takes a row of its own, so two stints
 * or a renewal never collapse into one: rows that are `close` (same start or
 * year) are given out first, then any that `fits`.
 */
function pair<R, E>(
  rows: readonly R[],
  entries: readonly E[],
  { fits, close, identity }: { fits: (row: R, entry: E) => boolean; close: (row: R, entry: E) => boolean; identity: (entry: E) => Part[] },
): Pair<R>[] {
  const keys = entries.map(identity);
  const pairs = keys.map((key, index): Pair<R> => {
    const first = keys.findIndex((other) => other.every((part, at) => samePart(part, key[at]!)));
    return first < index ? { repeatOf: first } : {};
  });
  const taken = new Set<R>();
  for (const wanted of [(row: R, entry: E) => fits(row, entry) && close(row, entry), fits]) {
    entries.forEach((entry, index) => {
      const result = pairs[index]!;
      if (result.row !== undefined || result.repeatOf !== undefined) return;
      const row = rows.find((known) => !taken.has(known) && wanted(known, entry));
      if (row === undefined) return;
      taken.add(row);
      result.row = row;
    });
  }
  return pairs;
}

type Dated = { startYear: number | null; startMonth: number | null; endYear: number | null; endMonth: number | null; current: boolean };
const dates = ({ startYear, startMonth, endYear, endMonth, current }: Dated) => [startYear, startMonth, endYear, endMonth, current];
const sameStart = (row: Dated, entry: Dated) => row.startYear === entry.startYear;

/** Whether two spells can be the same one: false only when both start and one ended before the other began. */
function datesMeet(a: Dated, b: Dated): boolean {
  if (a.startYear === null || b.startYear === null) return true;
  const end = (entry: Dated) => (entry.current ? Infinity : (entry.endYear ?? Infinity));
  return a.startYear <= end(b) && b.startYear <= end(a);
}

type Role = Dated & { role: string; company: string };

/** The same title at the same employer. Two separate spells there (2015–2017 and 2020 on) are two roles. */
export function pairRoles<R extends Role>(rows: readonly R[], entries: readonly Role[]): Pair<R>[] {
  return pair(rows, entries, {
    fits: (row, entry) => sameText(row.role, entry.role) && sameText(row.company, entry.company) && datesMeet(row, entry),
    close: sameStart,
    identity: (entry) => [entry.role, entry.company, ...dates(entry)],
  });
}

type Project = Dated & { name: string; link: string };

export function pairProjects<R extends Project>(rows: readonly R[], entries: readonly Project[]): Pair<R>[] {
  return pair(rows, entries, {
    fits: (row, entry) => sameText(row.name, entry.name),
    close: sameStart,
    identity: (entry) => [entry.name, entry.link, ...dates(entry)],
  });
}

type Degree = Dated & { degree: string; school: string };

export function pairDegrees<R extends Degree>(rows: readonly R[], entries: readonly Degree[]): Pair<R>[] {
  return pair(rows, entries, {
    fits: (row, entry) => sameText(row.degree, entry.degree) && sameText(row.school, entry.school),
    // A degree often has only its end year.
    close: (row, entry) => sameStart(row, entry) && row.endYear === entry.endYear,
    identity: (entry) => [entry.degree, entry.school, ...dates(entry)],
  });
}

type Certification = { name: string; issuer: string; year: number | null; month: number | null; expiryYear: number | null; expiryMonth: number | null };

export function pairCertifications<R extends Certification>(rows: readonly R[], entries: readonly Certification[]): Pair<R>[] {
  return pair(rows, entries, {
    fits: (row, entry) => sameText(row.name, entry.name),
    close: (row, entry) => row.year === entry.year,
    identity: (entry) => [entry.name, entry.issuer, entry.year, entry.month, entry.expiryYear, entry.expiryMonth],
  });
}

/**
 * Publications by their text, without bold and italics. An imported citation
 * has its asterisks escaped, so it's also read with them as marks: a stored
 * one sent back as it's written is the same one.
 */
export function pairPublications<R extends { citation: string }>(rows: readonly R[], entries: readonly { citation: string }[]): Pair<R>[] {
  return pair(rows, entries, {
    fits: (row, entry) => {
      const stored = citationText(row.citation);
      return [entry.citation, entry.citation.replaceAll("\\*", "*")].some((text) => sameText(stored, citationText(text)));
    },
    close: () => true,
    identity: (entry) => [citationText(entry.citation)],
  });
}

type Reference = { name: string; company: string; email: string; phone: string };

export function pairReferences<R extends Reference>(rows: readonly R[], entries: readonly Reference[]): Pair<R>[] {
  return pair(rows, entries, {
    fits: (row, entry) => sameText(row.name, entry.name),
    close: (row, entry) => sameText(row.company, entry.company) && sameText(row.email, entry.email),
    identity: (entry) => [entry.name, entry.company, entry.email, entry.phone],
  });
}
