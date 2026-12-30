"use client";

import { Download, FileText, Pencil, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";

import { useInDesktopApp } from "@/components/desktop-context";
import { toast, toastResult } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { deleteProfileDocument, renameProfileDocument } from "@/lib/profile-documents/actions";
import {
  documentDownloadFileName,
  formatDocumentBytes,
  PROFILE_DOCUMENT_ACCEPT,
  PROFILE_DOCUMENT_ACCEPTED_LABEL,
  PROFILE_DOCUMENT_CATEGORIES,
  PROFILE_DOCUMENT_CATEGORY_LABELS,
  PROFILE_DOCUMENT_MAX_BYTES,
  type ProfileDocumentCategory,
} from "@/lib/profile-documents/constants";
import type { ProfileDocumentQuota, ProfileDocumentView } from "@/lib/profile-documents/data";
import { fetchAndSaveProfileDocument } from "@/lib/profile-documents/download";

export function DocumentsSection({
  documents,
  quota,
  onDocumentsChange,
}: {
  documents: ProfileDocumentView[];
  quota: ProfileDocumentQuota;
  onDocumentsChange: (documents: ProfileDocumentView[], quota: ProfileDocumentQuota) => void;
}) {
  const desktop = useInDesktopApp();
  const from = desktop ? "this computer" : "your server";
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<ProfileDocumentCategory>("other");
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>("");

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editCategory, setEditCategory] = useState<ProfileDocumentCategory>("other");
  const [editError, setEditError] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<ProfileDocumentView | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const handleFilePick = (file: File | undefined) => {
    setError(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (file.size === 0) {
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      setError("That file is empty. Choose a non-empty PDF, PNG, JPEG, or Word (.docx) file.");
      return;
    }
    if (file.size > PROFILE_DOCUMENT_MAX_BYTES) {
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      setError("That file is over 8 MB. Compress or split it first, then try uploading again.");
      return;
    }
    setSelectedFile(file);
    if (!title.trim()) {
      const base = file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
      setTitle(base.slice(0, 120));
    }
  };

  const handleUpload = async (event: React.FormEvent) => {
    event.preventDefault();
    if (uploading) return;
    if (!selectedFile) {
      setError("Choose a file to upload first.");
      fileInputRef.current?.focus();
      return;
    }

    setError(null);
    setUploading(true);
    setStatusMessage("Uploading document…");
    try {
      const formData = new FormData();
      formData.set("file", selectedFile);
      if (title.trim()) formData.set("title", title.trim());
      formData.set("category", category);

      const response = await fetch("/api/profile/documents", {
        method: "POST",
        body: formData,
      });
      const body = (await response.json().catch(() => null)) as
        | { document?: ProfileDocumentView; quota?: ProfileDocumentQuota; error?: string }
        | null;

      if (!response.ok || !body?.document || !body?.quota) {
        const message = body?.error || "Couldn't upload that document. Try again.";
        setError(message);
        setStatusMessage(message);
        return;
      }

      onDocumentsChange([body.document, ...documents], body.quota);
      setSelectedFile(null);
      setTitle("");
      setCategory("other");
      if (fileInputRef.current) fileInputRef.current.value = "";
      setStatusMessage(`Uploaded ${body.document.title}.`);
      toast(`Uploaded ${body.document.title}.`);
    } catch {
      const message = "You seem to be offline. Try uploading again when you're connected.";
      setError(message);
      setStatusMessage(message);
    } finally {
      setUploading(false);
    }
  };

  const startEditing = (doc: ProfileDocumentView) => {
    setEditingId(doc.id);
    setEditTitle(doc.title);
    setEditCategory(doc.category);
    setEditError(null);
    setError(null);
  };

  const saveEdit = async (doc: ProfileDocumentView) => {
    if (savingId) return;
    setEditError(null);
    setSavingId(doc.id);
    const result = await renameProfileDocument({
      id: doc.id,
      title: editTitle,
      category: editCategory,
    });
    setSavingId(null);
    if (!result.ok) {
      const message = result.fieldErrors?.title?.[0] ?? result.error;
      setEditError(message);
      setStatusMessage(message);
      toast(message);
      return;
    }
    if (result.toast) toast(result.toast);

    const nextDocs = documents.map((entry) =>
      entry.id === doc.id
        ? {
            ...entry,
            title: result.data.title,
            category: editCategory,
            updatedAt: result.data.updatedAt,
          }
        : entry,
    );
    onDocumentsChange(nextDocs, quota);
    setEditingId(null);
    setStatusMessage(`Updated ${result.data.title}.`);
  };

  const handleDownload = async (doc: ProfileDocumentView) => {
    if (downloadingId === doc.id) return;
    setError(null);
    setDownloadingId(doc.id);
    const result = await fetchAndSaveProfileDocument(doc.id, documentDownloadFileName(doc), desktop);
    setDownloadingId(null);
    if (!result.ok) {
      setError(result.error);
      setStatusMessage(result.error);
      toast(result.error);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget || deletingId) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    setDeletingId(target.id);
    const result = await deleteProfileDocument({ id: target.id });
    setDeletingId(null);
    if (!toastResult(result).ok) return;

    const nextDocs = documents.filter((entry) => entry.id !== target.id);
    const nextQuota: ProfileDocumentQuota = {
      ...quota,
      count: Math.max(0, quota.count - 1),
      totalBytes: Math.max(0, quota.totalBytes - target.sizeBytes),
    };
    onDocumentsChange(nextDocs, nextQuota);
    setStatusMessage(`Deleted ${target.title}.`);
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="sr-only" aria-live="polite" role="status">
        {statusMessage}
      </div>

      <Card className="flex flex-col gap-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-serif text-[18px] leading-snug">Upload a supporting document</h3>
          <span className="text-meta text-muted">
            {quota.count} of {quota.maxFiles} files · {formatDocumentBytes(quota.totalBytes)} of{" "}
            {formatDocumentBytes(quota.maxTotalBytes)} used
          </span>
        </div>

        <form onSubmit={(event) => void handleUpload(event)} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2 flex flex-col gap-1.5">
            <label htmlFor="profile-document-file" className="text-meta font-medium text-ink">
              File
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <input
                ref={fileInputRef}
                id="profile-document-file"
                type="file"
                accept={PROFILE_DOCUMENT_ACCEPT}
                disabled={uploading}
                onChange={(event) => handleFilePick(event.target.files?.[0])}
                className="block w-full max-w-[420px] text-sm text-ink file:mr-3 file:rounded-control file:border file:border-line-card file:bg-card file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-ink hover:file:border-muted"
              />
            </div>
            <p className="text-label text-muted">{PROFILE_DOCUMENT_ACCEPTED_LABEL}</p>
          </div>

          <Input
            label="Document name"
            placeholder="e.g. University Diploma or Acme Referral Letter"
            value={title}
            disabled={uploading}
            onChange={(event) => setTitle(event.target.value)}
          />

          <Select
            label="Category"
            value={category}
            disabled={uploading}
            onChange={(event) => setCategory(event.target.value as ProfileDocumentCategory)}
          >
            {PROFILE_DOCUMENT_CATEGORIES.map((value) => (
              <option key={value} value={value}>
                {PROFILE_DOCUMENT_CATEGORY_LABELS[value]}
              </option>
            ))}
          </Select>

          {error && (
            <p role="alert" className="sm:col-span-2 rounded-control bg-danger-surface px-3 py-2 text-meta text-error">
              {error}
            </p>
          )}

          <div className="sm:col-span-2 flex items-center gap-3">
            <Button type="submit" disabled={uploading} aria-disabled={uploading || undefined}>
              <Upload size={14} aria-hidden="true" />
              {uploading ? "Uploading…" : "Upload document"}
            </Button>
            {selectedFile && !uploading && (
              <span className="text-meta text-muted">
                Ready: {selectedFile.name} ({formatDocumentBytes(selectedFile.size)})
              </span>
            )}
          </div>
        </form>
      </Card>

      {documents.length === 0 ? (
        <Card className="flex flex-col items-start gap-2 text-sm text-muted">
          <p className="font-medium text-ink">No supporting documents yet</p>
          <p>
            Upload referral letters, certificates, diplomas, or transcripts above ({PROFILE_DOCUMENT_ACCEPTED_LABEL}). Once
            uploaded, you can attach them to any application&apos;s email.
          </p>
        </Card>
      ) : (
        <div className="flex flex-col gap-3">
          {documents.map((doc) => {
            const isEditing = editingId === doc.id;
            const isSaving = savingId === doc.id;
            const isDeleting = deletingId === doc.id;

            return (
              <Card key={doc.id} className="flex flex-col gap-3">
                {isEditing ? (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      void saveEdit(doc);
                    }}
                    className="grid grid-cols-1 gap-3 sm:grid-cols-2"
                  >
                    <Input
                      label="Document name"
                      value={editTitle}
                      error={editError ?? undefined}
                      disabled={isSaving}
                      onChange={(event) => {
                        setEditTitle(event.target.value);
                        if (editError) setEditError(null);
                      }}
                    />
                    <Select
                      label="Category"
                      value={editCategory}
                      disabled={isSaving}
                      onChange={(event) => setEditCategory(event.target.value as ProfileDocumentCategory)}
                    >
                      {PROFILE_DOCUMENT_CATEGORIES.map((value) => (
                        <option key={value} value={value}>
                          {PROFILE_DOCUMENT_CATEGORY_LABELS[value]}
                        </option>
                      ))}
                    </Select>
                    <div className="sm:col-span-2 flex items-center gap-2">
                      <Button type="submit" size="sm" disabled={isSaving}>
                        {isSaving ? "Saving…" : "Save"}
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={isSaving}
                        onClick={() => {
                          setEditingId(null);
                          setEditError(null);
                        }}
                      >
                        Cancel
                      </Button>
                    </div>
                  </form>
                ) : (
                  <div className="flex flex-wrap items-center gap-4">
                    <div className="flex min-w-[200px] flex-1 items-start gap-3">
                      <FileText size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-muted" />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-ink break-words">{doc.title}</span>
                          <span className="rounded-chip border border-line-card bg-canvas px-2 py-0.5 text-[11px] text-muted">
                            {PROFILE_DOCUMENT_CATEGORY_LABELS[doc.category]}
                          </span>
                        </div>
                        <p className="text-meta text-muted break-words">
                          {doc.originalName} · {formatDocumentBytes(doc.sizeBytes)}
                          {doc.applicationCount > 0 &&
                            ` · Attached to ${doc.applicationCount} ${doc.applicationCount === 1 ? "application" : "applications"}`}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={`/api/profile/documents/${doc.id}`}
                        download
                        aria-label={`Download ${doc.title}`}
                        aria-disabled={downloadingId === doc.id || undefined}
                        onClick={(event) => {
                          event.preventDefault();
                          void handleDownload(doc);
                        }}
                        className={buttonClassName("secondary", "sm")}
                      >
                        <Download size={14} aria-hidden="true" />
                        {downloadingId === doc.id ? "Downloading…" : "Download"}
                      </a>
                      <Button
                        variant="secondary"
                        size="sm"
                        aria-label={`Rename ${doc.title}`}
                        onClick={() => startEditing(doc)}
                      >
                        <Pencil size={14} aria-hidden="true" />
                        Edit
                      </Button>
                      <Button
                        variant="text"
                        size="sm"
                        disabled={isDeleting}
                        aria-label={`Delete ${doc.title}`}
                        className="text-error hover:text-error"
                        onClick={() => setDeleteTarget(doc)}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                        {isDeleting ? "Deleting…" : "Delete"}
                      </Button>
                    </div>
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}

      {deleteTarget && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setDeleteTarget(null)}
          title={`Delete “${deleteTarget.title}”?`}
          description={
            deleteTarget.applicationCount > 0
              ? `It's currently attached to ${deleteTarget.applicationCount} ${
                  deleteTarget.applicationCount === 1 ? "application" : "applications"
                }, and will be detached from them. This removes the file from ${from} and can't be undone.`
              : `This removes the file from ${from} and can't be undone.`
          }
          confirmLabel="Delete document"
          onConfirm={() => void confirmDelete()}
        />
      )}
    </div>
  );
}
