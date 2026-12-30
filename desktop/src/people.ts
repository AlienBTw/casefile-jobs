import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

// Who uses the app "On this computer". A person is a data folder of their own,
// run by the same server; there are no accounts or passwords. The first
// person's folder is the app's own, as it was before there were people, and the
// others are in people/<id>. people.json only holds names and ids.

/** The id of the person whose folder is userData itself. They can't be removed. */
export const FIRST = "first";
export const MAX_NAME = 40;

export type Person = { id: string; name: string };
export type People = { people: Person[]; last: string };

/** What the app generates for everyone else: never from the name, and nothing that could leave the folder. */
const ID = /^[0-9a-f]{16}$/;

const listFile = (userData: string) => path.join(userData, "people.json");

export function personFolder(userData: string, id: string): string {
  if (id === FIRST) return userData;
  if (!ID.test(id)) throw new Error("That isn't a person's id.");
  return path.join(userData, "people", id);
}

/** Their own cookies and local storage in the window. The first keeps the one from before there were people. */
export const personPartition = (id: string) => (id === FIRST ? "persist:local" : `persist:local-${id}`);

const sameName = (a: string, b: string) => a.normalize("NFC").toLowerCase() === b.normalize("NFC").toLowerCase();

/** The name as it's kept, or an error to show. `id` is whose it is, when renaming. */
function checkName({ people }: People, name: string, id?: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("Enter a name.");
  if ([...trimmed].length > MAX_NAME) throw new Error(`Use ${MAX_NAME} characters or fewer.`);
  if (people.some((person) => person.id !== id && sameName(person.name, trimmed))) throw new Error("Someone already has that name.");
  return trimmed;
}

export function addPerson(list: People, name: string): { list: People; person: Person } {
  const person = { id: randomBytes(8).toString("hex"), name: checkName(list, name) };
  return { list: { ...list, people: [...list.people, person] }, person };
}

export function renamePerson(list: People, id: string, name: string): People {
  const checked = checkName(list, name, id);
  return { ...list, people: list.people.map((person) => (person.id === id ? { id, name: checked } : person)) };
}

/** Takes them off the list; their folder is the caller's to deal with. */
export function removePerson(list: People, id: string): People {
  if (id === FIRST) throw new Error("The first person can't be removed.");
  return { people: list.people.filter((person) => person.id !== id), last: list.last === id ? FIRST : list.last };
}

/** Saves through a new file, so a crash can't leave half of one. */
export function savePeople(userData: string, list: People): void {
  mkdirSync(userData, { recursive: true });
  writeFileSync(`${listFile(userData)}.tmp`, JSON.stringify(list, null, 2));
  renameSync(`${listFile(userData)}.tmp`, listFile(userData));
}

/** The list in this text, or null if it isn't what savePeople wrote. */
function parse(text: string): People | null {
  try {
    const saved = JSON.parse(text) as { people?: unknown; last?: unknown };
    if (!Array.isArray(saved.people)) return null;
    const people: Person[] = [];
    for (const entry of saved.people as Partial<Person>[]) {
      const { id, name } = entry ?? {};
      if (typeof id !== "string" || typeof name !== "string" || !name.trim()) return null;
      if ((people.length === 0 ? id !== FIRST : !ID.test(id)) || people.some((person) => person.id === id)) return null;
      people.push({ id, name });
    }
    if (people.length === 0) return null;
    return { people, last: people.some((person) => person.id === saved.last) ? (saved.last as string) : FIRST };
  } catch {
    return null;
  }
}

/** A list made from the folders on disk, so nobody's data goes out of sight. The names are lost, so they're numbered. */
function fromFolders(userData: string): People {
  let folders: string[] = [];
  try {
    folders = readdirSync(path.join(userData, "people"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && ID.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return { people: [{ id: FIRST, name: "Me" }, ...folders.map((id, index) => ({ id, name: `Person ${index + 2}` }))], last: FIRST };
}

/**
 * What's saved; one person, "Me", before anyone else was added. A damaged file
 * is kept aside and the list rebuilt. A file that can't be read at all is an
 * error, so that it's never written over.
 */
export function loadPeople(userData: string): People {
  const file = listFile(userData);
  let text: string | null = null;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (text !== null) {
    const list = parse(text);
    if (list) return list;
    renameSync(file, `${file}.damaged-${Date.now()}`);
  }
  const rebuilt = fromFolders(userData);
  if (text !== null || rebuilt.people.length > 1) savePeople(userData, rebuilt);
  return rebuilt;
}
