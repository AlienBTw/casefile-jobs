import { titleKey } from "@/lib/dedupe";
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
 * Grouping produces suggestions only — nothing is ever assigned silently.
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
    const mapped = SYNONYM_MAP[token];
    if (mapped) out.push(...mapped);
    else out.push(token);
  }
  return [...new Set(out)];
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
function normalizeTechTokens(text: string): { key: string; label: string }[] {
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
    .filter((token) => token.length >= 2 && !REQ_STOPWORDS.has(token) && !/^\d+$/.test(token));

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

function requirementTokenMap(offer: Pick<GroupableOffer, "skills" | "requirements">): Map<string, string> {
  const map = new Map<string, string>();
  for (const skill of offer.skills) {
    const trimmed = skill.trim();
    if (!trimmed) continue;
    const parts = normalizeTechTokens(trimmed);
    const key = parts.map((p) => p.key).join(" ") || trimmed.toLowerCase();
    if (!map.has(key)) map.set(key, trimmed);
  }
  for (const req of offer.requirements) {
    for (const { key, label } of normalizeTechTokens(req)) {
      if (!map.has(key)) map.set(key, label);
    }
  }
  return map;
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

/**
 * Compares two offers for cross-company resume sharing.
 * Returns null if they belong to different profiles, incompatible seniorities,
 * or fall below deterministic similarity thresholds.
 */
export function compareOffers(a: GroupableOffer, b: GroupableOffer): OfferSimilarity | null {
  if (a.profileId !== b.profileId) return null;
  if (!compatibleSeniority(extractSeniority(a.title), extractSeniority(b.title))) return null;

  const coreA = coreTitleTokens(a.title);
  const coreB = coreTitleTokens(b.title);
  const titleSim = titleSimilarity(a.title, b.title);

  const reqA = requirementTokenMap(a);
  const reqB = requirementTokenMap(b);
  const hasReqs = reqA.size > 0 && reqB.size > 0;

  const sharedLabels: string[] = [];
  if (hasReqs) {
    for (const [key, label] of reqA) {
      if (reqB.has(key)) sharedLabels.push(label);
    }
  }
  const reqSim = hasReqs ? jaccardSets(new Set(reqA.keys()), new Set(reqB.keys())) : 0;

  if (hasReqs) {
    const score = 0.55 * titleSim + 0.45 * reqSim;
    const ok = score >= 0.58 && (titleSim >= 0.45 || (titleSim >= 0.25 && reqSim >= 0.65));
    if (!ok) return null;
    const sharedSkills = formatSharedSkills(sharedLabels);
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
  return sorted[0]?.[0] || "Shared resume group";
}

/**
 * Deterministically suggests cross-company groups of >= 2 comparable offers.
 * Uses complete-linkage greedy clustering sorted by pairwise similarity desc.
 * Suggestions are read-only and never assigned automatically.
 */
export function suggestOfferGroups(offers: readonly GroupableOffer[]): OfferGroupSuggestion[] {
  type Edge = { i: number; j: number; sim: OfferSimilarity };
  const edges: Edge[] = [];
  const pairSim = new Map<string, OfferSimilarity>();

  for (let i = 0; i < offers.length; i++) {
    for (let j = i + 1; j < offers.length; j++) {
      const sim = compareOffers(offers[i], offers[j]);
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
  if (parsed) {
    for (const req of parsed.requirements) {
      requirements.push(req.text);
      if (req.skill) skills.push(req.skill);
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
  };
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
