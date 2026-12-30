"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type ReactNode } from "react";

import { useInDesktopApp } from "@/components/desktop-context";
import { DownloadPdfButton } from "@/components/documents/download-pdf-button";
import { toast } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Select } from "@/components/ui/select";
import { Toggle } from "@/components/ui/toggle";
import { useTrackSave } from "@/components/save-tracker";
import { useJob } from "@/hooks/use-job";
import { IMPORT_MAX_BYTES, IMPORT_TOO_BIG, IMPORT_TOO_BIG_HERE } from "@/lib/import-limits";
import type { JobView } from "@/lib/jobs/runner";
import { downloadFrom } from "@/lib/save-file";
import { JOB_RETENTION_OPTIONS } from "@/lib/settings";

import { deleteEverything, startZippingPdfs, updateSettings } from "./actions";
import { SettingsSectionIntro } from "./settings-screen";

type ZipResult = { file: string; fileName: string; documents: number; missingAttachments?: number };
/** Nightly backups (E10-7) as the server sees them. */
export type BackupStatus = {
  on: boolean;
  retentionDays: number;
  /** DOSSIER_DATA_DIR/backups */
  dir: string;
  /** "today at 03:00", or null before the first one. */
  lastRun: string | null;
  /** Why the last one failed, if it did. */
  problem: string | null;
  /** In the desktop app on this computer, which isn't always on at 03:00 (#325). */
  onlyWhileOpen?: boolean;
};

