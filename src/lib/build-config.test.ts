import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import nextConfig from "../../next.config";

// What a build or an image may take from a developer's checkout, and what CI
// runs. Read from the files themselves: none of this runs in a test.
const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
const lines = (file: string) => read(file).split(/\r?\n/);

describe("the build leaves local data out", () => {
  it("keeps data/, scratch/ and coverage/ out of every trace, instrumentation included", () => {
    expect(nextConfig.outputFileTracingExcludes).toEqual({ "**": ["./data/**/*", "./scratch/**/*", "./coverage/**/*"] });
    expect(nextConfig.outputFileTracingIncludes).toEqual({ "/**": ["./node_modules/playwright-core/**/*"] });
  });

  it("tells the tracing to ignore every path under DOSSIER_DATA_DIR", () => {
    for (const file of ["src/lib/backups.ts", "src/lib/jobs/zip-pdfs.ts", "src/lib/profile-documents/storage.ts"]) {
      const code = read(file);
      expect(code, file).toContain("path.join(/* turbopackIgnore: true */ env.DOSSIER_DATA_DIR,");
      // No path or file call on the data folder without the comment, its own
      // or that of the path.join it wraps.
      expect(code.match(/\b(?:path\.(?:join|resolve)|mkdir|readdir|readFile|writeFile|stat|access|unlink|rm)\((?!\/\* turbopackIgnore: true \*\/|path\.(?:join|resolve)\()/g), file).toBeNull();
    }
  });

  it("keeps private files and local databases out of the Docker build", () => {
    expect(lines(".dockerignore")).toEqual(
      expect.arrayContaining(["data", "scratch", "password.txt", "**/*.db", "**/*.db-journal", "**/*.db-wal", "**/*.db-shm", "**/*.sqlite*"]),
    );
  });
});

describe("unused Server Actions", () => {
  // An exported action is an endpoint anyone signed in can call, used or not.
  it("no longer offers listGroupVersions", () => {
    expect(read("src/app/(app)/groups/actions.ts")).not.toContain("listGroupVersions");
  });
});

describe("the Pages workflow", () => {
  it("only runs where Pages is switched on", () => {
    expect(lines(".github/workflows/pages.yml")).toContain("    if: vars.PAGES_ENABLED == 'true'");
  });
});
