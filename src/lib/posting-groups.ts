import { companyKey, titleKey } from "@/lib/dedupe";
import { extractedSchema } from "@/lib/application-data";
import { breakdownOf } from "@/lib/fit";

/**
 * Deterministic cross-company role grouping (Feature C).
 *
 * Unlike `sameJob` in src/lib/dedupe.ts (which merges duplicate listings of the
 * exact same vacancy at the same company and city), role grouping clusters
 * comparable offers ACROSS DIFFERENT COMPANIES and cities so the user can reuse
 * one tailored resume across similar applications.
 *
 * Two levels of it: `suggestOfferGroups` offers ideas on the Resume groups
 * screen, and the stricter `autoGroupOffers` decides which scored listings get
 * one resume between them when their drafts are prepared.
 */

export type SeniorityLevel = "intern" | "junior" | "mid" | "senior" | "lead";

export type GroupableOffer = {
  id: string;
  kind: "posting" | "application";
  title: string;
  company: string;
  place?: string;
  profileId: string | null;
  skills: string[];
  requirements: string[];
  description?: string;
  /** What it asks for that the profile was found not to cover. */
  uncovered?: string[];
  /** The language its documents would be written in, when that follows the posting. */
  language?: string;
};

export type OfferSimilarity = {
  score: number;
  titleSimilarity: number;
  requirementsSimilarity: number;
  sharedSkills: string[];
  reason: string;
};

export type OfferGroupSuggestion = {
  key: string;
  suggestedName: string;
  profileId: string | null;
  members: GroupableOffer[];
  overlapScore: number;
  sharedSkills: string[];
  reason: string;
};

export type SuggestedOfferMatch = {
  offer: GroupableOffer;
  score: number;
  sharedSkills: string[];
  reason: string;
};

const INTERN_WORDS = new Set([
  "intern",
  "internship",
  "trainee",
  "praktikum",
  "praktikant",
  "praktikantin",
  "werkstudent",
  "werkstudentin",
  "apprentice",
  "ausbildung",
]);

const JUNIOR_WORDS = new Set(["junior", "jr", "entry", "graduate", "grad", "associate", "einsteiger"]);
const MID_WORDS = new Set(["mid", "midlevel", "intermediate", "regular"]);
const SENIOR_WORDS = new Set(["senior", "sr"]);
const LEAD_WORDS = new Set([
  "lead",
  "staff",
  "principal",
  "architect",
  "head",
  "director",
  "vp",
  "chief",
  "manager",
  "teamleiter",
  "leiter",
  "cto",
  "cpo",
]);

const ALL_LEVEL_WORDS = new Set([
  ...INTERN_WORDS,
  ...JUNIOR_WORDS,
  ...MID_WORDS,
  ...SENIOR_WORDS,
  ...LEAD_WORDS,
  "level",
]);

const FILLER_WORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "of",
  "for",
  "in",
  "on",
  "at",
  "with",
  "to",
  "remote",
  "hybrid",
  "onsite",
  "full",
  "time",
  "part",
  "contract",
  "permanent",
  "team",
  "department",
  "homeoffice",
  "home",
  "office",
]);

const GENERIC_TITLE_WORDS = new Set(["engineer", "developer", "specialist", "analyst", "consultant", "coordinator", "associate", "manager"]);

const SYNONYM_MAP: Record<string, string[]> = {
  developer: ["engineer"],
  dev: ["engineer"],
  eng: ["engineer"],
  swe: ["software", "engineer"],
  genai: ["ai"],
  llm: ["ai"],
  fe: ["frontend"],
  be: ["backend"],
  fullstack: ["full", "stack"],
  qa: ["quality", "assurance"],
  pm: ["product", "manager"],
};

const REQ_STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "of",
  "for",
  "in",
  "on",
  "at",
  "with",
  "to",
  "as",
  "by",
  "from",
  "is",
  "are",
  "be",
  "years",
  "year",
  "yrs",
  "plus",
  "experience",
  "knowledge",
  "understanding",
  "familiarity",
  "proficiency",
  "strong",
  "solid",
  "good",
  "excellent",
  "ability",
  "skills",
  "skill",
  "using",
  "working",
  "building",
  "developing",
  "production",
  "systems",
  "applications",
  "tools",
  "modern",
  "degree",
  "computer",
  "science",
  "related",
  "field",
  "required",
  "preferred",
  "nice",
  "have",
  "must",
]);

/** Extracts the canonical seniority bucket from a role title. */
export function extractSeniority(title: string): SeniorityLevel | null {
  const tokens = titleKey(title).split(" ").filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "working" && tokens[i + 1] === "student") return "intern";
    if (INTERN_WORDS.has(token)) return "intern";
  }
  for (const token of tokens) {
    if (LEAD_WORDS.has(token)) return "lead";
  }
  for (const token of tokens) {
    if (SENIOR_WORDS.has(token)) return "senior";
  }
  for (const token of tokens) {
    if (JUNIOR_WORDS.has(token)) return "junior";
  }
  for (const token of tokens) {
    if (MID_WORDS.has(token)) return "mid";
  }
  return null;
}

