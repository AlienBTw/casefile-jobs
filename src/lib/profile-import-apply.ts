import "server-only";

import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { BASICS_FIELDS, isOwnBasic, type BasicsField } from "@/lib/profile";
import type { ImportedProfile, ImportMode } from "@/lib/profile-import";
import { findNamed, pairCertifications, pairDegrees, pairProjects, pairPublications, pairReferences, pairRoles, sameText, type Pair } from "@/lib/profile-import-match";
import { loadProfileSettings, saveProfileSettings } from "@/lib/profiles";

import { MAX_PROFILE_LINKS, validateProfileLinkLabel, validateProfileLinkUrl, webHref } from "@/lib/web-link";

type Tx = Prisma.TransactionClient;

/**
 * Applies an imported profile to one profile in one transaction (E4-10,
 * E24-1). Replace clears that profile's own sections, headline and summary
 * first. Merge lets the file win (decided 29 September 2026): its basics
 * overwrite the profile's, and an entry it shares with the profile (the same
 * role and company in dates that meet, project name, degree and school,
 * certification name, citation, or reference name:
 * src/lib/profile-import-match.ts) takes what the file says; what the file
 * leaves out is kept, parts of a date included.
 * Everything else is added, first in a section ordered by hand, else by date.
 * The shared basics, links and languages are merged either way: other
 * profiles use them too.
 *
 * `addLines` is for a connected app's proposal, which holds only part of an
 * entry: the lines under a role, project or degree are kept, and new ones added
 * after them. An entry that's there also keeps the spelling of what names it.
 */
