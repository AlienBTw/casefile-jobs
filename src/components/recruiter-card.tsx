"use client";

import { Check, Copy, ExternalLink, Loader2, Mail, Trash2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useMemo, useState } from "react";

import { toast, toastResult } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useJob } from "@/hooks/use-job";
import { cn } from "@/lib/cn";
import { cancel, retry } from "@/lib/jobs/actions";
import { RECRUITER_STEPS } from "@/lib/jobs/application-steps";
import type { FoundContact, RecruiterContactFinderResult } from "@/lib/jobs/recruiter-contact-finder";
import { fetchSavedRecruiterContacts, forgetRecruiterContacts, startFindRecruiterContacts } from "@/lib/recruiter/actions";
import type { RecruiterContactView } from "@/lib/recruiter/contacts-data";
import { contactDisplayName } from "@/lib/recruiter/display";

const SOURCE_LABELS: Record<string, string> = {
  text: "Posting",
  site: "Company site",
  pattern: "Pattern",
  hunter: "Hunter",
  apollo: "Apollo",
};

function sourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? (source || "Unknown");
}

function isWebUrl(raw: string): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function shortSourceUrl(raw: string): string {
  try {
    const { host, pathname } = new URL(raw);
    const cleanHost = host.replace(/^www\./, "");
    return pathname === "/" ? cleanHost : `${cleanHost}${pathname}`;
  } catch {
    return raw;
  }
}

function mxBadgeLabel(mxStatus: string): string | null {
  if (mxStatus === "valid") return "MX valid";
  if (mxStatus === "none") return "No MX";
  return null;
}

type GuessItem = {
  id?: string;
  name: string;
  role: string;
  email: string;
  source: string;
  mxStatus: string;
  unverifiedReason?: string;
};

