"use client";

import { useEffect, useRef, useState } from "react";

import { ConnectorGrantFieldset, type GrantMode, type GrantProfile } from "@/components/connector-grant-fieldset";
import { CopyableCodeBlock } from "@/components/copyable-code-block";
import { useTrackSave } from "@/components/save-tracker";
import { toast, toastResult } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Toggle } from "@/components/ui/toggle";
import { ANTIGRAVITY_CONFIG_FILE, antigravityConfig, CLAUDE_CODE_LOGIN, claudeCodeAdd, CODEX_LOGIN, codexAdd, codexConfig, OPENCODE_LOGIN, opencodeAdd } from "@/lib/connector/clients";
import type { ConnectedApp } from "@/lib/connector/oauth";
import { copyText } from "@/lib/copy-text";

import {
  addConnectorRedirect,
  disconnectApps,
  disconnectConnectorApp,
  dismissConnectorAllProfilesNote,
  editConnectorAppProfiles,
  removeConnectorRedirect,
  setConnector,
} from "./actions";
import { SettingsSectionIntro } from "./settings-screen";

const LINK = "font-medium text-ink underline underline-offset-2";

const SCOPE_LABELS: Record<string, string> = {
  dossier: "Full access",
  "dossier:read": "Read only",
  "dossier:write": "Read and change",
};

function scopeLabel(scope: string): string {
  return SCOPE_LABELS[scope] ?? scope;
}

function buildCursorDeeplink(address: string): string {
  const config = btoa(JSON.stringify({ url: address }));
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=casefile-jobs&config=${encodeURIComponent(config)}`;
}

function buildVscodeDeeplink(address: string): string {
  const payload = JSON.stringify({ name: "casefile-jobs", type: "http", url: address });
  const vscodeUri = `vscode:mcp/install?${encodeURIComponent(payload)}`;
  return `https://vscode.dev/redirect?url=${encodeURIComponent(vscodeUri)}`;
}

/**
 * Settings → MCP connector (#221, #281, JH-14): Casefile Jobs as a connector for
 * Claude and other MCP apps, off until it's turned on here. Shows the address,
 * Connected apps (with per-app profile grants and disconnect), other apps'
 * callback addresses, and Disconnect all apps. In the desktop app only apps on
 * this computer can reach it, so the web ones' steps are left out.
 */