export async function applyImportedProfile(
  db: PrismaClient,
  profileId: string,
  profile: ImportedProfile,
  mode: ImportMode,
  { addLines = false }: { addLines?: boolean } = {},
): Promise<void> {
  /** What's written for an entry, given the row it goes into, if any. */
  const written = <T extends Row>(match: object | undefined, fields: T, names: readonly string[], lines?: LinesKey): T => (addLines ? asProposed(match as Row | undefined, fields, names, lines) : fields);
  const own = { where: { profileId } };
  await db.$transaction(
    async (tx) => {
      if (mode === "replace") {
        await tx.experience.deleteMany(own);
        await tx.project.deleteMany(own);
        await tx.education.deleteMany(own);
        await tx.certification.deleteMany(own);
        await tx.publication.deleteMany(own);
        await tx.reference.deleteMany(own);
        await tx.skill.deleteMany(own);
        await tx.profile.update({ where: { id: profileId }, data: { headline: "", summary: "" } });
        await saveProfileSettings(profileId, { experienceOrder: "date", projectOrder: "date", educationOrder: "date" }, tx);
      }
      const order = await loadProfileSettings(profileId, tx);

      for (const [key, value] of Object.entries(profile.basics)) {
        if (isOwnBasic(key)) await tx.profile.update({ where: { id: profileId }, data: { [key]: value } });
        else await tx.profileField.upsert({ where: { key }, create: { key, value }, update: { value } });
      }

      await applyLinks(tx, profile.links ?? []);
      const skillIds = await applySkills(tx, profileId, profile);
      await applyLanguages(tx, profile);

      const nextExperienceSort = await sorter(tx, profileId, "experience", order.experienceOrder === "manual");
      const roles = await tx.experience.findMany({ ...own, include: { skills: { select: { skillId: true } } } });
      await merge(profile.experience.map(withoutFlags), pairRoles(roles, profile.experience), async ({ skills, ...sent }, match) => {
        const fields = written(match, sent, ROLE_NAMES, "bullets");
        const linked = [...new Set(skills.flatMap((name) => skillIds.get(name.toLowerCase()) ?? []))];
        if (!match) {
          return tx.experience.create({
            data: { ...fields, profileId, sort: nextExperienceSort(), skills: { create: linked.map((skillId) => ({ skillId })) } },
            include: { skills: { select: { skillId: true } } },
          });
        }
        Object.assign(match, await tx.experience.update({ where: { id: match.id }, data: datedUpdate(match, fields) }));
        const known = new Set(match.skills.map((link) => link.skillId));
        const added = linked.filter((id) => !known.has(id)).map((skillId) => ({ skillId }));
        await tx.experienceSkill.createMany({ data: added.map(({ skillId }) => ({ experienceId: match.id, skillId })) });
        match.skills.push(...added);
        return match;
      });

      const nextProjectSort = await sorter(tx, profileId, "project", order.projectOrder === "manual");
      const projects = await tx.project.findMany({ ...own, include: { skills: { select: { skillId: true } } } });
      await merge(profile.projects.map(withoutFlags), pairProjects(projects, profile.projects), async ({ skills, ...sent }, match) => {
        const fields = written(match, sent, PROJECT_NAMES, "bullets");
        const linked = [...new Set(skills.flatMap((name) => skillIds.get(name.toLowerCase()) ?? []))];
        if (!match) {
          return tx.project.create({
            data: { ...fields, profileId, sort: nextProjectSort(), skills: { create: linked.map((skillId) => ({ skillId })) } },
            include: { skills: { select: { skillId: true } } },
          });
        }
        Object.assign(match, await tx.project.update({ where: { id: match.id }, data: datedUpdate(match, fields) }));
        const known = new Set(match.skills.map((link) => link.skillId));
        const added = linked.filter((id) => !known.has(id)).map((skillId) => ({ skillId }));
        await tx.projectSkill.createMany({ data: added.map(({ skillId }) => ({ projectId: match.id, skillId })) });
        match.skills.push(...added);
        return match;
      });

      const nextEducationSort = await sorter(tx, profileId, "education", order.educationOrder === "manual");
      const degrees = await tx.education.findMany(own);
      await merge(profile.education.map(withoutFlags), pairDegrees(degrees, profile.education), async (sent, match) => {
        const fields = written(match, sent, DEGREE_NAMES, "notes");
        return match
          ? tx.education.update({ where: { id: match.id }, data: datedUpdate(match, fields) })
          : tx.education.create({ data: { ...fields, profileId, sort: nextEducationSort() } });
      });

      // Certifications are in an order set by hand: the file's go after the ones there, in its order (#293).
      const certifications = await tx.certification.findMany(own);
      let certificationSort = ((await tx.certification.aggregate({ ...own, _max: { sort: true } }))._max.sort ?? -1) + 1;
      await merge(profile.certifications.map(withoutFlags), pairCertifications(certifications, profile.certifications), async (fields, match) =>
        match
          ? tx.certification.update({ where: { id: match.id }, data: certificationUpdate(match, written(match, fields, CERTIFICATION_NAMES)) })
          : tx.certification.create({ data: { ...fields, profileId, sort: certificationSort++ } }),
      );

      // Publications are in an order set by hand: the file's go after the ones there, in its order (#218).
      // One that's already there keeps its citation, which may have bold and italics; the file can give it a link.
      const publications = await tx.publication.findMany(own);
      let publicationSort = ((await tx.publication.aggregate({ ...own, _max: { sort: true } }))._max.sort ?? -1) + 1;
      await merge(profile.publications.map(withoutFlags), pairPublications(publications, profile.publications), async (fields, match) =>
        match
          ? tx.publication.update({ where: { id: match.id }, data: filled({ link: fields.link }) })
          : tx.publication.create({ data: { ...fields, profileId, sort: publicationSort++ } }),
      );

      const references = await tx.reference.findMany(own);
      let referenceSort = ((await tx.reference.aggregate({ ...own, _max: { sort: true } }))._max.sort ?? -1) + 1;
      await merge(profile.references.map(withoutFlags), pairReferences(references, profile.references), async (fields, match) =>
        match
          ? tx.reference.update({ where: { id: match.id }, data: filled(written(match, fields, REFERENCE_NAMES)) })
          : tx.reference.create({ data: { ...fields, profileId, sort: referenceSort++ } }),
      );
    },
    { timeout: 30_000, maxWait: 10_000 },
  );
}

/** Writes a section's entries in turn; a repeat goes into what the earlier one went into. */
async function merge<E, R>(entries: readonly E[], pairs: readonly Pair<R>[], write: (entry: E, match: R | undefined) => Promise<R>): Promise<void> {
  const written: R[] = [];
  for (const [index, entry] of entries.entries()) {
    const { row, repeatOf } = pairs[index]!;
    written.push(await write(entry, repeatOf === undefined ? row : written[repeatOf]));
  }
}

