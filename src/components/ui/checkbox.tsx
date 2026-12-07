import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/lib/cn";

import { useField } from "./field";

export type CheckboxProps = Omit<ComponentProps<"input">, "type"> & {
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
};

/** The 24px-target visual checkbox control, keeping native input semantics. */
function CheckboxControl({ className, ...props }: Omit<ComponentProps<"input">, "type">) {
  return (
    <span className={cn("relative inline-flex size-6 shrink-0 items-center justify-center", className)}>
      <input
        type="checkbox"
        className="peer absolute inset-0 m-0 size-full cursor-[inherit] opacity-0 disabled:cursor-not-allowed"
        {...props}
      />
      <span
        aria-hidden="true"
        className="pointer-events-none flex size-[18px] items-center justify-center rounded-[5px] border border-line-input bg-input text-on-primary transition-colors duration-150 peer-hover:not-peer-disabled:border-primary/80 peer-hover:not-peer-disabled:bg-hover peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus peer-checked:border-primary peer-checked:bg-primary peer-checked:peer-hover:not-peer-disabled:border-primary-hover peer-checked:peer-hover:not-peer-disabled:bg-primary-hover peer-indeterminate:border-primary peer-indeterminate:bg-primary peer-disabled:opacity-50 [&>svg]:hidden peer-checked:[&>.check-icon]:block peer-indeterminate:[&>.check-icon]:hidden peer-indeterminate:[&>.indeterminate-icon]:block"
      >
        <svg className="check-icon size-3" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2.5}>
          <path d="M3.5 8.5 6.5 11.5 12.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <svg className="indeterminate-icon size-3" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2.5}>
          <path d="M4 8h8" strokeLinecap="round" />
        </svg>
      </span>
    </span>
  );
}

/** A native checkbox with an optional label beside it and optional hint and error below. */
export function Checkbox({ label, hint, error, id, className, ...props }: CheckboxProps) {
  const field = useField({ id, hint, error });
  if (!label) {
    return <CheckboxControl {...field.controlProps} className={cn("cursor-pointer", className)} {...props} />;
  }
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label
        htmlFor={field.controlId}
        className="flex w-fit cursor-pointer items-center gap-2 text-sm has-disabled:cursor-not-allowed has-disabled:text-muted"
      >
        <CheckboxControl {...field.controlProps} {...props} />
        {label}
      </label>
      {hint && (
        <p id={field.hintId} className="pl-[26px] text-label text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={field.errorId} role="alert" className="pl-[26px] text-label text-error">
          {error}
        </p>
      )}
    </div>
  );
}
