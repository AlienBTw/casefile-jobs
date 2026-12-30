import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

// The desktop app's list of people, on a temp folder.

// Imported by a path held in a variable, so the type check doesn't follow it:
// the Docker image leaves desktop/ out (.dockerignore), and `next build`
// type-checks this file there too. So its types are written out here.
type Person = { id: string; name: string };
type People = { people: Person[]; last: string };
type Module = {
  FIRST: string;
  loadPeople: (userData: string) => People;
  savePeople: (userData: string, list: People) => void;
  addPerson: (list: People, name: string) => { list: People; person: Person };
  renamePerson: (list: People, id: string, name: string) => People;
  removePerson: (list: People, id: string) => People;
  personFolder: (userData: string, id: string) => string;
  personPartition: (id: string) => string;
};
const source = new URL("../../desktop/src/people.ts", import.meta.url).href;
const { FIRST, loadPeople, savePeople, addPerson, renamePerson, removePerson, personFolder, personPartition }: Module = await import(/* @vite-ignore */ source);

let userData: string;
const file = () => path.join(userData, "people.json");
const ME: People = { people: [{ id: "first", name: "Me" }], last: "first" };
const ID = "0123456789abcdef";

beforeEach(() => {
  userData = mkdtempSync(path.join(tmpdir(), "casefile-people-"));
});

afterEach(() => rmSync(userData, { recursive: true, force: true }));

describe("loading and saving", () => {
  it("is one person named Me before anyone is added, and writes nothing", () => {
    expect(loadPeople(userData)).toEqual(ME);
    expect(readdirSync(userData)).toEqual([]);
  });

  it("reads back what was saved", () => {
    const { list, person } = addPerson(ME, "Sam");
    savePeople(userData, { ...list, last: person.id });
    expect(loadPeople(userData)).toEqual({ ...list, last: person.id });
    expect(readdirSync(userData)).toEqual(["people.json"]);
  });

  it("opens the first person if the last one isn't listed", () => {
    writeFileSync(file(), JSON.stringify({ ...ME, last: ID }));
    expect(loadPeople(userData).last).toBe(FIRST);
  });

  it.each([
    ["half a file", '{"people":['],
    ["no people", '{"people":[],"last":"first"}'],
    ["an id that leaves the folder", JSON.stringify({ people: [...ME.people, { id: "../..", name: "Sam" }] })],
    ["the first person missing", JSON.stringify({ people: [{ id: ID, name: "Sam" }] })],
    ["the same person twice", JSON.stringify({ people: [...ME.people, { id: ID, name: "Sam" }, { id: ID, name: "Kim" }] })],
    ["null", "null"],
  ])("keeps a file with %s aside and rebuilds from the folders", (_what, text) => {
    mkdirSync(path.join(userData, "people", ID), { recursive: true });
    writeFileSync(file(), text);

    const list = loadPeople(userData);

    expect(list.people).toEqual([...ME.people, { id: ID, name: "Person 2" }]);
    const aside = readdirSync(userData).find((name) => name.startsWith("people.json.damaged-"));
    expect(readFileSync(path.join(userData, aside!), "utf8")).toBe(text);
    expect(loadPeople(userData)).toEqual(list);
  });

  it("rebuilds from the folders when the file is gone", () => {
    mkdirSync(path.join(userData, "people", ID), { recursive: true });
    mkdirSync(path.join(userData, "people", "not-a-person"));
    expect(loadPeople(userData).people.map((person) => person.id)).toEqual([FIRST, ID]);
    expect(existsSync(file())).toBe(true);
  });

  it("fails, and leaves it alone, when the file can't be read", () => {
    mkdirSync(file());
    expect(() => loadPeople(userData)).toThrow();
    expect(readdirSync(userData)).toEqual(["people.json"]);
  });
});

describe("changing the list", () => {
  it("adds a person under a generated id, with the name trimmed", () => {
    const { list, person } = addPerson(ME, "  Sam  ");
    expect(person.name).toBe("Sam");
    expect(person.id).toMatch(/^[0-9a-f]{16}$/);
    expect(list.people).toEqual([...ME.people, person]);
    expect(ME.people).toHaveLength(1);
  });

  it("takes names of 1 to 40 characters", () => {
    expect(() => addPerson(ME, "   ")).toThrow("Enter a name.");
    expect(() => addPerson(ME, "a".repeat(41))).toThrow("40");
    expect(addPerson(ME, "😀".repeat(40)).person.name).toBe("😀".repeat(40));
  });

  it("wants names that differ by more than case", () => {
    const { list, person } = addPerson(ME, "Sam");
    expect(() => addPerson(list, " sAM ")).toThrow("already");
    expect(() => renamePerson(list, FIRST, "SAM")).toThrow("already");
    expect(renamePerson(list, person.id, "SAM").people[1].name).toBe("SAM");
  });

  it("renames the first person without moving them", () => {
    expect(renamePerson(ME, FIRST, "Alex").people).toEqual([{ id: FIRST, name: "Alex" }]);
  });

  it("removes anyone but the first", () => {
    const { list, person } = addPerson(ME, "Sam");
    expect(removePerson({ ...list, last: person.id }, person.id)).toEqual(ME);
    expect(() => removePerson(list, FIRST)).toThrow();
  });
});

describe("where a person's things are", () => {
  it("keeps the first person where the data already is", () => {
    expect(personFolder(userData, FIRST)).toBe(userData);
    expect(personPartition(FIRST)).toBe("persist:local");
  });

  it("gives everyone else their own folder and session", () => {
    expect(personFolder(userData, ID)).toBe(path.join(userData, "people", ID));
    expect(personPartition(ID)).toBe(`persist:local-${ID}`);
  });

  it("refuses an id it didn't make", () => {
    expect(() => personFolder(userData, "../elsewhere")).toThrow();
  });
});