/** Finds or creates each skill in the profile (names ignore case); answers with the ids by lower-case name. */
async function applySkills(tx: Tx, profileId: string, profile: ImportedProfile): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  let sort = ((await tx.skill.aggregate({ where: { profileId }, _max: { sort: true } }))._max.sort ?? -1) + 1;
  // Compared here: SQLite only ignores the case of A to Z.
  const skills = await tx.skill.findMany({ where: { profileId } });
  for (const { name } of profile.skills) {
    let skill = findNamed(skills, { name });
    if (!skill) {
      skill = await tx.skill.create({ data: { profileId, name, sort: sort++ } });
      skills.push(skill);
    }
    ids.set(name.toLowerCase(), skill.id);
  }
  return ids;
}

/** Adds languages; the file's level wins, unless it didn't give one. */
async function applyLanguages(tx: Tx, profile: ImportedProfile): Promise<void> {
  let sort = ((await tx.language.aggregate({ _max: { sort: true } }))._max.sort ?? -1) + 1;
  const languages = await tx.language.findMany();
  for (const { name, level, levelGiven } of profile.languages) {
    const existing = findNamed(languages, { name });
    if (!existing) languages.push(await tx.language.create({ data: { name, level, sort: sort++ } }));
    else if (levelGiven) await tx.language.update({ where: { id: existing.id }, data: { level } });
  }
}

/** Merges extracted links into shared ProfileLink rows, matching by normalized web address. */
async function applyLinks(tx: Tx, importedLinks: ImportedProfile["links"]): Promise<void> {
  if (importedLinks.length === 0) return;
  const existing = await tx.profileLink.findMany({ orderBy: [{ sort: "asc" }, { createdAt: "asc" }] });
  let count = existing.length;
  let sort = ((await tx.profileLink.aggregate({ _max: { sort: true } }))._max.sort ?? -1) + 1;

  for (const entry of importedLinks) {
    const labelCheck = validateProfileLinkLabel(entry.label);
    const urlCheck = validateProfileLinkUrl(entry.url);
    if (!labelCheck.ok || !urlCheck.ok) continue;
    const match = existing.find((row) => linkKey(row.url) === urlCheck.href.toLowerCase());
    if (match) {
      // A label nobody gave ("Website", from the address) doesn't replace the user's.
      const label = entry.labelGiven === false ? match.label : labelCheck.value;
      await tx.profileLink.update({ where: { id: match.id }, data: { label, url: urlCheck.value } });
      match.label = label;
      match.url = urlCheck.value;
    } else if (count < MAX_PROFILE_LINKS) {
      const created = await tx.profileLink.create({ data: { label: labelCheck.value, url: urlCheck.value, sort: sort++ } });
      existing.push(created);
      count++;
    }
  }
}

/** What two web addresses are compared by. */
const linkKey = (url: string) => (webHref(url) ?? url.trim()).toLowerCase();

/** Sort values for new entries: first in an order set by hand, else after the rest. */
async function sorter(tx: Tx, profileId: string, section: "experience" | "project" | "education", manual: boolean): Promise<() => number> {
  const range = { where: { profileId }, _min: { sort: true }, _max: { sort: true } } as const;
  const { _min, _max } =
    section === "experience"
      ? await tx.experience.aggregate(range)
      : section === "project"
        ? await tx.project.aggregate(range)
        : await tx.education.aggregate(range);
  let first = (_min.sort ?? 1) - 1;
  let last = (_max.sort ?? -1) + 1;
  return manual ? () => first-- : () => last++;
}

/** The text of an entry that's a list of lines. */
type LinesKey = "bullets" | "notes";

/** Lines that differ only in capitals, spacing or a full stop at the end are the same. */
const lineKey = (line: string) => line.replace(/\s+/g, " ").trim().replace(/[ .]+$/, "").toLowerCase();

const linesOf = (text: unknown) => (typeof text === "string" ? text.split(/\r?\n/).filter((line) => line.trim()) : []);

/** The stored lines, then the sent ones that aren't among them. With nothing to add, the stored text as it is. */
function addedLines(stored: string, sent: string): string {
  const known = new Set(linesOf(stored).map(lineKey));
  const added = linesOf(sent).filter((line) => {
    const key = lineKey(line);
    if (known.has(key)) return false;
    known.add(key);
    return true;
  });
  return added.length === 0 ? stored : [...linesOf(stored), ...added].join("\n");
}

function withLines<T extends Row>(stored: Row | undefined, fields: T, key: LinesKey): T {
  return { ...fields, [key]: addedLines(String(stored?.[key] ?? ""), String(fields[key] ?? "")) };
}

