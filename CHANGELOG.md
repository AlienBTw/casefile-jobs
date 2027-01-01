# Changelog

All notable changes to **Casefile Jobs** are documented in this file.

## Fork Point

Casefile Jobs was forked from **Dossier `v1.15.0`** ([AienTech/dossier](https://github.com/AienTech/dossier)):
- Upstream commit: `dfaabe407b95a03228c8d59c610ddb54998c81ed` (*Dossier 1.15.0*, 2026-11-18)
- Upstream tag: `v1.15.0` (`6c6c4c469bb23305654550ed15deb16087564973`)
- Branch base commit before rebrand: `3ac2314546377ab6da9b26833b5e45b1cbe5d84d`

## [1.17.1] - 2027-01-01

### Added

- A connected AI tool can fill in your profile: give it your CV or notes and ask it to fill in your Casefile Jobs profile (`propose_profile_changes`). Nothing changes until you review what's new and what's already there, then add or discard it; a waiting proposal is also shown on the Profile page. No AI provider is needed in Casefile Jobs. Apps already connected with permission to change things can use it without connecting again.

### Fixed

- Importing a resume no longer adds an entry twice when the file lists it twice or spaces its name differently, and no longer overwrites a role with a separate, earlier or later spell at the same company under the same title.

## [1.17.0] - 2026-12-30

The stable release of 1.17.0, with everything in the betas below and these fixes.

### Fixed

- A connected AI tool that searches for jobs is now told when the portals failed or were skipped, instead of reporting that there are no jobs. When only some did, the result says which and why.
- Positions says a portal didn't answer and to try again, instead of suggesting a bigger radius or fewer words.
- Screen readers hear "1 posting found", not "1 postings found".
- Experience, project, education and other entries added and left empty no longer print an empty heading on resumes or count toward profile sections and strength. They stay in your profile.
- The Saved, Dismissed and other counts in Positions update as you save, dismiss or bring back a posting, without a reload.
- The setup guide's last screen no longer calls a profile with roles or skills but no name "Not set up".

## [1.17.0-beta.9] - 2026-12-30

### Added

- In the desktop app on this computer, several people can use it, each with their own applications, profiles, settings, AI keys and connected MCP apps. There are no accounts or passwords: you pick a name, from the top bar or File, and with more than one person the app asks who's using it when it opens. All data stays on this computer, and anyone using this computer account can open any name. Scheduled work and MCP apps only work for the person who is open.

## [1.17.0-beta.8] - 2026-12-30

### Changed

- In the desktop app on this computer, you now allow an app connecting over MCP in the Casefile Jobs window: it comes to the front with Allow and Deny, and your browser carries on by itself. The browser no longer needs signing in. Help → Sign in my browser stays for using Casefile Jobs in a browser.
- In the desktop app, the setup guide's AI step offers **An AI tool you already have** (Claude Code, Antigravity, opencode, Codex or another MCP app), with no API key: the command or config to copy, and a status that says once it's connected. The app's own AI buttons, and the job agent's automatic scoring and drafting, still need an AI provider.
- Settings → MCP connector has a tab for opencode. In the desktop app its Claude tab leads with Claude Code, and the steps for web apps, which can't reach this computer, are left out.
- The desktop app speaks of this computer rather than of your server.

### Fixed

- In the desktop app, **Write it with Claude** and Score in Find jobs no longer open a claude.ai chat, which couldn't reach your computer. They show the prompt to copy into the AI tool you connected, and the button reads **Write it with your AI tool**.
- Settings no longer warns that scoring can't run before you've ever chosen an AI provider; it says scoring isn't set up yet.

## [1.17.0-beta.7] - 2026-12-28

### Security

- Updated packages with known security problems, including the one that reads job posting web pages, which a very large page could use to tie up the processor.

## [1.17.0-beta.6] - 2026-12-27

### Fixed

- The server log now says what went wrong for a database error, such as which unique constraint or missing column, instead of only its type and code. The data the query was handling is still left out.
- An error message with several lines can no longer put some of them in the server log as part of the stack trace.

## [1.17.0-beta.5] - 2026-12-25

### Fixed

- Over MCP, a new resume that takes an application out of its resume group now says so and names the group, even when saving the change then fails.
- Over MCP, an unexpected error in a tool now answers with a short plain message and is logged on the server. It could send the app the raw error, with database details, file paths and source lines.
- Over MCP, the same change sent twice at once to an application in a resume group now succeeds both times. One of the two could fail on a duplicate resume.

## [1.17.0-beta.4] - 2026-12-24

### Changed

- Apps connected over MCP, such as Claude, now list the roles, projects, degrees and skills left off a resume, and no longer save an empty Skills section.
- Reading an application over MCP shows the names and numbers to check.
- Drafting a job over MCP that already has an application now says so.
- The MCP tool descriptions explain when drafts share a resume.

### Fixed

- Over MCP, a sent shared resume is reported as staying as it was sent, instead of as missing.
- Claude is no longer told that other applications are unchanged when none shared the resume.
- MCP errors now say whether the search or the posting number is wrong, and that only http and https links work.
- Contacts that older Hunter lookups saved are now shown as unverified, with the reason, until a new lookup finds them published.
- In new scores, many common section headings and simple "we are hiring" lines no longer count as requirements, though other wordings still can. Longer bulleted one-word requirements such as "Kubernetes" now count. A cloud batch still waiting from before this update fails its items; retry them to score them.

## [1.17.0-beta.3] - 2026-12-24

### Added

- New drafts from similar listings are grouped automatically and share one resume; each application keeps its own cover letter. This covers drafts from the Agent, batch drafting and apps connected over MCP, and New application joins a matching group unless you choose its own resume.
- Groups say why their listings are together, and what each one asks for.
- One click takes a listing or application out of a group or a suggested group, with Undo.

### Changed

- "Check this" no longer treats the job posting as proof: a skill or number that only the posting mentions is now marked.
- When an app connected over MCP, such as Claude, revises a shared resume, that application gets its own copy and the others stay unchanged.
- Recruiter lookup checks that a website found through the posting's link or email address belongs to the employer before using it, and drops Hunter addresses on another domain.
- Addresses Hunter inferred are listed as unverified guesses, not as found, and are not saved.

### Removed

- Recruiter lookup no longer makes up email addresses from common patterns.
- Apollo is no longer offered, because its search returns no email addresses. A key you saved earlier can be removed in Settings.

### Fixed

- A brief database error after an AI answer no longer makes you pay for the same answer again, as long as the app keeps running.
- The ATS check recognises German section headings and more ways of writing a skill, shows no keyword score when there is nothing to compare, and reports fewer false problems.
- ATS clean-up no longer changes ordinary text such as ".NET" or "List<T>" as if it were formatting.
- Section headings in PDFs are less widely spaced, so text extraction doesn't split them into single letters.
- A written email is addressed only to an address the posting gives in full, not to part of a longer one.

## [1.17.0-beta.2] - 2026-12-22

### Added

- Scores saved over MCP (`save_job_scores`) can include the posting's requirements and whether your profile covers each one.
- The connect page says when Casefile Jobs can't check the name an app chose for itself.

### Changed

- A score without a list of requirements shows its fit in words in Positions, instead of saying the posting lists none.
- The Agent screen shows the fit of a posting scored without requirements in words, such as "Good fit", and says "Not scored" only for postings it didn't score.
- A batch draft stops if the profile you chose for it has been deleted, instead of writing from another one.
- Looking up a posting link now needs the page's title to have the same words as the posting's, apart from labels such as "(Remote)".
- `save_application` over MCP says when the posting already had an application.
- The website workflow runs only where the repository variable `PAGES_ENABLED` is `true`.
- The privacy notice says that the MCP connector is on by default in the desktop app while it runs.

### Fixed

- A cloud batch that expires, fails or is cancelled keeps the results it had already finished.
- Temporary errors while collecting a cloud batch are retried, and temporary files at the provider are cleaned up more reliably.
- Retry on a cloud batch collects what the earlier run finished and submits only the rest.
- Retrying a cloud scoring batch no longer matches earlier answers to the wrong posting text.
- A batch result that can't be saved is retried without running the AI again, and counted once.
- A batch draft no longer creates a second application if you started one meanwhile.
- A desktop database update no longer overwrites an earlier copy of your database.
- When a desktop database update fails again after installing another version, the error says where the backup is.
- Uploading several documents at once can't exceed the file or storage limit.
- A job site that redirects to a broken address shows "couldn't be reached" instead of an error.
- Searching another country over MCP searches the whole country, not your profile's city.
- A posting link that can't be read gives an MCP client one instruction instead of two.
- When an MCP client can't read a posting with `get_posting`, the message now says to ask you for its text and save or draft with it.
- MCP errors now say when a score is missing its search or posting, and name a country that isn't recognised.
- Settings → Data and backups no longer scrolls sideways because of a long folder path.

### Security

- On the desktop app, Delete everything signs out connected MCP apps.
- Delete everything also deletes recruiter contacts.
- A connector refresh token whose stored record was deleted can't be used again.
- Fetching links and connector details refuses the same private and reserved addresses, including several that were let through.
- Building the app no longer copies backups, scratch files or coverage reports into the output.
- A local Docker build skips scratch files, `password.txt` and local databases.

## [1.17.0-beta.1] - 2026-12-11

### Added

- Update notice: in the desktop app it links to the installer for your system (Windows, or AppImage and .deb) with its checksums; on a server it shows the Docker Compose command to copy; and it can show what is new in the release.
- Desktop app: when the daily check finds a newer version, a dialog offers **Download and restart** (Windows installer and AppImage). Nothing is downloaded or installed without a click, and the .deb still downloads by hand.
- Settings → About: **Include beta versions** offers pre-releases (such as 1.17.0-beta.1). They are marked as pre-releases on GitHub and never tagged `latest`.

### Changed

- A pre-release now counts as older than the version it leads up to (1.17.0-beta.1 is older than 1.17.0).
- Releases now include `latest.yml`, `latest-linux.yml` and block maps for the updater.

## [1.16.3] - 2026-12-11

### Changed

- In the desktop app, the MCP connector is on while the app runs. Settings → MCP connector shows it as on and no longer has a switch. Servers and Docker installs keep the switch. Disconnect all apps still signs every app out.
- Commits and pull requests are checked for AI co-author trailers (a CI check and an opt-in commit-msg hook).

## [1.16.2] - 2026-12-10

### Changed
- **ESLint 10**: upgraded from ESLint 9.39.5, the last 9.x release, which `yarn npm audit` flagged as deprecated. The repository lints clean, and the bundled React, TypeScript, Next.js and jsx-a11y rules and the `skipDuplicates` rule still report violations. `eslint-config-next` 16.4.6 still lists ESLint 9 in some bundled plugins' peer ranges, so `yarn install` prints peer-dependency warnings; they are harmless.
- **Third-party notices**: `THIRD_PARTY_NOTICES.md` follows the ESLint 10 dependency changes (32 package versions out, 27 in, all permissively licensed) and the license counts are recomputed.
- **Dead code**: removed `export` from 27 symbols that only their own file uses, and deleted the unused `USAGE_PING_HOST` and `scopeList`. No behaviour changes.

### Fixed
- **`yarn generate`** now always builds both Prisma clients. `prisma7.config.ts` picks the schema from `DATABASE_URL`, so with an SQLite `DATABASE_URL` the PostgreSQL client stayed stale and typecheck failed on newer models. A small script (`scripts/generate.mjs`) runs both generations.
- **Tests in other time zones**: the vitest and Playwright configs, the end-to-end app server and the browser context now run in UTC, so the four tests that expected UTC times pass on any machine, not just CI.
- **Tooling**: `scripts/record-tour.ts` imports the declared `playwright-core` instead of the undeclared `playwright`, and `knip.json` no longer lists paths that don't exist and knows the end-to-end fake servers and the tour script.

## [1.16.1] - 2026-12-08

### Fixed
- **Desktop Linux `.deb` packaging**: set the Linux package maintainer in `desktop/electron-builder.yml` so the `.deb` installer builds cleanly.
- **Release workflow**: reuse an existing GitHub release for a tag instead of creating a duplicate draft release when the tag already has one, and clarify the desktop workflow failure message when a release is already published.

## [1.16.0] - 2026-12-07

### Added
- **Posting link fallback & on-demand lookup**:
  - **Search fallback (`Find posting`)**: when a posting in **Positions** or **Job agent** has no saved link, Casefile Jobs renders a **Find posting** button that opens a web search (`https://www.google.com/search?q=...`) with the quoted title, company, and optional location.
  - **On-demand real posting link lookup (`Look up posting link`)**: added `src/lib/posting-lookup.ts` and authenticated Server Actions (`lookupPostingLink` in `src/app/(app)/jobs/actions.ts`, `lookupCandidateLink` in `src/app/(app)/agent/actions.ts`) to discover candidate URLs from enabled job-search portals and the posting text on demand, rank known ATS / company career pages above job boards, fetch candidates through the SSRF-guarded `fetchHtml` (`src/lib/posting-fetch.ts`), verify `https://` final URLs and both normalized title and company (rejecting search/listing pages and expired postings), and save `Posting.url` / `AgentCandidate.url` only after verification.
- **Multi-client MCP connector support**:
  - **OAuth redirect allowlist & registration**: expanded `allowedRedirect` and `/api/oauth/register` to support verified callbacks for Claude, Cursor (`cursor://anysphere.cursor-mcp/oauth/callback`, `https://www.cursor.com/agents/mcp/oauth/callback`), VS Code (`https://vscode.dev/redirect`, `https://insiders.vscode.dev/redirect`), Codex (`http://127.0.0.1:<port>/callback/<id>`), Gemini CLI (`http://localhost:<port>/oauth/callback`), Antigravity (`https://antigravity.google/oauth-callback`, `https://antigravity.google.com/oauth/callback`), and ChatGPT (`https://chatgpt.com/connector_platform_oauth_redirect`), while restricting loopback `http:` paths to known callback paths (`/`, `/callback`, `/callback/<id>`, `/oauth/callback`) and filtering disallowed URIs on registration.
  - **CIMD (Client ID Metadata Documents)**: added `client_id_metadata_document_supported: true` to `/.well-known/oauth-authorization-server` and implemented `src/lib/connector/cimd.ts` to fetch and validate HTTPS metadata documents (enforcing SSRF protections: no private/loopback/link-local IPs including after DNS resolution, no redirects, bounded size/timeout, and `Cache-Control`-bounded caching).
  - **Tabbed "Connect a client" Settings UI**: replaced Claude-only connector setup in Settings → MCP connector with a 10-tab client guide (`Claude`, `Cursor`, `VS Code`, `T3 Code`, `Codex`, `Gemini CLI`, `Antigravity`, `Windsurf`, `ChatGPT`, `Other`) featuring client-specific config snippets, install deeplinks (Cursor, VS Code), and generic **Other** callback guidance for clients without verified OAuth callbacks (T3 Code, Windsurf).
  - **Docs & marketing copy**: updated `README.md`, `CHANGELOG.md`, and `site/index.html` to reflect multi-client MCP connector support, CIMD, and per-profile Allow consent.
- **MCP connector profile grants**:
  - A connected app's current refresh token can name the profiles it may use (`ConnectorRefreshToken.profileIds`). SQL NULL means every profile, including ones created later. A JSON array means only those profiles. The column is nullable and has no default, so tokens that already exist stay NULL and keep meaning every profile. **Upgrade note:** export a backup in **Settings → Data and backups** (or keep the copy `desktop/server-tools/migrate.mjs` writes) before applying `20261203120000_connector_profile_grants`. Roll back with that migration's `down.sql`. The desktop migrator does not run `down.sql`; restore the database copy it made before the migration.
  - Every connector tool checks that grant on the server. An application, score, draft, or group resume outside the grant is treated as missing, with the same sentence as one that isn't there. A draft keeps the profile it started with: if that profile is deleted, or the app is disconnected, or the grant no longer includes it, the draft fails with a fixed sentence and is not written for another profile.
  - On the OAuth Allow screen (`/oauth/authorize`), users can now choose **Only the profiles I tick** (a fixed list that excludes profiles created later, with **Allow** disabled when nothing is ticked and **Deny** always available) or **All profiles, including ones I create later** (SQL NULL). The consent action validates the choice server-side via `parseGrantChoice` and ignores authorize query parameters. Shared name, city, country, facts, languages, and the posting library stay visible to a connected app either way. Grants are not part of a data export (`EXPORT_SCHEMA_VERSION` stays 21).
  - In **Settings → MCP connector → Connected apps**, users can view every live connected app (client name, scope, and current profile mode), switch an app between **Only the profiles I tick** and **All profiles, including ones I create later** under `connectorFamilyLockKey`, or disconnect a single app immediately (revoking its refresh family so its access token is refused on the next MCP request). A one-time dismissible note (`connectorAllProfilesNoteDismissed`) appears when at least one live app still has all-profiles access. Deleting a profile strips its id from every refresh token row (including rotated rows) under the family lock and revokes any family whose unrotated grant becomes empty.

- **Profile supporting document uploads**:
  - Added `ProfileDocument` and `ApplicationAttachment` models with additive PostgreSQL and SQLite migrations (`20261202110000_profile_documents`) and bumped `EXPORT_SCHEMA_VERSION` from `20` to `21` (backward-compatible with v1–v20 exports). **Upgrade note:** export a backup in **Settings → Data and backups** (or copy `DOSSIER_DATA_DIR/backups`) before applying migrations.
  - Added safe local storage in `DOSSIER_DATA_DIR/profile-documents` under random UUID keys with strict path containment (`src/lib/profile-documents/storage.ts`), magic-byte content validation allowing PDF, PNG, JPEG, and DOCX up to 8 MB/file and 100 MB / 50 files total (`src/lib/profile-documents/sniffer.ts`), and authenticated Route Handlers (`/api/profile/documents`, `/api/profile/documents/[id]`, `/api/profile/documents/zip`) serving downloads with `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`.
  - Added **Profile → Documents** (`src/app/(app)/profile/documents-section.tsx`) for uploading, naming, categorizing (`referral`, `certificate`, `diploma`, `transcript`, `portfolio`, `other`), downloading, and deleting documents (with confirmation warning when attached to applications).
  - Added supporting-document attachment checkboxes on the Application **Email** tab (`src/app/(app)/applications/[id]/email-tab.tsx`), surfaced attached documents in `SendWithGmail`, attached them in `sendApplicationEmail` (`src/lib/google/send.ts`, enforcing Gmail's 25 MB total MIME limit), included attached documents in `zipPdfsJob` (`src/lib/jobs/zip-pdfs.ts`), added **Download all uploaded documents** (ZIP) in **Settings → Data and backups**, and wiped `profile-documents` in `deleteEverything`.
- **Batch processing for cloud AI providers and Ollama (`feat/ai-batch-processing`)**:
  - Added durable `AiBatch` and `AiBatchItem` models (additive paired PostgreSQL & SQLite migrations `20261202120000_ai_batch_processing`, install-local and excluded from data exports) so multi-item batches survive restarts, track per-item status/attempts/errors, never resend already-succeeded items, and record token usage in `AiUsage`. **Upgrade note:** export a backup in **Settings → Data and backups** (or copy `DOSSIER_DATA_DIR/backups`) before applying migrations.
  - Added official Cloud Batch API adapters for **Anthropic** (`client.messages.batches`), **OpenAI** (`client.files` + `client.batches`), and **Mistral** (`/v1/files` + `/v1/batch/jobs` via `keyGuardedFetch`), with automatic cleanup of temporary OpenAI/Mistral JSONL files on completion or cancel, and startup recovery in `src/instrumentation.ts` to resume polling in-flight cloud batches after a restart.
  - Added a concurrency-limited queue (`src/lib/ai/batch/local-queue.ts`) with exponential backoff retries on transient failures (`429`, `5xx`, timeout, unreachable), cancellation, and partial-failure preservation for **Ollama / LM Studio** (default `1`, configurable `1–4` with `OLLAMA_NUM_PARALLEL` warning) and hosted immediate queues (`1–5`, default `3`).
  - Added **Batch processing** settings in **Settings → AI provider** (`aiBatchMode`, `aiBatchLocalConcurrency`, `aiBatchHostedConcurrency`), privacy disclosures in `PRIVACY.md` and `AiDataFlows`, and multi-select **Batch score** / **Batch prepare drafts** with `BatchProgressBar` (live progress, Cancel, Retry failed) in **Positions**.

### Fixed
- **Positions selection checkboxes**: each posting's multi-select checkbox is 24px, so it meets the WCAG 2.2 target-size minimum.
- **Narrow list rows**: a posting's title and source line truncate inside the row, so Positions no longer scrolls sideways on a phone-width window.
- **Custom section format**: changing how a section looks on resumes (entries, lines, or inline) is saved. A re-render no longer postpones that save indefinitely.
- **MCP connector sign-in**:
  - An authorization code can be exchanged only once. A second try, including two at the same time, is rejected with `invalid_grant`.
  - Using a refresh token replaces it immediately. Presenting an already-used refresh token again signs that app out (the whole refresh chain stops working). A refresh token issued before this change still works the first time it is used.
  - Apps can ask for `dossier:read` or `dossier:write`. Read can list and open profiles, applications and postings. Write can also search, score, save and change status, and it includes reading. The original `dossier` scope, and a request that asks for no scope, still grant full access, so existing apps keep working. A read-only connection that tries to change something gets a clear refusal and nothing is written.
  - `get_posting` no longer stores a posting when it reads one from a search.
  - `search_jobs` and `more_jobs` describe the portals switched on in Settings and that searches are kept in Positions. `list_applications` takes an `offset` from 0 to 10000.
- **Profile document import and downloads**: Import preview counts uploaded profile documents and warns when an older export would replace existing document records. After import, and when a ZIP of uploaded documents or application PDFs leaves out files missing from the server's data directory, **Settings → Data and backups** keeps a warning on screen explaining how many files were omitted and to re-upload them on **Profile → Documents** or copy the `profile-documents` folder. The application Email tab no longer re-renders endlessly when supporting documents are omitted.
- **Job agent daily cap**: when enabled searches need more requests to one portal than the daily cap allows, the Agent screen, **Settings → Job agent**, and the Settings overview say the run is blocked and tell you to raise the daily cap or disable a search.
- **Real recruiter email lookup (`RecruiterContact` provenance & site search)**:
  - Replaced blind slug+TLD+MX domain guessing with verified company-domain resolution (`src/lib/recruiter/domain.ts`, `domainBelongsToCompany`) and polite, `robots.txt`-respecting, SSRF-safe public website lookup (`src/lib/recruiter/site-lookup.ts`) scanning `/`, `/contact`, `/careers`, `/jobs`, `/team`, `/about`, `/imprint`, `/impressum`, same-domain contact links, `mailto:` links, JSON-LD `ContactPoint`/`Organization`/`Person` data, and `[at]`/`[dot]` obfuscated emails, with an 11-page cap and immediate stop on HTTP `403`/`429`.
  - Treated DNS MX records strictly as a confidence signal (`mxStatus: "valid" | "none" | "unknown"`), never proof of mailbox existence and never performing SMTP probing.
  - Added `sourceUrl` and `mxStatus` provenance columns on `RecruiterContact` (additive PostgreSQL and SQLite migrations `20261201100000_recruiter_provenance`) and bumped `EXPORT_SCHEMA_VERSION` from `19` to `20` with backward-compatible v19 imports. **Upgrade note:** export a backup in **Settings → Data and backups** (or copy `DOSSIER_DATA_DIR/backups`) before applying migrations.
  - Kept pattern guesses strictly out of saved `"found"` contacts: `recruiterContactFinderJob` never saves pattern guesses to `RecruiterContact`, and `RecruiterCard` (`src/components/recruiter-card.tsx`) renders `"Found"` contacts with clickable `sourceUrl` links and MX badges separately from an **Unverified guesses (not found)** section with an explicit disclaimer (including any legacy `"guess"`/`"pattern"` rows from earlier versions).

### Changed
- **Positions listing checkbox restyle**: updated the appearance and state styling of posting multi-select checkboxes in **Positions** while preserving the 24px accessible target size.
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
- **Incremental job agent search & existing-listing dedupe**:
  - Added per-`(searchId, portal)` watermark tracking (`AgentSearchWatermark` in PostgreSQL & SQLite migrations `20261202100000_agent_search_watermarks`, install-local and excluded from exports) so each source only advances its timestamp when it finishes with `status: "done"` (failed or skipped sources keep their prior watermark).
  - Narrowed outbound `postedWithin` queries based on each source's watermark (with a 15-minute clock-skew buffer) and dropped postings older than the watermark while keeping undated postings (`postedAt: null`) and budget-skipped candidates (`skipReason: "budget"`) eligible for library dedupe.
  - Deduplicated incoming agent results against pre-existing `Posting` rows (including un-actioned manual searches and cross-board `sameJob` duplicates) and existing `AgentCandidate` peers before creating new candidates, and reset watermarks automatically when a saved search's query changes.
  - Added per-search `Last succeeded` portal timestamps and `already seen` / `too old` skip counts on the Agent screen (`Runs, searches and limits`).
  - **Upgrade note**: This release adds the `AgentSearchWatermark` table. Export a backup first (**Settings → Data and backups** or `DOSSIER_DATA_DIR/backups`) before running database migrations.
- **Configurable job agent schedule**:
  - Added **Daily** (`agentScheduleMode: "daily"`, default for existing installs) and **Interval** (`agentScheduleMode: "interval"`) scheduling in **Settings → Job agent**, with presets (`1 hour`, `2 hours`, `4 hours`, `6 hours`, `12 hours`) and custom intervals (`30–1440` minutes), validated strictly on the server via Zod.
  - Replaced the hardcoded 3-requests/day portal limit with a configurable per-portal rolling 24-hour cap (`agentMaxRequestsPerPortalPerDay`, `1–144`, default `24`), raised `AGENT_RUNS_KEPT` from `10` to `100` for rolling 24h accounting, reduced manual **Run all now** cooldown to a 5-minute anti-double-click guard while preserving the scan lock and HTTP 429 handling, and added next-run and estimated daily request displays plus short-interval / over-cap warnings in Settings and on the Agent screen.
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
  - Added `GroupResume` and `GroupResumeVersion` models plus nullable `Application.groupResumeId` and `Application.frozenGroupResume` fields with PostgreSQL and SQLite migrations (`20261128100000_group_resumes`, which have no `down.sql`), keeping existing individual applications unchanged.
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
- **Similar-listing grouping (`#F4`)**:
  - Expanded `companyKey` (`src/lib/dedupe.ts`) to strip trailing country/region and generic descriptor suffixes (`Germany`, `Deutschland`, `Technologies`, `Software`, `Solutions`, `Labs`, etc.) and updated `fillMatchKeys` (`src/lib/library.ts`) to re-key stale `matchCompany` values idempotently at startup and on rescan.
  - Canonicalized seniority synonyms (`Sr.`/`Senior`, `Jr.`/`Junior`, `Praktikum`/`Internship`/`Intern`, `Werkstudent`/`Working Student`), compound tech terms (`Full-Stack`/`Fullstack`, `Front-End`/`Frontend`, `Back-End`/`Backend`), localized/variant city names (`München`/`Munich`, `Köln`/`Cologne`, `Frankfurt am Main`/`Frankfurt`, `Wien`/`Vienna`, etc.), and remote-prefixed places (`Remote, Berlin` vs `Berlin (Remote)`), while allowing missing-location fallback when description similarity is `>= 0.75`.
  - Replaced strict `titleWithin` in Layers 2, 4, and 5 with token-similarity matching guarded by opposing-role exclusions, enforced `!isBoardLink(url)` in Layer 2, preserved same-portal reposts in `foundOn` (`src/lib/postings.ts`) with listing counts and `"Not the same job"` split controls (`src/app/(app)/jobs/posting-results.tsx`), and added a **"Rescan duplicates"** action in Positions (`src/app/(app)/jobs/actions.ts`, `src/app/(app)/jobs/jobs-screen.tsx`).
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