export function RecruiterCard({
  posting,
  company,
  postingUrl,
  initialContacts = [],
  initialJobId = null,
}: {
  posting: string;
  company: string;
  postingUrl?: string;
  initialContacts?: RecruiterContactView[];
  initialJobId?: string | null;
}) {
  const titleId = useId();
  const hintId = useId();
  const domainInputId = useId();
  const [contacts, setContacts] = useState<RecruiterContactView[]>(initialContacts);
  const [domainInput, setDomainInput] = useState("");
  const [jobId, setJobId] = useState<string | null>(initialJobId);
  const [revision, setRevision] = useState(0);
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [dismissedError, setDismissedError] = useState(false);
  const [forgettingId, setForgettingId] = useState<string | null>(null);
  const [forgottenEmails, setForgottenEmails] = useState<string[]>([]);
  const [copiedEmail, setCopiedEmail] = useState<string | null>(null);

  const job = useJob<RecruiterContactFinderResult>(jobId, revision);
  const isFinding = starting || (jobId !== null && (!job || job.status === "QUEUED" || job.status === "RUNNING"));
  const isError = !isFinding && !dismissedError && job?.status === "FAILED";
  const isDone = !isFinding && job?.status === "DONE";

  useEffect(() => {
    if (job?.status !== "DONE") return;
    let active = true;
    void fetchSavedRecruiterContacts({ company }).then((res) => {
      if (!active || !res.ok) return;
      if (company.trim()) {
        setContacts(res.data);
        return;
      }
      // Without a company name the list holds every company's contacts: keep this lookup's.
      const emails = new Set((job.result?.contacts ?? []).map((c) => c.email));
      setContacts(res.data.filter((c) => !c.company && emails.has(c.email)));
    });
    return () => {
      active = false;
    };
  }, [job?.status, job?.id, job?.result, company]);

  const foundContacts = useMemo(
    () => contacts.filter((c) => c.confidence === "found" && c.source !== "pattern"),
    [contacts],
  );

  const unverifiedGuesses = useMemo<GuessItem[]>(() => {
    const byEmail = new Map<string, GuessItem>();
    const foundEmails = new Set(foundContacts.map((c) => c.email.toLowerCase()));
    const hiddenEmails = new Set(forgottenEmails);

    for (const c of contacts) {
      if (c.confidence !== "guess" && c.source !== "pattern") continue;
      const key = c.email.toLowerCase();
      if (foundEmails.has(key) || hiddenEmails.has(key) || byEmail.has(key)) continue;
      byEmail.set(key, {
        id: c.id,
        name: c.name,
        role: c.role,
        email: c.email,
        source: c.source || "pattern",
        mxStatus: c.mxStatus ?? "",
        unverifiedReason: c.unverifiedReason,
      });
    }

    const jobGuesses: FoundContact[] = job?.status === "DONE" ? (job.result?.guesses ?? []) : [];
    for (const g of jobGuesses) {
      const key = g.email.toLowerCase();
      // Lookups that ran before may still hold made-up pattern addresses.
      if (g.source === "pattern" || foundEmails.has(key) || hiddenEmails.has(key)) continue;
      const saved = byEmail.get(key);
      if (saved) {
        // This lookup has now checked it and it is a guess, so the old row's reason no longer applies.
        saved.unverifiedReason = undefined;
        continue;
      }
      byEmail.set(key, {
        name: g.name,
        role: g.role,
        email: g.email,
        source: g.source,
        mxStatus: g.mxStatus ?? "",
      });
    }

    return Array.from(byEmail.values());
  }, [contacts, foundContacts, forgottenEmails, job]);

  // Hunter may well have seen these published, so the list can't say "not found".
  const someUnchecked = unverifiedGuesses.some((g) => g.unverifiedReason);

  const startLookup = async () => {
    if (isFinding || !posting.trim()) return;
    setStarting(true);
    setDismissedError(false);
    const trimmedDomain = domainInput.trim();
    const res = toastResult(
      await startFindRecruiterContacts({
        posting,
        company,
        postingUrl: postingUrl?.trim() ? postingUrl.trim() : undefined,
        ...(trimmedDomain ? { domain: trimmedDomain } : {}),
      }),
    );
    setStarting(false);
    if (res.ok) {
      setJobId(res.data.jobId);
      setRevision((r) => r + 1);
    }
  };

  const handleCancel = async () => {
    if (!jobId || cancelling) return;
    setCancelling(true);
    await cancel({ id: jobId });
    setCancelling(false);
    setJobId(null);
  };

  const handleRetry = async () => {
    if (!jobId || retrying) return;
    setRetrying(true);
    setDismissedError(false);
    const res = toastResult(await retry({ id: jobId }));
    setRetrying(false);
    if (res.ok) setRevision((r) => r + 1);
  };

  const handleForget = async (contact: { id: string; email: string }) => {
    setForgettingId(contact.id);
    const res = toastResult(await forgetRecruiterContacts({ ids: [contact.id] }));
    setForgettingId(null);
    if (res.ok) {
      setContacts((prev) => prev.filter((c) => c.id !== contact.id));
      setForgottenEmails((prev) => (prev.includes(contact.email.toLowerCase()) ? prev : [...prev, contact.email.toLowerCase()]));
      toast(`Forgot ${contact.email}`);
    }
  };

  const handleCopy = async (email: string) => {
    try {
      await navigator.clipboard.writeText(email);
      setCopiedEmail(email);
      setTimeout(() => setCopiedEmail((cur) => (cur === email ? null : cur)), 1500);
    } catch {
      toast("Couldn't copy email to clipboard.");
    }
  };

  const activeStepIndex = job?.step ? RECRUITER_STEPS.indexOf(job.step as (typeof RECRUITER_STEPS)[number]) : 0;

  return (
    <section
      aria-labelledby={titleId}
      aria-describedby={hintId}
      className="flex w-full max-w-[640px] flex-col gap-4 rounded-panel border border-line-card bg-card px-[30px] py-7"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 id={titleId} className="text-[15px] font-medium">
            Recruiter &amp; hiring contacts
          </h2>
          <p id={hintId} className="text-sm text-pretty text-muted">
            Looks for published emails in the posting, on the verified company website, and via your configured services.
          </p>
        </div>
        {!isFinding && (
          <Button
            type="button"
            variant={foundContacts.length > 0 ? "secondary" : "primary"}
            size="sm"
            disabled={!posting.trim()}
            onClick={() => void startLookup()}
          >
            {foundContacts.length > 0 ? "Find again" : "Find recruiter contacts"}
          </Button>
        )}
      </div>

      {!isFinding && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={domainInputId} className="text-xs font-medium text-muted">
            Company domain (optional)
          </label>
          <Input
            id={domainInputId}
            type="text"
            value={domainInput}
            onChange={(e) => setDomainInput(e.target.value)}
            placeholder="e.g. acme.de"
            className="max-w-xs"
          />
        </div>
      )}

      {isFinding && (
        <div role="status" aria-live="polite" className="flex flex-col gap-3 rounded-card border border-line-card bg-canvas/60 p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-2 text-sm font-medium">
              <Loader2 size={15} className="animate-spin text-muted" aria-hidden="true" />
              {job?.step || RECRUITER_STEPS[0]}
            </span>
            {jobId && (
              <Button type="button" variant="text" size="sm" disabled={cancelling} onClick={() => void handleCancel()}>
                Cancel
              </Button>
            )}
          </div>
          <ol className="flex flex-col gap-1 text-xs text-muted">
            {RECRUITER_STEPS.map((label, idx) => {
              const current = idx === activeStepIndex;
              const completed = idx < activeStepIndex;
              return (
                <li key={label} className={cn("flex items-center gap-2", current && "font-medium text-ink", completed && "text-success")}>
                  <span aria-hidden="true">{completed ? "✓" : current ? "›" : "·"}</span>
                  <span>{label}</span>
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {isError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-danger-line bg-danger/10 px-4 py-3 text-sm">
          <p className="min-w-0 flex-1 text-danger">{job?.error ?? "Couldn't look up recruiter contacts."}</p>
          <div className="flex items-center gap-2">
            <Button type="button" variant="secondary" size="sm" disabled={retrying} onClick={() => void handleRetry()}>
              Retry
            </Button>
            <Button type="button" variant="text" size="sm" onClick={() => setDismissedError(true)}>
              Back
            </Button>
          </div>
        </div>
      )}

      <div role="status" aria-live="polite" className="flex flex-col gap-3">
        {/* The lookup still finishes when Hunter fails, so without this the shorter list looks complete. */}
        {isDone && job?.result?.hunterError && (
          <p className="rounded-card bg-warning-surface px-4 py-3 text-meta text-pretty text-warning">{job.result.hunterError}</p>
        )}

        {!isFinding && !isError && foundContacts.length === 0 && isDone && (
          <div className="flex flex-col gap-1 rounded-card border border-line-card bg-canvas/50 px-4 py-3 text-sm text-muted">
            <p className="font-medium text-ink">
              No published recruiter or hiring emails were found for {company.trim() || "this posting"}.
            </p>
            <p className="text-xs text-pretty">
              Try entering the company&apos;s website domain above, or add a Hunter API key in{" "}
              <Link href="/settings" className="underline underline-offset-2 hover:text-ink">
                Settings → Recruiter contacts
              </Link>
              .
            </p>
          </div>
        )}

        {foundContacts.length > 0 && (
          <>
            <p className="text-meta text-muted">
              {foundContacts.length} {foundContacts.length === 1 ? "found contact" : "found contacts"} saved
            </p>
            <ul className="flex flex-col divide-y divide-line-card rounded-card border border-line-card">
              {foundContacts.map((contact) => {
                const displayName = contactDisplayName(contact);
                const mxLabel = mxBadgeLabel(contact.mxStatus);
                const hasSourceLink = isWebUrl(contact.sourceUrl);
                return (
                  <li key={contact.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-ink">{displayName}</span>
                        {contact.role && <span className="text-xs text-muted">· {contact.role}</span>}
                        <span className="rounded-[6px] bg-success/14 px-1.5 py-0.5 text-[11px] font-medium text-success">
                          Found
                        </span>
                        <span className="rounded-[6px] bg-track px-1.5 py-0.5 text-[11px] font-medium text-muted">
                          {sourceLabel(contact.source)}
                        </span>
                        {mxLabel && (
                          <span className="rounded-[6px] bg-track px-1.5 py-0.5 text-[11px] text-muted" title="DNS MX record check only — not mailbox verification">
                            {mxLabel}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                        <Mail size={12} aria-hidden="true" className="flex-none" />
                        <a
                          href={`mailto:${contact.email}`}
                          aria-label={`Email ${displayName}`}
                          className="truncate text-ink underline underline-offset-2 hover:text-primary"
                        >
                          {contact.email}
                        </a>
                        <button
                          type="button"
                          aria-label={`Copy ${contact.email}`}
                          onClick={() => void handleCopy(contact.email)}
                          className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-muted hover:bg-hover hover:text-ink"
                        >
                          {copiedEmail === contact.email ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                        </button>
                        {hasSourceLink && (
                          <a
                            href={contact.sourceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Source for ${contact.email}`}
                            className="inline-flex items-center gap-1 text-muted underline underline-offset-2 hover:text-ink"
                          >
                            <span className="max-w-[220px] truncate">{shortSourceUrl(contact.sourceUrl)}</span>
                            <ExternalLink size={11} aria-hidden="true" />
                          </a>
                        )}
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="text"
                      size="sm"
                      aria-label={`Forget ${contact.email}`}
                      disabled={forgettingId === contact.id}
                      onClick={() => void handleForget(contact)}
                      className="text-muted hover:text-danger"
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      <span>Forget</span>
                    </Button>
                  </li>
                );
              })}
            </ul>
          </>
        )}

        {unverifiedGuesses.length > 0 && (
          <div className="flex flex-col gap-2 pt-1">
            <div className="flex flex-col gap-0.5">
              <h3 className="text-xs font-medium text-muted">{someUnchecked ? "Unverified addresses" : "Unverified guesses (not found)"}</h3>
              <p className="text-xs text-pretty text-muted">
                {someUnchecked
                  ? "These aren't confirmed as published and may bounce, so check one before you write to it. Find again to re-check them."
                  : "Nobody has seen these addresses published. They were worked out from a name or an email pattern and may bounce, so check one before you write to it."}
              </p>
            </div>
            <ul className="flex flex-col divide-y divide-line-card rounded-card border border-line-card bg-canvas/40">
              {unverifiedGuesses.map((guess) => {
                const mxLabel = mxBadgeLabel(guess.mxStatus);
                return (
                <li key={guess.id ?? guess.email} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm text-ink">{guess.email}</span>
                      <span className="rounded-[6px] bg-warning/14 px-1.5 py-0.5 text-[11px] font-medium text-warning">
                        {guess.unverifiedReason ? "Unverified" : "Unverified guess"}
                      </span>
                      <span className="rounded-[6px] bg-track px-1.5 py-0.5 text-[11px] font-medium text-muted">
                        {sourceLabel(guess.source)}
                      </span>
                      {mxLabel && (
                        <span className="rounded-[6px] bg-track px-1.5 py-0.5 text-[11px] text-muted" title="DNS MX record check only — not mailbox verification">
                          {mxLabel}
                        </span>
                      )}
                    </div>
                    {guess.unverifiedReason && <p className="text-xs text-pretty text-muted">{guess.unverifiedReason}</p>}
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label={`Copy ${guess.email}`}
                      onClick={() => void handleCopy(guess.email)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-xs text-muted hover:bg-hover hover:text-ink"
                    >
                      {copiedEmail === guess.email ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                    </button>
                    {guess.id && (
                      <Button
                        type="button"
                        variant="text"
                        size="sm"
                        aria-label={`Forget ${guess.email}`}
                        disabled={forgettingId === guess.id}
                        onClick={() => void handleForget({ id: guess.id!, email: guess.email })}
                        className="text-muted hover:text-danger"
                      >
                        <Trash2 size={14} aria-hidden="true" />
                        <span>Forget</span>
                      </Button>
                    )}
                  </div>
                </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