/** Whether two seniority buckets are compatible for sharing one resume. */
export function compatibleSeniority(a: SeniorityLevel | null, b: SeniorityLevel | null): boolean {
  if (a === b) return true;
  if (a === null) return b === "mid";
  if (b === null) return a === "mid";
  return false;
}

/** Normalized core role tokens (without seniority or filler words, with safe synonyms). */
export function coreTitleTokens(title: string): string[] {
  const raw = titleKey(title).split(" ").filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const token = raw[i];
    if (token === "working" && raw[i + 1] === "student") {
      i++;
      continue;
    }
    if (ALL_LEVEL_WORDS.has(token) || FILLER_WORDS.has(token)) continue;
    const mapped = SYNONYM_MAP[token] ?? germanRole(token);
    if (mapped) out.push(...mapped);
    else out.push(token);
  }
  return [...new Set(out)];
}

const GERMAN_PREFIXES: Record<string, string> = { daten: "data", anwendung: "software", anwendungs: "software" };

/** "Softwareentwicklerin" → software engineer, so German and English titles for one role match. */
function germanRole(token: string): string[] | undefined {
  const match = /^(.*?)-?(entwickler(?:in)?|entwicklung|ingenieur(?:in)?|analyst(?:in)?)$/.exec(token);
  if (!match || token === "analyst") return undefined;
  const [, prefix, role] = match;
  return [...(prefix ? [GERMAN_PREFIXES[prefix] ?? prefix] : []), role.startsWith("analyst") ? "analyst" : "engineer"];
}

function jaccardSets(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const item of a) if (b.has(item)) shared++;
  return shared / (a.size + b.size - shared);
}

/** Title similarity in [0, 1] after seniority/filler stripping and synonym canonicalization. */
export function titleSimilarity(titleA: string, titleB: string): number {
  const listA = coreTitleTokens(titleA);
  const listB = coreTitleTokens(titleB);
  if (listA.length === 0 || listB.length === 0) return 0;
  const setA = new Set(listA);
  const setB = new Set(listB);
  const jaccard = jaccardSets(setA, setB);
  if (jaccard === 1) {
    if (setA.size === 1 && GENERIC_TITLE_WORDS.has(listA[0])) return 0.65;
    return 1;
  }
  const [shorter, longer] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  let subset = true;
  for (const token of shorter) {
    if (!longer.has(token)) {
      subset = false;
      break;
    }
  }
  if (subset && shorter.size >= 2) return Math.max(0.85, jaccard);
  if (setA.size === 1 && setB.size === 1) return 0;
  return jaccard;
}