type Summary = { applications: number; roles: number; skills: number; themes: number; notes: number; profileDocuments?: number };
type Preview = { file: File; incoming: Summary; current: Summary; exportedAt: string };

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** "8 applications, 3 roles, 12 skills and 1 custom theme" */
function describe({ applications, roles, skills, themes, profileDocuments = 0 }: Summary): string {
  const parts = [count(applications, "application", "applications"), count(roles, "role", "roles"), count(skills, "skill", "skills")];
  if (themes > 0) parts.push(count(themes, "custom theme", "custom themes"));
  if (profileDocuments > 0) parts.push(count(profileDocuments, "uploaded document", "uploaded documents"));
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** An import request's answer: the JSON, or a plain error. */
async function send(file: File, preview: boolean, desktop: boolean): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; error: string }> {
  try {
    const response = await fetch(`/api/import${preview ? "?preview=1" : ""}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: file,
    });
    const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (response.status === 413) return { ok: false, error: typeof body?.error === "string" ? body.error : desktop ? IMPORT_TOO_BIG_HERE : "That file is too big for this server to accept." };
    if (!response.ok || !body) return { ok: false, error: typeof body?.error === "string" ? body.error : "The import didn't work. Try again." };
    return { ok: true, data: body };
  } catch {
    return { ok: false, error: "You seem to be offline. Try again when you're connected." };
  }
}

/**
 * Settings → Data and backups (E10-4 to E10-8, SET-10, SET-11): take everything
 * out, bring it back, keep backups, or delete it all.
 */
export function DataSection({
  hasApiKey,
  exportName,
  backups,
  jobRetentionHours,
}: {
  hasApiKey: boolean;
  exportName: string;
  backups: BackupStatus;
  /** How long finished background jobs are kept. */
  jobRetentionHours: number;
}) {
  const [includeKey, setIncludeKey] = useState(false);
  const desktop = useInDesktopApp();
  // Where uploaded files are kept, as the warnings about missing ones name it.
  const dataDirectory = desktop ? "the data folder on this computer" : "the server's data directory";
  const router = useRouter();
  const track = useTrackSave();
  const [nightly, setNightly] = useState(backups.on);
  const [retention, setRetention] = useState(jobRetentionHours);
  const fileInput = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [importing, setImporting] = useState(false);
  const [importWarning, setImportWarning] = useState<string | null>(null);
  const [missingDocsZipWarning, setMissingDocsZipWarning] = useState<string | null>(null);
  const [zipJob, setZipJob] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  // E10-5: follow the zip; when it's ready, offer it.
  const zip = useJob<ZipResult>(zipJob, 0, (job: JobView<ZipResult>) => {
    if (job.status === "FAILED") {
      const error = job.error ?? "The zip couldn't be made. Try again.";
      toast(error, job.error ? { persist: true } : undefined);
    }
    if (job.status === "DONE" && job.result) {
      const missing = job.result.missingAttachments ?? 0;
      if (missing > 0) {
        toast(
          `${job.result.fileName} is ready, but ${count(missing, "attached supporting document was", "attached supporting documents were")} missing on disk and omitted. Re-upload ${missing === 1 ? "it" : "them"} on Profile → Documents.`,
          {
            persist: true,
            action: { label: "Download", onClick: () => downloadFrom(`/api/downloads/${job.id}`) },
          },
        );
      } else {
        toast(`${job.result.fileName} is ready.`, {
          action: { label: "Download", onClick: () => downloadFrom(`/api/downloads/${job.id}`) },
        });
      }
    }
  });
  const zipping = starting || (zip !== null && zip.status !== "DONE" && zip.status !== "FAILED");

  // E10-6: read the file, say what it replaces, and only then import.
  const chooseFile = async (file: File | undefined) => {
    if (fileInput.current) fileInput.current.value = "";
    if (!file) return;
    if (file.size > IMPORT_MAX_BYTES) return toast(desktop ? IMPORT_TOO_BIG_HERE : IMPORT_TOO_BIG);
    setImporting(true);
    const result = await send(file, true, desktop);
    setImporting(false);
    if (!result.ok) return toast(result.error);
    setPreview({ file, ...(result.data as Omit<Preview, "file">) });
  };

  const runImport = async (file: File) => {
    setImporting(true);
    toast("Backing up your data, then importing…");
    const result = await send(file, false, desktop);
    setImporting(false);
    if (!result.ok) return toast(result.error);
    const missingDocs = typeof result.data.missingProfileDocuments === "number" ? result.data.missingProfileDocuments : 0;
    const importedDocs =
      typeof (result.data.incoming as Summary | undefined)?.profileDocuments === "number"
        ? ((result.data.incoming as Summary).profileDocuments ?? 0)
        : 0;
    if (missingDocs > 0) {
      const importedBit =
        importedDocs > 0
          ? `Imported ${count(importedDocs, "uploaded document", "uploaded documents")}, but `
          : "Imported, but ";
      const warning = `${importedBit}${count(missingDocs, "uploaded document file is", "uploaded document files are")} missing from ${dataDirectory}. Re-upload ${missingDocs === 1 ? "it" : "them"} on Profile → Documents or copy the profile-documents folder there. Your previous data is backed up as ${String(result.data.backup)}.`;
      setImportWarning(warning);
      toast(warning, { persist: true });
    } else {
      setImportWarning(null);
      toast(
        importedDocs > 0
          ? `Imported (including ${count(importedDocs, "uploaded document", "uploaded documents")}). Your previous data is backed up as ${String(result.data.backup)}.`
          : `Imported. Your previous data is backed up as ${String(result.data.backup)}.`,
      );
    }
    router.refresh();
  };

  const switchBackups = (on: boolean) => {
    setNightly(on);
    void track(updateSettings({ nightlyBackup: on })).then((result) => {
      if (!result.ok) {
        setNightly(!on);
        toast(result.error);
      }
    });
  };

  const changeRetention = (hours: number) => {
    const before = retention;
    setRetention(hours);
    void track(updateSettings({ jobRetentionHours: hours })).then((result) => {
      if (!result.ok) {
        setRetention(before);
        toast(result.error);
      }
    });
  };

  const zipAll = async () => {
    setStarting(true);
    const result = await startZippingPdfs({});
    setStarting(false);
    if (!result.ok) return toast(result.error);
    setZipJob(result.data.jobId);
    toast(`Zipping ${result.data.documents} documents. This takes a moment.`);
  };

  return (
    <>
      <SettingsSectionIntro title="Data and backups">
        Everything you enter lives in one database on {desktop ? "this computer" : "your server"}, and nothing is sold: there&apos;s no one to sell it to. What leaves it goes to
        the AI provider and job source you choose, Google if you connect Gmail, and the daily usage ping and update check (see About).
      </SettingsSectionIntro>
      <Card padding="none" className="flex flex-col px-7 pt-1.5 pb-2.5">
        <DataRow
          title="Export everything"
          description="Profile, applications, documents and themes in one JSON file. Uploaded profile document metadata is included; download the files themselves below."
          action={
            <DownloadPdfButton
              variant="secondary"
              size="sm"
              href={`/api/export${includeKey ? "?apiKey=1" : ""}`}
              held={false}
              progress={`Preparing ${exportName}…`}
            >
              Export
            </DownloadPdfButton>
          }
        >
          {hasApiKey && (
            <Checkbox
              className="pt-1"
              label="Include my API keys"
              checked={includeKey}
              onChange={(event) => setIncludeKey(event.target.checked)}
              hint={
                includeKey
                  ? "Your API keys (AI provider and job search) go into the file in plain text, so anyone with the file can use them. Keep it somewhere safe."
                  : `Left out by default: another ${desktop ? "computer" : "server"} couldn't read the encrypted copy anyway.`
              }
            />
          )}
        </DataRow>
        <DataRow
          title="Download all PDFs"
          description="Every tailored resume and cover letter, zipped and sorted by company."
          action={
            <Button variant="secondary" size="sm" aria-disabled={zipping || undefined} onClick={() => !zipping && void zipAll()}>
              {zipping ? "Zipping…" : "Download"}
            </Button>
          }
        >
          {zipping && zip?.step && (
            <p role="status" className="text-meta text-muted">
              {zip.step}…
            </p>
          )}
          {zip?.status === "DONE" && zip.result && (
            <>
              <p>
                <a href={`/api/downloads/${zip.id}`} download className={buttonClassName("text", "sm", "underline underline-offset-2")}>
                  Download {zip.result.fileName}
                </a>
              </p>
              {(zip.result.missingAttachments ?? 0) > 0 && (
                <p role="alert" className="rounded-control bg-danger-surface px-3 py-2 text-meta text-error">
                  {count(zip.result.missingAttachments ?? 0, "attached supporting document was", "attached supporting documents were")} missing from {dataDirectory} and omitted from the ZIP. Re-upload {(zip.result.missingAttachments ?? 0) === 1 ? "it" : "them"} on Profile → Documents.
                </p>
              )}
            </>
          )}
          {zip?.status === "FAILED" && (
            <p role="alert" className="rounded-control bg-danger-surface px-3 py-2 text-meta text-error">
              {zip.error ?? "The zip couldn't be made. Try again."}
            </p>
          )}
        </DataRow>
        <DataRow
          title="Download all uploaded documents"
          description="Every referral letter, certificate, diploma, or transcript uploaded to your profile, in one ZIP file."
          action={
            <DownloadPdfButton
              variant="secondary"
              size="sm"
              href="/api/profile/documents/zip"
              held={false}
              progress="Preparing your uploaded documents…"
              onDownloaded={(response) => {
                const raw = response.headers.get("x-missing-documents");
                const missing = raw ? Number.parseInt(raw, 10) : 0;
                if (Number.isFinite(missing) && missing > 0) {
                  const message = `${count(missing, "uploaded document file was", "uploaded document files were")} missing from ${dataDirectory} and omitted from the ZIP. Re-upload ${missing === 1 ? "it" : "them"} on Profile → Documents.`;
                  setMissingDocsZipWarning(message);
                  toast(message, { persist: true });
                } else {
                  setMissingDocsZipWarning(null);
                }
              }}
            >
              Download ZIP
            </DownloadPdfButton>
          }
        >
          {missingDocsZipWarning && (
            <p role="alert" className="rounded-control bg-danger-surface px-3 py-2 text-meta text-error">
              {missingDocsZipWarning}
            </p>
          )}
        </DataRow>
        <DataRow
          title="Import"
          description="Restore from an export file. Your current data is backed up first."
          action={
            <>
              <input
                ref={fileInput}
                type="file"
                accept="application/json,.json"
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                onChange={(event) => void chooseFile(event.target.files?.[0])}
              />
              <Button variant="secondary" size="sm" aria-disabled={importing || undefined} onClick={() => !importing && fileInput.current?.click()}>
                {importing ? "Importing…" : "Choose file"}
              </Button>
            </>
          }
        >
          {importWarning && (
            <p role="alert" className="rounded-control bg-danger-surface px-3 py-2 text-meta text-error">
              {importWarning}
            </p>
          )}
        </DataRow>
        <DataRow
          title="Keep task data for"
          description="What the AI was given and wrote for a task: a posting, your resume's text, drafts you didn't turn into an application. It's kept for reloads and Undo, then deleted. Applications keep their own documents until you delete them."
          action={
            <Select
              aria-label="Keep task data for"
              value={retention}
              onChange={(event) => changeRetention(Number(event.target.value))}
            >
              {JOB_RETENTION_OPTIONS.map((option) => (
                <option key={option.hours} value={option.hours}>
                  {option.label}
                </option>
              ))}
            </Select>
          }
        />
        <div className="flex flex-col gap-2 border-t border-line py-4">
          <Toggle
            label="Nightly backups"
            description={
              nightly ? (
                <>
                  {/* A folder path has nowhere to wrap, and pushed the whole page sideways. */}
                  Kept for {backups.retentionDays} days in{" "}
                  <span className="wrap-anywhere">{backups.dir}</span>.{" "}
                  {backups.lastRun ? `Last one ran ${backups.lastRun}.` : "The first one runs tonight at 03:00."}
                  {backups.onlyWhileOpen ? " On this computer, they only run while Casefile Jobs is open: a night it was closed is made up soon after you open it." : ""}
                </>
              ) : (
                "Off. You'll only have what you export yourself."
              )
            }
            checked={nightly}
            onCheckedChange={switchBackups}
          />
          {nightly && backups.problem && (
            <p role="alert" className="rounded-control bg-danger-surface px-3 py-2 text-meta wrap-anywhere text-error">
              The last backup failed: {backups.problem}
            </p>
          )}
        </div>
      </Card>
      <DangerZone />
      {preview && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setPreview(null)}
          title="Replace everything with this export?"
          description={
            <>
              The file, exported {new Date(preview.exportedAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}, has{" "}
              {describe(preview.incoming)}. It replaces your profile, settings and {describe(preview.current)}. Your current data is
              backed up first.
              {(preview.incoming.profileDocuments ?? 0) === 0 && (preview.current.profileDocuments ?? 0) > 0 && (
                <>
                  {" "}
                  This export has no uploaded profile documents, so your current{" "}
                  {count(preview.current.profileDocuments ?? 0, "uploaded document record", "uploaded document records")} will be replaced (a backup is saved first).
                </>
              )}
            </>
          }
          confirmLabel="Import and replace"
          onConfirm={() => void runImport(preview.file)}
        />
      )}
    </>
  );
}

