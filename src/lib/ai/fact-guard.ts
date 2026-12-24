import type { Extracted, Unit } from "@/lib/application-data";
import { citationText } from "@/lib/citation";
import { experienceMonths, formatDateRange, formatMonthYear, languageLevelLabel, type ProfileData } from "@/lib/profile";

// The fact guard (E6-6, PRD §7, §12 "zero invented facts"): after each
// generation, the names, numbers, percentages, years and credentials in the
// text are checked against what the candidate has said: the profile, their
// facts, and the years of experience the profile adds up to. What can't be
// found is stored with the unit and shown as "check this" (E8-3).
//
// The job posting is not proof of anything about the candidate: a skill or a
// number it asks for is still flagged when only the posting has it. It only
// says who the employer is, which text may name: the company, and in letters,
// emails and messages also the job's title, role, location, reference number
// and the person greeted. It's a safety net for strict mode, tuned to stay
// quiet about what's legitimately there.

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100,
};

const MONTHS_AND_DAYS = new Set(
  [
    "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
    "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec",
    "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  ],
);

// Capitalised mid-sentence, but not names.
const NOT_NAMES = new Set(["i", "i'm", "i’m", "i've", "i’ve", "i'd", "i’d", "i'll", "i’ll", "ok"]);

// Credentials said in words rather than as an acronym.
const CREDENTIAL = /\b(certified|certification|certificate|licensed|license|accredited|chartered)\b/gi;

// A number as people write it: "4,000+", "4 000", "120k", "30%", "2.5", "12".
const NUMBER = /(?<![\p{L}\p{N}])(\d{1,3}(?:[,.\u00A0\u202F ]\d{3})+|\d+(?:[.,]\d+)?)\s*(k|m)?%?(?![\p{L}\p{N}])/giu;

// A greeting up to its comma, e.g. "Dear Anna Smith": the names in it are who's written to.
const SALUTATION = /^[ \t]*(?:dear|hi|hello|hey|good (?:morning|afternoon|day)|hallo|guten tag|sehr geehrte[rs]?|liebe[rs]?|bonjour|chère?|hola|estimad[oa])(?![\p{L}])[^\n,:!]{0,60}/gimu;

// A posting's reference number, which an email is often asked to quote.
const REFERENCE = /\b(?:ref(?:erence)?|job[ -]?id|vacancy|req(?:uisition)?)\b\.?[ \t]*(?:no\.?|number|code)?[ \t]*[:#]?[ \t]*([\p{L}\p{N}/_-]*\d[\p{L}\p{N}/_-]*)/giu;

/** A number's value, whatever its formatting: "4,000+" and "4000" are the same. */
function numberValue(digits: string, suffix: string | undefined): number {
  const thousands = /^\d{1,3}(?:[,.\u00A0\u202F ]\d{3})+$/.test(digits);
  const value = thousands ? Number(digits.replace(/[^\d]/g, "")) : Number(digits.replace(",", "."));
  const scale = suffix?.toLowerCase() === "k" ? 1_000 : suffix?.toLowerCase() === "m" ? 1_000_000 : 1;
  return value * scale;
}

function numbersIn(text: string): { raw: string; value: number }[] {
  const found = [...text.matchAll(NUMBER)].map((match) => ({ raw: match[0].trim(), value: numberValue(match[1], match[2]) }));
  for (const match of text.matchAll(/\b([a-z]+)\b/gi)) {
    const value = NUMBER_WORDS[match[1].toLowerCase()];
    if (value !== undefined) found.push({ raw: match[1], value });
  }
  return found;
}

/** Text to look things up in, lowercased. */
type Lookup = { text: string; words: Set<string>; numbers: Set<number> };

/**
 * Everything a claim may be backed by; with, apart from it, the employer's
 * identity (which may be named, but proves nothing about the candidate) and
 * the posting a greeted person's name is looked for in.
 */
export type FactSources = Lookup & { employer?: Lookup & { phrases: string[]; posting: Set<string> } };

function lookup(parts: string[]): Lookup {
  const text = parts.join("\n").toLowerCase();
  return {
    text,
    words: new Set(text.match(/[\p{L}\p{N}][\p{L}\p{N}&'’.+#-]*/gu)?.map((word) => trimEnd(word, ".'’")) ?? []),
    numbers: new Set(numbersIn(text).map((number) => number.value)),
  };
}

export function factSources(parts: string[], employer: string[] = [], posting = ""): FactSources {
  const phrases = employer.map((phrase) => phrase.trim().toLowerCase()).filter(Boolean);
  return { ...lookup(parts), employer: { ...lookup(phrases), phrases, posting: lookup([posting]).words } };
}

export type GuardOptions = {
  /** A letter, email or message, which names the job it's about; a resume may only name the company. */
  correspondence?: boolean;
  /** Who it's written to, as kept: an email's "to". */
  recipient?: string;
};

/** The profile as fact sources, plus the years of experience it adds up to; the posting only says who the employer is. */
export function sourcesFor(
  profile: ProfileData,
  extracted: Extracted | null,
  posting: string,
  experienceYears?: number,
  { correspondence = false, recipient = "" }: GuardOptions = {},
  facts: string[] = [],
): FactSources {
  const { basics } = profile;
  const parts = [
    basics.name, basics.headline, basics.city, basics.country, basics.summary,
    ...profile.skills.map((skill) => skill.name),
    ...profile.languages.map((language) => `${language.name} ${languageLevelLabel(language.level)}`),
    // Bullets without their **bold** marks (#368).
    ...profile.experience.flatMap((entry) => [entry.role, entry.company, entry.location, entry.descriptor, formatDateRange(entry), citationText(entry.bullets)]),
    ...profile.projects.flatMap((entry) => [entry.name, entry.link, formatDateRange(entry), citationText(entry.bullets)]),
    ...profile.education.flatMap((entry) => [entry.degree, entry.school, formatDateRange(entry), entry.notes]),
    // So does what they're certified in, by whom and when (#293).
    ...profile.certifications.flatMap((entry) => [
      entry.name,
      entry.issuer,
      formatMonthYear(entry.year, entry.month),
      formatMonthYear(entry.expiryYear, entry.expiryMonth),
    ]),
    // The candidate's own citations back what's said about their work (#218).
    ...profile.publications.map((entry) => citationText(entry.citation)),
    // So do the sections they made (#298).
    ...profile.customSections.flatMap((section) => [
      section.title,
      ...section.items.flatMap((item) => [citationText(item.title), item.subtitle, formatDateRange(item), item.details]),
    ]),
    ...profile.references.flatMap((reference) => [reference.name, reference.relation, reference.company]),
    // What the candidate says about themselves backs claims like the rest (PRO-14).
    ...profile.facts.map((fact) => fact.text),
    ...facts,
    experienceYears === undefined ? "" : String(experienceYears),
  ];
  const employer = [
    extracted?.company,
    ...(correspondence ? [extracted?.title, extracted?.role, extracted?.location, recipient, ...[...posting.matchAll(REFERENCE)].map((match) => match[1])] : []),
  ];
  return factSources(parts, employer.map((phrase) => phrase ?? ""), correspondence ? posting : "");
}

/** `word` without any of `marks` at its end: a loop, as a pattern would be slow on a long run of them inside a word. */
function trimEnd(word: string, marks: string): string {
  let end = word.length;
  while (end > 0 && marks.includes(word[end - 1])) end--;
  return word.slice(0, end);
}

/** Where sentences start: capitals there are grammar, not names. */
function sentenceStarts(text: string): Set<number> {
  const starts = new Set<number>([0]);
  // Trimmed: blank lines at the end, which models sometimes write by the thousand, would make this search slow.
  for (const match of text.trimEnd().matchAll(/(?:[.!?:;]["”’)]?\s+|\n)\s*(?:[-*•·]\s+)?(?=\S)/g)) starts.add(match.index + match[0].length);
  return starts;
}

/** The words of `text`'s greetings that the posting has too: the contact it names. */
function greeted(text: string, posting: Set<string>): string[] {
  return [...text.matchAll(SALUTATION)].flatMap((match) => [...lookup([match[0]]).words].filter((word) => posting.has(word)));
}

/**
 * What in `text` the sources don't back: names and acronyms, numbers
 * (including years and percentages) and credentials, in order, once each.
 * `greetings` is more of the same document, whose greeting names who it's to.
 */
export function unverifiedFacts(text: string, sources: FactSources, greetings = ""): string[] {
  const flags: string[] = [];
  const flag = (value: string) => {
    if (!flags.includes(value)) flags.push(value);
  };
  const { employer } = sources;
  const contacts = new Set(employer ? greeted(`${greetings}\n${text}`, employer.posting) : []);
  const has = (source: Lookup, word: string) => source.words.has(word) || source.text.includes(word);

  // Names: capitalised words that don't start a sentence, and acronyms anywhere.
  const starts = sentenceStarts(text);
  for (const match of text.matchAll(/[\p{Lu}][\p{L}\p{N}&'’+#-]*/gu)) {
    const word = trimEnd(match[0].replace(/['’]s$/, ""), "-'’");
    const lower = word.toLowerCase();
    // Two capitals or more (PhD, MBA, UX) mark an acronym or credential, even at a sentence's start.
    const acronym = (word.match(/\p{Lu}/gu)?.length ?? 0) >= 2;
    if (starts.has(match.index) && !acronym) continue;
    if (NOT_NAMES.has(lower) || MONTHS_AND_DAYS.has(lower)) continue;
    if (has(sources, lower) || contacts.has(lower) || (employer && has(employer, lower))) continue;
    flag(word);
  }

  // Numbers, years and percentages, however they're formatted.
  for (const number of numbersIn(text)) {
    if (sources.numbers.has(number.value) || employer?.numbers.has(number.value)) continue;
    // "one of the…", "a single…" aren't claims.
    if (/^[a-z]+$/i.test(number.raw) && number.value <= 2) continue;
    flag(number.raw);
  }

  // Credentials in words: "certified", "licensed"… The job's own title may have one, but only quoted whole.
  const claims = (employer?.phrases ?? []).reduce((rest, phrase) => rest.replaceAll(phrase, " "), text.toLowerCase());
  for (const match of text.matchAll(CREDENTIAL)) {
    const word = match[1].toLowerCase();
    if (claims.includes(word) && !sources.text.includes(word.slice(0, 7))) flag(match[1]);
  }
  return flags;
}

/**
 * Checks each unit and notes what couldn't be backed on the unit itself.
 * Units built from the profile in code (skills, languages, the sign-off)
 * aren't checked. `document` is the whole they're from, when it's more than them.
 */
export function guardUnits(units: Unit[], sources: FactSources, document: readonly { text: string }[] = units): Unit[] {
  // A letter's greeting is its own unit: who it greets may be named in the paragraphs too.
  const greetings = document.map((unit) => unit.text).join("\n");
  return units.map(({ id, label, text, serves }) => {
    // Which requirements it serves (E30-4) stays; a new guard replaces an old one.
    const unit = { id, label, text, ...(serves ? { serves } : {}) };
    if (["skills", "languages", "sign-off"].includes(id)) return unit;
    const unverified = unverifiedFacts(text, sources, greetings);
    return unverified.length > 0 ? { ...unit, unverified } : unit;
  });
}

/** The sources for checking a generation for this profile and job, and the facts given for the application (APP-15). */
export function guardSources(
  profile: ProfileData,
  extracted: Extracted | null,
  posting: string,
  facts: string[] = [],
  options: GuardOptions = {},
  today = new Date(),
): FactSources {
  return sourcesFor(profile, extracted, posting, Math.floor(experienceMonths(profile, today) / 12), options, facts);
}