/** What names an entry in each section. Skills, languages and citations are never rewritten by a merge. */
const ROLE_NAMES = ["role", "company"];
const PROJECT_NAMES = ["name"];
const DEGREE_NAMES = ["degree", "school"];
const CERTIFICATION_NAMES = ["name"];
const REFERENCE_NAMES = ["name"];

/** What a proposal writes: lines are added to, and an entry that's there is still named as it was. */
function asProposed<T extends Row>(stored: Row | undefined, fields: T, names: readonly string[], lines?: LinesKey): T {
  const result = lines ? withLines(stored, fields, lines) : fields;
  return stored ? { ...result, ...Object.fromEntries(names.map((name) => [name, stored[name]])) } : result;
}

/** An entry without the preview's "not in the file" marks. */
function withoutFlags<T extends { unverified: string[] }>(entry: T): Omit<T, "unverified"> {
  const copy: Partial<T> = { ...entry };
  delete copy.unverified;
  return copy as Omit<T, "unverified">;
}

/** The fields the file says something about: empty text and what it left out keep what's there. */
function filled<T extends Record<string, unknown>>(fields: T): Partial<T> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && (typeof value !== "string" || value.trim() !== ""))) as Partial<T>;
}

type Span = { startYear: number | null; startMonth: number | null; endYear: number | null; endMonth: number | null; current: boolean };

/** The stored dates with what the file says: a part it leaves out stays where it still makes sense. */
function mergedSpan(stored: Span, sent: Span): Span {
  // An end before the stored start, with no start of its own, can't be placed.
  if (sent.startYear === null && sent.endYear !== null && stored.startYear !== null && sent.endYear < stored.startYear) {
    const { startYear, startMonth, endYear, endMonth, current } = stored;
    return { startYear, startMonth, endYear, endMonth, current };
  }
  const startYear = sent.startYear ?? stored.startYear;
  let startMonth = sent.startMonth ?? (startYear === stored.startYear ? stored.startMonth : null);
  // An end date ends a current role; no end and no "current" says nothing either way.
  const current = sent.current || (sent.endYear === null && stored.current);
  let endYear = current ? null : (sent.endYear ?? stored.endYear);
  if (sent.endYear === null && endYear !== null && startYear !== null && endYear < startYear) endYear = null;
  let endMonth = endYear === null ? null : (sent.endMonth ?? (endYear === stored.endYear ? stored.endMonth : null));
  // Within one year, a kept month that would put the end first goes.
  if (startYear === endYear && startMonth !== null && endMonth !== null && startMonth > endMonth) {
    if (sent.endMonth === null) endMonth = null;
    else if (sent.startMonth === null) startMonth = null;
  }
  return { startYear, startMonth, endYear, endMonth, current };
}

/** What the merge writes to a role, project or degree that's there. */
function datedUpdate<T extends Span>(stored: Span, fields: T): Partial<T> {
  return { ...filled(fields), ...mergedSpan(stored, fields) };
}

type CertificationDates = { year: number | null; month: number | null; expiryYear: number | null; expiryMonth: number | null };

/** What the merge writes to a certification that's there; a year or month the file doesn't give is kept. */
function certificationUpdate<T extends CertificationDates>(stored: CertificationDates, fields: T): Partial<T> {
  const year = fields.year ?? stored.year;
  const expiryYear = fields.expiryYear ?? stored.expiryYear;
  return {
    ...filled(fields),
    year,
    month: fields.month ?? (year === stored.year ? stored.month : null),
    expiryYear,
    expiryMonth: fields.expiryMonth ?? (expiryYear === stored.expiryYear ? stored.expiryMonth : null),
  };
}

/** What merging would do with one part: add it, nothing, change what's there, or leave out a link past the limit. */
export type ImportMark = ({ status: "new" } | { status: "same" } | { status: "changes"; what: string[] } | { status: "full" }) & {
  /** The lines under an entry that's there which aren't in the profile yet. */
  added?: string[];
};

type ListSection = "links" | "skills" | "languages" | "experience" | "projects" | "education" | "certifications" | "publications" | "references";

/**
 * A mark for every part of an imported profile, in its order. `shown` is that
 * profile as its entries will be once merged: what's there filled in.
 */