/** Normalizes a technical skill or requirement token while keeping C++, C#, .NET, Node.js distinct. */
function normalizeTechTokens(text: string, stopwords: ReadonlySet<string> = REQ_STOPWORDS): { key: string; label: string }[] {
  const cleaned = text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/([a-z0-9])\+\+/gi, "$1plusplus")
    .replace(/([a-z0-9])#/gi, "$1sharp")
    .replace(/(^|[\s(/,;])\.net\b/gi, "$1dotnet")
    .replace(/\bnode\.js\b/gi, "nodejs")
    .replace(/\bnext\.js\b/gi, "nextjs")
    .replace(/\bvue\.js\b/gi, "vuejs")
    .replace(/\breact\.js\b/gi, "react");

  const tokens = cleaned
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter((token) => token.length >= 2 && !stopwords.has(token) && !/^\d+$/.test(token));

  const formatLabel = (key: string) => {
    if (key.endsWith("plusplus")) return `${key.slice(0, -8).toUpperCase()}++`;
    if (key.endsWith("sharp")) return `${key.slice(0, -5).toUpperCase()}#`;
    if (key === "dotnet") return ".NET";
    if (key === "nodejs") return "Node.js";
    if (key === "nextjs") return "Next.js";
    if (key === "vuejs") return "Vue.js";
    return key;
  };

  return tokens.map((key) => ({ key, label: formatLabel(key) }));
}

/** Words that don't change what a requirement says: grammar, and how a posting talks about itself. */
const SAYS_NOTHING = new Set(
  (
    "the a an and or of for in on at with to as by from is are be it its this that do does has have " +
    "we you your our us they their who what how ll re ve will would can " +
    "hiring looking seeking join someone role position job company based " +
    "experience knowledge understanding familiarity proficiency ability skill skills strong solid good excellent " +
    "years year yrs plus required preferred nice must " +
    "und oder der die das den dem ein eine einen einer mit fur von zu im als dich du wir sie ihr dein deine unser unsere bei sowie suchen sucht"
  ).split(" "),
);

/** How a posting introduces itself, as in "We're hiring a …". */
const ANNOUNCES = /\b(?:hiring|looking|seeking|join|role|position|we|sucht|suchen)\b/i;

const HEADING =
  /^(?:what you(?:['’]?ll| will)? (?:do|be doing|bring|need|get|have)|what we(?:['’]re| are)? (?:looking for|offer|expect)|who you are|about (?:you|us|the (?:role|job|team|company))|(?:your|the|our) (?:profile|role|tasks?|mission|offer|responsibilities)|(?:(?:minimum|preferred|basic|required|key) )?(?:requirements|qualifications|responsibilities|benefits|skills)|nice[- ]to[- ]haves?|must[- ]haves?|perks (?:&|and) benefits|job description|(?:our )?tech stack|(?:deine?|ihre?) (?:aufgaben|profil|qualifikationen|benefits|mission)(?: bei uns)?|das zeichnet (?:dich|sie) aus|unser angebot|das bringst du mit|das bringen sie mit|was (?:du mitbringst|sie mitbringen|dich erwartet|sie erwartet|wir (?:dir )?bieten)|das (?:erwartet (?:dich|sie)|bieten wir(?: dir| ihnen)?)|wer du bist|wir bieten(?: dir| ihnen)?|über uns|anforderungen|qualifikationen)\W*$/i;

/** Whether a line is a section heading by its wording, in English or German, with or without Markdown's "#". */
export function isHeading(text: string): boolean {
  return HEADING.test(text.trim().replace(/^#+\s*/, ""));
}

/** A posting saying it is hiring; narrower than ANNOUNCES, whose "role" and "position" turn up in requirements. */
const HIRES = /\b(?:hiring|looking for|seeking|join(?:ing)?|sucht|suchen)\b/i;

/**
 * The only words an announcement may add to the company, title and place.
 * Kept apart from SAYS_NOTHING: "skills" or "experience" make a line a requirement.
 * So does where the work is done ("who is based in Munich", "onsite", "vor Ort"),
 * so no word for that, and no "who", is listed.
 */
const ANNOUNCEMENT_WORDS = new Set(
  (
    "the a an and of for in on at to as is are be we re you your our us its " +
    "hiring looking seeking join joining someone now currently immediately position role job company team " +
    "all genders gmbh mbh ag se inc ltd llc kg co " +
    "und der die das den dem ein eine einen einer als dich du wir sie ihr dein deine unser unsere im zur zum fur " +
    "ab sofort suchen sucht stelle verstarkung"
  ).split(" "),
);

/** Words for where the work is done: a title or place naming one doesn't make "…, remote" bare. */
const WORKPLACE_WORDS = new Set(["remote", "hybrid", "onsite", "site", "homeoffice"]);

/** Told apart by its wording, as "office" can also be the role: "Office Manager". */
const AT_THE_OFFICE = /\b(?:in|from|at)[- ](?:(?:the|our) )?(?:[\p{L}-]+ )?office\b|\bim büro\b/iu;

/** Asks for something even in the title's own words, as in "User Experience Designer … with experience". */
const ASKS_FOR = /\d|experience|skill|knowledge|proficien|degree|fluen|speak|sprach|kenntnis|erfahr|abschluss|studium/i;

/**
 * Whether a line only says who is hiring for what, as in "Acme is hiring a
 * Product Designer.". When in doubt it isn't: a kept line costs little, a lost
 * requirement much. So the whole role must be named, not just a skill from the
 * title ("Looking for React Native" for a React Native Developer).
 */
export function onlyAnnounces(text: string, about: { title: string; company: string; place: string }): boolean {
  if (!HIRES.test(text)) return false;
  const rest = withoutCompanyNames(text, [about.company], " ");
  if (ASKS_FOR.test(rest) || AT_THE_OFFICE.test(rest)) return false;
  const said = new Set(coreTitleTokens(rest));
  if (!coreTitleTokens(about.title).every((word) => ANNOUNCEMENT_WORDS.has(word) || said.has(word))) return false;
  const known = new Set([...meaningOf(about.title), ...meaningOf(about.place)].filter((word) => !WORKPLACE_WORDS.has(word)));
  return meaningOf(rest, ANNOUNCEMENT_WORDS).every((word) => known.has(word));
}

/** The words that carry a requirement's meaning, in order; "C" and "R" are languages. */
function meaningOf(text: string, stopwords: ReadonlySet<string> = SAYS_NOTHING): string[] {
  return text
    .split(/\s+/)
    .flatMap((word) => (/^[cr][,.;)]?$/i.test(word) ? [word[0].toLowerCase()] : normalizeTechTokens(word, stopwords).map((token) => token.key)));
}

/** The same for two requirements that say the same thing. Numbers count: 3 years isn't 5. */
function sayingKey(text: string): string {
  return [...new Set([...meaningOf(text), ...(text.match(/\d+/g) ?? [])])].sort().join(" ");
}

const BULLET_LINE = /^\s*(?:[-*•·▪◦●‣–—✓✔→]|\d{1,2}[.)])\s+/u;

/** Short lines that introduce a list in the description, whatever their wording. */
function headingsOf(description = ""): Set<string> {
  const lines = description.split("\n").filter((line) => line.trim());
  return new Set(
    lines.flatMap((line, index) => {
      const text = line.trim();
      const introduces = !BULLET_LINE.test(line) && BULLET_LINE.test(lines[index + 1] ?? "") && !/[.!?;,]$/.test(text) && text.split(/\s+/).length <= 6;
      return introduces ? [text.toLowerCase()] : [];
    }),
  );
}

/**
 * Whether a line or skill asks for something. A score has one "requirement"
 * per line of the posting, so headings and "Acme is hiring a …" are among
 * them; so is anything that only names the role or the place.
 */
function asksSomething(text: string, offer: GroupableOffer, headings: ReadonlySet<string>): boolean {
  const line = text.trim();
  if (isHeading(line) || headings.has(line.toLowerCase())) return false;
  const place = new Set([...meaningOf(offer.place ?? ""), "remote", "hybrid", "onsite"]);
  const words = meaningOf(withoutCompanyNames(line, [offer.company], " ")).filter((word) => !place.has(word));
  if (words.length === 0) return false;
  const title = new Set(meaningOf(offer.title));
  if (!words.every((word) => title.has(word))) return true;
  const role = coreTitleTokens(offer.title);
  return !ANNOUNCES.test(line) && !(role.length > 1 && words.length >= role.length);
}

// Every pair of listings is compared, so each one is tokenised once.
const tokenMaps = new WeakMap<object, Map<string, string>>();

/** The words two listings' requirement similarity is measured on. */
function requirementTokenMap(offer: GroupableOffer): Map<string, string> {
  const known = tokenMaps.get(offer);
  if (known) return known;
  const map = new Map<string, string>();
  tokenMaps.set(offer, map);
  for (const skill of offer.skills) {
    const trimmed = skill.trim();
    if (!trimmed) continue;
    const parts = normalizeTechTokens(trimmed);
    const key = parts.map((p) => p.key).join(" ") || trimmed.toLowerCase();
    if (!map.has(key)) map.set(key, trimmed);
  }
  // Headings and intros repeat from posting to posting, and would make any two look alike.
  const headings = headingsOf(offer.description);
  for (const req of offer.requirements) {
    if (!asksSomething(req, offer, headings)) continue;
    for (const { key, label } of normalizeTechTokens(withoutCompanyNames(req, [offer.company], " "))) {
      if (!SAYS_NOTHING.has(key) && !map.has(key)) map.set(key, label);
    }
  }
  return map;
}

/** Whole skills or requirement lines that can be named to the user, under the key they're compared by. */
function named(offer: GroupableOffer, texts: readonly string[]): Map<string, string> {
  const headings = headingsOf(offer.description);
  const map = new Map<string, string>();
  for (const text of texts) {
    const label = text.trim().replace(/[\s.;:!,]+$/, "");
    const key = sayingKey(label);
    // Nothing "asks for" the employer's own name.
    if (key && !map.has(key) && !mentionsCompany(label, [offer.company]) && asksSomething(label, offer, headings)) map.set(key, label);
  }
  return map;
}

/**
 * What each asks for, for comparing by name: skills when every one has some,
 * else whole requirement lines, plus any skill that more than one mentions.
 */
function askedBy(offers: readonly GroupableOffer[]): { bySkill: boolean; maps: Map<string, string>[] } {
  const skills = offers.map((offer) => named(offer, offer.skills));
  if (skills.every((map) => map.size > 0)) return { bySkill: true, maps: skills };

  const maps = offers.map((offer) => named(offer, offer.requirements));
  const lines = offers.map((offer) => offer.requirements.map((line) => ` ${meaningOf(line).join(" ")} `));
  for (const [key, label] of new Map(skills.flatMap((map) => [...map]))) {
    const words = ` ${meaningOf(label).join(" ")} `;
    const holders = offers.flatMap((_, index) => (skills[index].has(key) || lines[index].some((line) => line.includes(words)) ? [index] : []));
    if (holders.length < 2) continue;
    // A line they all share that says it already names it.
    const said = [...maps[holders[0]]].some(([line, text]) => ` ${meaningOf(text).join(" ")} `.includes(words) && holders.every((index) => maps[index].has(line)));
    if (!said) for (const index of holders) maps[index].set(key, label);
  }
  return { bySkill: false, maps };
}

function descriptionOverlap(a?: string, b?: string): number {
  if (!a || !b) return 0;
  const wordsOf = (text: string) => new Set(normalizeTechTokens(text.slice(0, 3000)).map((entry) => entry.key));
  const setA = wordsOf(a);
  const setB = wordsOf(b);
  return jaccardSets(setA, setB);
}

function formatSharedSkills(labels: readonly string[]): string[] {
  return labels.slice(0, 6);
}

/** Technologies where naming one instead of another makes it a different job. */
const STACK_FAMILIES: Record<string, Record<string, string>> = {
  language: {
    java: "jvm",
    kotlin: "jvm",
    scala: "jvm",
    python: "python",
    csharp: "dotnet",
    dotnet: "dotnet",
    cplusplus: "cpp",
    php: "php",
    ruby: "ruby",
    golang: "go",
    go: "go",
    rust: "rust",
    swift: "swift",
    javascript: "js",
    typescript: "js",
    nodejs: "js",
  },
  framework: { react: "react", nextjs: "react", angular: "angular", vue: "vue", vuejs: "vue" },
};

/** Title words that name different disciplines, however many tools they share. */
const TITLE_CONFLICTS: readonly [string, string][] = [
  ["frontend", "backend"],
  ["ios", "android"],
  ["product", "project"],
  ["designer", "engineer"],
  ["quality", "devops"],
];

/** Only skills and the title count: "go" in a sentence isn't the language. */
function stackConflict(a: GroupableOffer, b: GroupableOffer): boolean {
  const titleA = new Set(coreTitleTokens(a.title));
  const titleB = new Set(coreTitleTokens(b.title));
  const opposed = (x: string, y: string) => titleA.has(x) && !titleA.has(y) && titleB.has(y) && !titleB.has(x);
  if (TITLE_CONFLICTS.some(([x, y]) => opposed(x, y) || opposed(y, x))) return true;

  const keys = (offer: GroupableOffer) => normalizeTechTokens([offer.title, ...offer.skills].join(" , ")).map((token) => token.key);
  const keysA = keys(a);
  const keysB = keys(b);
  return Object.values(STACK_FAMILIES).some((family) => {
    const used = (list: string[]) => new Set(list.flatMap((key) => family[key] ?? []));
    const usedA = used(keysA);
    const usedB = used(keysB);
    return usedA.size > 0 && usedB.size > 0 && ![...usedA].some((entry) => usedB.has(entry));
  });
}

/**
 * Compares two offers for cross-company resume sharing.
 * Returns null if they belong to different profiles, incompatible seniorities,
 * or fall below deterministic similarity thresholds.
 */
export function compareOffers(a: GroupableOffer, b: GroupableOffer): OfferSimilarity | null {
  if (a.profileId !== b.profileId) return null;
  if (!compatibleSeniority(extractSeniority(a.title), extractSeniority(b.title))) return null;
  if (stackConflict(a, b)) return null;

  const coreA = coreTitleTokens(a.title);
  const coreB = coreTitleTokens(b.title);
  const titleSim = titleSimilarity(a.title, b.title);

  const reqA = requirementTokenMap(a);
  const reqB = requirementTokenMap(b);
  const hasReqs = reqA.size > 0 && reqB.size > 0;

  const reqSim = hasReqs ? jaccardSets(new Set(reqA.keys()), new Set(reqB.keys())) : 0;

  if (hasReqs) {
    const score = 0.55 * titleSim + 0.45 * reqSim;
    const ok = score >= 0.58 && (titleSim >= 0.45 || (titleSim >= 0.25 && reqSim >= 0.65));
    if (!ok) return null;
    const [namedA, namedB] = askedBy([a, b]).maps;
    const sharedSkills = formatSharedSkills([...namedA].filter(([key]) => namedB.has(key)).map(([, label]) => label));
    const reason =
      sharedSkills.length > 0
        ? `Shared requirements: ${sharedSkills.join(", ")}`
        : "Comparable role title and requirement profile";
    return { score, titleSimilarity: titleSim, requirementsSimilarity: reqSim, sharedSkills, reason };
  }

  // Fallback when structured requirements are absent on one or both offers.
  const descSim = descriptionOverlap(a.description, b.description);
  const multiWordTitleMatch = coreA.length >= 2 && coreB.length >= 2 && titleSim >= 0.75;
  const exactTitleWithDesc = titleSim >= 0.99 && descSim >= 0.15;
  if (!multiWordTitleMatch && !exactTitleWithDesc) return null;

  const score = Math.min(1, 0.85 * titleSim + 0.15 * descSim);
  return {
    score,
    titleSimilarity: titleSim,
    requirementsSimilarity: 0,
    sharedSkills: [],
    reason: "Similar role title across companies",
  };
}

function cleanGroupName(members: readonly GroupableOffer[]): string {
  const counts = new Map<string, number>();
  for (const member of members) {
    const clean = member.title.replace(/\s*\([^)]*\)\s*/g, " ").replace(/\s+/g, " ").trim();
    if (clean) counts.set(clean, (counts.get(clean) ?? 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length || a[0].localeCompare(b[0]));
  // The name goes on the shared resume and its file, so it names no company.
  const name = withoutCompanyNames(sorted[0]?.[0] ?? "", members.map((member) => member.company), "")
    .replace(/\s+/g, " ")
    .replace(/(?:\s+(?:at|bei|for|für)|\s*[-–—@|·,])+\s*$/i, "")
    .trim();
  return name || "Shared resume group";
}

const LEGAL_SUFFIX = /[\s,]+(?:gmbh(?:\s*&\s*co\.?\s*kg)?|mbh|ag|se|kg|ug|inc\.?|llc|ltd\.?|limited|plc|corp\.?|b\.?v\.?|n\.?v\.?|s\.?a\.?|s\.?r\.?l\.?)\s*$/i;

/** The ways a company is written: in full, without its legal form, and as dedupe reads it. */
function namePattern(companies: readonly string[]): RegExp | null {
  const names = companies.flatMap((company) => {
    const full = company.trim();
    return [full, full.replace(LEGAL_SUFFIX, ""), companyKey(full)];
  });
  const unique = [...new Set(names.filter((name) => name.length >= 3))].sort((a, b) => b.length - a.length);
  if (unique.length === 0) return null;
  const escaped = unique.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${escaped.join("|")})(?![\\p{L}\\p{N}])`, "giu");
}

export function mentionsCompany(text: string, companies: readonly string[]): boolean {
  const pattern = namePattern(companies);
  return pattern !== null && pattern.test(text);
}

export function withoutCompanyNames(text: string, companies: readonly string[], instead = "the company"): string {
  const pattern = namePattern(companies);
  return pattern ? text.replace(pattern, instead) : text;
}

const GERMAN_WORDS = /(?<![\p{L}])(?:und|der|die|das|mit|für|wir|du|dein[e]?|sie|ihre?|sowie|suchen|bei)(?![\p{L}])/giu;
const ENGLISH_WORDS = /(?<![\p{L}])(?:and|the|with|for|we|you|your|our|are|looking)(?![\p{L}])/giu;

/** German or English, by their commonest words; undefined when the text says neither. */
export function postingLanguageOf(text: string): string | undefined {
  const sample = text.slice(0, 4_000);
  const german = sample.match(GERMAN_WORDS)?.length ?? 0;
  const english = sample.match(ENGLISH_WORDS)?.length ?? 0;
  if (Math.max(german, english) < 3 || german === english) return undefined;
  return german > english ? "German" : "English";
}

const skillKeys = (offer: GroupableOffer) =>
  new Set(offer.skills.map((skill) => normalizeTechTokens(skill).map((token) => token.key).join(" ")).filter(Boolean));

/**
 * Whether two scored listings can get one resume between them. Stricter than a
 * suggestion, as nobody is asked: both need their requirements, one document
 * language, and more in common than a title.
 */
export function compareForAutoGroup(a: GroupableOffer, b: GroupableOffer): OfferSimilarity | null {
  if (a.requirements.length === 0 || b.requirements.length === 0) return null;
  if (a.language && b.language && a.language !== b.language) return null;
  const similarity = compareOffers(a, b);
  if (!similarity) return null;
  const skillsA = skillKeys(a);
  const skillsB = skillKeys(b);
  const fewer = Math.min(skillsA.size, skillsB.size);
  if (fewer === 0) return similarity.requirementsSimilarity >= 0.15 ? similarity : null;
  const shared = [...skillsA].filter((skill) => skillsB.has(skill)).length;
  return shared >= Math.min(2, fewer) && shared / fewer >= 0.4 ? similarity : null;
}

/**
 * Deterministically suggests cross-company groups of >= 2 comparable offers.
 * Uses complete-linkage greedy clustering sorted by pairwise similarity desc.
 * Suggestions are read-only and never assigned automatically.
 */
export function suggestOfferGroups(offers: readonly GroupableOffer[], compare: typeof compareOffers = compareOffers): OfferGroupSuggestion[] {
  type Edge = { i: number; j: number; sim: OfferSimilarity };
  const edges: Edge[] = [];
  const pairSim = new Map<string, OfferSimilarity>();

  for (let i = 0; i < offers.length; i++) {
    for (let j = i + 1; j < offers.length; j++) {
      const sim = compare(offers[i], offers[j]);
      if (!sim) continue;
      edges.push({ i, j, sim });
      pairSim.set(`${i}:${j}`, sim);
      pairSim.set(`${j}:${i}`, sim);
    }
  }

  edges.sort((a, b) => {
    if (b.sim.score !== a.sim.score) return b.sim.score - a.sim.score;
    const keyA = [offers[a.i].id, offers[a.j].id].sort().join("|");
    const keyB = [offers[b.i].id, offers[b.j].id].sort().join("|");
    return keyA.localeCompare(keyB);
  });

  const assigned = new Set<number>();
  const clusters: number[][] = [];
  const clusterOf = new Map<number, number>();

  for (const edge of edges) {
    const cI = clusterOf.get(edge.i);
    const cJ = clusterOf.get(edge.j);
    if (cI !== undefined && cJ !== undefined) continue;

    if (cI === undefined && cJ === undefined) {
      const idx = clusters.length;
      clusters.push([edge.i, edge.j]);
      clusterOf.set(edge.i, idx);
      clusterOf.set(edge.j, idx);
      assigned.add(edge.i);
      assigned.add(edge.j);
      continue;
    }

    const existingClusterIdx = cI ?? cJ!;
    const newcomer = cI === undefined ? edge.i : edge.j;
    const existingMembers = clusters[existingClusterIdx];
    const compatibleWithAll = existingMembers.every((memberIdx) => pairSim.has(`${memberIdx}:${newcomer}`));
    if (compatibleWithAll) {
      existingMembers.push(newcomer);
      clusterOf.set(newcomer, existingClusterIdx);
      assigned.add(newcomer);
    }
  }

  return clusters
    .filter((indices) => indices.length >= 2)
    .map((indices) => {
      const members = indices.map((idx) => offers[idx]);
      let totalScore = 0;
      let pairs = 0;
      const skillCounts = new Map<string, number>();

      for (let a = 0; a < indices.length; a++) {
        for (let b = a + 1; b < indices.length; b++) {
          const sim = pairSim.get(`${indices[a]}:${indices[b]}`);
          if (!sim) continue;
          totalScore += sim.score;
          pairs++;
          for (const skill of sim.sharedSkills) {
            skillCounts.set(skill, (skillCounts.get(skill) ?? 0) + 1);
          }
        }
      }

      const sharedSkills = [...skillCounts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 6)
        .map(([skill]) => skill);
      const companies = new Set(members.map((m) => m.company.trim()).filter(Boolean));
      const overlapScore = pairs > 0 ? Math.round((totalScore / pairs) * 100) / 100 : 0;
      const reason =
        sharedSkills.length > 0
          ? `Shared requirements: ${sharedSkills.join(", ")}`
          : companies.size > 1
            ? `Similar role across ${companies.size} companies`
            : `Similar role across ${members.length} offers`;

      const sortedIds = members.map((m) => m.id).sort();
      return {
        key: sortedIds.join("|"),
        suggestedName: cleanGroupName(members),
        profileId: members[0].profileId,
        members,
        overlapScore,
        sharedSkills,
        reason,
      };
    })
    .sort((a, b) => b.members.length - a.members.length || b.overlapScore - a.overlapScore || a.suggestedName.localeCompare(b.suggestedName));
}

/** The groups of scored listings that get one resume between them; one on its own is in none. */
export const autoGroupOffers = (offers: readonly GroupableOffer[]): OfferGroupSuggestion[] => suggestOfferGroups(offers, compareForAutoGroup);

/**
 * Scores candidate offers against an existing GroupResume and its current members,
 * returning sorted suggestions (never auto-assigning).
 */
export function suggestOffersForGroup(
  group: { name: string; profileId: string | null; members: readonly GroupableOffer[] },
  candidates: readonly GroupableOffer[],
): SuggestedOfferMatch[] {
  const memberIds = new Set(group.members.map((m) => m.id));
  const syntheticGroupOffer: GroupableOffer = {
    id: "__group__",
    kind: "application",
    title: group.name,
    company: "",
    profileId: group.profileId,
    skills: [...new Set(group.members.flatMap((m) => m.skills))],
    requirements: [...new Set(group.members.flatMap((m) => m.requirements))],
    description: group.members.map((m) => m.description ?? "").filter(Boolean).join("\n"),
  };

  const results: SuggestedOfferMatch[] = [];
  for (const candidate of candidates) {
    if (memberIds.has(candidate.id)) continue;
    if (candidate.profileId !== group.profileId) continue;

    // Must remain seniority-compatible with every member and the group name itself.
    const refTitles = [group.name, ...group.members.map((m) => m.title)];
    const candidateLevel = extractSeniority(candidate.title);
    if (refTitles.some((title) => !compatibleSeniority(extractSeniority(title), candidateLevel))) {
      continue;
    }

    const comparisons = [
      compareOffers(syntheticGroupOffer, candidate),
      ...group.members.map((member) => compareOffers(member, candidate)),
    ].filter((entry): entry is OfferSimilarity => entry !== null);

    if (comparisons.length === 0) continue;
    const best = comparisons.reduce((acc, cur) => (cur.score > acc.score ? cur : acc));
    results.push({
      offer: candidate,
      score: Math.round(best.score * 100) / 100,
      sharedSkills: best.sharedSkills,
      reason: best.reason,
    });
  }

  return results.sort((a, b) => b.score - a.score || a.offer.title.localeCompare(b.offer.title));
}

/** Builds a GroupableOffer from a stored Posting and its best/profile score breakdown. */
export function offerFromPosting(posting: {
  id: string;
  title: string;
  company: string;
  place: string;
  description: string;
  profileId: string | null;
  breakdown?: unknown;
}): GroupableOffer {
  const parsed = breakdownOf(posting.breakdown);
  const skills: string[] = [];
  const requirements: string[] = [];
  const uncovered: string[] = [];
  if (parsed) {
    for (const req of parsed.requirements) {
      requirements.push(req.text);
      if (req.skill) skills.push(req.skill);
      if (!req.covered) uncovered.push(req.skill || req.text);
    }
  }
  return {
    id: posting.id,
    kind: "posting",
    title: posting.title,
    company: posting.company,
    place: posting.place,
    profileId: posting.profileId,
    skills,
    requirements,
    description: posting.description,
    ...(uncovered.length > 0 ? { uncovered } : {}),
  };
}

// ─── Why they're together ───────────────────────────────────────────────────

export type MemberWhy = {
  id: string;
  /** Asked for by it and at least one other member. */
  shares: string[];
  /** Asked for by it alone. */
  only: string[];
  /** Asked for and not covered: by the shared resume once there is one, else by the profile. */
  missing: string[];
};

export type GroupWhy = {
  /** Plain sentences, each worked out from the members' own data. */
  reasons: string[];
  members: MemberWhy[];
  /** What `missing` was checked against. */
  against: "resume" | "profile";
};

const MOST_LISTED = 6;

/** A requirement line may have commas of its own, which would blur where one ends. */
export const separatorFor = (items: readonly string[]) => (items.some((item) => item.includes(",")) ? "; " : ", ");

function listed(items: readonly string[]): string {
  const shown = items.slice(0, MOST_LISTED);
  const separator = separatorFor(shown);
  if (items.length > MOST_LISTED) return `${shown.join(separator)} and ${items.length - MOST_LISTED} more`;
  return shown.length < 2 ? (shown[0] ?? "") : `${shown.slice(0, -1).join(separator)} and ${shown.at(-1)}`;
}

const LEVEL_SENTENCES: Record<SeniorityLevel, string> = {
  intern: "All are internships or working-student roles.",
  junior: "All are junior roles.",
  mid: "All are mid-level roles.",
  senior: "All are senior roles.",
  lead: "All are lead-level roles.",
};

function seniorityReason(offers: readonly GroupableOffer[]): string {
  const levels = [...new Set(offers.map((offer) => extractSeniority(offer.title)))];
  if (levels.length === 1) return levels[0] ? LEVEL_SENTENCES[levels[0]] : "None of the titles names a seniority level.";
  if (levels.every((level) => level === null || level === "mid")) return "Each title says mid level or names no level.";
  return `The titles name different levels: ${listed(levels.map((level) => level ?? "none"))}.`;
}

function titleReason(offers: readonly GroupableOffer[]): string {
  const cores = offers.map((offer) => coreTitleTokens(offer.title));
  const role = (tokens: readonly string[]) => [...tokens].sort().join(" ");
  if (cores[0].length > 0 && cores.every((tokens) => role(tokens) === role(cores[0]))) return "Their titles name the same role.";
  let lowest = 1;
  for (let a = 0; a < offers.length; a++) {
    for (let b = a + 1; b < offers.length; b++) lowest = Math.min(lowest, titleSimilarity(offers[a].title, offers[b].title));
  }
  if (lowest === 0) return "Their titles differ.";
  const words = cores[0].filter((token) => cores.every((tokens) => tokens.includes(token)));
  return `Their titles are at least ${Math.round(lowest * 100)}% alike${words.length > 0 ? ` (${words.join(", ")})` : ""}.`;
}

/**
 * Why these are one group, and what each shares or asks for on its own, worked
 * out from their requirements and titles alone. With `resumeText`, what's
 * missing is each skill that resume doesn't name.
 */
export function explainGroup(offers: readonly GroupableOffer[], resumeText?: string): GroupWhy {
  const { bySkill, maps } = askedBy(offers);
  const counts = new Map<string, number>();
  for (const map of maps) for (const key of map.keys()) counts.set(key, (counts.get(key) ?? 0) + 1);
  const labels = new Map(maps.flatMap((map) => [...map]));
  const asked = (test: (count: number) => boolean) => [...counts].filter(([, count]) => test(count)).map(([key]) => labels.get(key)!);

  const reasons: string[] = [];
  if (offers.length > 1) {
    const all = asked((count) => count === offers.length);
    const some = asked((count) => count > 1);
    const every = offers.length === 2 ? "Both" : `All ${offers.length}`;
    if (all.length > 0) reasons.push(`${every} ask for ${listed(all)}.`);
    else if (some.length > 0) reasons.push(`Nothing is asked for by all of them; more than one asks for ${listed(some)}.`);
    else if (offers.some((offer) => offer.skills.length === 0 && offer.requirements.length === 0))
      reasons.push("Not all of their requirements have been read, so those can't be compared.");
    // Lines worded differently may still mean the same, so only skills can say this.
    else if (bySkill) reasons.push("They have no requirement in common.");
    reasons.push(titleReason(offers), seniorityReason(offers));
  }

  const resume = resumeText === undefined ? null : ` ${meaningOf(resumeText).join(" ")} `;
  const members = offers.map((offer, index): MemberWhy => {
    const own = [...maps[index]];
    const missing =
      resume === null
        ? [...named(offer, offer.uncovered ?? []).values()]
        : [...named(offer, offer.skills).values()].filter((label) => !resume.includes(` ${meaningOf(label).join(" ")} `));
    return {
      id: offer.id,
      shares: own
        .filter(([key]) => counts.get(key)! > 1)
        .map(([, label]) => label)
        .slice(0, MOST_LISTED),
      only:
        offers.length > 1
          ? own
              .filter(([key]) => counts.get(key) === 1)
              .map(([, label]) => label)
              .slice(0, MOST_LISTED)
          : [],
      missing: missing.slice(0, MOST_LISTED),
    };
  });
  return { reasons, members, against: resume === null ? "profile" : "resume" };
}

/** Builds a GroupableOffer from an Application row and its extracted JSON. */
export function offerFromApplication(application: {
  id: string;
  role: string;
  title: string;
  company: string;
  location: string;
  profileId: string | null;
  postingText: string;
  extracted: unknown;
}): GroupableOffer {
  const parsed = extractedSchema.safeParse(application.extracted);
  const skills: string[] = [];
  const requirements: string[] = [];
  if (parsed.success) {
    for (const req of parsed.data.requirements) {
      requirements.push(req.text);
      if (req.skill) skills.push(req.skill);
    }
  }
  return {
    id: application.id,
    kind: "application",
    title: application.role.trim() || application.title.trim(),
    company: application.company.trim(),
    place: application.location.trim(),
    profileId: application.profileId,
    skills,
    requirements,
    description: application.postingText,
  };
}
