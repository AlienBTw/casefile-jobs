import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Checkbox } from "./checkbox";
import { Input } from "./input";
import { Select } from "./select";
import { Textarea } from "./textarea";

describe("form controls", () => {
  it("label the control and describe it with the hint and error", () => {
    render(<Input label="Website" hint="Include https://." error="That isn't a web address." />);
    const input = screen.getByLabelText("Website");
    expect(input).toHaveAccessibleDescription("Include https://. That isn't a web address.");
    expect(input).toBeInvalid();
  });

  it("leave out ARIA attributes that have nothing to point at", () => {
    render(<Input label="Full name" />);
    const input = screen.getByLabelText("Full name");
    expect(input).not.toHaveAttribute("aria-describedby");
    expect(input).not.toHaveAttribute("aria-invalid");
  });

  it("keep an id passed by the caller", () => {
    render(<Textarea id="posting" label="Job posting" hint="Paste all of it." />);
    const textarea = screen.getByLabelText("Job posting");
    expect(textarea).toHaveAttribute("id", "posting");
    expect(textarea).toHaveAccessibleDescription("Paste all of it.");
  });

  it("work for selects and checkboxes", () => {
    render(
      <>
        <Select label="Paper size" error="Pick a size.">
          <option>A4</option>
        </Select>
        <Checkbox label="Show my age on resumes" hint="Many advise leaving it out." />
      </>,
    );
    expect(screen.getByLabelText("Paper size")).toHaveAccessibleDescription("Pick a size.");
    expect(screen.getByRole("checkbox", { name: "Show my age on resumes" })).toHaveAccessibleDescription(
      "Many advise leaving it out.",
    );
  });
});

describe("Checkbox a11y and visual contract", () => {
  it("supports unlabelled checkboxes and forwards id and aria props to the native input", () => {
    render(<Checkbox id="listing-1" aria-label="Select Senior Engineer" />);
    const input = screen.getByRole("checkbox", { name: "Select Senior Engineer" });
    expect(input).toHaveAttribute("id", "listing-1");
    expect(input).not.toHaveAttribute("aria-describedby");
    expect(input).not.toHaveAttribute("aria-invalid");
  });

  it("renders a 24px (size-6) hit target and focus-visible ring on the visual box", () => {
    render(<Checkbox aria-label="Select Senior Engineer" />);
    const input = screen.getByRole("checkbox", { name: "Select Senior Engineer" });
    const hitTarget = input.parentElement;
    expect(hitTarget).toHaveClass("size-6");

    const visualBox = hitTarget?.querySelector('[aria-hidden="true"]');
    expect(visualBox).toHaveClass("peer-focus-visible:outline-2", "peer-focus-visible:outline-offset-2", "peer-focus-visible:outline-focus");
  });

  it("exposes checked state and renders checked-state classes and check icon", () => {
    render(<Checkbox label="Accept" checked onChange={() => {}} />);
    const input = screen.getByRole("checkbox", { name: "Accept" });
    expect(input).toBeChecked();

    const visualBox = input.parentElement?.querySelector('[aria-hidden="true"]');
    expect(visualBox).toHaveClass("peer-checked:bg-primary", "peer-checked:border-primary");
    expect(visualBox?.querySelector("svg.check-icon")).toBeInTheDocument();
  });

  it("exposes indeterminate state and renders indeterminate classes and bar icon", () => {
    render(
      <Checkbox
        label="Select all"
        ref={(el) => {
          if (el) el.indeterminate = true;
        }}
      />,
    );
    const input = screen.getByRole("checkbox", { name: "Select all" }) as HTMLInputElement;
    expect(input.indeterminate).toBe(true);

    const visualBox = input.parentElement?.querySelector('[aria-hidden="true"]');
    expect(visualBox).toHaveClass("peer-indeterminate:bg-primary", "peer-indeterminate:border-primary");
    expect(visualBox?.querySelector("svg.indeterminate-icon")).toBeInTheDocument();
  });
});