export type ImportMarks = { basics: Partial<Record<BasicsField, ImportMark>>; shown?: ImportedProfile } & Record<ListSection, ImportMark[]>;

const CHANGE_NAMES: Record<string, string> = {
  role: "title",
  descriptor: "description",
  bullets: "the lines under it",
  volunteering: "job or volunteering",
  startYear: "dates",
  startMonth: "dates",
  endYear: "dates",
  endMonth: "dates",
  current: "dates",
  year: "dates",
  month: "dates",
  expiryYear: "expiry date",
  expiryMonth: "expiry date",
  credentialId: "credential ID",
};

type Row = Record<string, unknown>;

/** The mark for writing `data` over a row, which then has it. */
function changeMark(row: Row, data: Row): ImportMark {
  const changed = Object.entries(data).filter(([key, value]) => (key === "skills" ? (value as string[]).length > (row.skills as string[]).length : value !== row[key]));
  Object.assign(row, data);
  return changed.length > 0 ? { status: "changes", what: [...new Set(changed.map(([key]) => CHANGE_NAMES[key] ?? key))] } : { status: "same" };
}

type Marked<E> = { mark: ImportMark; shown: E };

/** An entry as the row it's written to will have it. */
function merged<E>(entry: E, row: Row): E {
  // `volunteering` is left out of an entry that didn't say it.
  const keys = [...Object.keys(entry as Row), "volunteering"].filter((key) => key !== "unverified" && key in row);
  return { ...entry, ...Object.fromEntries(keys.map((key) => [key, row[key]])) };
}

/** The marks for one section's entries, paired and written as the merge does it; the rows are copies to write on. */
function marked<E, R extends Row>(entries: readonly E[], pairs: readonly Pair<R>[], update: (row: R, entry: E) => Row, add: (entry: E) => Row, lines?: LinesKey): Marked<E>[] {
  const written: R[] = [];
  /** Each written row's lines before the merge: none for a new one. */
  const before = new Map<R, Set<string>>();
  const keysOf = (row: Row) => new Set(lines ? linesOf(row[lines]).map(lineKey) : []);
  return entries.map((entry, index): Marked<E> => {
    const { row, repeatOf } = pairs[index]!;
    const match = repeatOf === undefined ? row : written[repeatOf];
    if (!match) {
      const created = add(entry) as R;
      written.push(created);
      before.set(created, new Set());
      return { mark: { status: "new" }, shown: merged(entry, created) };
    }
    written.push(match);
    if (!before.has(match)) before.set(match, keysOf(match));
    const mark = changeMark(match, update(match, entry));
    const added = lines ? linesOf(match[lines]).filter((line) => !before.get(match)!.has(lineKey(line))) : [];
    return { mark: added.length > 0 ? { ...mark, added } : mark, shown: merged(entry, match) };
  });
}

/** Skills and languages are found by name, and one listed twice is added once. */
function markedByName<E extends { name: string }>(entries: readonly E[], rows: (Row & { name: string })[], update: (entry: E) => Row, add: (entry: E) => Row & { name: string }): Marked<E>[] {
  return entries.map((entry): Marked<E> => {
    const row = findNamed(rows, entry);
    if (row) {
      const mark = changeMark(row, update(entry));
      return { mark, shown: merged(entry, row) };
    }
    rows.push(add(entry));
    return { mark: { status: "new" }, shown: entry };
  });
}

/** Links by address, as applyLinks does it: past the limit, a new one isn't added. */
function markedLinks(entries: ImportedProfile["links"], stored: { url: string; label: string }[]): Marked<ImportedProfile["links"][number]>[] {
  const rows = stored.map(({ url, label }) => ({ url, label }));
  return entries.map((entry): Marked<ImportedProfile["links"][number]> => {
    const row = rows.find((known) => linkKey(known.url) === linkKey(entry.url));
    if (row) {
      const mark = changeMark(row, entry.labelGiven === false ? {} : { label: entry.label });
      return { mark, shown: { ...entry, label: row.label } };
    }
    if (rows.length >= MAX_PROFILE_LINKS) return { mark: { status: "full" }, shown: entry };
    rows.push({ url: entry.url, label: entry.label });
    return { mark: { status: "new" }, shown: entry };
  });
}

