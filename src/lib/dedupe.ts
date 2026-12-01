import { linkKey } from "@/lib/job-search/search";

// The same job on several portals (E22-6, #392): careful matching in five
// deterministic layers, cheapest first, never AI. A wrong merge hides a job
// from the user, which is worse than a duplicate, so two postings from
// different cities or companies, or for different levels or roles, are never
// the same job.

/** What a posting is compared by, stored on it (Posting.match*) so a new one is matched with one query. */
type MatchKeys = { link: string; company: string; title: string; city: string };

const LEGAL_FORMS = new Set([
  "gmbh", "ag", "se", "kg", "kgaa", "ug", "ohg", "ev", "mbh", "co", "cie",
  "inc", "incorporated", "llc", "llp", "lp", "ltd", "limited", "plc", "corp", "corporation", "company",
  "bv", "nv", "vof", "sa", "sas", "sarl", "srl", "spa", "sl", "sau", "oy", "oyj", "ab", "as", "asa", "aps", "pty", "pte", "kk",
  "group", "holding", "holdings",
]);

/** Subsidiary country/region and generic descriptor suffixes that boards often add or drop. */
const COMPANY_SUFFIXES = new Set([
  ...LEGAL_FORMS,
  "germany", "deutschland", "uk", "usa", "us", "de", "europe", "eu", "dach", "emea", "international", "global",
  "switzerland", "schweiz", "austria", "osterreich", "france", "netherlands", "spain", "italy", "poland", "canada", "australia",
  "technologies", "technology", "tech", "software", "solutions", "labs", "lab",
]);

/** Gender tags on titles: "(m/w/d)", "(f/m/x)", "(all genders)", "m/f/d", "(h/f)". */
const GENDER_TAGS = /\(\s*(?:[mwfdxhn]\s*[/|,]\s*){1,3}[mwfdxhn]\s*\)|\b(?:[mwfdxhn]\s*\/\s*){1,3}[mwfdxhn]\b|\(\s*all\s+genders?\s*\)|\(\s*gn\s*\)|\*\s*in\b/gi;

/** Canonicalize level synonyms for dedupe matching ("Sr." == "Senior", "Praktikum" == "Intern"). */
const LEVEL_SYNONYMS: Record<string, string> = {
  sr: "senior",
  jr: "junior",
  internship: "intern",
  praktikum: "intern",
  praktikant: "intern",
  praktikantin: "intern",
  einsteiger: "entry",
  berufseinsteiger: "entry",
  teamleiterin: "teamleiter",
  leiterin: "leiter",
};

/** Additional level aliases normalized only inside dedupe (preserving `titleKey` for posting-groups). */
const DEDUPE_LEVEL_ALIASES: Record<string, string> = {
  ...LEVEL_SYNONYMS,
  werkstudent: "workingstudent",
  werkstudentin: "workingstudent",
};

/** Words that say a level: postings for different levels are different jobs. */
const LEVEL_WORDS = new Set([
  "intern", "trainee", "workingstudent", "apprentice", "ausbildung",
  "junior", "entry", "graduate", "associate",
  "mid", "intermediate",
  "senior", "lead", "principal", "staff", "head", "director", "chief", "vp", "manager", "teamleiter", "leiter",
]);

/** Workplace mode tokens that appear in place strings without naming a city. */
const PLACE_MODES = new Set(["remote", "homeoffice", "home office", "anywhere", "hybrid", "onsite", "on site", "telecommute", "flexible"]);
const REMOTE_MODES = new Set(["remote", "homeoffice", "home office", "anywhere"]);

/** Common localized or variant city names mapped to a single canonical key. */
const CITY_ALIASES: Record<string, string> = {
  munchen: "munich",
  koln: "cologne",
  "frankfurt am main": "frankfurt",
  "frankfurt main": "frankfurt",
  "frankfurt a m": "frankfurt",
  wien: "vienna",
  nurnberg: "nuremberg",
  hannover: "hanover",
  braunschweig: "brunswick",
  genf: "geneva",
  geneve: "geneva",
  bale: "basel",
  berne: "bern",
  brussel: "brussels",
  bruxelles: "brussels",
  antwerpen: "antwerp",
  anvers: "antwerp",
  gent: "ghent",
  gand: "ghent",
  "den haag": "the hague",
  "s gravenhage": "the hague",
  prag: "prague",
  praha: "prague",
  warschau: "warsaw",
  warszawa: "warsaw",
  krakau: "krakow",
  mailand: "milan",
  milano: "milan",
  rom: "rome",
  roma: "rome",
  torino: "turin",
  neapel: "naples",
  napoli: "naples",
  florenz: "florence",
  firenze: "florence",
  venedig: "venice",
  venezia: "venice",
  lissabon: "lisbon",
  lisboa: "lisbon",
  kopenhagen: "copenhagen",
  kobenhavn: "copenhagen",
  goteborg: "gothenburg",
  moskau: "moscow",
  moskva: "moscow",
  athen: "athens",
  athina: "athens",
  "new york city": "new york",
  nyc: "new york",
  sf: "san francisco",
};

