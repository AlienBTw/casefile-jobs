import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { demoProfile } from "@/lib/demo-profile";
import { DEFAULT_SECTION_LAYOUT } from "@/lib/resume-sections";

import { ProfileEditor } from "./profile-editor";

vi.mock("next/link", () => ({
  default: (props: React.ComponentProps<"a">) => <a {...props} />,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/profile",
}));
vi.mock("../resume/actions", () => ({
  saveResumeSections: vi.fn(async () => ({ ok: true, data: null })),
}));
vi.mock("./profiles-actions", () => ({
  newProfile: vi.fn(),
  renameProfileAction: vi.fn(),
  deleteProfileAction: vi.fn(),
}));
vi.mock("./actions", () => ({
  saveBasics: vi.fn(async () => ({ ok: true, data: null })),
  createProfileLink: vi.fn(async () => ({ ok: true, data: { id: "l1", label: "Site", url: "https://example.com" } })),
  saveProfileLink: vi.fn(async () => ({ ok: true, data: null })),
  removeProfileLink: vi.fn(async () => ({ ok: true, data: { sort: 0 } })),
  restoreProfileLink: vi.fn(async () => ({ ok: true, data: { id: "l1", label: "Site", url: "https://example.com" } })),
  reorderProfileLinks: vi.fn(async () => ({ ok: true, data: null })),
  saveExperience: vi.fn(async () => ({ ok: true, data: null })),
  createExperience: vi.fn(),
  removeExperience: vi.fn(async () => ({ ok: true, data: null })),
  restoreExperience: vi.fn(),
  reorderEntries: vi.fn(async () => ({ ok: true, data: null })),
  sortEntriesByDate: vi.fn(),
  setExperienceSkill: vi.fn(async () => ({ ok: true, data: null })),
  attachNewSkill: vi.fn(),
  setRoleVolunteering: vi.fn(async () => ({ ok: true, data: null })),
  addAskedSkill: vi.fn(async () => ({ ok: true, data: null })),
  hideAskedSkill: vi.fn(async () => ({ ok: true, data: null })),
  notHereAskedSkill: vi.fn(async () => ({ ok: true, data: null })),
}));
vi.mock("@/components/toast", () => ({
  toast: vi.fn(),
  toastResult: <T,>(result: T) => result,
}));

const baseProps = {
  profileId: "p1",
  profiles: [{ id: "p1", name: "Product Designer" }],
  levels: { from: "mid" as const, to: "senior" as const },
  workplace: {
    workplace: {
      modes: ["HYBRID" as const],
      radiusKm: 50 as const,
      otherPlaces: [],
      remoteOpenTo: "country" as const,
      remoteCountries: [],
      relocate: false,
      relocatePlaces: [],
    },
    seen: true,
  },
  countries: [],
  order: { experience: "date" as const, projects: "date" as const, education: "date" as const, skills: "relevance" as const },
  sections: DEFAULT_SECTION_LAYOUT,
  roleUsage: { resumes: 0, roles: {} },
  demand: { postings: 0, items: [], hidden: [], notHere: [] },
};

describe("ProfileEditor proposed changes", () => {
  it("points to a waiting proposal, and shows nothing without one", () => {
    const { unmount } = render(<ProfileEditor {...baseProps} initial={demoProfile()} section="basics" proposals={[{ id: "prop-1", profileName: "Product Designer" }]} />);
    expect(screen.getByRole("list", { name: "Proposed changes" })).toHaveTextContent("proposed changes to your profile. Nothing has changed yet.");
    expect(screen.getByRole("link", { name: "Review changes" })).toHaveAttribute("href", "/profile/import?proposal=prop-1");
    unmount();
    render(<ProfileEditor {...baseProps} initial={demoProfile()} section="basics" />);
    expect(screen.queryByRole("link", { name: "Review changes" })).not.toBeInTheDocument();
  });
});

describe("ProfileEditor section counts", () => {
  it("doesn't count entries added and left empty", () => {
    const profile = demoProfile();
    const empty = { id: "e-empty", degree: "", school: "", startYear: null, startMonth: null, endYear: null, endMonth: null, current: false, notes: "", sort: 0 };

    render(<ProfileEditor {...baseProps} initial={{ ...profile, education: [empty] }} section="basics" />);

    expect(screen.getByRole("link", { name: /Education/ })).toHaveTextContent("None yet");
  });
});

describe("ProfileEditor inline ATS suggestions", () => {
  it("shows inline ATS error near Basics when email is missing and clears it live when fixed", () => {
    const profile = demoProfile();
    const withoutEmail = { ...profile, basics: { ...profile.basics, email: "" } };

    render(<ProfileEditor {...baseProps} initial={withoutEmail} section="basics" />);

    const banner = screen.getByRole("region", { name: "ATS suggestions for The basics" });
    expect(banner).toHaveTextContent("Missing email address");
    expect(within(banner).getByRole("link", { name: "ATS summary" })).toHaveAttribute("href", "/resume?panel=ats&profile=p1");

    const summaryCard = screen.getByRole("link", { name: /ATS summary .*check/i });
    expect(summaryCard).toHaveAttribute("href", "/resume?panel=ats&profile=p1");

    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "jane.doe@example.com" } });
    expect(screen.queryByRole("region", { name: "ATS suggestions for The basics" })).not.toBeInTheDocument();
  });

  it("shows inline ATS date warning near Experience when a role lacks start dates", () => {
    const profile = demoProfile();
    const missingDates = {
      ...profile,
      experience: profile.experience.map((entry, idx) =>
        idx === 0 ? { ...entry, startYear: null, startMonth: null, endYear: null, endMonth: null, current: false } : entry,
      ),
    };

    render(<ProfileEditor {...baseProps} initial={missingDates} section="experience" />);

    const banner = screen.getByRole("region", { name: "ATS suggestions for Work experience" });
    expect(banner).toHaveTextContent("Missing start or current dates");
  });
});