/** What merging a proposal (with `addLines`) into this profile would add and change, for the review screen. */
export async function compareImportedProfile(db: PrismaClient, profileId: string, profile: ImportedProfile): Promise<ImportMarks> {
  const own = { where: { profileId } };
  const linked = { ...own, include: { skills: { select: { skill: { select: { name: true } } } } } } as const;
  const [row, fields, links, skills, languages, roles, projects, degrees, certifications, publications, references] = await Promise.all([
    db.profile.findUniqueOrThrow({ where: { id: profileId }, select: { headline: true, summary: true } }),
    db.profileField.findMany(),
    db.profileLink.findMany({ orderBy: [{ sort: "asc" }, { createdAt: "asc" }] }),
    db.skill.findMany(own),
    db.language.findMany(),
    db.experience.findMany(linked),
    db.project.findMany(linked),
    db.education.findMany(own),
    db.certification.findMany(own),
    db.publication.findMany(own),
    db.reference.findMany(own),
  ]);

  const basics: ImportMarks["basics"] = {};
  for (const key of BASICS_FIELDS) {
    const value = profile.basics[key];
    if (!value) continue;
    const before = (isOwnBasic(key) ? row[key as "headline" | "summary"] : fields.find((field) => field.key === key)?.value) ?? "";
    basics[key] = !before.trim() ? { status: "new" } : before === value ? { status: "same" } : { status: "changes", what: [`“${before}”`] };
  }

  const withSkillNames = <T extends { skills: { skill: { name: string } }[] }>(rows: T[]) => rows.map((entry) => ({ ...entry, skills: entry.skills.map((link) => link.skill.name) }));
  const plain = <T extends { unverified: string[] }>(entry: T): Row => ({ ...withoutFlags(entry) });
  const plainLines = (key: LinesKey) => (entry: { unverified: string[] }) => withLines(undefined, plain(entry), key);
  /** The text and dates the merge writes, and the skills the entry would end up with. */
  const skilled =
    (names: readonly string[]) =>
    <T extends Span & { skills: string[]; bullets: string; unverified: string[] }>(row: Row & Span & { skills: string[] }, entry: T): Row => {
      const { skills: wanted, ...rest } = withoutFlags(entry);
      return { ...datedUpdate(row, asProposed(row, rest, names, "bullets")), skills: [...row.skills, ...wanted.filter((name) => !row.skills.some((known) => sameText(known, name)))] };
    };
  const roleRows = withSkillNames(roles);
  const projectRows = withSkillNames(projects);

  const sections = {
    links: markedLinks(profile.links, links),
    skills: markedByName(profile.skills, skills.map((skill) => ({ name: skill.name })), () => ({}), ({ name }) => ({ name })),
    languages: markedByName(
      profile.languages,
      languages.map((language) => ({ name: language.name, level: language.level, levelGiven: true })),
      (entry): Row => (entry.levelGiven ? { level: entry.level } : {}),
      ({ name, level, levelGiven }) => ({ name, level, levelGiven }),
    ),
    experience: marked(profile.experience, pairRoles(roleRows, profile.experience), skilled(ROLE_NAMES), plainLines("bullets"), "bullets"),
    projects: marked(profile.projects, pairProjects(projectRows, profile.projects), skilled(PROJECT_NAMES), plainLines("bullets"), "bullets"),
    education: marked(profile.education, pairDegrees(degrees, profile.education), (row, entry) => datedUpdate(row, asProposed(row, withoutFlags(entry), DEGREE_NAMES, "notes")), plainLines("notes"), "notes"),
    certifications: marked(profile.certifications, pairCertifications(certifications, profile.certifications), (row, entry) => certificationUpdate(row, asProposed(row, withoutFlags(entry), CERTIFICATION_NAMES)), plain),
    publications: marked(profile.publications, pairPublications(publications, profile.publications), (_row, entry) => filled({ link: entry.link }), plain),
    references: marked(profile.references, pairReferences(references, profile.references), (row, entry) => filled(asProposed(row, plain(entry), REFERENCE_NAMES)), plain),
  };
  const names = Object.keys(sections) as ListSection[];
  const each = <T,>(pick: (entry: Marked<unknown>) => T) => Object.fromEntries(names.map((name) => [name, (sections[name] as Marked<unknown>[]).map(pick)]));
  return {
    basics,
    ...(each((entry) => entry.mark) as Record<ListSection, ImportMark[]>),
    shown: { ...profile, ...(each((entry) => entry.shown) as Pick<ImportedProfile, ListSection>) },
  };
}