/** Opposing role/discipline/stack pairs that must never merge even with shared boilerplate. */
const ROLE_CONFLICTS: readonly [string, string][] = [
  ["frontend", "backend"],
  ["frontend", "fullstack"],
  ["backend", "fullstack"],
  ["ios", "android"],
  ["designer", "engineer"],
  ["designer", "developer"],
  ["design", "engineering"],
  ["product", "project"],
  ["product", "brand"],
  ["data", "frontend"],
  ["data", "backend"],
  ["data", "security"],
  ["devops", "frontend"],
  ["devops", "backend"],
  ["qa", "frontend"],
  ["qa", "backend"],
  ["qa", "developer"],
  ["mobile", "backend"],
  ["sales", "engineer"],
  ["sales", "engineering"],
  ["sales", "solutions"],
  ["marketing", "finance"],
  ["java", "python"],
  ["java", "javascript"],
  ["java", "typescript"],
  ["python", "golang"],
  ["python", "go"],
  ["react", "angular"],
  ["react", "vue"],
];

const words = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

function normalizeTitleText(title: string): string {
  return title
    .replace(GENDER_TAGS, " ")
    .replace(/\bfull[\s-]+stack\b/gi, "fullstack")
    .replace(/\bfront[\s-]+end\b/gi, "frontend")
    .replace(/\bback[\s-]+end\b/gi, "backend")
    .replace(/\bdev[\s-]+ops\b/gi, "devops")
    .replace(/\be[\s-]+commerce\b/gi, "ecommerce");
}

function canonicalTitleWords(title: string): string[] {
  return words(normalizeTitleText(title)).map((word) => LEVEL_SYNONYMS[word] ?? word);
}

function dedupeTitleWords(title: string): string[] {
  return words(normalizeTitleText(title).replace(/\bworking[\s-]+student\b/gi, "workingstudent")).map(
    (word) => DEDUPE_LEVEL_ALIASES[word] ?? word,
  );
}

/** "Zalando SE", "Acme Germany GmbH & Co. KG" and "zalando", "acme": legal, country and descriptor suffixes drop out. */
export function companyKey(company: string): string {
  const list = words(company);
  while (list.length > 1 && (COMPANY_SUFFIXES.has(list.at(-1)!) || list.at(-1) === "and")) list.pop();
  return list.join(" ");
}

/** "Senior Frontend Engineer (m/w/d)", "Sr. Front-End Engineer" and "Senior Frontend Engineer" are one title. */
export function titleKey(title: string): string {
  return canonicalTitleWords(title).join(" ");
}

/** "10115 Berlin, Germany", "Remote, Berlin", "(Remote) Berlin", "Berlin / Hybrid" and "München" -> canonical city. */
export function cityKey(place: string): string {
  const parts = place.split(/[,/•|()]| - /);
  for (const part of parts) {
    const cleaned = words(part)
      .filter((word) => !/^\d+$/.test(word))
      .join(" ");
    if (!cleaned || PLACE_MODES.has(cleaned)) continue;
    return CITY_ALIASES[cleaned] ?? cleaned;
  }
  return "";
}

/** Whether a place string mentions remote work (e.g. "Remote, Berlin" or "Homeoffice"). */
function hasRemoteMarker(place: string): boolean {
  return place
    .split(/[,/•|()]| - /)
    .some((part) => REMOTE_MODES.has(words(part).join(" ")));
}

/** Job boards and search engines: a link to one of these isn't the employer's own. */
const BOARDS = new Set([
  "linkedin", "indeed", "stepstone", "glassdoor", "monster", "xing", "adzuna", "jooble", "ziprecruiter", "careerjet", "kununu",
  "welcometothejungle", "arbeitsagentur", "freehire", "simplyhired", "jobware", "dice", "wellfound", "otta", "google", "bing",
]);

/** Whether a link goes to a job board rather than the employer (its careers site or applicant system). */
export function isBoardLink(url: string): boolean {
  try {
    const labels = new URL(url).hostname.toLowerCase().split(".");
    return labels.slice(0, -1).some((label) => BOARDS.has(label));
  } catch {
    return false;
  }
}

/** The canonical level words in a title. */
function levelsOf(title: string): string {
  return [...new Set(dedupeTitleWords(title).filter((word) => LEVEL_WORDS.has(word)))]
    .toSorted()
    .join(" ");
}

function matchKeys(posting: { url: string; company: string; title: string; place: string }): MatchKeys {
  return { link: linkKey(posting.url), company: companyKey(posting.company), title: dedupeTitleWords(posting.title).join(" "), city: cityKey(posting.place) };
}

/** How much two texts share, from 0 to 1: the overlap of their three-word runs. */
export function textOverlap(a: string, b: string): number {
  const runs = (text: string) => {
    const list = words(text.slice(0, 4000));
    const set = new Set<string>();
    for (let index = 0; index + 2 < list.length; index++) set.add(`${list[index]} ${list[index + 1]} ${list[index + 2]}`);
    return set;
  };
  const first = runs(a);
  const second = runs(b);
  if (first.size === 0 || second.size === 0) return 0;
  let shared = 0;
  for (const run of first) if (second.has(run)) shared++;
  return shared / Math.min(first.size, second.size);
}

