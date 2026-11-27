# Changelog

All notable changes to **Casefile Jobs** are documented in this file.

## Fork Point

Casefile Jobs was forked from **Dossier `v1.15.0`** ([AienTech/dossier](https://github.com/AienTech/dossier)):
- Upstream commit: `dfaabe407b95a03228c8d59c610ddb54998c81ed` (*Dossier 1.15.0*, 2026-11-18)
- Upstream tag: `v1.15.0` (`6c6c4c469bb23305654550ed15deb16087564973`)
- Branch base commit before rebrand: `3ac2314546377ab6da9b26833b5e45b1cbe5d84d`

## [Unreleased] - 2026-11-27

### Changed
- Rebranded the standalone project identity to **Casefile Jobs** (`AlienBTw/casefile-jobs`) across the web app, desktop app, static site, documentation, package manifests, Docker Compose, and GitHub workflows.
- Updated the brand mark to the Newsreader serif **"C" mark** across `BrandMark`, `src/app/icon.svg`, `src/app/favicon.ico`, `src/app/apple-icon.png`, `desktop/assets/icon.png`, `site/index.html`, and `site/og.png`.
- Replaced legacy Dossier screenshots and `demo.gif` in `.github/images/` with optimized Casefile Jobs demo screenshots (dashboard, applications board, application detail with recruiter contacts card, base resume with ATS check, profile, positions, new application, and settings) and updated `README.md` and `site/og.png`.
- Updated mock server URLs in `site/index.html` from `dossier.example.com` to `casefile.example.com`.
- Updated repository, releases, upgrade guide, and AGPL-3.0 Section 13 source links to `https://github.com/AlienBTw/casefile-jobs`.
- Removed AienTech Discord, GitHub Sponsors, and Buy Me a Coffee links and funding configuration.
- Disabled upstream AienTech telemetry (`telemetry.dossier.aien.me`) and stopped querying `api.dossier.aien.me` for announcements or the portal catalog unless `DOSSIER_API_URL` is explicitly configured by the operator.
- Replaced the embedded YouTube tour on the static site with a self-hosted Casefile Jobs product tour (`site/tour.mp4` and `site/tour-poster.jpg`, recorded by `scripts/record-tour.ts`) with chapter navigation and updated `site/build.sh` and `site/main.js`.
- Retook all 11 documentation screenshots in `.github/images/` against a production build (removing the Next.js dev badge) with populated demo states for `calendar.png`, `inbox.png`, `find-jobs.png`, and `settings.png`, and removed the orphaned `e2e/readme-video.ts` generator.
- Fixed stale documentation and example URLs in `DEVELOPMENT.md`, `.env.example`, `src/lib/env.ts`, and `site/index.html`.
- Preserved `DOSSIER_*` environment variables, database names, cookies, export/theme format identifiers, and internal code symbols for compatibility with existing self-hosted setups and data exports.
- Cleaned public landing site (`site/`) wording to present only **Casefile Jobs** and GNU AGPL-3.0 without fork/Dossier/YouTube references, while keeping Dossier base-project attribution in GitHub documentation (`README.md`, `NOTICE`, `CHANGELOG.md`, `DEVELOPMENT.md`, `CONTRIBUTING.md`) and clarifying `DOSSIER_API_URL` vs. disabled usage-ping telemetry in `README.md`.
- Migrated legacy `website`, `linkedin`, and `github` `ProfileField` rows (and `schemaVersion <= 16` exports) into ordered `ProfileLink` entries without data loss, while keeping personal link URLs redacted from MCP connector profile output.
- **Resume references**: Enabled `Include references` (`settings.includeRefs`) by default and rendered profile references on base, tailored, frozen, and group resumes (and exported PDFs) whenever the profile has non-empty references and the section is not turned off, omitting the section when empty, stacking references linearly in ATS-safe single-column mode, and wrapping long entries cleanly without horizontal overflow.
- **Default document language (`English`)**:
  - Defaulted **Settings → Documents → Write documents in** (`settings.docLanguage`), application creation, group-resume tailoring, and AI generation tasks (`tailor-resume@13`, `write-cover-letter@10`, `regenerate-unit@8`, `refine-chat@12`, `write-email@3`, `write-message@2`, `answer-question@2`, `prepare-interview@2`) to **English** for new and existing installs regardless of profile, posting, or UI language, while keeping `"The posting's language"` (`__posting`) as an explicit opt-in option alongside the 21 built-in languages and `Other language…`.
  - Updated prompt `languageRule` instructions (`src/lib/ai/tasks/prompt-parts.ts`) to require writing AI-generated text in the selected language even when the profile or job posting is in another language, translating/adapting only existing profile facts without fabrication, and clarified in Settings → Documents that changes apply to newly generated or regenerated documents while saved documents stay unchanged until regenerated.

### Added
- **Recruiter / hiring-contact finder**:
  - Added deterministic contact & email extraction (`src/lib/recruiter/find-contacts.ts`), company domain inference with DNS MX-only verification (`src/lib/recruiter/domain.ts`, never SMTP mailbox probing), and corporate email pattern guessing (`src/lib/recruiter/patterns.ts`).
  - Added optional bring-your-own-key (BYOK) providers for **Hunter** (`v2/domain-search`) and **Apollo** (`v1/mixed_people/api_search`) in `src/lib/recruiter/byok.ts`, with keys encrypted via `HUNTER_KEY` / `APOLLO_KEY` (`src/lib/secrets.ts`) and excluded from exports (`SECRET_SETTINGS`).
  - Added `find-recruiter-contacts` background job (`src/lib/jobs/recruiter-contact-finder.ts`) with progress steps (`RECRUITER_STEPS`), cancel, and retry, saving results idempotently to `RecruiterContact` (PostgreSQL & SQLite migrations `20261129100000_recruiter_contacts`; export schema `v19`).
  - Added `RecruiterCard` (`src/components/recruiter-card.tsx`) on the application detail page (`/applications/[id]`, Job posting tab) with user-initiated lookup, **Found** vs **Guess** and source labels, `mailto:` / copy actions, per-contact **Forget** control, and **General inbox** display labelling (`src/lib/recruiter/display.ts`) for unnamed role/general mailboxes, plus **Settings → Recruiter contacts** for BYOK keys and **Forget all**.
- **ATS optimizations**:
  - Added a 100% deterministic, zero-AI ATS readiness engine (`src/lib/ats-readiness.ts`) checking contact info (name, email, phone, location, link URLs), standard vs. custom section headings, experience/project/education date ranges, multi-column/floated layout risks, acronym/long-form counterpart hints, content hygiene (hidden chars, unsafe markup, leading bullet glyphs, keyword stuffing, empty units), and symbol-preserving keyword coverage against target postings or resume groups—returning structured `severity`, `explanation`, `fix`, `owner`, and section/unit metadata for every finding.
  - Added a keyboard-accessible `AtsReadinessPanel` summary component (`src/components/ats-readiness-panel.tsx`) paired with inline ATS banners and unit badges (`src/components/ats-inline-hint.tsx`) near affected sections and units across Profile (`/profile`), Base Resume (`/resume`), Application Detail (`/applications/[id]`), and Resume Group Detail (`/groups/[id]`), with explicit loading, error, and empty states and keyboard accessibility.
  - Shared the deterministic ATS rules with AI generation (`tailor-resume@12`, `write-cover-letter@9`, `regenerate-unit@7`, `refine-chat@11`, and `extract-profile`), applying deterministic post-generation auto-corrections (`sanitizeResumeUnitsForAts`, `sanitizeCoverLetterUnits`, `stripUnsafeAtsMarkup`) and regenerating at most once if AI-fixable ATS errors remain so generated resumes and cover letters do not surface AI-caused errors as user to-dos.
  - Added opt-in **ATS-safe single-column mode** (`settings.atsMode`) across Settings → Documents, Base Resume, Application Detail, Group Detail, and print routes (`/print/base`, `/print/[doc]/[id]`, `/print/group/[id]`), rendering linear single-column resumes and PDFs while preserving each theme's existing `@page` margins and Fit-to-one-page (`squeeze`) behaviour.
  - Added deterministic DOM reading-order tests (`src/components/documents/reading-order.test.tsx`), Chromium + `unpdf` PDF text-extraction reading-order tests (`src/lib/pdf/reading-order.test.ts`), AI 0-error & max-1 retry guardrail tests (`src/lib/ats-guardrails.test.ts`), and inline ATS & composer overlap UI tests.
- **Resume groups (shared resumes across comparable roles)**:
  - Added `GroupResume` and `GroupResumeVersion` models plus nullable `Application.groupResumeId` and `Application.frozenGroupResume` fields with reversible PostgreSQL and SQLite migrations (`20261128100000_group_resumes`), keeping existing individual applications unchanged.
  - Added deterministic cross-company, cross-city offer grouping (`src/lib/posting-groups.ts`) clustered by profile, compatible seniority level, role title similarity, and extracted requirements/skills overlap — strictly suggestions-only without silent assignment and leaving duplicate-listing merging (`src/lib/dedupe.ts`) unchanged.
  - Added `/groups` and `/groups/[id]` to create/rename/delete groups (detaching unsent members to editable copies with undo), inspect suggested cross-company offers, edit the shared resume with version history, tailor once for the whole group (`tailorGroupResumeJob`, 1 AI call), and opt into a group resume from `/new` without running resume tailoring AI calls.
  - Froze immutable `frozenGroupResume` snapshots when an application first reaches `SENT`, showing live vs. frozen snapshot banners and per-application cover letters/notes while preserving Leave out / Put back, Fit to one page, `ProfileLink` hyperlinks, headless PDF rendering (`/print/group/[id]`), export/import `v18` (backward-compatible with `v17` and earlier), `update_application` reconciliation (`#165`), and read-only MCP `group_resume_id`, `group_resume_name`, and `group_resume_frozen` fields.
- **Cross-portal duplicate listing filtering**:
  - Updated `linkKey` (`src/lib/job-search/search.ts`) to strip only allowlisted tracking/referral query parameters (`utm_*`, `ref`, `refId`, `trk`, `trackingId`, `fbclid`, `gclid`, `msclkid`, `mc_cid`, `mc_eid`, `source`, `src`, `campaign`, `lever-source`, `lever-via`, `gh_src`, etc.), lowercasing hosts, dropping `www.`, trailing slashes, and fragments, and sorting remaining params while preserving job-identifying query IDs (`?jk=`, `?gh_jid=`, `?jobId=`, `?job_id=`, `?ashby_jid=`, `?currentJobId=`, `?id=`).
  - Extended deterministic multi-signal `sameJob` matching (`src/lib/dedupe.ts`) with short-snippet shingled overlap and word-Jaccard similarity guarded strictly by normalized company, compatible location/remote status, seniority level, and role title compatibility so distinct roles, levels, or cities at the same company never collapse.
  - Added bounded, idempotent `rescanMerges` backfill at startup and after data import, persistent `"Not the same job"` manual ungroup tracking (`splitPostingPairs`), canonical posting resolution in `scorePostingJob` / `saveScore` / `readPostingJob` / `startApplicationFrom` / job agent / MCP connector to eliminate duplicate AI scoring calls, and a URL-backed **"Show duplicates"** toggle (`?duplicates=1`) with `"N sites"` and `"Duplicate"` indicators on Positions.
- **Exclude keywords / negative filtering**: Added comma- or Enter-separated `excludeKeywords` support across Find Jobs (`SearchFields`), recurring job-agent searches, portal engine query parameters (optional `search.exclude` config spec), post-fetch ingest filtering with per-portal `filtered` counts in `SourceBar`, a live Positions library `Exclude` filter (`?exclude=...`) with removable chips and empty state, and `exclude_keywords` on the MCP `search_jobs` tool, using a symbol-preserving token-boundary matcher (`C++`, `C#`, `.NET`, `Node.js`, `Java` vs `JavaScript`, multi-word phrases, up to 25 terms / 50 chars per term / 1,000 chars total).
- **Profile links (`#87`, `#140`)**: Added an ordered, labelled `ProfileLink` editor on Profile → Basics (add, edit, reorder, undo-on-delete) with first-class GitHub support, HTTP/HTTPS validation, and escaped clickable hyperlinks across single-column/sidebar resumes, cover letters, and headless Chromium PDFs.
- **Theme link style**: Added a per-theme `Link style` option (`LABEL` vs short `ADDRESS`, default `LABEL`) in the theme builder and live preview, along with export schema `v17`, reversible PostgreSQL/SQLite migrations (`20261126100000_profile_links`), and AI resume import `links` extraction (`extract-profile@8`).
- `NOTICE` and `CHANGELOG.md` documenting upstream Dossier attribution, fork point, and modification history.
- Added consistent Dossier base-project attribution and fork-change summaries across `README.md` (**Built on Dossier**), `DEVELOPMENT.md`, and `CONTRIBUTING.md`.
- `THIRD_PARTY_NOTICES.md` inventorying npm and desktop dependency licenses and bundled OFL-1.1 fonts.
- `password.txt` and `scratch/` rules in `.gitignore`.
- Optional `offset` pagination, empty search-name filtering, and edge-case/auth tests for the read-only `list_agent_candidates` MCP connector tool (`#117`).

### Fixed
- **Out-of-the-box PDF export & missing-browser errors**: Added a `postinstall` script (`scripts/install-chromium.mjs`) so `corepack yarn install` installs Playwright's `chromium-headless-shell` automatically for local/host runs (respecting `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`, while `Dockerfile` and CI continue using `--with-deps --only-shell chromium` and the desktop app uses Electron's built-in Chromium). Added `PdfBrowserError` (`src/lib/pdf/errors.ts`), `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` / full-Chromium fallback in `src/lib/pdf/render.ts`, and actionable error messages across `/api/pdf`, `DownloadPdfButton`, `Download all PDFs`, background jobs, and Gmail sending instead of generic 500 errors.
- **Application ATS panel & composer overlap**: Docked the ATS readiness summary panel (`data-ats-panel`) as a sibling side pane at `>= 1024px` and a full-height drawer below `1024px` (`src/app/(app)/applications/[id]/application-view.tsx`) so the bottom Ask/Refine `<Composer>` dock never overlaps ATS panel content.
- **SQLite Settings upgrade crash (`#167`)**: Ported the SQLite migration repairing empty-string JSON array defaults on `PostingSearch` and `PortalCatalog` from upstream Dossier 1.15.2 (`f0f70f5`, AGPL-3.0-only) as `20261127100000_json_array_defaults` (shifted past `20261126100000_profile_links`), along with SQLite migration regression tests (`prisma/sqlite/migrations.test.ts`).
- **Connector `update_application` omissions (`#165`, `#166`)**: Preserved left-out resume parts and reconciled Fit-to-one-page bullet omissions when updating a Draft (ported from upstream Dossier 1.15.2 `f0f70f5`), with DB regression tests.
- **Positions/Startups/Agent layout (`#168`, `#169`)**: Constrained list and preview scroll panes to stay within the viewport and gave `SourceBar` chip lists a flex basis so chips wrap cleanly without overlapping the search note (ported from upstream Dossier 1.15.2 `f0f70f5`).
- Fixed tour video UI state in `site/main.js` so `is-playing` is removed on `pause` and `ended`, and `tourVideo.play()` rejections restore the poster state and show an accessible playback error notice instead of failing silently.
- Fixed the static site tour player (`site/`) so clicking the poster resumes from the paused position, failed `play()` calls clear `aria-current` on chapter links, and the `role="status"` playback-error live region stays in the accessibility tree from page load.
- Replaced remaining user-facing `Dossier` strings in the password-hash helper, webhook `User-Agent` header (`CasefileJobs/<version>`), MCP connector and notification webhook hints, and email conversation test fixture.
- Stabilized React 19 async transition state updates in `RecurringSearches` / `SearchEditor` and widened `timed-fetch` test server delays beyond undici's `FastTimer` 499 ms tick granularity.

### Security
- Updated desktop `electron` from `45.3.3` to `45.4.1` for Chromium and V8 security fixes (ported from upstream Dossier 1.15.2 `f0f70f5`).
- Pinned transitive `effect` to `3.22.5` via `package.json` `resolutions` to address `GHSA-7589-6fvf-x4pw`.

## Pre-fork Additions on Top of Dossier 1.15.0 (2026-11-02 to 2026-11-19)

### Added
- **Profile**: Added a `github` basics field (`b1acaa4`).
- **MCP connector**: Added the read-only `list_agent_candidates` tool for listing job-agent candidates from Positions (`5e7a0a1`, `efd868c`, `3ac2314`).

### Changed
- **Resume tailoring**: Tightened the tailoring prompt and capped tailored skills to a relevant subset (`b174de7`, `daa2a2f`, `f43f1f0`).
- **Tooling & tests**: Enabled the test suite to run on Windows (`3cab485`) and excluded local `scratch/` scripts from `tsconfig.json` (`1a79785`).
