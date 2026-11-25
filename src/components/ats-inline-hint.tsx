"use client";

import { AlertCircle, AlertTriangle, Info, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { Popover } from "radix-ui";
import type { ReactNode } from "react";

import { Button, buttonClassName } from "@/components/ui/button";
import type { AtsFinding, AtsSeverity } from "@/lib/ats-readiness";
import { cn } from "@/lib/cn";

type ActionableSeverity = Exclude<AtsSeverity, "pass">;

const SEVERITY_STYLE: Record<
  ActionableSeverity,
  {
    label: string;
    containerClass: string;
    badgeClass: string;
    triggerClass: string;
    icon: typeof AlertCircle;
  }
> = {
  error: {
    label: "Error",
    containerClass: "border-danger-line bg-danger-surface",
    badgeClass: "border-danger-line bg-danger-surface text-error",
    triggerClass: "border-danger-line bg-danger-surface text-error",
    icon: AlertCircle,
  },
  warning: {
    label: "Warning",
    containerClass: "border-warning-line bg-warning-surface",
    badgeClass: "border-warning-line bg-warning-surface text-warning",
    triggerClass: "border-warning-line bg-warning-surface text-warning",
    icon: AlertTriangle,
  },
  info: {
    label: "Tip",
    containerClass: "border-line-card bg-card",
    badgeClass: "border-line-field bg-input text-muted",
    triggerClass: "border-line-field bg-input text-muted",
    icon: Info,
  },
};

function highestSeverity(findings: readonly AtsFinding[]): ActionableSeverity {
  if (findings.some((f) => f.severity === "error")) return "error";
  if (findings.some((f) => f.severity === "warning")) return "warning";
  return "info";
}

export type AtsInlineBannerProps = {
  findings: readonly AtsFinding[];
  contextLabel: string;
  compact?: boolean;
  summaryHref?: string;
  summaryLabel?: string;
  onOpenSummary?: () => void;
  action?: ReactNode;
  className?: string;
};

/**
 * Compact inline ATS guidance shown directly beside the affected editor section or unit.
 * Renders nothing when there are no actionable findings.
 */
export function AtsInlineBanner({
  findings,
  contextLabel,
  compact = false,
  summaryHref,
  summaryLabel = "Open ATS summary",
  onOpenSummary,
  action,
  className,
}: AtsInlineBannerProps) {
  const actionable = findings.filter((f): f is AtsFinding & { severity: ActionableSeverity } => f.severity !== "pass");
  if (actionable.length === 0) return null;

  const top = highestSeverity(actionable);
  const style = SEVERITY_STYLE[top];

  return (
    <div
      role="region"
      aria-label={`ATS suggestions for ${contextLabel}`}
      className={cn(
        "flex flex-col gap-2 rounded-card border font-sans",
        compact ? "px-3 py-2.5 text-xs" : "px-4 py-3 text-meta",
        style.containerClass,
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-medium text-ink">
          <ShieldAlert size={compact ? 13 : 14} aria-hidden="true" />
          <span>
            ATS {actionable.length === 1 ? "note" : `${actionable.length} notes`}
          </span>
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {action}
          {onOpenSummary && (
            <Button type="button" variant="text" size="sm" onClick={onOpenSummary}>
              {summaryLabel}
            </Button>
          )}
          {summaryHref && (
            <Link href={summaryHref} className={buttonClassName("text", "sm")}>
              {summaryLabel}
            </Link>
          )}
        </div>
      </div>

      <ul className="flex flex-col gap-1.5">
        {actionable.map((finding) => {
          const meta = SEVERITY_STYLE[finding.severity];
          const Icon = meta.icon;
          return (
            <li key={finding.id} className="flex flex-col gap-0.5 text-ink">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[11px] leading-none font-medium",
                    meta.badgeClass,
                  )}
                >
                  <Icon size={11} aria-hidden="true" />
                  <span>{meta.label}</span>
                </span>
                <span className="font-medium">{finding.title}</span>
              </div>
              <p className={cn("leading-relaxed text-muted", compact ? "text-[11.5px]" : "text-meta")}>
                {finding.explanation} <strong className="font-medium text-ink">Fix:</strong> {finding.fix}
              </p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * Margin indicator + accessible popover showing ATS findings for one resume unit
 * without disturbing printed document geometry.
 */
export function AtsUnitBadge({
  findings,
  unitLabel,
  className,
}: {
  findings: readonly AtsFinding[];
  unitLabel: string;
  className?: string;
}) {
  const actionable = findings.filter((f): f is AtsFinding & { severity: ActionableSeverity } => f.severity !== "pass");
  if (actionable.length === 0) return null;

  const top = highestSeverity(actionable);
  const style = SEVERITY_STYLE[top];
  const Icon = style.icon;
  const label = `ATS ${actionable.length === 1 ? "suggestion" : `${actionable.length} suggestions`} for ${unitLabel}`;

  return (
    <Popover.Root>
      <Popover.Trigger
        type="button"
        aria-label={label}
        title={label}
        className={cn(
          "grid size-4 place-items-center rounded-full border font-sans text-[10px] leading-none font-bold",
          style.triggerClass,
          className,
        )}
      >
        <Icon size={10} aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={16}
          className="z-30 flex max-w-[320px] flex-col gap-2 rounded-card border border-line-popover bg-card px-3.5 py-3 font-sans text-meta shadow-menu"
        >
          <p className="font-medium text-ink">ATS check · {unitLabel}</p>
          <ul className="flex flex-col gap-2">
            {actionable.map((finding) => {
              const meta = SEVERITY_STYLE[finding.severity];
              return (
                <li key={finding.id} className="flex flex-col gap-0.5">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={cn(
                        "inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[10.5px] leading-none font-medium",
                        meta.badgeClass,
                      )}
                    >
                      {meta.label}
                    </span>
                    <span className="font-medium text-ink">{finding.title}</span>
                  </div>
                  <p className="text-xs leading-relaxed text-muted">{finding.fix}</p>
                </li>
              );
            })}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