export function ConnectorSection({
  initial,
  address,
  inDesktopApp = false,
  apps: initialApps = [],
  profiles = [],
  upgradeNote: initialUpgradeNote = false,
}: {
  initial: { on: boolean; redirects: string[] };
  address: string;
  /** On this computer, in the desktop app: apps are allowed in the app's window (src/lib/desktop-approval.ts). */
  inDesktopApp?: boolean;
  apps?: ConnectedApp[];
  profiles?: GrantProfile[];
  upgradeNote?: boolean;
}) {
  const track = useTrackSave();
  const [on, setOn] = useState(initial.on);
  const [redirects, setRedirects] = useState(initial.redirects);
  const [draft, setDraft] = useState("");
  const [apps, setApps] = useState<ConnectedApp[]>(initialApps);
  const [noteDismissed, setNoteDismissed] = useState(!initialUpgradeNote);

  const [editingFamilyId, setEditingFamilyId] = useState<string | null>(null);
  const [editMode, setEditMode] = useState<GrantMode>("chosen");
  const [editSelectedIds, setEditSelectedIds] = useState<string[]>([]);
  const [editError, setEditError] = useState<string | null>(null);
  const [editPending, setEditPending] = useState(false);

  const [confirmDisconnect, setConfirmDisconnect] = useState<ConnectedApp | null>(null);

  const editButtonRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const editorRef = useRef<HTMLDivElement | null>(null);
  const connectedHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const returnFocusFamilyRef = useRef<string | null>(null);

  const local = /^http:\/\/(localhost|127\.0\.0\.1)(:|\/)/.test(address);
  const publicHttps = address.startsWith("https://");

  useEffect(() => {
    if (editingFamilyId) {
      const checkedRadio = editorRef.current?.querySelector<HTMLInputElement>('input[type="radio"]:checked');
      checkedRadio?.focus();
    } else if (returnFocusFamilyRef.current) {
      const target = editButtonRefs.current.get(returnFocusFamilyRef.current);
      returnFocusFamilyRef.current = null;
      target?.focus();
    }
  }, [editingFamilyId]);

  const turn = async (next: boolean) => {
    setOn(next);
    const result = toastResult(await track(setConnector({ on: next })));
    if (!result.ok) setOn(!next);
    else if (!next) {
      setApps([]);
      setEditingFamilyId(null);
    }
  };

  const copy = async () => toast((await copyText(address)) ? "Address copied." : "Couldn't copy it. Select the address and copy it instead.");

  const addRedirect = async () => {
    const uri = draft.trim();
    if (!uri) return;
    const result = toastResult(await track(addConnectorRedirect({ uri })));
    if (!result.ok) return;
    setRedirects(result.data.redirects);
    setDraft("");
  };

  const removeRedirect = async (uri: string) => {
    const result = toastResult(await track(removeConnectorRedirect({ uri })));
    if (result.ok) setRedirects(result.data.redirects);
  };

  const openEdit = (app: ConnectedApp) => {
    setEditingFamilyId(app.familyId);
    setEditMode(app.grantMode);
    setEditSelectedIds(app.grantMode === "all" ? [] : app.profileIds);
    setEditError(null);
  };

  const closeEdit = () => {
    if (editingFamilyId) returnFocusFamilyRef.current = editingFamilyId;
    setEditingFamilyId(null);
    setEditError(null);
  };

  const chooseEditMode = (nextMode: GrantMode) => {
    setEditMode(nextMode);
    if (nextMode === "all") setEditSelectedIds([]);
  };

  const toggleEditProfile = (id: string, checked: boolean) => {
    setEditSelectedIds((prev) => (checked ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((item) => item !== id)));
  };

  const saveDisabled = editPending || (editMode === "chosen" && editSelectedIds.length === 0);

  const saveEdit = async () => {
    if (!editingFamilyId || saveDisabled) return;
    const familyId = editingFamilyId;
    setEditPending(true);
    setEditError(null);
    try {
      const result = await track(
        editConnectorAppProfiles({
          familyId,
          grantMode: editMode,
          profileIds: editMode === "all" ? [] : editSelectedIds,
        }),
      );
      if (!result.ok) {
        setEditError(result.error);
        return;
      }
      toastResult(result);
      setApps(result.data.apps);
      returnFocusFamilyRef.current = familyId;
      setEditingFamilyId(null);
    } finally {
      setEditPending(false);
    }
  };

  const disconnectOne = async (app: ConnectedApp) => {
    setConfirmDisconnect(null);
    const result = toastResult(await track(disconnectConnectorApp({ familyId: app.familyId })));
    if (result.ok) {
      setApps(result.data.apps);
      if (editingFamilyId === app.familyId) setEditingFamilyId(null);
      connectedHeadingRef.current?.focus();
    }
  };

  const dismissNote = async () => {
    setNoteDismissed(true);
    const result = toastResult(await track(dismissConnectorAllProfilesNote({})));
    if (!result.ok) setNoteDismissed(false);
  };

  const profileNameMap = new Map(profiles.map((profile) => [profile.id, profile.name]));
  const showUpgradeNote = !noteDismissed && apps.some((app) => app.grantMode === "all");

  return (
    <>
      <SettingsSectionIntro title="MCP connector">
        Use Casefile Jobs from MCP clients and AI apps such as Claude, Cursor, VS Code, T3 Code, Codex, opencode, Gemini CLI, Antigravity, Windsurf,{" "}
        {inDesktopApp ? "or n8n" : "ChatGPT, or n8n"}. They can search for jobs, read your profile and applications, and save the applications and fit scores they write. They can also suggest additions to your profile, which change nothing until you confirm them. An app can ask to only read, or to
        read and change; one that asks for nothing can do both. They never send or delete anything.
      </SettingsSectionIntro>

      {inDesktopApp && (
        <p className="text-meta text-muted">
          On this computer, you allow an app here: when it asks to connect, this window comes to the front with Allow and Deny, and your browser
          carries on once you choose.
        </p>
      )}

      {inDesktopApp ? (
        <Card className="text-sm text-pretty">
          <p className="font-medium text-ink">On while the desktop app runs</p>
          <p className="mt-1 text-muted">
            Apps on this computer connect at the address below, once you&apos;ve allowed them. Nothing to turn on, and nothing is reachable once you quit
            the app.
          </p>
        </Card>
      ) : (
        <Card padding="none" className="px-7 py-4">
          <Toggle
            label="Let apps connect"
            description={
              on
                ? "On. Apps connect at the address below, once you've signed in to Casefile Jobs and allowed them."
                : "Off. The connector's addresses aren't open on this server."
            }
            checked={on}
            onCheckedChange={(checked) => void turn(checked)}
          />
        </Card>
      )}

      {on && (
        <>
          <Card className="flex flex-col gap-4">
            <div className="flex flex-col gap-[7px]">
              <span className="text-label text-muted">Address to add in an app</span>
              <div className="flex flex-wrap items-center gap-3">
                <code className="min-w-0 flex-1 rounded-control border border-line-input bg-input px-3 py-2 font-mono text-[13px] [overflow-wrap:anywhere]">
                  {address}
                </code>
                <Button variant="secondary" size="sm" className="min-h-6 min-w-6" onClick={() => void copy()}>
                  Copy
                </Button>
              </div>
            </div>
            <h3 className="text-control font-medium">Connect a client</h3>
            <Tabs defaultValue="claude" className="flex flex-col gap-3">
              <TabsList variant="pills" aria-label="MCP clients" className="gap-1">
                <TabsTrigger value="claude" className="min-h-7">Claude</TabsTrigger>
                <TabsTrigger value="cursor" className="min-h-7">Cursor</TabsTrigger>
                <TabsTrigger value="vscode" className="min-h-7">VS Code</TabsTrigger>
                <TabsTrigger value="t3-code" className="min-h-7">T3 Code</TabsTrigger>
                <TabsTrigger value="codex" className="min-h-7">Codex</TabsTrigger>
                <TabsTrigger value="opencode" className="min-h-7">opencode</TabsTrigger>
                <TabsTrigger value="gemini-cli" className="min-h-7">Gemini CLI</TabsTrigger>
                <TabsTrigger value="antigravity" className="min-h-7">Antigravity</TabsTrigger>
                <TabsTrigger value="windsurf" className="min-h-7">Windsurf</TabsTrigger>
                {!inDesktopApp && <TabsTrigger value="chatgpt" className="min-h-7">ChatGPT</TabsTrigger>}
                <TabsTrigger value="other" className="min-h-7">Other</TabsTrigger>
              </TabsList>

              <TabsContent value="claude" className="flex flex-col gap-3">
                {inDesktopApp ? (
                  <>
                    <p className="text-meta text-muted">In Claude Code, run this command in your terminal:</p>
                    <CopyableCodeBlock code={claudeCodeAdd(address)} copyLabel="Copy Claude Code command" toastMessage="Claude Code command copied." />
                    <p className="text-meta text-muted">Then sign in:</p>
                    <CopyableCodeBlock code={CLAUDE_CODE_LOGIN} copyLabel="Copy Claude Code sign-in command" toastMessage="Claude Code command copied." />
                  </>
                ) : (
                  <>
                    <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm text-pretty">
                      <li>
                        Open <strong>Settings → Connectors</strong> on <code className="font-mono text-label">claude.ai</code> and choose{" "}
                        <strong>Add custom connector</strong>.
                      </li>
                      <li>
                        Name it <strong>Casefile Jobs</strong>, paste the address above, and press <strong>Add</strong>, then <strong>Connect</strong>.
                      </li>
                      <li>
                        Sign in if asked, check what Claude may do, and press <strong>Allow</strong>.
                      </li>
                    </ol>
                    <p className="text-meta text-muted">Or in Claude Code CLI, run this command and then <code className="font-mono text-label">/mcp</code> to sign in:</p>
                    <CopyableCodeBlock code={claudeCodeAdd(address)} copyLabel="Copy Claude Code command" toastMessage="Claude Code command copied." />
                  </>
                )}
              </TabsContent>

              <TabsContent value="cursor" className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <a
                    href={buildCursorDeeplink(address)}
                    className="inline-flex min-h-8 items-center rounded-control border border-line-input bg-card px-3 py-1.5 text-control font-medium text-ink hover:bg-track"
                  >
                    Install in Cursor
                  </a>
                  <span className="text-meta text-muted">One-click install in Cursor Desktop</span>
                </div>
                <p className="text-meta text-muted">Or add this to <code className="font-mono text-label">~/.cursor/mcp.json</code>:</p>
                <CopyableCodeBlock
                  code={JSON.stringify({ mcpServers: { "casefile-jobs": { url: address } } }, null, 2)}
                  copyLabel="Copy Cursor config"
                  toastMessage="Cursor config copied."
                />
              </TabsContent>

              <TabsContent value="vscode" className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <a
                    href={buildVscodeDeeplink(address)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-8 items-center rounded-control border border-line-input bg-card px-3 py-1.5 text-control font-medium text-ink hover:bg-track"
                  >
                    Install in VS Code
                  </a>
                  <span className="text-meta text-muted">Opens VS Code via <code className="font-mono text-label">vscode:mcp/install</code></span>
                </div>
                <p className="text-meta text-muted">Or add this to <code className="font-mono text-label">.vscode/mcp.json</code>:</p>
                <CopyableCodeBlock
                  code={JSON.stringify({ servers: { "casefile-jobs": { type: "http", url: address } } }, null, 2)}
                  copyLabel="Copy VS Code config"
                  toastMessage="VS Code config copied."
                />
              </TabsContent>

              <TabsContent value="t3-code" className="flex flex-col gap-3">
                <p className="text-meta text-muted">
                  Add this to <code className="font-mono text-label">~/.t3/userdata/settings.json</code> (T3 Code also inherits Claude Code and Codex configs):
                </p>
                <CopyableCodeBlock
                  code={JSON.stringify({ mcpServers: { "casefile-jobs": { url: address } } }, null, 2)}
                  copyLabel="Copy T3 Code config"
                  toastMessage="T3 Code config copied."
                />
                <p className="text-meta text-muted">
                  Paste the address above if configuring in the UI. If T3 Code shows a callback or redirect URL when signing in, add it under{" "}
                  <strong>Other apps</strong> below.
                </p>
              </TabsContent>

              <TabsContent value="codex" className="flex flex-col gap-3">
                <p className="text-meta text-muted">Run in your terminal, then sign in with <code className="font-mono text-label">{CODEX_LOGIN}</code>:</p>
                <CopyableCodeBlock
                  code={codexAdd(address)}
                  copyLabel="Copy Codex command"
                  toastMessage="Codex command copied."
                />
                <p className="text-meta text-muted">Or add this to <code className="font-mono text-label">~/.codex/config.toml</code>:</p>
                <CopyableCodeBlock
                  code={codexConfig(address)}
                  copyLabel="Copy Codex config"
                  toastMessage="Codex config copied."
                />
              </TabsContent>

              <TabsContent value="opencode" className="flex flex-col gap-3">
                <p className="text-meta text-muted">Run in your terminal:</p>
                <CopyableCodeBlock code={opencodeAdd(address)} copyLabel="Copy opencode command" toastMessage="opencode command copied." />
                <p className="text-meta text-muted">Then sign in:</p>
                <CopyableCodeBlock code={OPENCODE_LOGIN} copyLabel="Copy opencode sign-in command" toastMessage="opencode command copied." />
              </TabsContent>

              <TabsContent value="gemini-cli" className="flex flex-col gap-3">
                <p className="text-meta text-muted">
                  Add this to <code className="font-mono text-label">~/.gemini/settings.json</code>, then run{" "}
                  <code className="font-mono text-label">/mcp auth casefile-jobs</code>:
                </p>
                <CopyableCodeBlock
                  code={JSON.stringify(
                    { mcpServers: { "casefile-jobs": { httpUrl: address, oauth: { enabled: true } } } },
                    null,
                    2,
                  )}
                  copyLabel="Copy Gemini CLI config"
                  toastMessage="Gemini CLI config copied."
                />
              </TabsContent>

              <TabsContent value="antigravity" className="flex flex-col gap-3">
                <p className="text-meta text-muted">Add this to <code className="font-mono text-label">{ANTIGRAVITY_CONFIG_FILE}</code>:</p>
                <CopyableCodeBlock
                  code={antigravityConfig(address)}
                  copyLabel="Copy Antigravity config"
                  toastMessage="Antigravity config copied."
                />
              </TabsContent>

              <TabsContent value="windsurf" className="flex flex-col gap-3">
                <p className="text-meta text-muted">Add this to <code className="font-mono text-label">~/.codeium/windsurf/mcp_config.json</code>:</p>
                <CopyableCodeBlock
                  code={JSON.stringify({ mcpServers: { "casefile-jobs": { serverUrl: address } } }, null, 2)}
                  copyLabel="Copy Windsurf config"
                  toastMessage="Windsurf config copied."
                />
                <p className="text-meta text-muted">
                  If Windsurf shows a callback or redirect URL when signing in, add it under <strong>Other apps</strong> below.
                </p>
              </TabsContent>

              <TabsContent value="chatgpt" className="flex flex-col gap-3">
                <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm text-pretty">
                  <li>
                    Open ChatGPT <strong>Settings → Connectors → Create</strong>.
                  </li>
                  <li>
                    Paste the address above, choose <strong>OAuth</strong> authentication, and save.
                  </li>
                  <li>
                    Sign in to Casefile Jobs when prompted and press <strong>Allow</strong>.
                  </li>
                </ol>
              </TabsContent>

              <TabsContent value="other" className="flex flex-col gap-3">
                <p className="text-sm text-pretty">
                  Any MCP client that supports Streamable HTTP and OAuth 2.0 (Dynamic Client Registration with PKCE <code className="font-mono text-label">S256</code>)
                  can connect using the address above.
                </p>
                <p className="text-meta text-muted">
                  If your app uses a non-loopback or custom callback/redirect URL, add it under <strong>Other apps</strong> below before connecting.
                </p>
              </TabsContent>
            </Tabs>
            {inDesktopApp ? (
              <p className="text-meta text-muted">Web apps such as claude.ai and ChatGPT can&apos;t reach this computer.</p>
            ) : !publicHttps && (
              <p role="note" className="rounded-card bg-warning-surface px-4 py-3 text-meta text-warning">
                {local ? "This is a local address. " : "This address isn't HTTPS. "}
                Cloud-hosted MCP clients and web or mobile apps reach Casefile Jobs from their own servers, so they need a public HTTPS address (set{" "}
                <code className="font-mono text-label">DOSSIER_PUBLIC_URL</code> if Casefile Jobs is reached at another one). Local CLI or desktop clients on
                the computer Casefile Jobs runs on can use this one.
              </p>
            )}
          </Card>

          <Card className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <h3 ref={connectedHeadingRef} tabIndex={-1} className="text-control font-medium outline-none">
                Connected apps
              </h3>
              <p className="text-sm text-pretty text-muted">
                Choose which profiles each connected app may use, or disconnect it immediately.
              </p>
            </div>

            {showUpgradeNote && (
              <div role="note" className="flex flex-wrap items-center justify-between gap-3 rounded-card bg-warning-surface px-4 py-3 text-meta text-warning">
                <p className="min-w-0 flex-1">
                  Apps you already allowed can still see every profile, including profiles you create later. Open Connected apps below to limit them to a fixed list.
                </p>
                <Button variant="secondary" size="sm" onClick={() => void dismissNote()}>
                  Dismiss
                </Button>
              </div>
            )}

            {apps.length === 0 ? (
              <p className="text-sm text-muted">No apps are connected right now.</p>
            ) : (
              <ul aria-label="Connected apps" className="flex flex-col divide-y divide-line">
                {apps.map((app) => {
                  const isEditing = editingFamilyId === app.familyId;
                  const profileNames = profiles
                    .filter((profile) => app.profileIds.includes(profile.id))
                    .map((profile) => profileNameMap.get(profile.id) ?? profile.name);

                  return (
                    <li key={app.familyId} className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex min-w-0 flex-1 flex-col gap-1">
                          <div className="flex flex-wrap items-baseline gap-2">
                            <span className="font-medium text-ink">{app.clientName}</span>
                            <span className="text-meta text-muted">{scopeLabel(app.scope)}</span>
                          </div>
                          <p className="text-sm text-muted">
                            {app.grantMode === "all"
                              ? "All profiles, including ones you create later"
                              : `Only the profiles I tick: ${profileNames.join(", ")}`}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            ref={(el) => {
                              if (el) editButtonRefs.current.set(app.familyId, el);
                              else editButtonRefs.current.delete(app.familyId);
                            }}
                            variant="secondary"
                            size="sm"
                            aria-expanded={isEditing}
                            onClick={() => (isEditing ? closeEdit() : openEdit(app))}
                          >
                            Edit profiles
                          </Button>
                          <Button variant="secondary" size="sm" onClick={() => setConfirmDisconnect(app)}>
                            Disconnect
                          </Button>
                        </div>
                      </div>

                      {isEditing && (
                        <div ref={editorRef} className="flex flex-col gap-4 rounded-control border border-line bg-surface p-4">
                          <ConnectorGrantFieldset
                            profiles={profiles}
                            grantMode={editMode}
                            selectedIds={editSelectedIds}
                            onModeChange={chooseEditMode}
                            onToggleProfile={toggleEditProfile}
                            disabled={editPending}
                            radioName={`grantMode-${app.familyId}`}
                            emptyMessage={"No profiles yet. Choose \u201cAll profiles, including ones I create later\u201d to save."}
                          />
                          {editError && (
                            <p role="alert" className="rounded-control bg-danger-surface px-3 py-2 text-meta text-error">
                              {editError}
                            </p>
                          )}
                          <div className="flex flex-wrap gap-2">
                            <Button type="button" size="sm" disabled={saveDisabled} onClick={saveEdit}>
                              {editPending ? "Saving…" : "Save"}
                            </Button>
                            <Button type="button" variant="secondary" size="sm" disabled={editPending} onClick={closeEdit}>
                              Cancel
                            </Button>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          <Card className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <h3 className="text-control font-medium">Other apps</h3>
              <p className="text-sm text-pretty text-muted">
                After you allow an app, Casefile Jobs sends you back to the app&apos;s own address. Known MCP clients&apos; addresses are already allowed; for any
                other app, add its address here exactly as the app shows it (n8n calls it the OAuth Redirect URL). Whoever uses an app you add can read and
                change your Casefile Jobs data through it.
              </p>
            </div>
            {redirects.length > 0 && (
              <ul aria-label="Apps' callback addresses" className="flex flex-col gap-2">
                {redirects.map((uri) => (
                  <li key={uri} className="flex flex-wrap items-center gap-3">
                    <code className="min-w-0 flex-1 font-mono text-[13px] [overflow-wrap:anywhere]">{uri}</code>
                    <Button variant="text" size="sm" onClick={() => void removeRedirect(uri)}>
                      Remove <span className="sr-only">{uri}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap items-end gap-3">
              <Input
                label="Callback address"
                className="min-w-0 flex-1"
                inputClassName="font-mono text-[13.5px]"
                placeholder="https://your-app.example/oauth/callback"
                spellCheck={false}
                autoComplete="off"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void addRedirect();
                  }
                }}
              />
              <Button variant="secondary" onClick={() => void addRedirect()}>
                Add
              </Button>
            </div>
          </Card>

          <Card className="flex flex-col gap-3 text-sm text-pretty">
            <p>
              What an app reads through the connector goes to whoever runs it, under your account with that app: your profile without its contact details, the
              postings and applications it works on, and your searches. Private notes and the letter&apos;s sender and signature stay out.{" "}
              <a href="https://github.com/AlienBTw/casefile-jobs/wiki/Connecting-Claude" target="_blank" rel="noopener noreferrer" className={LINK}>
                Connector documentation
              </a>{" "}
              has the details.
            </p>
            <p className="text-muted">
              {inDesktopApp
                ? "Without an AI model of Casefile Jobs' own, New application and Score in Find jobs give you a prompt to paste into a connected app, which saves the work here through the connector."
                : "Without an AI model of Casefile Jobs' own, New application and Score in Find jobs hand the work to a new Claude chat, which saves it here through the connector."}
            </p>
            <div>
              <Button
                variant="secondary"
                onClick={() =>
                  void track(disconnectApps({})).then((res) => {
                    const checked = toastResult(res);
                    if (checked.ok) {
                      setApps([]);
                      setEditingFamilyId(null);
                    }
                  })
                }
              >
                Disconnect all apps
              </Button>
              <p className="mt-2 text-meta text-muted">Signs every connected app out.{!inDesktopApp && " Changing your password or DOSSIER_SECRET does too."}</p>
            </div>
          </Card>
        </>
      )}

      <ConfirmDialog
        open={confirmDisconnect !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmDisconnect(null);
        }}
        title={confirmDisconnect ? `Disconnect ${confirmDisconnect.clientName}?` : "Disconnect app?"}
        description="It will stop working immediately and will need to connect again to use Casefile Jobs."
        confirmLabel="Disconnect"
        onConfirm={() => {
          if (confirmDisconnect) void disconnectOne(confirmDisconnect);
        }}
      />
    </>
  );
}
