<p align="center">
  <img src="src/app/icon.svg" alt="" width="80" height="80">
</p>

<h1 align="center">Casefile Jobs</h1>

<p align="center">
  Your job search, on your own server: one profile, a tailored resume and cover letter for every job, and every application tracked from draft to offer.
</p>

<p align="center">
  <strong>A modified fork of <a href="https://github.com/AienTech/dossier">Dossier</a> by AienTech (AGPL-3.0-only).</strong>
</p>

<p align="center">
  <a href="https://github.com/AlienBTw/casefile-jobs/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/AlienBTw/casefile-jobs?label=release"></a>
  <a href="https://github.com/AlienBTw/casefile-jobs/actions/workflows/image.yml"><img alt="CI" src="https://github.com/AlienBTw/casefile-jobs/actions/workflows/image.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-blue"></a>
  <a href="https://github.com/AlienBTw/casefile-jobs/pkgs/container/casefile-jobs"><img alt="Docker image: ghcr.io/alienbtw/casefile-jobs" src="https://img.shields.io/badge/image-ghcr.io%2Falienbtw%2Fcasefile--jobs-2496ED?logo=docker&logoColor=white"></a>
  <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs">
  <img alt="PostgreSQL 18" src="https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white">
</p>

Casefile Jobs keeps your career history in one profile and turns it into a clean resume. For every job you apply to, it reads the posting, shows how you match, and drafts a tailored resume and cover letter that only use facts from your profile. You refine them in a chat, download them as PDFs and track each application from draft to offer.

It's for one person on a small server: one password, your data in your own PostgreSQL database (or a single SQLite file), and an AI model of your choice. That can be a local model through Ollama or LM Studio, so your profile and documents stay on your own hardware, or a hosted one (any OpenAI-compatible API, Anthropic or Mistral), which then receives what it writes from. [Privacy](https://github.com/AlienBTw/casefile-jobs/wiki/Privacy) says what goes where.

