"use client";

import { CircleArrowUp } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { toast } from "@/components/toast";
import { copyText } from "@/lib/copy-text";
import { DOCKER_UPDATE_COMMAND, downloadLinks, UPGRADE_GUIDE_URL, type Release } from "@/lib/releases";
import { dismissUpdate } from "@/lib/update-actions";

import { useExpandSidebar, useSidebarCollapsed } from "./sidebar-frame";

// Each at least 24 px high (WCAG 2.2 target size), however small the text.
const TARGET = "inline-flex min-h-6 items-center";
const LINK = `${TARGET} font-medium text-ink underline underline-offset-2`;

/** What the desktop app offers to download: the installer for this computer, with its checksums. */
function downloads({ version, url }: Release, platform: string | null): { label: string; href: string }[] {
  const links = downloadLinks(version);
  if (platform === "win32") return [{ label: `Download ${version} for Windows`, href: links.windows }, { label: "Checksums", href: links.checksums }];
  if (platform === "linux") {
    return [
      { label: `Download ${version} (AppImage)`, href: links.appImage },
      { label: ".deb", href: links.deb },
      { label: "Checksums", href: links.checksums },
    ];
  }
  return [{ label: `Download ${version}`, href: url }];
}

/** The first link or button after `element` in the sidebar, in document order. */
function nextControl(element: HTMLElement | null): HTMLElement | null {
  if (!element) return null;
  const controls = (element.closest("aside") ?? document.body).querySelectorAll<HTMLElement>("a[href], button");
  return [...controls].find((control) => element.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING && !element.contains(control)) ?? null;
}

/**
 * The sidebar's notice while a newer release is out: what's new in it, how
 * to update, or "Not now", which hides it until a newer one still. In the
 * desktop app on this computer, the release page is where the download is
 * (#326). While the sidebar is collapsed it's an icon with a dot, which opens
 * the sidebar to show the notice.
 */
export function UpdateNotice({
  release,
  currentVersion,
  desktop = false,
  platform = null,
}: {
  release: Release;
  currentVersion: string;
  /** Running in the desktop app, on this computer: updating is a new download. */
  desktop?: boolean;
  /** The computer's system ("win32", "linux"), in the desktop app: which download to offer. */
  platform?: string | null;
}) {
  const [hidden, setHidden] = useState(false);
  const notice = useRef<HTMLElement>(null);
  const titleId = useId();
  const collapsed = useSidebarCollapsed();
  const expand = useExpandSidebar();
  const opened = useRef(false);

  // The icon is gone once the sidebar opens: focus goes to the notice it opened.
  useEffect(() => {
    if (collapsed || !opened.current) return;
    opened.current = false;
    notice.current?.querySelector<HTMLElement>("a[href]")?.focus();
  }, [collapsed]);

  if (hidden) return null;

  if (collapsed) {
    const label = `Casefile Jobs ${release.version} is out`;
    return (
      <button
        type="button"
        onClick={() => {
          opened.current = true;
          expand();
        }}
        aria-label={label}
        title={label}
        className="relative grid min-h-[34px] w-full place-items-center rounded-control text-muted hover:bg-hover hover:text-ink motion-safe:transition-colors"
      >
        <CircleArrowUp size={16} aria-hidden="true" />
        <span aria-hidden="true" className="absolute top-1.5 right-2.5 size-2 rounded-full bg-primary ring-2 ring-sidebar" />
      </button>
    );
  }

  const notNow = async () => {
    // Focus goes on to what follows the notice, rather than to the page.
    nextControl(notice.current)?.focus();
    setHidden(true);
    const result = await dismissUpdate({ version: release.version });
    if (!result.ok) {
      setHidden(false);
      toast(result.error);
    }
  };

  return (
    <section ref={notice} aria-labelledby={titleId} className="flex flex-col gap-1.5 rounded-control border border-line-card bg-card px-3 py-2.5">
      <h2 id={titleId} className="text-meta font-medium">
        Casefile Jobs {release.version} is out
      </h2>
      <p className="text-xs text-muted">
        {desktop
          ? `You have ${currentVersion}. Download the new one and install it over this one: your data stays as it is.`
          : `You have ${currentVersion}. Update to get its fixes and features.`}
      </p>
      <div className="flex flex-wrap gap-x-3 text-xs">
        {desktop ? (
          downloads(release, platform).map((download) => (
            <a key={download.href} href={download.href} target="_blank" rel="noopener noreferrer" className={LINK}>
              {download.label}{" "}
              <span className="sr-only">(opens in your browser)</span>
            </a>
          ))
        ) : (
          <>
            <a href={release.url} target="_blank" rel="noopener noreferrer" className={LINK}>
              What&apos;s new{" "}
              <span className="sr-only">(opens in a new tab)</span>
            </a>
            <a href={UPGRADE_GUIDE_URL} target="_blank" rel="noopener noreferrer" className={LINK}>
              How to update{" "}
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          </>
        )}
        <button type="button" onClick={() => void notNow()} className={`${TARGET} text-muted hover:text-ink`}>
          Not now
        </button>
      </div>
      {!desktop && (
        <div className="flex flex-col gap-1 text-xs text-muted">
          <span>Docker Compose:</span>
          <div className="flex items-start gap-2">
            <code className="min-w-0 flex-1 rounded-control bg-input px-2 py-1 font-mono [overflow-wrap:anywhere]">{DOCKER_UPDATE_COMMAND}</code>
            <button
              type="button"
              aria-label="Copy the Docker update command"
              onClick={() => void copyText(DOCKER_UPDATE_COMMAND).then((ok) => toast(ok ? "Command copied." : "Couldn't copy it. Select it and copy it instead."))}
              className={`${TARGET} font-medium text-ink underline underline-offset-2`}
            >
              Copy
            </button>
          </div>
        </div>
      )}
      {release.notes && (
        <details className="text-xs">
          <summary className={`${TARGET} cursor-pointer font-medium text-ink`}>What&apos;s new in {release.version}</summary>
          <p className="mt-1 max-h-40 overflow-y-auto whitespace-pre-line text-muted [overflow-wrap:anywhere]">{release.notes}</p>
        </details>
      )}
    </section>
  );
}
