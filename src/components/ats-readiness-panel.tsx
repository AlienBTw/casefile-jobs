"use client";

import { AlertCircle, AlertTriangle, CheckCircle2, Info, Sparkles, X } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";

import { Button, buttonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ToggleChip } from "@/components/ui/chip";
import { Toggle } from "@/components/ui/toggle";
import type { AtsFinding, AtsReadinessReport, AtsSeverity } from "@/lib/ats-readiness";
import { cn } from "@/lib/cn";

export type AtsReadinessPanelProps = {
  report: AtsReadinessReport | null;
  loading?: boolean;
  error?: string | null;
  empty?: boolean;
  emptyActionHref?: string;
  emptyActionLabel?: string;
  onRetry?: () => void;
  atsMode?: boolean;
  onAtsModeChange?: (enabled: boolean) => void;
  atsModeBusy?: boolean;
  onClose?: () => void;
  compact?: boolean;
  className?: string;
};

type FilterMode = "all" | "action" | "pass";

const SEVERITY_META: Record<
  AtsSeverity,
  {
    label: string;
    badgeClass: string;
    icon: typeof CheckCircle2;
  }
> = {
  error: {
    label: "Error",
    badgeClass: "border-danger-line bg-danger-surface text-error",
    icon: AlertCircle,
  },
  warning: {
    label: "Warning",
    badgeClass: "border-warning-line bg-warning-surface text-warning",
    icon: AlertTriangle,
  },
  info: {
    label: "Tip",
    badgeClass: "border-line-field bg-input text-muted",
    icon: Info,
  },
  pass: {
    label: "Pass",
    badgeClass: "border-change-line bg-change text-success",
    icon: CheckCircle2,
  },
};

const STATUS_BADGE: Record<AtsReadinessReport["status"], { label: string; className: string }> = {
  ready: { label: "ATS ready", className: "border-change-line bg-change text-success" },
  "needs-attention": { label: "Needs attention", className: "border-warning-line bg-warning-surface text-warning" },
  issues: { label: "Issues to fix", className: "border-danger-line bg-danger-surface text-error" },
};

function FindingRow({ finding }: { finding: AtsFinding }) {
  const meta = SEVERITY_META[finding.severity];
  const Icon = meta.icon;
  return (
    <li className="rounded-card border border-line-card bg-surface px-3.5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium",
              meta.badgeClass,
            )}
          >
            <Icon size={12} aria-hidden="true" />
            <span>{meta.label}</span>
          </span>
          <p className="text-sm font-medium text-ink">{finding.title}</p>
        </div>
      </div>
      <p className="mt-1.5 text-meta leading-relaxed text-muted">{finding.explanation}</p>
      {finding.severity !== "pass" && (
        <p className="mt-1.5 text-meta text-ink">
          <strong className="font-medium">Fix:</strong> {finding.fix}
        </p>
      )}
    </li>
  );
}

/**
 * Deterministic ATS readiness report panel (zero AI calls).
 * Supports loading, error, empty, and populated states with full keyboard accessibility.
 */