/** One row of the data card: what it does on the left, its control on the right. */
function DataRow({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description: ReactNode;
  action: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 border-t border-line py-4 first:border-t-0">
      <div className="flex flex-wrap items-center gap-5">
        <div className="flex min-w-[220px] flex-1 flex-col gap-[3px]">
          <h3 className="text-field">{title}</h3>
          <p className="text-meta text-muted">{description}</p>
        </div>
        <div className="flex-none">{action}</div>
      </div>
      {children}
    </div>
  );
}

const CONFIRMATION = "DELETE";

/** "Delete everything" (E10-8, SET-11): typed confirmation, then gone for good. */
function DangerZone() {
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState("");
  const [deleting, setDeleting] = useState(false);
  const ready = typed === CONFIRMATION;
  const desktop = useInDesktopApp();

  const deleteAll = async () => {
    if (!ready) return toast("Type DELETE in capitals to confirm.");
    setDeleting(true);
    // On success the action takes you to the empty dashboard.
    const result = await deleteEverything({ confirm: CONFIRMATION });
    setDeleting(false);
    if (result && !result.ok) toast(result.error);
  };

  return (
    <section
      aria-labelledby="danger-heading"
      className="flex flex-col gap-3.5 rounded-panel border border-danger-line bg-danger-surface px-7 py-[22px]"
    >
      <div className="flex flex-col gap-1">
        <h3 id="danger-heading" className="text-[15px] font-medium text-error-strong">
          Delete everything
        </h3>
        <p className="text-control text-muted">
          Removes your profile, all applications and documents, your settings and the backups from this {desktop ? "computer" : "server"}. This can&apos;t be
          undone, so export first if you might want it back.
        </p>
      </div>
      {confirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <input
            aria-label="Type DELETE to confirm"
            placeholder="Type DELETE to confirm"
            // Opened on request, so the box takes focus.
            autoFocus
            autoComplete="off"
            spellCheck={false}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void deleteAll();
              else if (event.key === "Escape") setConfirming(false);
            }}
            className="min-w-0 flex-[1_1_200px] rounded-control border border-line-input bg-input px-3 py-2.5 font-mono text-[13.5px] focus-visible:border-error-strong focus-visible:outline-offset-0"
          />
          <Button
            variant="danger"
            size="sm"
            aria-disabled={!ready || deleting || undefined}
            onClick={() => !deleting && void deleteAll()}
            className={ready ? undefined : "bg-danger-disabled hover:bg-danger-disabled"}
          >
            {deleting ? "Deleting…" : "Delete for good"}
          </Button>
          <Button
            variant="text"
            size="sm"
            className="px-3!"
            onClick={() => {
              setConfirming(false);
              setTyped("");
            }}
          >
            Cancel
          </Button>
        </div>
      ) : (
        <div>
          <Button variant="danger-outline" size="sm" onClick={() => setConfirming(true)}>
            Delete everything…
          </Button>
        </div>
      )}
    </section>
  );
}
