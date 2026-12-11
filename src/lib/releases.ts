// Where Casefile Jobs' releases are published, for the update check and its
// notice (update-check.ts, the sidebar). Safe to use in the browser.

export const RELEASES_REPOSITORY = "AlienBTw/casefile-jobs";
/** The repository's page, for credits, source code (AGPL-3.0), and support. */
export const REPOSITORY_URL = `https://github.com/${RELEASES_REPOSITORY}`;
/** How to update, in the wiki. */
export const UPGRADE_GUIDE_URL = `${REPOSITORY_URL}/wiki/Upgrading`;

/** A published release: its version, without the "v", its page on GitHub, and what its notes say is new. */
export type Release = { version: string; url: string; notes?: string | null };

const parseVersion = (version: string) => {
  const [core, ...rest] = version.replace(/^v/i, "").split("-");
  return { numbers: core.split(".").map((part) => Number(part) || 0), pre: rest.length ? rest.join("-") : null };
};

/**
 * 1.10.0 is newer than 1.9.2. A pre-release (1.17.0-beta.2) comes before the
 * version it leads up to (1.17.0), and after the one before it.
 */
export function isNewer(candidate: string, current: string): boolean {
  const [a, b] = [parseVersion(candidate), parseVersion(current)];
  for (let index = 0; index < Math.max(a.numbers.length, b.numbers.length); index++) {
    const difference = (a.numbers[index] ?? 0) - (b.numbers[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  if (a.pre === b.pre) return false;
  if (a.pre === null) return true;
  if (b.pre === null) return false;
  return a.pre.localeCompare(b.pre, "en", { numeric: true }) > 0;
}

/** Whether a version is a pre-release (1.17.0-beta.1). */
export const isPrerelease = (version: string) => parseVersion(version).pre !== null;

/**
 * Where a release's desktop downloads are, by the names they're built with
 * (desktop/electron-builder.yml): what the update notice offers to download.
 */
export function downloadLinks(version: string) {
  const base = `${REPOSITORY_URL}/releases/download/v${version.replace(/^v/i, "")}`;
  const number = version.replace(/^v/i, "");
  return {
    windows: `${base}/Casefile-Jobs-${number}-win-x64.exe`,
    appImage: `${base}/Casefile-Jobs-${number}-linux-x86_64.AppImage`,
    deb: `${base}/Casefile-Jobs-${number}-linux-amd64.deb`,
    checksums: `${base}/SHA256SUMS.txt`,
  };
}

/** The command that updates a Docker Compose install. */
export const DOCKER_UPDATE_COMMAND = "docker compose pull && docker compose up -d";