export function AtsReadinessPanel({
  report,
  loading = false,
  error = null,
  empty = false,
  emptyActionHref = "/profile",
  emptyActionLabel = "Go to profile",
  onRetry,
  atsMode,
  onAtsModeChange,
  atsModeBusy = false,
  onClose,
  compact = false,
  className,
}: AtsReadinessPanelProps) {
  const headingId = useId();
  const [filter, setFilter] = useState<FilterMode>("all");

  if (loading) {
    return (
      <Card
        padding={compact ? "none" : "default"}
        className={cn(compact && "p-5", className)}
      >
        <section aria-labelledby={headingId} aria-busy="true" role="status" aria-live="polite" className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <h2 id={headingId} className="font-serif text-section text-ink">
              ATS readiness
            </h2>
            <span className="text-meta text-muted">Checking ATS readiness…</span>
          </div>
          <div className="flex flex-col gap-2" aria-hidden="true">
            <div className="h-10 animate-pulse rounded-card bg-track" />
            <div className="h-14 animate-pulse rounded-card bg-track" />
            <div className="h-14 animate-pulse rounded-card bg-track" />
          </div>
        </section>
      </Card>
    );
  }

  if (error) {
    return (
      <Card
        padding="none"
        className={cn("border-danger-line bg-danger-surface p-5", className)}
      >
        <section aria-labelledby={headingId} role="alert" className="flex flex-col gap-3">
          <div className="flex items-center gap-2 text-error">
            <AlertCircle size={16} aria-hidden="true" />
            <h2 id={headingId} className="font-serif text-section">
              ATS readiness check failed
            </h2>
          </div>
          <p className="text-meta text-ink">{error}</p>
          {onRetry && (
            <div>
              <Button size="sm" variant="secondary" onClick={onRetry}>
                Try again
              </Button>
            </div>
          )}
        </section>
      </Card>
    );
  }

  if (empty || !report) {
    return (
      <Card padding="none" className={cn("p-5", className)}>
        <section aria-labelledby={headingId} className="flex flex-col gap-2.5">
          <h2 id={headingId} className="font-serif text-section text-ink">
            ATS readiness
          </h2>
          <p className="text-meta leading-relaxed text-muted">
            Add your contact details and experience to run ATS readiness checks.
          </p>
          {emptyActionHref && (
            <div className="pt-1">
              <Link href={emptyActionHref} className={buttonClassName("secondary", "sm")}>
                {emptyActionLabel}
              </Link>
            </div>
          )}
        </section>
      </Card>
    );
  }

  const badge = STATUS_BADGE[report.status];
  const actionCount = report.errorCount + report.warningCount + report.infoCount;
  const visibleFindings = report.findings.filter((finding) => {
    if (filter === "action") return finding.severity !== "pass";
    if (filter === "pass") return finding.severity === "pass";
    return true;
  });

  return (
    <Card padding="none" className={cn("p-5", className)}>
      <section aria-labelledby={headingId} className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 id={headingId} className="font-serif text-section text-ink">
                ATS readiness
              </h2>
              <span className={cn("rounded-full border px-2.5 py-0.5 text-xs font-medium", badge.className)}>
                {badge.label}
              </span>
            </div>
            <p className="mt-1 text-meta text-muted">
              {report.passedCount} passed · {report.warningCount} warning{report.warningCount === 1 ? "" : "s"} ·{" "}
              {report.errorCount} error{report.errorCount === 1 ? "" : "s"}
              {report.infoCount > 0 ? ` · ${report.infoCount} tip${report.infoCount === 1 ? "" : "s"}` : ""} · Local check (no AI calls)
            </p>
            <p className="mt-0.5 text-xs text-muted">
              Summary view · inline suggestions also appear next to affected sections while editing.
            </p>
          </div>
          {onClose && (
            <button
              type="button"
              aria-label="Close ATS readiness summary"
              onClick={onClose}
              className="grid size-7 shrink-0 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink"
            >
              <X size={15} aria-hidden="true" />
            </button>
          )}
        </div>

        {onAtsModeChange !== undefined && atsMode !== undefined && (
          <div className="rounded-card border border-line-card bg-surface px-3.5 py-3">
            <Toggle
              label="ATS-safe single-column mode"
              description="Linear single-column layout on resumes and PDFs. Keeps theme fonts, margins, and Fit to one page."
              checked={atsMode}
              disabled={atsModeBusy}
              onCheckedChange={onAtsModeChange}
            />
          </div>
        )}

        <div role="group" aria-label="Filter ATS findings" className="flex flex-wrap gap-1.5">
          <ToggleChip selected={filter === "all"} onClick={() => setFilter("all")}>
            All ({report.findings.length})
          </ToggleChip>
          <ToggleChip selected={filter === "action"} onClick={() => setFilter("action")}>
            Needs action ({actionCount})
          </ToggleChip>
          <ToggleChip selected={filter === "pass"} onClick={() => setFilter("pass")}>
            Passed ({report.passedCount})
          </ToggleChip>
        </div>

        {visibleFindings.length === 0 ? (
          <p className="rounded-card border border-line-card bg-surface px-3.5 py-3 text-meta text-muted">
            No findings in this filter.
          </p>
        ) : (
          <ul aria-label="ATS readiness findings" className="flex flex-col gap-2">
            {visibleFindings.map((finding) => (
              <FindingRow key={finding.id} finding={finding} />
            ))}
          </ul>
        )}

        {report.acronyms.length > 0 && (
          <div className="rounded-card border border-line-card bg-surface px-3.5 py-3">
            <h3 className="text-sm font-medium text-ink">Acronym &amp; full-term pairs</h3>
            <p className="mt-1 text-meta text-muted">
              Include both forms once where natural so parsers match searches for either version:
            </p>
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {report.acronyms.map((item) => (
                <li
                  key={item.acronym}
                  className="rounded-full border border-line-field bg-input px-2.5 py-1 text-xs text-ink"
                >
                  {item.missing === "long-form"
                    ? `${item.acronym} — add “${item.longForm}”`
                    : `${item.longForm} — add “${item.acronym}”`}
                </li>
              ))}
            </ul>
          </div>
        )}

        {report.keywords ? (
          <div className="rounded-card border border-line-card bg-surface px-3.5 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium text-ink">
                Keyword coverage · {report.keywords.targetLabel}
              </h3>
              {/* Nothing to compare has no score, not a full one. */}
              {report.keywords.total > 0 && (
                <span className="text-meta font-medium text-ink tabular-nums">
                  {report.keywords.matched.length}/{report.keywords.total} ({report.keywords.percent}%)
                </span>
              )}
            </div>
            {report.keywords.total > 0 && (
              <div
                role="progressbar"
                aria-label={`Keyword coverage for ${report.keywords.targetLabel}`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={report.keywords.percent}
                className="mt-2 h-2 overflow-hidden rounded-full bg-track"
              >
                <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${report.keywords.percent}%` }} />
              </div>
            )}

            {report.keywords.total === 0 ? (
              <p className="mt-2 text-meta text-muted">No target skill keywords extracted yet for comparison.</p>
            ) : (
              <div className="mt-3 flex flex-col gap-3">
                {report.keywords.matched.length > 0 && (
                  <div>
                    <p className="text-xs font-medium text-success">Matched in resume ({report.keywords.matched.length})</p>
                    <ul className="mt-1.5 flex flex-wrap gap-1.5">
                      {report.keywords.matched.map((item) => (
                        <li
                          key={item.term}
                          className="rounded-full border border-change-line bg-change px-2.5 py-0.5 text-xs text-success"
                        >
                          {item.term}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {report.keywords.missingSupported.length > 0 && (
                  <div>
                    <p className="text-xs font-medium text-warning">
                      Missing — supported by your profile ({report.keywords.missingSupported.length})
                    </p>
                    <p className="mt-0.5 text-xs text-muted">
                      Your profile already has these terms; mirror them verbatim where relevant.
                    </p>
                    <ul className="mt-1.5 flex flex-wrap gap-1.5">
                      {report.keywords.missingSupported.map((item) => (
                        <li
                          key={item.term}
                          className="rounded-full border border-warning-line bg-warning-surface px-2.5 py-0.5 text-xs text-warning"
                        >
                          {item.term}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {report.keywords.missingUnsupported.length > 0 && (
                  <div>
                    <p className="text-xs font-medium text-muted">
                      Not in your profile ({report.keywords.missingUnsupported.length} gap{report.keywords.missingUnsupported.length === 1 ? "" : "s"})
                    </p>
                    <p className="mt-0.5 text-xs text-muted">
                      Only add these if you genuinely have the experience and record it in your profile first.
                    </p>
                    <ul className="mt-1.5 flex flex-wrap gap-1.5">
                      {report.keywords.missingUnsupported.map((item) => (
                        <li
                          key={item.term}
                          className="rounded-full border border-line-field bg-input px-2.5 py-0.5 text-xs text-muted"
                        >
                          {item.term}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <p className="flex items-center gap-1.5 text-meta text-muted">
            <Sparkles size={13} aria-hidden="true" />
            <span>Open an application or resume group to compare keyword coverage against target postings.</span>
          </p>
        )}
      </section>
    </Card>
  );
}