/** How much two texts share as a word-level Jaccard similarity (0 to 1). */
export function wordJaccard(a: string, b: string): number {
  const first = new Set(words(a.slice(0, 4000)));
  const second = new Set(words(b.slice(0, 4000)));
  if (first.size === 0 || second.size === 0) return 0;
  let shared = 0;
  for (const word of first) if (second.has(word)) shared++;
  return shared / (first.size + second.size - shared);
}

function hasConflictingRole(a: Set<string>, b: Set<string>): boolean {
  return ROLE_CONFLICTS.some(
    ([x, y]) => (a.has(x) && !b.has(x) && b.has(y) && !a.has(y)) || (a.has(y) && !b.has(y) && b.has(x) && !a.has(x)),
  );
}

/** Whether every word of the shorter title is in the other, without conflicting disciplines. */
function titleWithin(a: string, b: string): boolean {
  const wordsA = new Set(a.split(" ").filter(Boolean));
  const wordsB = new Set(b.split(" ").filter(Boolean));
  if (wordsA.size === 0 || wordsB.size === 0) return false;
  if (hasConflictingRole(wordsA, wordsB)) return false;
  const [shorter, longer] = wordsA.size <= wordsB.size ? [wordsA, wordsB] : [wordsB, wordsA];
  for (const word of shorter) if (!longer.has(word)) return false;
  return true;
}

/**
 * Whether two titles are alike enough to be the same role when descriptions match:
 * strict subset, Jaccard >= 0.6, or >= 3 shared tokens (with >= 2 non-level tokens)
 * at Jaccard >= 0.5, never across conflicting disciplines.
 */
function titleAlike(a: string, b: string): boolean {
  const wordsA = new Set(a.split(" ").filter(Boolean));
  const wordsB = new Set(b.split(" ").filter(Boolean));
  if (wordsA.size === 0 || wordsB.size === 0) return false;
  if (hasConflictingRole(wordsA, wordsB)) return false;
  const [shorter, longer] = wordsA.size <= wordsB.size ? [wordsA, wordsB] : [wordsB, wordsA];
  let shared = 0;
  let nonLevelShared = 0;
  for (const word of shorter) {
    if (!longer.has(word)) continue;
    shared++;
    if (!LEVEL_WORDS.has(word)) nonLevelShared++;
  }
  if (shared === shorter.size) return true;
  const jaccard = shared / (wordsA.size + wordsB.size - shared);
  if (shared >= 2 && jaccard >= 0.6) return true;
  return shared >= 3 && nonLevelShared >= 2 && jaccard >= 0.5;
}

export type Comparable = { url: string; company: string; title: string; place: string; remote: boolean | null; description: string };

/**
 * Which layer says two postings are the same job, or null when none does
 * (layer 1, the same portal and id, is the posting's own key and never gets
 * here). Never across companies, cities, levels, or distinct roles.
 */
export function sameJob(a: Comparable, b: Comparable): 2 | 3 | 4 | 5 | null {
  const one = matchKeys(a);
  const other = matchKeys(b);
  if (!one.company || one.company !== other.company) return null;
  const cityA = one.city;
  const cityB = other.city;
  const remoteA = a.remote === true || hasRemoteMarker(a.place);
  const remoteB = b.remote === true || hasRemoteMarker(b.place);
  if (cityA && cityB && cityA !== cityB) return null;
  if ((!cityA && remoteA && cityB && b.remote === false) || (!cityB && remoteB && cityA && a.remote === false)) return null;
  if (!cityA && !cityB && ((a.remote === false && remoteB) || (b.remote === false && remoteA))) return null;
  if (levelsOf(a.title) !== levelsOf(b.title)) return null;
  const sameLocation = cityA ? cityA === cityB : !cityB && remoteA && remoteB;
  // 2: the employer's own apply link (not a job board), tracking parameters aside; strict title subset.
  if (one.link && one.link === other.link && !isBoardLink(a.url) && !isBoardLink(b.url) && titleWithin(one.title, other.title)) return 2;
  // 3: the same title in the same city (or both remote, with no city).
  if (one.title && one.title === other.title && sameLocation) return 3;
  // 4 & 5: alike title + compatible location (or missing-location fallback with high description similarity).
  if (!titleAlike(one.title, other.title)) return null;
  const wordsA = words(a.description.slice(0, 4000));
  const wordsB = words(b.description.slice(0, 4000));
  const overlap = wordsA.length >= 12 && wordsB.length >= 12 ? textOverlap(a.description, b.description) : 0;
  const jaccard = wordsA.length >= 15 && wordsB.length >= 15 ? wordJaccard(a.description, b.description) : 0;
  if (sameLocation) {
    if (overlap >= 0.6) return 4;
    if (jaccard >= 0.7) return 5;
    return null;
  }
  if (!cityA || !cityB) {
    if (overlap >= 0.75) return 4;
    if (jaccard >= 0.75) return 5;
  }
  return null;
}
