import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ResumeDocument } from "@/components/documents/resume-document";
import { TailoredResume } from "@/components/documents/tailored-documents";
import { demoProfile, demoResumeUnits } from "@/lib/demo-profile";
import { DEFAULT_SECTION_LAYOUT } from "@/lib/resume-sections";
import { BUILT_IN_THEMES, effectiveResumeLayout } from "@/lib/themes";

const profile = demoProfile();
const today = new Date(2026, 8, 28);
const theme = (id: string) => BUILT_IN_THEMES.find((entry) => entry.id === id)!;

const headingsInDomOrder = () =>
  screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);

describe("DOM reading order & ATS-safe single-column mode", () => {
  it("preserves linear section reading order matching DEFAULT_SECTION_LAYOUT in single-column themes", () => {
    render(<ResumeDocument theme={theme("editorial")} profile={profile} paper="A4" today={today} />);
    expect(headingsInDomOrder()).toEqual([
      "Profile",
      "Experience",
      "Projects",
      "Education",
      "Certifications",
      "Publications",
      "Skills",
      "Languages",
    ]);
  });

  it("folds split sidebar themes (SPLIT / SPLIT_END) into a single linear column when ATS-safe mode is active", () => {
    for (const id of ["modern", "studio", "technical", "console"] as const) {
      const splitTheme = theme(id);
      const { container, unmount } = render(
        <ResumeDocument
          theme={splitTheme}
          profile={profile}
          paper="A4"
          layout={effectiveResumeLayout(splitTheme.layout, { atsMode: true })}
          today={today}
        />,
      );

      const page = screen.getByRole("article", { name: "Resume" });
      expect(page.className).not.toMatch(/split|sidebarEnd|tintedSidebar|sideHeadings/);
      expect(container.querySelectorAll("header a").length).toBeGreaterThan(0);
      expect(headingsInDomOrder()).toEqual([
        "Profile",
        "Experience",
        "Projects",
        "Education",
        "Certifications",
        "Publications",
        "Skills",
        "Languages",
      ]);
      unmount();
    }
  });

  it("folds SIDE_HEADINGS (Folio) into a standard single-column DOM when ATS-safe mode is active", () => {
    const folio = theme("folio");
    render(
      <ResumeDocument
        theme={folio}
        profile={profile}
        paper="A4"
        layout={effectiveResumeLayout(folio.layout, { atsMode: true })}
        today={today}
      />,
    );
    const page = screen.getByRole("article", { name: "Resume" });
    expect(page.className).not.toMatch(/sideHeadings/);
    expect(headingsInDomOrder()[0]).toBe("Profile");
  });

  it("respects custom section order in ATS-safe single-column mode and works alongside Fit to one page", () => {
    const order = ["skills", "experience", "summary", "projects", "education", "languages"];
    render(
      <TailoredResume
        resume={{ units: demoResumeUnits(), theme: theme("modern") }}
        profile={profile}
        paper="A4"
        followThemeLayout={true}
        atsMode={true}
        showPhoto={false}
        language="English"
        includeReferences={false}
        sections={{ ...DEFAULT_SECTION_LAYOUT, order, off: ["publications"] }}
        fit={2}
      />,
    );

    const headings = headingsInDomOrder();
    expect(headings.slice(0, 5)).toEqual(["Skills", "Experience", "Profile", "Projects", "Education"]);
    expect(headings).not.toContain("Publications");
    const page = screen.getByRole("article", { name: "Resume" });
    expect(Number(page.style.getPropertyValue("--pad-y"))).toBeLessThan(50);
  });

  it("keeps split DOM order deterministic when ATS mode is off", () => {
    const { unmount } = render(<ResumeDocument theme={theme("modern")} profile={profile} paper="A4" today={today} />);
    expect(headingsInDomOrder().slice(0, 4)).toEqual(["Contact", "Skills", "Languages", "Profile"]);
    unmount();

    render(<ResumeDocument theme={theme("studio")} profile={profile} paper="A4" today={today} />);
    expect(headingsInDomOrder().slice(-3)).toEqual(["Contact", "Skills", "Languages"]);
  });
});
