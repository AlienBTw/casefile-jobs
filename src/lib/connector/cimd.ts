import "server-only";

import type { LookupAddress } from "node:dns";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP, type LookupFunction } from "node:net";

import { Agent, fetch as undiciFetch } from "undici";
import { z } from "zod";

import { isPublicAddress } from "@/lib/public-address";

const CIMD_TIMEOUT_MS = 5_000;
const CIMD_MAX_BYTES = 64 * 1024;
const CIMD_MAX_URL_LENGTH = 2048;
const CIMD_MAX_IN_FLIGHT = 8;
const CACHE_MIN_SECONDS = 60;
const CACHE_MAX_SECONDS = 86_400;
const CACHE_DEFAULT_SECONDS = 300;
const CACHE_MAX_ENTRIES = 200;

export type CimdClient = { name: string; redirectUris: string[] };

export type CimdDeps = {
  lookupAll?: (hostname: string) => Promise<LookupAddress[]>;
  fetch?: (url: string, init: RequestInit & { dispatcher?: Agent }) => Promise<Response>;
  now?: () => number;
};

type CacheEntry = {
  client: CimdClient;
  expiresAt: number;
};

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<CimdClient | null>>();

/** Clears the in-memory CIMD metadata cache (used in tests). */
export function clearCimdCache(): void {
  cache.clear();
  inFlight.clear();
}

const cimdDocumentSchema = z.object({
  client_id: z.string(),
  redirect_uris: z.array(z.string().min(1)).min(1).max(20),
  token_endpoint_auth_method: z.literal("none").optional(),
  client_name: z.string().optional(),
});

// --- URL & IP Validation ---

function isDotSegment(segment: string): boolean {
  let current = segment;
  for (let i = 0; i < 3; i += 1) {
    if (current === "." || current === "..") return true;
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return false;
    }
    if (decoded === current) break;
    current = decoded;
  }
  return current === "." || current === "..";
}

/**
 * Validates a CIMD `client_id` URL per MCP Authorization / IETF draft-ietf-oauth-client-id-metadata-document:
 * - `https:` scheme only
 * - No userinfo (`username`/`password`), no `#` fragment
 * - Non-empty domain hostname (contains `.`, not an IP literal)
 * - Must contain a non-root path component and no `.` or `..` path segments
 */
export function validateCimdUrl(rawUrl: string): URL | null {
  if (!rawUrl || rawUrl.length > CIMD_MAX_URL_LENGTH) return null;
  if (rawUrl.includes("#")) return null;
  if (!URL.canParse(rawUrl)) return null;

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }

  if (url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;

  const hostname = url.hostname.toLowerCase();
  if (!hostname || hostname.startsWith(".") || hostname.endsWith(".")) return null;

  const bareHost = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  if (isIP(bareHost) !== 0) return null;
  if (!hostname.includes(".")) return null;

  // Enforce path component (reject bare origin https://example.com or https://example.com/)
  if (url.pathname.length <= 1) return null;

  // Reject single-dot / double-dot segments (including percent-encoded forms) in the raw path before URL normalization
  const afterScheme = rawUrl.slice("https://".length);
  const slashIdx = afterScheme.indexOf("/");
  if (slashIdx === -1) return null;
  const rawPathAndQuery = afterScheme.slice(slashIdx);
  const queryIdx = rawPathAndQuery.indexOf("?");
  const rawPath = queryIdx === -1 ? rawPathAndQuery : rawPathAndQuery.slice(0, queryIdx);
  const segments = rawPath.split(/[/\\]/);
  if (segments.some(isDotSegment)) return null;

  return url;
}

/** Whether an address must not be fetched from: anything not on the public internet (public-address.ts). */
export function isBlockedIp(ip: string): boolean {
  return !isPublicAddress(ip);
}

// --- Pinned Lookup & Bounded Read ---

/** Creates a `net.LookupFunction` pinned to pre-validated addresses to prevent DNS rebinding. */
export function createPinnedLookup(addresses: readonly LookupAddress[]): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all) {
      return (callback as unknown as (err: null, list: LookupAddress[]) => void)(null, [...addresses]);
    }
    const first = addresses[0]!;
    callback(null, first.address, first.family);
  };
}

function isJsonContentType(header: string | null): boolean {
  if (!header) return false;
  const mime = header.split(";")[0]!.trim().toLowerCase();
  return mime === "application/json" || /^application\/[a-z0-9.+-]+\+json$/.test(mime);
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new DOMException("The operation was aborted", "AbortError"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason ?? new DOMException("The operation was aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

async function readBodyLimited(response: Response, maxBytes: number, signal: AbortSignal): Promise<string | null> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader);
    if (!Number.isFinite(contentLength) || contentLength < 0 || contentLength > maxBytes) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
  }

  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await raceWithSignal(reader.read(), signal);
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => {});
    return null;
  }

  return Buffer.concat(chunks).toString("utf8");
}

