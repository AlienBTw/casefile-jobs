import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { toast } from "@/components/toast";
import { DEFAULT_FILTERS, EMPTY_QUERY, type LibraryFilters, type PostingState, type ShownPosting, type StoredSearch } from "@/lib/job-search/search";

import {
  acceptArbeitsagenturNote,
  loadLibraryCounts,
  loadLibraryPage,
  markAllPostingsSeen,
  markPostingsSeen,
  moveBackPostings,
  removeAllArchived,
  removeArchivedPostings,
  dismissFoundPosting,
  loadFullText,
  lookupPostingLink,
  removeJobSearch,
  rescanDuplicatePostings,
  restorePosting,
  runJobSearch,
  savePostingForLater,
  showMorePostings,
  splitSameJob,
  startApplicationFrom,
  startBatchScore,
  cancelAiBatchAction,
  unsavePosting,
} from "./actions";
import { prepareAgentDraft } from "../agent/actions";
import { setListingGrouping } from "./actions";
import { JobsScreen } from "./jobs-screen";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
const url = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => null, useSearchParams: () => new URLSearchParams(url.search) }));
vi.mock("../agent/actions", () => ({ prepareAgentDraft: vi.fn() }));
vi.mock("next/link", () => ({ default: ({ href, ...props }: ComponentProps<"a">) => <a href={href} {...props} /> }));
vi.mock("@/components/toast", () => ({ toast: vi.fn(), toastResult: (result: unknown) => result }));
vi.mock("@/hooks/use-job", () => ({ useJob: vi.fn() }));
vi.mock("./actions", () => ({
  acceptArbeitsagenturNote: vi.fn(),
  retryPortalSearch: vi.fn(),
  loadLibraryCounts: vi.fn(),
  loadLibraryPage: vi.fn(),
  lookupPostingLink: vi.fn(),
  markPostingsSeen: vi.fn(),
  markAllPostingsSeen: vi.fn(),
  startApplicationFrom: vi.fn(),
  runJobSearch: vi.fn(),
  removeJobSearch: vi.fn(),
  rescanDuplicatePostings: vi.fn(),
  showMorePostings: vi.fn(),
  loadFullText: vi.fn(),
  savePostingForLater: vi.fn(),
  unsavePosting: vi.fn(),
  dismissFoundPosting: vi.fn(),
  restorePosting: vi.fn(),
  splitSameJob: vi.fn(),
  moveBackPostings: vi.fn(),
  removeArchivedPostings: vi.fn(),
  removeAllArchived: vi.fn(),
  startBatchScore: vi.fn(),
  startBatchTailor: vi.fn(),
  cancelAiBatchAction: vi.fn(),
  retryAiBatchFailed: vi.fn(),
  getAiBatchStatus: vi.fn(),
  setListingGrouping: vi.fn(async () => ({ ok: true, data: null })),
}));

const countries = [
  { code: "de", name: "Germany" },
  { code: "fr", name: "France" },
];
const query = { ...EMPTY_QUERY, keywords: "product designer", place: "Hamburg", country: "de" };
const state: PostingState = { postingId: null, new: false, saved: false, dismissed: false, applicationId: null, score: null, scores: [], foundOn: [{ portal: "JSEARCH", url: "" }], archived: false, stillListedAt: null, agentSearches: [], agent: null };

const posting = (id: string, extra: Partial<ShownPosting> = {}): ShownPosting => ({
  source: "JSEARCH",
  externalId: id,
  title: `Designer ${id}`,
  company: `Company ${id}`,
  place: "Hamburg",
  remote: false,
  salary: "",
  postedAt: "2026-09-30T00:00:00.000Z",
  url: `https://jobs.example/${id}`,
  via: "LinkedIn",
  description: `The whole posting ${id}.`,
  complete: true,
  state,
  ...extra,
});

const stored = (postings: ShownPosting[], next: string | null = null, filtered = 0): StoredSearch => ({
  id: "run-1",
  source: "JSEARCH",
  query,
  ranAt: "today at 14:32",
  postings,
  next,
  portals: [{ id: "JSEARCH", status: "done", found: postings.length, filtered, next, message: null }],
  jobId: null,
});

const screenProps: ComponentProps<typeof JobsScreen> = {
  sources: ["JSEARCH"],
  countries,
  query,
  filters: DEFAULT_FILTERS,
  library: { postings: [], total: 0, more: false },
  searches: [],
  foundSearch: null,
  counts: { open: 0, new: 0, saved: 0, applied: 0, dismissed: 0, archived: 0 },
  today: "2026-10-03T12:00:00.000Z",
};

/** What a search found: the library filtered to it (E22-5). */
const found = (postings: ShownPosting[], next: string | null = null) => ({
  library: { postings, total: postings.length, more: false },
  foundSearch: stored(postings, next),
  filters: { ...DEFAULT_FILTERS, found: "run-1" } satisfies LibraryFilters,
  counts: { open: postings.length, new: 0, saved: 0, applied: 0, dismissed: 0, archived: 0 },
});
/** The library showing one kind of posting. */
const showing = (show: LibraryFilters["show"], postings: ShownPosting[], counts: Partial<ComponentProps<typeof JobsScreen>["counts"]> = {}) => ({
  library: { postings, total: postings.length, more: false },
  filters: { ...DEFAULT_FILTERS, show },
  counts: { open: 0, new: 0, saved: 0, applied: 0, dismissed: 0, archived: 0, ...counts },
});

