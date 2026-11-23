"use client";

import { useState, type KeyboardEvent } from "react";

import { RemovableChip } from "@/components/ui/chip";
import { controlClassName, FieldShell, useField } from "@/components/ui/field";
import { cn } from "@/lib/cn";
import { parseExcludeInput } from "@/lib/job-search/excludes";

/**
 * Comma- or Enter-separated tag-chip input for exclude keywords/phrases.
 * Never splits on spaces so multi-word phrases like `senior manager` stay intact.
 */
export function ExcludeKeywordsField({
  value,
  onChange,
  label = "Exclude",
  placeholder = "e.g. senior manager, unpaid internship, C++",
  hint = "Comma or Enter to add. Up to 25 words or phrases to filter out.",
  error,
  onBlur,
  className,
}: {
  value: readonly string[];
  onChange: (next: string[]) => void;
  label?: string;
  placeholder?: string;
  hint?: string;
  error?: string;
  onBlur?: () => void;
  className?: string;
}) {
  const [draft, setDraft] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const shownError = localError ?? error;
  const field = useField({ hint, error: shownError });

  const commit = (raw: string): boolean => {
    const parsed = parseExcludeInput(raw, value);
    if (!parsed.ok) {
      setLocalError(parsed.error);
      return false;
    }
    setLocalError(null);
    setDraft("");
    onChange(parsed.terms);
    return true;
  };

  const handleChange = (next: string) => {
    if (/[,\r\n]/.test(next)) {
      if (next.replace(/[,\r\n]/g, "").trim() === "") {
        setDraft("");
        setLocalError("Exclude keywords cannot be empty. Enter a word or phrase.");
        return;
      }
      commit(next);
      return;
    }
    setDraft(next);
    if (localError) setLocalError(null);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      if (draft.length > 0) {
        event.preventDefault();
        commit(draft);
      }
      return;
    }
    if (event.key === "Backspace" && draft === "" && value.length > 0) {
      event.preventDefault();
      setLocalError(null);
      onChange(value.slice(0, -1));
    }
  };

  const handleBlur = () => {
    if (draft.length > 0) {
      commit(draft);
    }
    onBlur?.();
  };

  const remove = (index: number) => {
    setLocalError(null);
    onChange(value.filter((_, i) => i !== index));
  };

  const clearAll = () => {
    setDraft("");
    setLocalError(null);
    onChange([]);
  };

  return (
    <FieldShell {...field} label={label} hint={hint} error={shownError} className={className}>
      <input
        {...field.controlProps}
        type="text"
        value={draft}
        placeholder={placeholder}
        className={cn(controlClassName, "h-10 px-3")}
        onChange={(event) => handleChange(event.target.value)}
        onKeyDown={handleKeyDown}
        onBlur={handleBlur}
      />
      {value.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <ul aria-label="Excluded keywords" className="flex flex-wrap items-center gap-1.5">
            {value.map((term, index) => (
              <li key={term}>
                <RemovableChip removeLabel={`Remove exclude keyword ${term}`} onRemove={() => remove(index)}>
                  {term}
                </RemovableChip>
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={clearAll}
            className="text-meta text-muted underline underline-offset-3 hover:text-ink"
          >
            Clear all
          </button>
        </div>
      )}
    </FieldShell>
  );
}