**Get started:** [run it on your computer](#run-it-on-your-computer) in a few minutes, or [self-host it](#self-hosting) on a server. The [installation guide](https://github.com/AlienBTw/casefile-jobs/wiki) covers every way: Docker with or without Compose, Node.js, a plain Ubuntu server, CapRover, Coolify and Dokploy.

**Or download the desktop app** for Windows or Linux from the [latest release](https://github.com/AlienBTw/casefile-jobs/releases/latest). It runs Casefile Jobs on your computer with nothing else to install, or opens a Casefile Jobs you host. See [Desktop app](https://github.com/AlienBTw/casefile-jobs/wiki/Desktop-app).

## Screenshots

![Casefile Jobs dashboard showing the application funnel, week-by-week chart, and Casefile C logo in the sidebar](.github/images/dashboard.png)

<table>
  <tr>
    <td width="50%"><img src=".github/images/applications.png" alt="Applications board in Casefile Jobs with columns from Draft to Offer"><br>Every application on a board, from draft to offer</td>
    <td width="50%"><img src=".github/images/application-recruiter.png" alt="Application detail page in Casefile Jobs showing the Recruiter and hiring contacts card"><br>Application detail: facts and recruiter &amp; hiring contacts</td>
  </tr>
  <tr>
    <td><img src=".github/images/resume.png" alt="Base resume workspace in Casefile Jobs showing the live resume preview and deterministic ATS readiness check"><br>The base resume workspace with twelve themes and the ATS readiness check</td>
    <td><img src=".github/images/settings.png" alt="Casefile Jobs settings overview showing AI provider, Documents, Scoring, Job search, Recruiter contacts, Google, Notifications, and MCP connector"><br>Settings: AI provider, documents, job sources, recruiter contacts, and backups</td>
  </tr>
  <tr>
    <td><img src=".github/images/application.png" alt="Application detail page in Casefile Jobs showing the tailored resume and refinement chat"><br>An application: the tailored resume, and a chat to refine it</td>
    <td><img src=".github/images/profile.png" alt="Profile editor in Casefile Jobs with structured sections and profile strength meter"><br>One profile that every resume and letter comes from</td>
  </tr>
  <tr>
    <td><img src=".github/images/find-jobs.png" alt="Positions job search view in Casefile Jobs"><br>Find jobs and start an application from a posting</td>
    <td><img src=".github/images/new-application.png" alt="New application screen in Casefile Jobs"><br>Start a new application from any job posting</td>
  </tr>
</table>

<sub>The screenshots show the demo data: Jane Doe is made up.</sub>

## Features

- **Profile:** basics (including ordered, labelled links for your website, portfolio, LinkedIn, GitHub, and more), skills and languages, experience and volunteering, projects, education, certifications, publications and references, in the order you choose, with a strength meter that counts only what a profile needs. Projects (side, open-source, course or thesis work) show what you can do where your job titles don't yet. Certifications keep who issued them, their dates, credential ID and a link to verify them. Publications are cited in your own style, with bold and italics, and go on resumes word for word. Start it from an existing resume (PDF, Word or Markdown) if you like.
- **Base resume:** twelve themes and a theme builder (including whether profile links print as readable labels or short addresses, both clickable), previewed live and printed to PDF on the server. Duplicate themes, or share them as files.
- **Positions:** search postings near your city, or anywhere you choose, on every portal you switch on at once: JSearch (LinkedIn, Indeed and more), Adzuna, FreeHire (company career pages) and the Bundesagentur für Arbeit. Filter out unwanted roles, phrases, or tech stacks (`C++`, `.NET`, `senior manager`) with exclude keywords both per search and directly in the Positions list. Cross-portal duplicates merge into one listing showing every portal that found it (with a **Show duplicates** toggle to inspect hidden duplicates and **Not the same job** to ungroup without re-merging, while avoiding duplicate AI scoring calls); save the good ones, dismiss the rest, score any of them (individually or in batches with **Batch score**), and start an application or prepare reviewable drafts for many selected postings at once (**Batch prepare drafts**). Cloud providers with official batch APIs (Anthropic, OpenAI, Mistral) can run scoring batches asynchronously at ~50% lower cost, while Ollama/LM Studio and immediate queues run with configurable concurrency limits (default `1` for local Ollama). When a posting has no saved URL, **Look up posting link** searches enabled portals on demand, verifies the target page, and saves the link, while **Find posting** opens a web search fallback. What you leave untouched moves to an Archive.
- **Startups:** startups that are hiring, from YC startups' job posts and Hacker News' monthly “Who is hiring?” thread, kept to the ones that hire where you live or remotely from your country and ranked against your profile, with the address each one publishes for applications. Casefile Jobs reads their sites politely and follows their robots.txt. Start an application to one with a click; you decide whom to write to.
- **Job agent (optional):** save up to three named searches and run the enabled ones on your schedule — once a day at a chosen hour or on a repeating interval (1h, 2h, 4h, 6h, 12h presets or a custom 30–1,440 minute interval), in order. It skips what you've seen, scores the new postings against your profile and keeps the best on the Agent screen, with its reasons and the searches that found them. The searches share one schedule, score/draft limits, and a configurable per-portal rolling 24-hour request cap (default 24; failed attempts count; the whole batch waits until it fits). It can prepare tailored drafts too, which wait for your review. It never sends or applies.
- **New application:** paste a posting; Casefile Jobs pulls out the details and requirements, matches them against your profile, and writes a tailored resume and cover letter in English by default (or the language you pick in Settings or per application) and the tone you pick.
- **Resume groups:** group comparable roles across different companies and cities under **Resume groups**, review cross-company offer suggestions without silent auto-assignment, tailor one shared resume across unsent drafts (keeping cover letters and notes per application), and freeze an immutable snapshot automatically as soon as each application is sent.
- **Never invents experience:** drafts only use facts from your profile. What the posting asks for and your profile doesn't have is shown as a gap, not made up.
- **Refine:** ask for changes in a chat, edit or regenerate any part (every part of the cover letter too: sender, date, recipient, greeting and sign-off, written in the letter's language), undo AI changes or go back to any earlier version, keep private notes.
- **Send:** an email to go with each application, to whoever the posting says to send it to, ready to copy or open in your mail app, with the resume and cover letter PDFs to attach. Edit, rewrite or refine it like the documents.
- **MCP connector (optional):** use Casefile Jobs from Claude, Cursor, VS Code, T3 Code, Codex, Gemini CLI, Antigravity, Windsurf, ChatGPT, or other MCP clients over Streamable HTTP (`/api/mcp`). Connected clients can search for jobs, score them against your profile, read your profile and applications, and save the resume and cover letter they write as a Draft, checked like Casefile Jobs' own. Give one your CV or notes and it can propose additions to your profile (`propose_profile_changes`): you review what's new and what's already there, and nothing changes until you confirm. It never sends or deletes anything. Supports Dynamic Client Registration (DCR) and Client ID Metadata Documents (CIMD, with SSRF protections). An app can ask to only read (`dossier:read`) or to read and change (`dossier:write`); an app that doesn't ask still gets full access (`dossier`), which is what existing connections have. On the Allow screen, you can limit a connection to **Only the profiles I tick** (a fixed list that does not include profiles created later) or pick **All profiles, including ones I create later**; in Settings → MCP connector → **Connected apps**, you can review each connected app, switch its profile access between those two modes, or disconnect it immediately. Your name, city, country, facts, languages, and the job library stay visible to a connected app either way. Without an AI model of Casefile Jobs' own, **Write it with Claude** hands a posting to a new Claude chat. Turn it on in Settings → MCP connector (see [Connecting MCP clients](https://github.com/AlienBTw/casefile-jobs/wiki/Connecting-Claude)).
- **Gmail and Calendar (optional):** connect your Google account to send an application from your own address with its PDFs attached, see employers' replies next to each application, have the AI read what they ask and draft your answer from your profile, offer interview times you're free, and see your month and the week ahead on the dashboard, with interviews kept in step with Google Calendar both ways. Nothing is sent without your confirmation. Set it up by entering your Google OAuth client in Settings → Google, or with `DOSSIER_GOOGLE_CLIENT_ID` and `DOSSIER_GOOGLE_CLIENT_SECRET` (see [Connecting Gmail and Calendar](https://github.com/AlienBTw/casefile-jobs/wiki/Connecting-Gmail-and-Calendar)).
- **Track:** a board and a table of every application, and a dashboard with your funnel (last 30 days, 90 days or all time), a week-by-week chart, what's worth a look next, upcoming interviews included, and a calendar.
- **Your data:** export and import everything as one file, nightly backups, and Delete everything.

## Run it on your computer

All you need is [Docker Desktop](https://docs.docker.com/desktop/) on macOS or Windows, or Docker Engine with its Compose plugin on Linux, and about 2 GB of free memory. Run the commands in a terminal: macOS's Terminal, Linux, or WSL on Windows.

**1. Fetch the Compose file** into a folder of its own, and make the secrets Casefile Jobs needs:

```bash
mkdir ~/casefile-jobs && cd ~/casefile-jobs
curl -fsSL -o compose.yml https://raw.githubusercontent.com/AlienBTw/casefile-jobs/main/compose.production.yml
echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)" > .env
echo "DOSSIER_SECRET=$(openssl rand -base64 32)" >> .env
```

**2. Choose your password.** This asks for it twice and prints a hash of it, one line that starts with `argon2id:`:

```bash
docker run --rm -it ghcr.io/alienbtw/casefile-jobs hash-password
```

Add that line to `.env` as `DOSSIER_PASSWORD=argon2id:…`, with any text editor. Casefile Jobs only keeps the hash, never the password.

> **Note on configuration:** For compatibility with existing installs and exports, environment variables still use the `DOSSIER_` prefix (`DOSSIER_PASSWORD`, `DOSSIER_SECRET`, `DOSSIER_DATA_DIR`, etc.), and the default SQLite/PostgreSQL database names remain `dossier.db` / `dossier`.

**3. Start it:**

```bash
docker compose up -d
```

The first start downloads the image (about 1.7 GB) and sets up the database. Open [http://localhost:3000](http://localhost:3000), sign in with your password, and pick an AI model in **Settings → AI provider** (see [Choosing an AI provider](https://github.com/AlienBTw/casefile-jobs/wiki/Choosing-an-AI-provider)).

`docker compose stop` stops it and `docker compose start` starts it again, with your data kept.

**Without a database server:** Casefile Jobs can keep its data in an SQLite file instead, in one container. Put `DATABASE_URL=file:/data/dossier.db` in `.env` and run the image on its own, with a volume for `/data`:

```bash
docker run -d --name casefile-jobs --env-file .env -v casefile-data:/data -p 127.0.0.1:3000:3000 ghcr.io/alienbtw/casefile-jobs
```

Without that volume, the next upgrade deletes the data, and the container warns about it when it starts. To back up the file, stop the container and copy `dossier.db` out of the volume. PostgreSQL stays the better choice on a shared server; to move between the two, export your data in Settings → Your data and import it on the other. It's only reachable from your own computer. The [installation guide's Docker Compose page](https://github.com/AlienBTw/casefile-jobs/wiki/Run-locally-with-Docker-Compose) has more: another port, your time zone, upgrades and removing it.

## Self-hosting

To put Casefile Jobs on a server, on your own domain with HTTPS, follow the [installation guide](https://github.com/AlienBTw/casefile-jobs/wiki#self-host-on-a-server): a plain Ubuntu server with Docker Compose and Caddy (or Node.js, without Docker), CapRover, Coolify or Dokploy. Give the server at least 2 vCPUs and 2 GB of memory (see [Performance and sizing](#performance-and-sizing)).

When installing from source with Node.js (without Docker), `corepack yarn install` installs Playwright's `chromium-headless-shell` automatically for PDF export; on a fresh Linux host without Docker, also run `node node_modules/playwright-core/cli.js install --with-deps --only-shell chromium` once for its OS libraries.

## Documentation

The [wiki](https://github.com/AlienBTw/casefile-jobs/wiki) has what comes after installing:

- [Choosing an AI provider](https://github.com/AlienBTw/casefile-jobs/wiki/Choosing-an-AI-provider): a hosted model, or a local one with Ollama or LM Studio.
- [Choosing a job source](https://github.com/AlienBTw/casefile-jobs/wiki/Choosing-a-job-source): JSearch, Adzuna or FreeHire (and an unofficial one for Germany), and the job agent.
- [Connecting Gmail and Calendar](https://github.com/AlienBTw/casefile-jobs/wiki/Connecting-Gmail-and-Calendar): your own Google OAuth client, step by step.
- [Connecting MCP clients](https://github.com/AlienBTw/casefile-jobs/wiki/Connecting-Claude): the MCP connector, in Claude, Cursor, VS Code, T3 Code, Codex, Gemini CLI, Antigravity, Windsurf, ChatGPT, and other MCP apps.
- [Backups and restore](https://github.com/AlienBTw/casefile-jobs/wiki/Backups-and-restore): exports, nightly backups and database dumps.
- <a name="upgrading"></a>[Upgrading](https://github.com/AlienBTw/casefile-jobs/wiki/Upgrading) to a new version.
- [Troubleshooting](https://github.com/AlienBTw/casefile-jobs/wiki/Troubleshooting): what the common errors mean, and what to do about them.
- [Privacy](https://github.com/AlienBTw/casefile-jobs/wiki/Privacy): what stays on your server and what leaves it. [PRIVACY.md](PRIVACY.md) has the details.
- [Environment variables](https://github.com/AlienBTw/casefile-jobs/wiki/Environment-variables): every setting the server reads.

## Issues and Feedback

Report bugs or request features through [GitHub issues](https://github.com/AlienBTw/casefile-jobs/issues/new/choose).

## Known limitations

- **Desktop only:** made for a laptop or desktop browser, not for phones.
- **Single user:** one password and one profile; there are no accounts.
- **English interface:** the app itself is in English. Generated documents also default to English (regardless of profile or posting language) until you choose another language in **Settings → Documents** or per application; changing the setting applies to newly generated or regenerated documents and leaves already-saved documents unchanged until regenerated. In the 21 built-in languages, template headings, dates, and language levels follow that language; languages added with **Other language…** instruct the AI to write body text in that language while keeping English template headings and labels.
- **One instance:** run a single copy of the app per database. The nightly backups, the AI job queue and the PDF browser live inside the app's process.

## Performance and sizing

Measured on 28 September 2026 with the production build in a container limited to 2 vCPUs and 1 GB:

- **PDFs:** the base resume renders in about 0.25 s, or 1 s when Chromium has to start first (it closes after five idle minutes). Two render at a time and the rest queue: six requested at once are done in 1.4 s. Casefile Jobs used at most about 520 MB, Chromium included, so give the container at least 768 MB.
- **Screens:** with ten times the demo data (90 applications), the dashboard and the applications list answer in 20–90 ms, and every query takes under a millisecond. With 900 applications they take up to about 0.2 s, mostly rendering; the tables are indexed for the queries they get.
- **Interactions** (changing a status, moving a card, switching tabs, opening an editor, typing, picking a theme) respond within 32 ms, and within about 100 ms on a CPU four times slower.

## Security

What protects your data, how to run Casefile Jobs safely and how to report a problem: see [SECURITY.md](SECURITY.md).

## Development

Working on Casefile Jobs itself: see [DEVELOPMENT.md](DEVELOPMENT.md).

## Built on Dossier

Casefile Jobs is a modified fork of **[Dossier](https://github.com/AienTech/dossier)** (forked from `v1.15.0`) by **AienTech** (`Alien <hi@aien.me>`) and contributors, licensed under **AGPL-3.0-only**. Upstream attribution and copyright notices are preserved in [`NOTICE`](NOTICE), and the full modification history is tracked in [`CHANGELOG.md`](CHANGELOG.md).

### What Casefile Jobs adds and changes

- **Standalone identity & privacy defaults:** Rebranded as **Casefile Jobs** with a self-hosted product tour and documentation screenshots. Upstream AienTech usage-ping telemetry is disabled by default (sent only if an operator explicitly supplies `DOSSIER_USAGE_PING_TEST_URL` for testing), and optional announcement and portal-catalog requests are disabled by default unless an operator sets `DOSSIER_API_URL` (`api.dossier.aien.me` is never queried). `DOSSIER_*` environment variables, database names, and export/theme identifiers are preserved for compatibility.
- **Recruiter & hiring-contact finder:** Looks for published email addresses in the posting and on the company's website, checks that the company's domain accepts mail (DNS MX records only), and can ask Hunter with your own key. It never makes up an address; ones Hunter inferred are listed as unverified guesses and not saved (`src/lib/recruiter/`, Settings → Recruiter contacts).
- **ATS optimizations:** Deterministic, zero-AI ATS readiness checks (`AtsReadinessPanel` and inline hints), AI generation guardrails, and an opt-in ATS-safe single-column mode (`settings.atsMode`). “ATS ready” means these local checks found nothing, not that any real applicant tracking system will parse or rank the resume.
- **Resume groups:** Group comparable roles across different companies and cities under **Resume groups**, tailor one shared resume across drafts, and freeze an immutable snapshot when an application is marked Sent.
- **Cross-portal duplicate filtering & exclude keywords:** Multi-signal duplicate listing merging with a **Show duplicates** toggle and **Not the same job** ungroup tracking, plus negative keyword filtering across Find Jobs, recurring agent searches, Positions, and the MCP `search_jobs` tool.
- **Profile links & MCP additions:** Ordered, labelled clickable profile links (`ProfileLink`), per-theme `Link style` (`LABEL` vs `ADDRESS`), and the read-only `list_agent_candidates` MCP connector tool.

## License

Casefile Jobs is free software under the [GNU Affero General Public License v3.0](LICENSE). You may use, change and share it; if you run a changed version for others over a network, you must offer them its source code. See [`NOTICE`](NOTICE) for copyright and upstream attribution.