/** Opens a filter chip's menu and picks one of its choices (#519). */
async function choose(chip: string, option: string) {
  await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${chip}: `) }));
  await userEvent.click(screen.getByRole("menuitemradio", { name: option }));
}

function renderScreen(props: Partial<ComponentProps<typeof JobsScreen>> = {}) {
  return render(<JobsScreen {...screenProps} {...props} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  url.search = "";
  vi.mocked(runJobSearch).mockResolvedValue({ ok: true, data: { ok: true, id: "run-2" } });
  vi.mocked(removeJobSearch).mockResolvedValue({ ok: true, data: null, toast: "Search removed." });
  vi.mocked(savePostingForLater).mockResolvedValue({ ok: true, data: { postingId: "p1" } });
  vi.mocked(unsavePosting).mockResolvedValue({ ok: true, data: null });
  vi.mocked(dismissFoundPosting).mockResolvedValue({ ok: true, data: { wasSaved: false } });
  vi.mocked(restorePosting).mockResolvedValue({ ok: true, data: null });
  vi.mocked(loadLibraryCounts).mockResolvedValue({ ok: true, data: screenProps.counts });
});

describe("the search form", () => {
  it("points to Settings while job search is off", () => {
    renderScreen({ sources: [] });
    expect(screen.getByRole("heading", { name: "Choose where to search" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Set up job search" })).toHaveAttribute("href", "/settings?section=jobs");
    expect(screen.queryByRole("search")).not.toBeInTheDocument();
  });

  it("starts from the search it's given, and says which source it searches", () => {
    renderScreen();
    expect(screen.getByRole("heading", { level: 1, name: "Positions" })).toBeInTheDocument();
    const form = screen.getByRole("search", { name: "Search postings" });
    expect(within(form).getByLabelText("What")).toHaveValue("product designer");
    expect(within(form).getByLabelText("Where")).toHaveValue("Hamburg");
    expect(within(form).getByLabelText("Country")).toHaveValue("de");
    expect(within(form).getByLabelText("Within")).toHaveValue("25");
    expect(screen.getByText(/Search for a role, a skill or a company/)).toBeInTheDocument();
  });

  it("runs the search, which is kept, and opens it (E14-10)", async () => {
    renderScreen();
    await userEvent.selectOptions(screen.getByLabelText("Within"), "50");
    await userEvent.click(screen.getByLabelText("Remote only"));
    await userEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(runJobSearch).toHaveBeenCalledWith({ query: { ...query, radiusKm: 50, remoteOnly: true } });
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/jobs?found=run-2", { scroll: false }));
  });

  it("shows what went wrong, with Try again when the source isn't answering", async () => {
    vi.mocked(runJobSearch).mockResolvedValue({ ok: true, data: { ok: false, problem: "unavailable", message: "JSearch isn't answering right now." } });
    renderScreen();
    await userEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("JSearch isn't answering right now.");
    expect(router.push).not.toHaveBeenCalled();

    vi.mocked(runJobSearch).mockResolvedValue({ ok: true, data: { ok: true, id: "run-3" } });
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/jobs?found=run-3", { scroll: false }));
    expect(runJobSearch).toHaveBeenCalledTimes(2);
  });

  it("toasts a failure of the action itself", async () => {
    vi.mocked(runJobSearch).mockResolvedValue({ ok: false, error: "Something went wrong on the server. Please try again." });
    renderScreen();
    await userEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Something went wrong on the server. Please try again."));
  });

  it("says when the search in the URL is no longer kept", () => {
    renderScreen({ missingSearch: true });
    expect(screen.getByText("That search is no longer kept. Search again, or choose another under Found by.")).toBeInTheDocument();
  });

  it("asks for keywords and a country first", async () => {
    renderScreen({ query: EMPTY_QUERY });
    await userEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(screen.getByText("Type what you're looking for.")).toBeInTheDocument();
    expect(screen.getByText("Choose a country.")).toBeInTheDocument();
    expect(runJobSearch).not.toHaveBeenCalled();
    // Without a place, the radius has nothing to go by.
    expect(screen.getByLabelText("Within")).toBeDisabled();
  });

  it("has no radius for a source without one", () => {
    renderScreen({ sources: ["FREEHIRE"] });
    expect(screen.getByLabelText("Within")).toBeDisabled();
    expect(screen.getByText("FreeHire has no distance filter")).toBeInTheDocument();
  });

  it("keeps the distance while one portal switched on takes it, naming those that ignore it (#517)", () => {
    renderScreen({ sources: ["FREEHIRE", "ARBEITSAGENTUR"] });
    expect(screen.getByLabelText("Within")).toBeEnabled();
    expect(screen.getByText("FreeHire ignores the distance")).toBeInTheDocument();
  });

  it("says when the source doesn't cover the country", async () => {
    renderScreen({ sources: ["ARBEITSAGENTUR"] });
    await userEvent.selectOptions(screen.getByLabelText("Country"), "fr");
    expect(screen.getByText("Bundesagentur für Arbeit doesn't list jobs in France.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(runJobSearch).not.toHaveBeenCalled();
  });

  it("searches a country one portal switched on covers, naming those that don't (#517)", async () => {
    renderScreen({ sources: ["ARBEITSAGENTUR", "JSEARCH"] });
    await userEvent.selectOptions(screen.getByLabelText("Country"), "fr");
    expect(screen.getByText("Bundesagentur für Arbeit doesn't list jobs in France.")).toBeInTheDocument();
    expect(screen.getByLabelText("Country")).not.toHaveAttribute("aria-invalid", "true");
    await userEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(runJobSearch).toHaveBeenCalled();
  });

  it("warns that Adzuna can only add 'remote' to the words", async () => {
    renderScreen({ sources: ["JSEARCH", "ADZUNA"] });
    await userEvent.click(screen.getByLabelText("Remote only"));
    expect(screen.getByText("Adzuna has no remote filter, so this adds “remote” to your search.")).toBeInTheDocument();
  });

  it("follows the URL's search on Back and forward", () => {
    const { rerender } = renderScreen();
    rerender(<JobsScreen {...screenProps} query={{ ...query, keywords: "nurse" }} />);
    expect(screen.getByLabelText("What")).toHaveValue("nurse");
  });

  it("lets users add comma/Enter exclude phrases, remove chips, validate invalid input, and submit excludes", async () => {
    const user = userEvent.setup();
    renderScreen();
    const excludeInput = screen.getByLabelText("Exclude");
    // Spaces stay part of the phrase; comma commits the phrase.
    await user.type(excludeInput, "senior manager,");
    expect(excludeInput).toHaveValue("");
    expect(screen.getByRole("button", { name: "Remove exclude keyword senior manager" })).toBeInTheDocument();

    // Enter commits the typed term without submitting the outer form.
    await user.type(excludeInput, "C++{Enter}");
    expect(runJobSearch).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Remove exclude keyword C++" })).toBeInTheDocument();

    // Empty / whitespace-only Enter shows an actionable error.
    await user.type(excludeInput, "   {Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent("Exclude keywords cannot be empty.");

    // Remove one chip and submit.
    await user.click(screen.getByRole("button", { name: "Remove exclude keyword senior manager" }));
    await user.type(excludeInput, "unpaid internship");
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(runJobSearch).toHaveBeenCalledWith({
      query: { ...query, excludeKeywords: ["C++", "unpaid internship"] },
    });
  });

  it("clears all exclude chips via Clear all", async () => {
    const user = userEvent.setup();
    renderScreen({ query: { ...query, excludeKeywords: ["java", ".NET"] } });
    await user.click(screen.getByRole("button", { name: "Clear all" }));
    expect(screen.queryByRole("button", { name: /Remove exclude keyword/ })).not.toBeInTheDocument();
  });
});

describe("the results", () => {
  it("lists the postings and shows the first one's whole text", () => {
    renderScreen({ ...found([posting("a", { salary: "EUR 70,000 a year", remote: true }), posting("b")], "cursor:2") });
    // The source bar says what was asked and when (E32-3), above the library filtered to what it found.
    const bar = within(screen.getByRole("region", { name: "Search" }));
    expect(bar.getAllByRole("listitem").map((chip) => chip.textContent)).toEqual(["product designer", "Hamburg + 25 km", "Germany", "Any time"]);
    expect(bar.getByText("Searched today at 14:32 · 2 found")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "More from JSearch" })).toBeInTheDocument();
    expect(screen.getByText("2 postings")).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "Postings" });
    const items = within(list).getAllByRole("button", { name: /^Designer/ });
    expect(items.map((item) => item.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
    expect(items[0]).toHaveTextContent("Company a · Hamburg · Remote");
    expect(items[0]).toHaveTextContent("3 days ago · LinkedIn · EUR 70,000 a year · not scored yet");
    expect(screen.getByRole("heading", { level: 2, name: "Designer a" })).toBeInTheDocument();
    expect(screen.getByText("The whole posting a.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open posting/ })).toHaveAttribute("href", "https://jobs.example/a");
    expect(screen.getByRole("link", { name: /Open posting/ })).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("shows another posting when it's picked, and moves with the arrow keys", async () => {
    renderScreen({ ...found([posting("a"), posting("b"), posting("c")]) });
    await userEvent.click(screen.getByRole("button", { name: /^Designer b/ }));
    expect(screen.getByRole("heading", { level: 2, name: "Designer b" })).toBeInTheDocument();
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("button", { name: /^Designer c/ })).toHaveFocus();
    expect(screen.getByRole("heading", { level: 2, name: "Designer c" })).toBeInTheDocument();
    await userEvent.keyboard("{ArrowDown}{ArrowUp}{ArrowUp}");
    expect(screen.getByRole("heading", { level: 2, name: "Designer a" })).toBeInTheDocument();
  });

  it("says a portal didn't answer, rather than to try fewer words, when nothing was found", () => {
    const failed = { ...stored([]), portals: [{ id: "JSEARCH" as const, status: "failed" as const, found: 0, filtered: 0, next: null, message: "No answer." }] };
    renderScreen({ ...found([]), foundSearch: failed });
    expect(screen.getByText("JSearch didn't answer, so no postings for “product designer” came from it. Try again.")).toBeInTheDocument();
    expect(screen.queryByText(/bigger radius|fewer words/)).not.toBeInTheDocument();
  });

  it("announces one posting in the singular", () => {
    renderScreen({ ...found([posting("a")]) });
    expect(screen.getByText("1 posting found.")).toBeInTheDocument();
  });

  it("updates the tab counts after Save, unsave, Dismiss and Undo, without a reload", async () => {
    const counts = { open: 1, new: 0, saved: 0, applied: 0, dismissed: 0, archived: 0 };
    renderScreen({ ...found([posting("a")]) });
    const tab = (name: string) => screen.getByRole("link", { name: new RegExp(`^${name}`) });

    vi.mocked(loadLibraryCounts).mockResolvedValue({ ok: true, data: { ...counts, saved: 1 } });
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(tab("Saved")).toHaveTextContent("1"));

    vi.mocked(loadLibraryCounts).mockResolvedValue({ ok: true, data: counts });
    await userEvent.click(screen.getByRole("button", { name: "Saved" }));
    await waitFor(() => expect(tab("Saved")).toHaveTextContent("0"));

    vi.mocked(loadLibraryCounts).mockResolvedValue({ ok: true, data: { ...counts, open: 0, dismissed: 1 } });
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(tab("Dismissed")).toHaveTextContent("1"));

    vi.mocked(loadLibraryCounts).mockResolvedValue({ ok: true, data: counts });
    const undo = vi.mocked(toast).mock.calls.at(-1)![1] as { action: { onClick: () => void } };
    act(() => undo.action.onClick());
    await waitFor(() => expect(tab("Dismissed")).toHaveTextContent("0"));
  });

  it("saves a posting and takes it out of Saved again", async () => {
    renderScreen({ ...found([posting("a")]) });
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    const { state: _ignored, ...sent } = posting("a");
    void _ignored;
    expect(savePostingForLater).toHaveBeenCalledWith({ posting: sent });
    expect(screen.getByRole("button", { name: "Saved" })).toHaveAttribute("aria-pressed", "true");
    expect(within(screen.getByRole("list", { name: "Postings" })).getByText("Saved")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Saved" }));
    expect(unsavePosting).toHaveBeenCalledWith({ source: "JSEARCH", externalId: "a" });
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });

  it("dismisses a posting, with Undo, and can show the dismissed ones", async () => {
    vi.mocked(dismissFoundPosting).mockResolvedValue({ ok: true, data: { wasSaved: true } });
    renderScreen({ ...found([posting("a", { state: { ...state, saved: true } }), posting("b")]) });
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("button", { name: /^Designer a/ })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Designer b" })).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith("Dismissed. It won't come back, from any search.", { action: { label: "Undo", onClick: expect.any(Function) } });

    vi.mocked(toast).mock.calls[0][1]!.action!.onClick();
    await waitFor(() => expect(restorePosting).toHaveBeenCalledWith({ source: "JSEARCH", externalId: "a", saved: true }));
    expect(await screen.findByRole("heading", { level: 2, name: "Designer a" })).toBeInTheDocument();
  });

  it("brings back a dismissed posting from Dismissed", async () => {
    renderScreen({ ...showing("dismissed", [posting("a", { state: { ...state, dismissed: true } })], { dismissed: 1 }) });
    await userEvent.click(screen.getByRole("button", { name: "Bring back" }));
    expect(restorePosting).toHaveBeenCalledWith({ source: "JSEARCH", externalId: "a", saved: false });
    expect(await screen.findByText("Nothing dismissed. Postings you dismiss never come back, from any search, and wait here.")).toBeInTheDocument();
  });

  it("says when a dismiss didn't work", async () => {
    vi.mocked(dismissFoundPosting).mockResolvedValue({ ok: false, error: "Something went wrong on the server. Please try again." });
    renderScreen({ ...found([posting("a")]) });
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(toast).toHaveBeenCalledWith("Something went wrong on the server. Please try again.");
    expect(screen.getByRole("button", { name: /^Designer a/ })).toBeInTheDocument();
  });

  it("asks the search's portal for more, into the library", async () => {
    vi.mocked(showMorePostings).mockResolvedValue({ ok: true, data: { ok: true, postings: [posting("c")], next: null } });
    renderScreen({ ...found([posting("a"), posting("b")], "cursor:2") });
    await userEvent.click(screen.getByRole("button", { name: "More from JSearch" }));
    expect(showMorePostings).toHaveBeenCalledWith({ searchId: "run-1" });
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
  });

  it("runs the same search again, as a new one", async () => {
    renderScreen({ ...found([posting("a")]) });
    await userEvent.click(screen.getByRole("button", { name: "Search again" }));
    expect(runJobSearch).toHaveBeenCalledWith({ query });
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/jobs?found=run-2", { scroll: false }));
  });

  it("says when the next page didn't come", async () => {
    vi.mocked(showMorePostings).mockResolvedValue({ ok: true, data: { ok: false, problem: "quota", message: "No searches left." } });
    renderScreen({ ...found([posting("a")], "cursor:2") });
    await userEvent.click(screen.getByRole("button", { name: "More from JSearch" }));
    expect(toast).toHaveBeenCalledWith("No searches left.");
  });

  it("gets the whole text when the source only sent the start", async () => {
    vi.mocked(loadFullText).mockResolvedValue({ ok: true, data: { text: "Everything about the role." } });
    renderScreen({ ...found([posting("a", { complete: false, description: "The start…" })]) });
    expect(screen.getByText("Getting the whole posting…")).toBeInTheDocument();
    expect(await screen.findByText("Everything about the role.")).toBeInTheDocument();
  });

  it("shows the start, and says so, when the rest can't be had", async () => {
    vi.mocked(loadFullText).mockResolvedValue({ ok: true, data: { text: null } });
    renderScreen({ ...found([posting("a", { complete: false, description: "The start…" })]) });
    expect(await screen.findByText(/This is only the start of the posting/)).toBeInTheDocument();
    expect(screen.getByText("The start…")).toBeInTheDocument();
  });

  it("opens on the posting Jump to asked for (E27-6)", () => {
    url.search = "show=saved&focus=JSEARCH%3Ab";
    const saved = { ...state, saved: true };
    renderScreen({ ...showing("saved", [posting("a", { state: saved }), posting("b", { state: saved })]) });
    expect(screen.getByRole("button", { name: /^Designer b/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /^Designer a/ })).toHaveAttribute("aria-pressed", "false");
  });

  it("starts an application from the selected posting (E14-8)", async () => {
    vi.mocked(startApplicationFrom).mockResolvedValue({ ok: true, data: { postingId: "p 1" } });
    renderScreen({ ...found([posting("a"), posting("b")]) });
    await userEvent.click(screen.getByRole("button", { name: /^Designer b/ }));
    await userEvent.click(screen.getByRole("button", { name: "Start application →" }));
    const { state: _ignored, ...sent } = posting("b");
    void _ignored;
    expect(startApplicationFrom).toHaveBeenCalledWith({ posting: sent });
    expect(router.push).toHaveBeenCalledWith("/new?posting=p%201");
    expect(screen.getByRole("button", { name: "Starting…" })).toHaveAttribute("aria-disabled", "true");
  });

  it("stays put when starting doesn't work", async () => {
    vi.mocked(startApplicationFrom).mockResolvedValue({ ok: false, error: "Something went wrong on the server. Please try again." });
    renderScreen({ ...found([posting("a")]) });
    await userEvent.click(screen.getByRole("button", { name: "Start application →" }));
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Start application →" })).toBeInTheDocument();
  });

  it("links a posting you've applied for to its application", () => {
    renderScreen({ ...found([posting("a", { state: { ...state, applicationId: "app-1" } })]) });
    expect(within(screen.getByRole("list", { name: "Postings" })).getByText("Applied")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the application" })).toHaveAttribute("href", "/applications/app-1");
  });

  it("says when nothing was found", () => {
    renderScreen({ ...found([]) });
    expect(screen.getByText("No postings for “product designer” within 25 km of Hamburg. Try a bigger radius or fewer words.")).toBeInTheDocument();
  });

  it("says when nothing was found on a source without a radius", () => {
    renderScreen({ sources: ["FREEHIRE"], ...found([]), foundSearch: { ...stored([]), source: "FREEHIRE" } });
    expect(screen.getByText("No postings for “product designer” in Hamburg. Try fewer words.")).toBeInTheDocument();
  });

  it("labels each of Adzuna's postings with a link to its site for the posting's country, as its terms ask", () => {
    const url = "https://www.adzuna.de/land/ad/4721394012?se=abc&utm_medium=api&utm_source=dossier&v=1";
    renderScreen({ sources: ["ADZUNA"], ...found([posting("a", { source: "ADZUNA", url }), posting("b", { source: "ADZUNA", url })]) });
    const labels = screen.getAllByRole("link", { name: "Jobs by Adzuna (opens in a new tab)" });
    // One on each card and one on the posting shown.
    expect(labels).toHaveLength(3);
    for (const label of labels) {
      expect(label).toHaveAttribute("href", "https://www.adzuna.de");
      expect(label).toHaveAttribute("target", "_blank");
    }
  });

  it("names the Bundesagentur für Arbeit in plain text, on the posting only", () => {
    renderScreen({ sources: ["ARBEITSAGENTUR"], ...found([posting("a", { source: "ARBEITSAGENTUR" })]) });
    expect(screen.getAllByText("Source: Bundesagentur für Arbeit")).toHaveLength(1);
    expect(screen.queryByRole("link", { name: /Source: Bundesagentur/ })).not.toBeInTheDocument();
  });
});

describe("problems", () => {
  const failWith = async (problem: "key" | "quota", message: string) => {
    vi.mocked(runJobSearch).mockResolvedValue({ ok: true, data: { ok: false, problem, message } });
    renderScreen({ ...found([posting("a")]) });
    await userEvent.click(screen.getByRole("button", { name: "Search again" }));
    return screen.findByRole("alert");
  };

  it("sends key problems to Settings, above what earlier searches found", async () => {
    expect(await failWith("key", "JSearch didn't accept your key.")).toHaveTextContent("JSearch didn't accept your key.");
    expect(screen.getByRole("link", { name: "Open Settings → Job search" })).toHaveAttribute("href", "/settings?section=jobs");
    expect(screen.getByRole("list", { name: "Postings" })).toBeInTheDocument();
  });

  it("just says so when the quota is used up", async () => {
    const alert = await failWith("quota", "No searches left.");
    expect(alert).toHaveTextContent("No searches left.");
    expect(within(alert).queryByRole("link")).not.toBeInTheDocument();
    expect(within(alert).queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("the Bundesagentur für Arbeit (#223)", () => {
  it("shows its note above the search until it's ticked", async () => {
    vi.mocked(acceptArbeitsagenturNote).mockResolvedValue({ ok: true, data: null });
    renderScreen({ sources: ["ARBEITSAGENTUR"], arbeitsagenturNote: true });
    expect(screen.getByRole("note")).toHaveTextContent(/has no official API.*on your own responsibility/);
    await userEvent.click(screen.getByRole("checkbox", { name: "I understand, and choose this source myself" }));
    expect(acceptArbeitsagenturNote).toHaveBeenCalledWith({});
    expect(router.refresh).toHaveBeenCalled();
  });

  it("leaves the note out once it's accepted, and for other sources", () => {
    renderScreen({ sources: ["ARBEITSAGENTUR"] });
    expect(screen.queryByRole("checkbox", { name: /I understand/ })).not.toBeInTheDocument();
  });

  it("links each posting to its ad on arbeitsagentur.de, next to the employer's own link", () => {
    const ba = posting("10000-1234-S", { source: "ARBEITSAGENTUR", url: "https://careers.example/1" });
    renderScreen({ sources: ["ARBEITSAGENTUR"], ...found([ba]) });
    expect(screen.getByRole("link", { name: /Open posting/ })).toHaveAttribute("href", "https://careers.example/1");
    expect(screen.getByRole("link", { name: /On arbeitsagentur\.de/ })).toHaveAttribute("href", "https://www.arbeitsagentur.de/jobsuche/jobdetail/10000-1234-S");
  });

  it("has one link when the posting's own link is its ad", () => {
    const ba = posting("10000-1234-S", { source: "ARBEITSAGENTUR", url: "https://www.arbeitsagentur.de/jobsuche/jobdetail/10000-1234-S" });
    renderScreen({ sources: ["ARBEITSAGENTUR"], ...found([ba]) });
    expect(screen.queryByRole("link", { name: /On arbeitsagentur\.de/ })).not.toBeInTheDocument();
  });
});

describe("the positions library (E22-5)", () => {
  it("has tabs with how many each holds, the Archive last, and the filters as chips (E32-3)", () => {
    renderScreen({ counts: { open: 12, new: 3, saved: 2, applied: 1, dismissed: 1, archived: 4 } });
    const tabs = within(screen.getByRole("navigation", { name: "Where they stand" })).getAllByRole("link");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["All open 12", "New 3", "Saved 2", "Applied for 1", "Dismissed 1", "Archive 4"]);
    expect(tabs[0]).toHaveAttribute("aria-current", "page");
    expect(tabs[2]).toHaveAttribute("href", "/jobs?show=saved");
    expect(tabs[5]).toHaveAttribute("href", "/jobs?tab=archive");
    for (const label of ["Found by", "Portal", "Posted within", "Covers", "Sort"]) expect(screen.getByRole("button", { name: new RegExp(`^${label}: `) })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Covers: any" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sort: Best fit" })).toBeInTheDocument();
  });

  it("filters by search, portal, age and score, each a new address", async () => {
    const days = [{ day: "Today", searches: [{ id: "run-1", source: "JSEARCH", query, found: 4, time: "14:32" }] }];
    renderScreen({ searches: days });
    await userEvent.click(screen.getByRole("button", { name: /^Found by: / }));
    expect(screen.getByRole("menuitemradio", { name: /product designer · Hamburg, 25 km · Today 14:32/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("menuitemradio", { name: /Today 14:32/ }));
    expect(router.push).toHaveBeenLastCalledWith("/jobs?found=run-1", { scroll: false });
    await choose("Portal", "Adzuna");
    expect(router.push).toHaveBeenLastCalledWith("/jobs?portal=ADZUNA", { scroll: false });
    await choose("Posted within", "past week");
    expect(router.push).toHaveBeenLastCalledWith("/jobs?age=week", { scroll: false });
    await choose("Covers", "at least half");
    expect(router.push).toHaveBeenLastCalledWith("/jobs?covers=half", { scroll: false });
    await choose("Sort", "Newest");
    expect(router.push).toHaveBeenLastCalledWith("/jobs?sort=new", { scroll: false });
  });

  it("marks a new posting, which stops being new once it's opened", async () => {
    const fresh = (id: string, postingId: string) => posting(id, { state: { ...state, new: true, postingId } });
    renderScreen({ library: { postings: [fresh("a", "p-a"), fresh("b", "p-b")], total: 2, more: false }, counts: { open: 2, new: 2, saved: 0, applied: 0, dismissed: 0, archived: 0 } });
    const second = screen.getByRole("button", { name: /^Designer b/ });
    expect(second).toHaveTextContent("New");
    // Shown first on its own, a posting isn't opened yet.
    expect(markPostingsSeen).not.toHaveBeenCalled();
    await userEvent.click(second);
    expect(markPostingsSeen).toHaveBeenCalledWith({ postingIds: ["p-b"] });
    expect(screen.getByRole("button", { name: /^Designer b/ })).not.toHaveTextContent("New");
  });

  it("marks all as seen", async () => {
    vi.mocked(markAllPostingsSeen).mockResolvedValue({ ok: true, data: { count: 3 } });
    renderScreen({ counts: { open: 3, new: 3, saved: 0, applied: 0, dismissed: 0, archived: 0 } });
    const button = screen.getByRole("button", { name: "Mark all as seen" });
    expect(button.className).toContain("min-h-[30px]");
    await userEvent.click(button);
    expect(markAllPostingsSeen).toHaveBeenCalledWith({ filters: DEFAULT_FILTERS });
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
  });

  it("loads the library's next page through the same filters", async () => {
    vi.mocked(loadLibraryPage).mockResolvedValue({ ok: true, data: { postings: [posting("c")], more: false } });
    renderScreen({ library: { postings: [posting("a"), posting("b")], total: 3, more: true } });
    expect(screen.getByText("3 postings, showing 2")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(loadLibraryPage).toHaveBeenCalledWith({ filters: DEFAULT_FILTERS, offset: 2 });
    expect(await screen.findByRole("button", { name: /^Designer c/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show more" })).not.toBeInTheDocument();
  });

  it("removes a search; what it found stays", async () => {
    renderScreen({ ...found([posting("a")]) });
    await userEvent.click(screen.getByRole("button", { name: "Remove this search" }));
    expect(removeJobSearch).toHaveBeenCalledWith({ id: "run-1" });
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/jobs", { scroll: false }));
  });

  it("lists saved postings even with every portal off", () => {
    renderScreen({ sources: [], ...showing("saved", [posting("a", { state: { ...state, saved: true } })], { saved: 1 }) });
    expect(screen.getByRole("heading", { name: "Choose where to search" })).toBeInTheDocument();
    expect(screen.getByText("1 saved posting")).toBeInTheDocument();
  });

  it("takes an unsaved posting out of Saved, with Undo", async () => {
    renderScreen({ ...showing("saved", [posting("a", { state: { ...state, saved: true } }), posting("b", { state: { ...state, saved: true } })], { saved: 2 }) });
    await userEvent.click(screen.getByRole("button", { name: "Saved" }));
    expect(unsavePosting).toHaveBeenCalledWith({ source: "JSEARCH", externalId: "a" });
    expect(screen.queryByRole("button", { name: /^Designer a/ })).not.toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith("Removed from Saved.", { action: { label: "Undo", onClick: expect.any(Function) } });
  });

  it("says when there's nothing saved, dismissed, new or found", () => {
    const { unmount } = renderScreen({ ...showing("saved", []) });
    expect(screen.getByText("Nothing saved yet. Save a posting to keep it here.")).toBeInTheDocument();
    unmount();
    const second = renderScreen({ ...showing("new", []) });
    expect(screen.getByText("Nothing new. Every posting here has been opened.")).toBeInTheDocument();
    second.unmount();
    renderScreen();
    expect(screen.getByText(/Every posting a search finds lands here, once/)).toBeInTheDocument();
  });});

describe("the same job on several portals (E22-6)", () => {
  const foundOn = [
    { portal: "JSEARCH", url: "https://www.linkedin.com/jobs/view/1" },
    { portal: "ADZUNA", url: "https://www.adzuna.de/details/2" },
    { portal: "FREEHIRE", url: "https://careers.northwind.example/jobs/3" },
  ];
  const twice = posting("a", { url: foundOn[0].url, state: { ...state, postingId: "p-a", foundOn } });

  it("shows a posting once, saying which other portals found it, each with its link", () => {
    renderScreen({ library: { postings: [twice], total: 1, more: false } });
    const row = screen.getByRole("button", { name: /^Designer a/ });
    expect(row).toHaveTextContent(/Adzuna and FreeHire/);
    expect(row).toHaveTextContent("3 sites");
    const line = screen.getByText(/Found on/);
    expect(line).toHaveTextContent(/^Found on JSearch.*, Adzuna.* and FreeHire.*, as the same job\. Not the same job$/);
    expect(within(line).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(foundOn.map((entry) => entry.url));
  });

  it("opens the employer's own link when one of the portals has it", () => {
    renderScreen({ library: { postings: [twice], total: 1, more: false } });
    expect(screen.getByRole("link", { name: /^Open posting/ })).toHaveAttribute("href", foundOn[2].url);
    expect(screen.queryByRole("link", { name: /^Find posting/ })).not.toBeInTheDocument();
  });

  it("shows them apart again on Not the same job", async () => {
    vi.mocked(splitSameJob).mockResolvedValue({ ok: true, data: { count: 2 } });
    renderScreen({ library: { postings: [twice], total: 1, more: false } });
    await userEvent.click(screen.getByRole("button", { name: "Not the same job" }));
    expect(splitSameJob).toHaveBeenCalledWith({ postingId: "p-a" });
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
  });

  it("has no Not the same job for a posting found on one portal", () => {
    renderScreen({ library: { postings: [posting("b")], total: 1, more: false } });
    expect(screen.queryByRole("button", { name: "Not the same job" })).not.toBeInTheDocument();
  });

  it("toggles Show duplicates via URL params and renders duplicate badges/banners", async () => {
    const user = userEvent.setup();
    renderScreen({ filters: { ...DEFAULT_FILTERS, portal: "JSEARCH" } });
    const toggle = screen.getByRole("button", { name: "Show duplicates" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await user.click(toggle);
    expect(router.push).toHaveBeenLastCalledWith("/jobs?portal=JSEARCH&duplicates=1", { scroll: false });

    const duplicate = posting("dup", {
      source: "ADZUNA",
      state: { ...state, postingId: "p-dup", duplicateOf: { postingId: "p-a", portal: "JSEARCH", title: "Designer a" } },
    });
    vi.mocked(splitSameJob).mockResolvedValue({ ok: true, data: { count: 1 } });
    const active = renderScreen({
      filters: { ...DEFAULT_FILTERS, showDuplicates: true },
      library: { postings: [duplicate], total: 1, more: false },
    });
    const activeToggle = active.getAllByRole("button", { name: "Show duplicates" }).at(-1)!;
    expect(activeToggle).toHaveAttribute("aria-pressed", "true");
    await user.click(activeToggle);
    expect(router.push).toHaveBeenLastCalledWith("/jobs", { scroll: false });

    expect(active.getByRole("button", { name: /^Designer dup/ })).toHaveTextContent("Duplicate");
    expect(active.getByText(/Duplicate of “Designer a” on JSearch\./)).toBeInTheDocument();
    await user.click(active.getByRole("button", { name: "Not the same job" }));
    expect(splitSameJob).toHaveBeenCalledWith({ postingId: "p-dup" });
  });

  it("shows same-portal reposts with distinct link labels, listing count, and Not the same job", async () => {
    const reposts = [
      { portal: "JSEARCH", url: "https://www.linkedin.com/jobs/view/1" },
      { portal: "JSEARCH", url: "https://www.linkedin.com/jobs/view/2" },
    ];
    const grouped = posting("repost", { url: reposts[0].url, state: { ...state, postingId: "p-repost", foundOn: reposts } });
    vi.mocked(splitSameJob).mockResolvedValue({ ok: true, data: { count: 1 } });
    renderScreen({ library: { postings: [grouped], total: 1, more: false } });

    const row = screen.getByRole("button", { name: /^Designer repost/ });
    expect(row).toHaveTextContent("2 listings");
    expect(row).toHaveTextContent("JSearch (2 listings)");
    const line = screen.getByText(/Found on/);
    expect(within(line).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(reposts.map((entry) => entry.url));
    expect(screen.getByRole("link", { name: /^JSearch \(1\)/ })).toHaveAttribute("href", reposts[0].url);
    expect(screen.getByRole("link", { name: /^JSearch \(2\)/ })).toHaveAttribute("href", reposts[1].url);

    await userEvent.click(screen.getByRole("button", { name: "Not the same job" }));
    expect(splitSameJob).toHaveBeenCalledWith({ postingId: "p-repost" });
  });

  it("handles split errors without refreshing", async () => {
    const grouped = posting("err", {
      state: {
        ...state,
        postingId: "p-err",
        foundOn: [
          { portal: "JSEARCH", url: "https://www.linkedin.com/jobs/view/1" },
          { portal: "ADZUNA", url: "https://www.adzuna.de/details/2" },
        ],
      },
    });
    vi.mocked(splitSameJob).mockResolvedValue({ ok: false, error: "Split failed" });
    renderScreen({ library: { postings: [grouped], total: 1, more: false } });
    await userEvent.click(screen.getByRole("button", { name: "Not the same job" }));
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("rescans duplicates from Positions: refreshes on merge, skips refresh on zero, and recovers on failure", async () => {
    const counts = { open: 3, new: 0, saved: 0, applied: 0, dismissed: 0, archived: 0 };
    vi.mocked(rescanDuplicatePostings).mockResolvedValueOnce({ ok: true, data: { count: 2 } });
    renderScreen({ counts });
    const rescanButton = screen.getByRole("button", { name: "Rescan duplicates" });
    expect(rescanButton.className).toContain("min-h-[30px]");
    await userEvent.click(rescanButton);
    expect(rescanDuplicatePostings).toHaveBeenCalledWith({});
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));

    vi.mocked(rescanDuplicatePostings).mockResolvedValueOnce({ ok: true, data: { count: 0 } });
    await userEvent.click(screen.getByRole("button", { name: "Rescan duplicates" }));
    await waitFor(() => expect(rescanDuplicatePostings).toHaveBeenCalledTimes(2));
    expect(router.refresh).toHaveBeenCalledTimes(1);

    let rejectRescan!: (err: Error) => void;
    vi.mocked(rescanDuplicatePostings).mockReturnValueOnce(new Promise((_, reject) => { rejectRescan = reject; }));
    await userEvent.click(screen.getByRole("button", { name: "Rescan duplicates" }));
    const busy = screen.getByRole("button", { name: "Rescanning…" });
    expect(busy).toHaveAttribute("aria-disabled", "true");
    rejectRescan(new Error("network"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Rescan duplicates" })).not.toHaveAttribute("aria-disabled"));
    expect(toast).toHaveBeenCalledWith("Couldn't rescan duplicates. Try again.");
  });
});

describe("the Archive (E22-7)", () => {
  const archived = (id: string, extra: Partial<PostingState> = {}) => posting(id, { state: { ...state, postingId: `p-${id}`, new: true, archived: true, ...extra } });
  const inArchive = (postings: ShownPosting[]) => ({
    library: { postings, total: postings.length, more: false },
    filters: { ...DEFAULT_FILTERS, tab: "archive" as const },
    counts: { open: 4, new: 1, saved: 0, applied: 0, dismissed: 0, archived: postings.length },
    archiveDays: 60,
  });

  it("is the last tab, with how many it holds and when postings move there (PL2)", () => {
    renderScreen(inArchive([archived("a"), archived("b")]));
    const tabs = screen.getByRole("navigation", { name: "Where they stand" });
    expect(within(tabs).getByRole("link", { name: /Archive/ })).toHaveAttribute("aria-current", "page");
    expect(within(tabs).getByRole("link", { name: /Archive/ })).toHaveTextContent("2");
    expect(within(tabs).getByRole("link", { name: /^All open/ })).toHaveAttribute("href", "/jobs");
    expect(screen.getByText(/move here 60 days after a search last found them/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Change the days" })).toHaveAttribute("href", "/settings?section=jobs");
  });

  it("marks one a search found again as still listed, and nothing as new", () => {
    renderScreen(inArchive([archived("a", { stillListedAt: "2026-10-03T08:00:00.000Z" }), archived("b")]));
    expect(screen.getByRole("button", { name: /^Designer a/ })).toHaveTextContent("Still listed · Today");
    expect(screen.getByRole("button", { name: /^Designer b/ })).not.toHaveTextContent("New");
  });

  it("moves back or removes the posting shown", async () => {
    vi.mocked(moveBackPostings).mockResolvedValue({ ok: true, data: { count: 1 } });
    vi.mocked(removeArchivedPostings).mockResolvedValue({ ok: true, data: { count: 1 } });
    renderScreen(inArchive([archived("a"), archived("b")]));
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Move back" }));
    expect(moveBackPostings).toHaveBeenCalledWith({ postingIds: ["p-a"] });
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Designer a/ })).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(removeArchivedPostings).toHaveBeenCalledWith({ postingIds: ["p-b"] });
    expect(router.refresh).toHaveBeenCalled();
  });

  it("moves back or removes those selected", async () => {
    vi.mocked(removeArchivedPostings).mockResolvedValue({ ok: true, data: { count: 2 } });
    renderScreen(inArchive([archived("a"), archived("b"), archived("c")]));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select “Designer a”" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select “Designer c”" }));
    expect(screen.getByRole("checkbox", { name: "2 selected" })).toBePartiallyChecked();
    const bar = screen.getByRole("checkbox", { name: "2 selected" }).closest("div.flex-wrap") as HTMLElement;
    await userEvent.click(within(bar).getByRole("button", { name: "Remove" }));
    expect(removeArchivedPostings).toHaveBeenCalledWith({ postingIds: ["p-a", "p-c"] });
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Designer/ })).toHaveLength(1));
  });

  it("removes all it shows once that's confirmed", async () => {
    vi.mocked(removeAllArchived).mockResolvedValue({ ok: true, data: { count: 2 } });
    renderScreen(inArchive([archived("a"), archived("b")]));
    await userEvent.click(screen.getByRole("button", { name: "Remove all" }));
    const dialog = screen.getByRole("alertdialog", { name: "Remove all 2 postings in the Archive?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(removeAllArchived).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Remove all" }));
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove all" }));
    expect(removeAllArchived).toHaveBeenCalledWith({ filters: { ...DEFAULT_FILTERS, tab: "archive" } });
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
  });

  it("says when it's empty", () => {
    renderScreen(inArchive([]));
    expect(screen.getByText("Nothing in the Archive. A posting you don't save, apply for or dismiss moves here 60 days after a search last found it.")).toBeInTheDocument();
  });
});

describe("what the job agent found (E22-8)", () => {
  const byAgent = (id: string, agent: PostingState["agent"]) => posting(id, { state: { ...state, postingId: `p-${id}`, agentSearches: ["Designers in Hamburg"], agent } });

  it("is a choice under Found by", async () => {
    renderScreen();
    await choose("Found by", "the job agent");
    expect(router.push).toHaveBeenLastCalledWith("/jobs?found=agent", { scroll: false });
  });

  it("says which of its searches found a posting", () => {
    renderScreen({ library: { postings: [byAgent("a", null)], total: 1, more: false } });
    expect(screen.getByRole("button", { name: /^Designer a/ })).toHaveTextContent("Found by the agent · Designers in Hamburg");
  });

  it("prepares a draft from a posting it scored, and links to one it wrote", async () => {
    vi.mocked(prepareAgentDraft).mockResolvedValue({ ok: true, data: { jobId: "draft-job", applicationId: null } });
    const scored = byAgent("a", { candidateId: "c-a", status: "SCORED", applicationId: null });
    const drafted = byAgent("b", { candidateId: "c-b", status: "DRAFTED", applicationId: "app-b" });
    renderScreen({ library: { postings: [scored, drafted], total: 2, more: false } });
    await userEvent.click(screen.getByRole("button", { name: "Prepare draft" }));
    expect(prepareAgentDraft).toHaveBeenCalledWith({ candidateId: "c-a" });
    expect(await screen.findByRole("button", { name: "Preparing draft…" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^Designer b/ }));
    expect(screen.getByRole("link", { name: "Review the draft" })).toHaveAttribute("href", "/applications/app-b");
  });

  it("says when it found nothing yet", () => {
    renderScreen({ filters: { ...DEFAULT_FILTERS, found: "agent" }, counts: { open: 3, new: 0, saved: 0, applied: 0, dismissed: 0, archived: 0 } });
    expect(screen.getByText("Nothing from the job agent here yet. What its runs find lands here, best first.")).toBeInTheDocument();
  });
});

describe("exclude keywords in SourceBar and Positions LibraryBar", () => {
  it("shows minus chips and filtered-out count in SourceBar", () => {
    const withExcludes = stored([posting("a")], null, 2);
    withExcludes.query = { ...query, excludeKeywords: ["senior manager", "C++"] };
    renderScreen({
      library: { postings: [posting("a")], total: 1, more: false },
      foundSearch: withExcludes,
      filters: { ...DEFAULT_FILTERS, found: "run-1" },
      counts: { open: 1, new: 0, saved: 0, applied: 0, dismissed: 0, archived: 0 },
    });
    const bar = within(screen.getByRole("region", { name: "Search" }));
    expect(bar.getAllByRole("listitem").map((chip) => chip.textContent)).toContain("minus senior manager, C++");
    expect(bar.getByText("Searched today at 14:32 · 1 found · 2 filtered out by your excludes")).toBeInTheDocument();
  });

  it("filters Positions library via Exclude chip, removable pills, Clear excludes, and shows empty state", async () => {
    const user = userEvent.setup();
    renderScreen({ counts: { open: 3, new: 0, saved: 0, applied: 0, dismissed: 0, archived: 0 } });
    await user.click(screen.getByRole("button", { name: /^Exclude: / }));
    const input = screen.getByLabelText("Exclude from list");
    await user.type(input, "senior manager,");
    expect(router.push).toHaveBeenLastCalledWith("/jobs?exclude=senior+manager", { scroll: false });

    const second = renderScreen({
      filters: { ...DEFAULT_FILTERS, exclude: ["senior manager", "C++"] },
      counts: { open: 3, new: 0, saved: 0, applied: 0, dismissed: 0, archived: 0 },
    });
    expect(second.getByText(/No postings match with your current excludes \(senior manager, C\+\+\)\. Try removing an excluded term\./)).toBeInTheDocument();
    await user.click(second.getByRole("button", { name: "Remove exclude filter senior manager" }));
    expect(router.push).toHaveBeenLastCalledWith("/jobs?exclude=C%2B%2B", { scroll: false });
    await user.click(second.getByRole("button", { name: "Clear excludes" }));
    expect(router.push).toHaveBeenLastCalledWith("/jobs", { scroll: false });
  });

  it("supports multi-select batch toolbar, hides it on Dismissed/Archive, and preserves active batch across filter changes", async () => {
    const user = userEvent.setup();
    const first = posting("1");
    const second = posting("2");
    vi.mocked(startBatchScore).mockResolvedValue({
      ok: true,
      data: {
        batch: {
          id: "batch-ui-1",
          kind: "score",
          provider: "ANTHROPIC",
          mode: "cloud_batch",
          concurrency: 1,
          status: "SUBMITTED",
          total: 2,
          succeeded: 0,
          failed: 0,
          jobId: "job-ui-1",
          error: null,
          createdAt: "2026-12-02T10:00:00.000Z",
          finishedAt: null,
          items: [],
        },
      },
    });
    vi.mocked(cancelAiBatchAction).mockResolvedValue({
      ok: true,
      data: {
        batch: {
          id: "batch-ui-1",
          kind: "score",
          provider: "ANTHROPIC",
          mode: "cloud_batch",
          concurrency: 1,
          status: "CANCELLED",
          total: 2,
          succeeded: 0,
          failed: 0,
          jobId: "job-ui-1",
          error: "Cancelled.",
          createdAt: "2026-12-02T10:00:00.000Z",
          finishedAt: "2026-12-02T10:01:00.000Z",
          items: [
            { id: "i1", itemKey: "k1", label: "Designer 1", status: "CANCELLED", attempts: 0, error: "Cancelled.", result: null },
          ],
        },
      },
    });

    const view = renderScreen(showing("open", [first, second], { open: 2 }));
    const scoreBtn = screen.getByRole("button", { name: "Batch score" });
    const tailorBtn = screen.getByRole("button", { name: "Batch prepare drafts" });
    expect(scoreBtn).toBeDisabled();
    expect(tailorBtn).toBeDisabled();

    await user.click(screen.getByRole("checkbox", { name: "Select all" }));
    expect(scoreBtn).toBeEnabled();
    expect(tailorBtn).toBeEnabled();

    await user.click(scoreBtn);
    expect(startBatchScore).toHaveBeenCalledWith({
      postings: [expect.objectContaining({ externalId: "1" }), expect.objectContaining({ externalId: "2" })],
      profiles: undefined,
    });
    expect(await screen.findByText("Batch scoring")).toBeInTheDocument();

    // Changing filters/tab keeps BatchProgressBar visible (lifted above PostingResults).
    view.rerender(
      <JobsScreen
        {...screenProps}
        filters={{ ...DEFAULT_FILTERS, show: "dismissed" }}
        library={{ postings: [posting("3", { state: { ...state, dismissed: true } })], total: 1, more: false }}
        counts={{ open: 2, new: 0, saved: 0, applied: 0, dismissed: 1, archived: 0 }}
      />,
    );
    expect(screen.getByText("Batch scoring")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Batch score" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(cancelAiBatchAction).toHaveBeenCalledWith({ batchId: "batch-ui-1" });
    expect(await screen.findByRole("button", { name: "Retry failed (1)" })).toBeInTheDocument();
  });

  it("renders initialBatch loaded from server on reload or restart", () => {
    renderScreen({
      ...showing("open", [posting("1")], { open: 1 }),
      initialBatch: {
        id: "batch-reloaded",
        kind: "tailor",
        provider: "LOCAL",
        mode: "queue",
        concurrency: 1,
        status: "PARTIAL",
        total: 2,
        succeeded: 1,
        failed: 1,
        jobId: "job-reloaded",
        error: "Casefile Jobs restarted before this batch finished.",
        createdAt: "2026-12-02T10:00:00.000Z",
        finishedAt: "2026-12-02T10:05:00.000Z",
        items: [{ id: "i1", itemKey: "k1", label: "Designer 1", status: "FAILED", attempts: 1, error: "Restarted", result: null }],
      },
    });
    expect(screen.getByText("Batch draft preparation")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry failed (1)" })).toBeInTheDocument();
  });

  it("shows Find posting search fallback when a posting has no link", () => {
    const noLink = posting("nolink", {
      url: "",
      title: "Staff Engineer",
      company: "Casefile",
      place: "Berlin",
      state: { ...state, postingId: "p-nolink", foundOn: [] },
    });
    renderScreen({ library: { postings: [noLink], total: 1, more: false } });
    expect(screen.queryByRole("link", { name: /^Open posting/ })).not.toBeInTheDocument();
    const findLink = screen.getByRole("link", { name: /^Find posting/ });
    expect(findLink).toHaveAttribute(
      "href",
      "https://www.google.com/search?q=%22Staff+Engineer%22+%22Casefile%22+Berlin",
    );
    expect(findLink).toHaveAttribute("target", "_blank");
    expect(findLink).toHaveAttribute("rel", "noopener noreferrer");
    expect(findLink).toHaveTextContent("(opens in a new tab)");
    expect(screen.getByRole("button", { name: "Look up posting link" })).toBeInTheDocument();
  });

  it("looks up a posting link on demand, guards double clicks, and shows Open posting after save", async () => {
    const user = userEvent.setup();
    let resolveLookup!: (value: { ok: true; data: { found: true; url: string }; toast: string }) => void;
    vi.mocked(lookupPostingLink).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveLookup = resolve;
        }),
    );

    const noLink = posting("nolink-save", {
      url: "",
      title: "Staff Engineer",
      company: "Casefile",
      place: "Berlin",
      state: { ...state, postingId: "p-nolink-save", foundOn: [] },
    });
    renderScreen({ library: { postings: [noLink], total: 1, more: false } });

    const btn = screen.getByRole("button", { name: "Look up posting link" });
    await user.click(btn);
    expect(screen.getByRole("button", { name: "Looking up link…" })).toHaveAttribute("aria-disabled", "true");
    await user.click(screen.getByRole("button", { name: "Looking up link…" }));
    expect(lookupPostingLink).toHaveBeenCalledTimes(1);
    expect(lookupPostingLink).toHaveBeenCalledWith({ source: "JSEARCH", externalId: "nolink-save" });

    resolveLookup({ ok: true, data: { found: true, url: "https://boards.greenhouse.io/casefile/jobs/1" }, toast: "Posting link saved." });

    await waitFor(() => expect(screen.getByRole("link", { name: /^Open posting/ })).toHaveAttribute("href", "https://boards.greenhouse.io/casefile/jobs/1"));
    expect(screen.queryByRole("link", { name: /^Find posting/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Look up posting link|Looking up link/ })).not.toBeInTheDocument();
  });

  it("shows a clear message and keeps Find posting when lookup finds nothing", async () => {
    const user = userEvent.setup();
    vi.mocked(lookupPostingLink).mockResolvedValue({
      ok: true,
      data: { found: false, message: "Casefile couldn't find a verified posting link for this role. You can use Find posting to search the web." },
    });

    const noLink = posting("nolink-miss", {
      url: "",
      title: "Staff Engineer",
      company: "Casefile",
      place: "Berlin",
      state: { ...state, postingId: "p-nolink-miss", foundOn: [] },
    });
    renderScreen({ library: { postings: [noLink], total: 1, more: false } });

    await user.click(screen.getByRole("button", { name: "Look up posting link" }));

    await waitFor(() => expect(screen.getByRole("note")).toHaveTextContent(/Casefile couldn't find a verified posting link/));
    expect(screen.getByRole("link", { name: /^Find posting/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Open posting/ })).not.toBeInTheDocument();
  });
});

describe("listings that share a resume", () => {
  const grouping = {
    optedOut: ["JSEARCH:c"],
    groups: [
      {
        key: "JSEARCH:a",
        name: "Product Designer",
        sharedSkills: [],
        groupResume: null,
        members: ["a", "b"].map((id) => ({ key: `JSEARCH:${id}`, postingId: `p-${id}`, title: `Designer ${id}`, company: `Company ${id}` })),
      },
    ],
  };
  const list = () => renderScreen({ ...found([posting("a"), posting("b"), posting("c")]), grouping });

  it("says which listings get one resume, opens a member, and takes one out", async () => {
    list();
    expect(screen.getAllByText("One resume for 2")).toHaveLength(2);
    expect(screen.getByText("One resume for 2 similar listings")).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole("list", { name: "Listings sharing the resume" })).getByRole("button", { name: "Designer b · Company b" }));
    expect(screen.getByRole("heading", { level: 2, name: "Designer b" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Give this one its own resume: Designer b · Company b" }));
    expect(setListingGrouping).toHaveBeenCalledWith({ source: "JSEARCH", externalId: "b", grouped: false });
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
  });

  it("removes another member in one click, with Undo, and no dialog", async () => {
    list();
    await userEvent.click(within(screen.getByRole("list", { name: "Listings sharing the resume" })).getByRole("button", { name: "Designer b · Company b" }));
    await userEvent.click(screen.getByRole("button", { name: "Remove Designer a · Company a from the group" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(setListingGrouping).toHaveBeenLastCalledWith({ source: "JSEARCH", externalId: "a", grouped: false });
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.any(String), { action: { label: "Undo", onClick: expect.any(Function) } }));
    vi.mocked(toast).mock.calls.at(-1)![1]!.action!.onClick();
    await waitFor(() => expect(setListingGrouping).toHaveBeenLastCalledWith({ source: "JSEARCH", externalId: "a", grouped: true }));
  });

  it("leaves a single listing on its own, and lets one that was taken out back in", async () => {
    list();
    await userEvent.click(screen.getByRole("button", { name: /Designer c/ }));
    expect(screen.queryByText(/similar listings$/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Group it with similar listings again" }));
    expect(setListingGrouping).toHaveBeenCalledWith({ source: "JSEARCH", externalId: "c", grouped: true });
  });
});