// --- Cache Control ---

function parseCacheTtlSeconds(cacheControl: string | null): number | null {
  if (!cacheControl) return CACHE_DEFAULT_SECONDS;
  const directives = cacheControl
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);

  if (directives.includes("no-store")) return null;

  for (const directive of directives) {
    const match = /^max-age=("?)(\d+)\1$/.exec(directive);
    if (match) {
      const parsed = Number.parseInt(match[2]!, 10);
      if (Number.isFinite(parsed)) {
        return Math.min(CACHE_MAX_SECONDS, Math.max(CACHE_MIN_SECONDS, parsed));
      }
    }
  }
  return CACHE_DEFAULT_SECONDS;
}

function getCached(clientId: string, nowMs: number): CimdClient | null {
  const entry = cache.get(clientId);
  if (!entry) return null;
  if (entry.expiresAt <= nowMs) {
    cache.delete(clientId);
    return null;
  }
  // Refresh LRU order
  cache.delete(clientId);
  cache.set(clientId, entry);
  return entry.client;
}

function setCached(clientId: string, client: CimdClient, ttlSeconds: number, nowMs: number): void {
  if (cache.has(clientId)) cache.delete(clientId);
  while (cache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
  cache.set(clientId, { client, expiresAt: nowMs + ttlSeconds * 1000 });
}

// --- Public Fetcher ---

async function resolveAndFetchClientMetadata(url: URL, clientId: string, deps: CimdDeps): Promise<CimdClient | null> {
  const signal = AbortSignal.timeout(CIMD_TIMEOUT_MS);
  const lookupAll = deps.lookupAll ?? ((hostname: string) => dnsLookup(hostname, { all: true }));

  let addresses: LookupAddress[];
  try {
    addresses = await raceWithSignal(lookupAll(url.hostname), signal);
  } catch {
    return null;
  }

  if (!Array.isArray(addresses) || addresses.length === 0) return null;
  if (addresses.some((entry) => isBlockedIp(entry.address))) return null;

  const agent = new Agent({
    connect: {
      lookup: createPinnedLookup(addresses),
    },
  });

  try {
    const doFetch =
      deps.fetch ??
      ((target: string, init: RequestInit & { dispatcher?: Agent }) =>
        undiciFetch(target, init as Parameters<typeof undiciFetch>[1]) as unknown as Promise<Response>);

    const response = await doFetch(url.toString(), {
      method: "GET",
      redirect: "manual",
      headers: {
        accept: "application/json",
        "accept-encoding": "identity",
      },
      signal,
      dispatcher: agent,
    });

    // Reject 3xx redirects and all non-2xx responses
    if (response.status < 200 || response.status >= 300) {
      await response.body?.cancel().catch(() => {});
      return null;
    }

    if (!isJsonContentType(response.headers.get("content-type"))) {
      await response.body?.cancel().catch(() => {});
      return null;
    }

    const contentEncoding = response.headers.get("content-encoding");
    if (contentEncoding !== null) {
      const normalized = contentEncoding.trim().toLowerCase();
      if (normalized !== "" && normalized !== "identity") {
        await response.body?.cancel().catch(() => {});
        return null;
      }
    }

    const bodyText = await readBodyLimited(response, CIMD_MAX_BYTES, signal);
    if (bodyText === null) return null;

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(bodyText) as unknown;
    } catch {
      return null;
    }

    const parsed = cimdDocumentSchema.safeParse(rawJson);
    if (!parsed.success) return null;
    if (parsed.data.client_id !== clientId) return null;

    const name = parsed.data.client_name?.trim() || url.hostname;
    const client: CimdClient = { name, redirectUris: parsed.data.redirect_uris };

    const ttlSeconds = parseCacheTtlSeconds(response.headers.get("cache-control"));
    if (ttlSeconds !== null) {
      setCached(clientId, client, ttlSeconds, (deps.now ?? Date.now)());
    }

    return client;
  } catch {
    return null;
  } finally {
    await agent.close().catch(() => {});
  }
}

/**
 * Fetches and validates a Client ID Metadata Document (CIMD) from `clientId`
 * with strict SSRF, DNS-rebinding, size, timeout, concurrency, and schema protections.
 * Returns `null` on any validation, network, or SSRF failure.
 */
export async function fetchClientMetadata(clientId: string, deps: CimdDeps = {}): Promise<CimdClient | null> {
  const url = validateCimdUrl(clientId);
  if (!url) return null;

  const nowMs = (deps.now ?? Date.now)();
  const cached = getCached(clientId, nowMs);
  if (cached) return cached;

  const existing = inFlight.get(clientId);
  if (existing) return existing;

  if (inFlight.size >= CIMD_MAX_IN_FLIGHT) return null;

  const promise = resolveAndFetchClientMetadata(url, clientId, deps).finally(() => {
    inFlight.delete(clientId);
  });
  inFlight.set(clientId, promise);
  return promise;
}
