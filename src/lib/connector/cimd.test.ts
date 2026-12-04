import type { LookupAddress } from "node:dns";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearCimdCache, createPinnedLookup, fetchClientMetadata, isBlockedIp, validateCimdUrl, type CimdDeps } from "./cimd";

const VSCODE_URL = "https://vscode.dev/oauth/client-metadata.json";
const VSCODE_DOC = {
  client_id: VSCODE_URL,
  client_name: "Visual Studio Code",
  redirect_uris: ["https://vscode.dev/redirect", "https://insiders.vscode.dev/redirect", "http://127.0.0.1/"],
  token_endpoint_auth_method: "none",
};

const PUBLIC_DNS: LookupAddress[] = [{ address: "93.184.216.34", family: 4 }];

function jsonResponse(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  return new Response(payload, {
    status: init.status ?? 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...init.headers,
    },
  });
}

function makeDeps(overrides: Partial<CimdDeps> = {}): CimdDeps {
  return {
    lookupAll: vi.fn(async () => PUBLIC_DNS),
    fetch: vi.fn(async () => jsonResponse(VSCODE_DOC)),
    now: () => 1_700_000_000_000,
    ...overrides,
  };
}

beforeEach(() => {
  clearCimdCache();
});

describe("CIMD URL validation", () => {
  it("accepts valid https metadata URLs with a path component", () => {
    expect(validateCimdUrl(VSCODE_URL)?.toString()).toBe(VSCODE_URL);
    expect(validateCimdUrl("https://app.example.com/oauth/client.json?v=1")?.pathname).toBe("/oauth/client.json");
  });

  it("rejects non-https, credentials, fragments, IP literals, missing paths, and dot-segments", () => {
    for (const bad of [
      "http://vscode.dev/oauth/client-metadata.json",
      "file:///etc/passwd",
      "data:application/json,{}",
      "https://user:pass@vscode.dev/oauth/client-metadata.json",
      "https://user@vscode.dev/oauth/client-metadata.json",
      "https://vscode.dev/oauth/client-metadata.json#frag",
      "https://vscode.dev/oauth/client-metadata.json#",
      "https://1.2.3.4/oauth/client-metadata.json",
      "https://[2001:db8::1]/oauth/client-metadata.json",
      "https://[::1]/oauth/client-metadata.json",
      "https://localhost/oauth/client-metadata.json",
      "https://vscode.dev",
      "https://vscode.dev/",
      "https://vscode.dev/oauth/../client-metadata.json",
      "https://vscode.dev/./client-metadata.json",
      "not-a-url",
      "",
    ]) {
      expect(validateCimdUrl(bad), bad).toBeNull();
    }
  });
});

describe("CIMD IP blocking (SSRF)", () => {
  it("allows public IPv4 and IPv6 addresses", () => {
    for (const ip of ["93.184.216.34", "1.1.1.1", "8.8.8.8", "2606:4700:4700::1111", "2001:4860:4860::8888"]) {
      expect(isBlockedIp(ip), ip).toBe(false);
    }
  });

  it("blocks loopback, private, link-local, CGNAT, unspecified, multicast, broadcast, reserved, and mapped IPv6", () => {
    for (const ip of [
      "127.0.0.1",
      "127.255.255.254",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "100.127.255.254",
      "0.0.0.0",
      "224.0.0.1",
      "240.0.0.1",
      "255.255.255.255",
      "192.0.0.1",
      "192.0.2.1",
      "198.18.0.1",
      "198.51.100.1",
      "203.0.113.1",
      "::1",
      "::",
      "fc00::1",
      "fd12:3456:789a::1",
      "fe80::1",
      "fe80::1%eth0",
      "ff02::1",
      "2001:db8::1",
      "64:ff9b::1",
      "100::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:10.0.0.1",
      "::ffff:169.254.169.254",
      "0:0:0:0:0:ffff:c0a8:0101",
      "::127.0.0.1",
      "2002:7f00:0001::1",
      "not-an-ip",
    ]) {
      expect(isBlockedIp(ip), ip).toBe(true);
    }
  });
});

describe("fetchClientMetadata", () => {
  it("fetches and parses a valid VS Code-style CIMD document and accepts +json content types", async () => {
    const deps = makeDeps({
      fetch: vi.fn(async () =>
        jsonResponse(VSCODE_DOC, {
          headers: { "content-type": "application/oauth-client-metadata+json" },
        }),
      ),
    });

    const client = await fetchClientMetadata(VSCODE_URL, deps);
    expect(client).toEqual({
      name: "Visual Studio Code",
      redirectUris: ["https://vscode.dev/redirect", "https://insiders.vscode.dev/redirect", "http://127.0.0.1/"],
    });
    expect(deps.lookupAll).toHaveBeenCalledWith("vscode.dev");
    expect(deps.fetch).toHaveBeenCalledWith(
      VSCODE_URL,
      expect.objectContaining({
        method: "GET",
        redirect: "manual",
        dispatcher: expect.anything(),
      }),
    );
  });

  it("falls back to hostname when client_name is omitted or blank, and allows omitted token_endpoint_auth_method", async () => {
    const deps = makeDeps({
      fetch: vi.fn(async () =>
        jsonResponse({
          client_id: VSCODE_URL,
          redirect_uris: ["https://vscode.dev/redirect"],
        }),
      ),
    });
    expect(await fetchClientMetadata(VSCODE_URL, deps)).toEqual({
      name: "vscode.dev",
      redirectUris: ["https://vscode.dev/redirect"],
    });
  });

  it("caches valid responses, honors Cache-Control max-age clamped 60s..24h, defaults to 300s, and skips no-store", async () => {
    let clock = 1_700_000_000_000;
    const fetchMock = vi.fn(async () =>
      jsonResponse(VSCODE_DOC, { headers: { "content-type": "application/json", "cache-control": "max-age=10" } }),
    );
    const deps: CimdDeps = { lookupAll: vi.fn(async () => PUBLIC_DNS), fetch: fetchMock, now: () => clock };

    // max-age=10 clamps to 60s
    await fetchClientMetadata(VSCODE_URL, deps);
    clock += 59_000;
    await fetchClientMetadata(VSCODE_URL, deps);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    clock += 2_000; // 61s elapsed
    await fetchClientMetadata(VSCODE_URL, deps);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // max-age=999999 clamps to 86400s (24h)
    clearCimdCache();
    fetchMock.mockImplementation(async () =>
      jsonResponse(VSCODE_DOC, { headers: { "content-type": "application/json", "cache-control": "public, max-age=999999" } }),
    );
    await fetchClientMetadata(VSCODE_URL, deps);
    clock += 86_399 * 1000;
    await fetchClientMetadata(VSCODE_URL, deps);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    clock += 2_000;
    await fetchClientMetadata(VSCODE_URL, deps);
    expect(fetchMock).toHaveBeenCalledTimes(4);

    // Omitted Cache-Control defaults to 300s
    clearCimdCache();
    fetchMock.mockImplementation(async () => jsonResponse(VSCODE_DOC));
    await fetchClientMetadata(VSCODE_URL, deps);
    clock += 299 * 1000;
    await fetchClientMetadata(VSCODE_URL, deps);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    clock += 2_000;
    await fetchClientMetadata(VSCODE_URL, deps);
    expect(fetchMock).toHaveBeenCalledTimes(6);

    // no-store skips cache
    clearCimdCache();
    fetchMock.mockImplementation(async () =>
      jsonResponse(VSCODE_DOC, { headers: { "content-type": "application/json", "cache-control": "no-store, max-age=3600" } }),
    );
    await fetchClientMetadata(VSCODE_URL, deps);
    await fetchClientMetadata(VSCODE_URL, deps);
    expect(fetchMock).toHaveBeenCalledTimes(8);
  });

  it("rejects when DNS returns empty or when ANY resolved address is non-public", async () => {
    const emptyDeps = makeDeps({ lookupAll: vi.fn(async () => []) });
    expect(await fetchClientMetadata(VSCODE_URL, emptyDeps)).toBeNull();
    expect(emptyDeps.fetch).not.toHaveBeenCalled();

    for (const badIp of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "100.64.0.1", "::1", "::ffff:127.0.0.1"]) {
      const mixedDeps = makeDeps({
        lookupAll: vi.fn(async () => [
          { address: "93.184.216.34", family: 4 },
          { address: badIp, family: badIp.includes(":") ? 6 : 4 },
        ]),
      });
      expect(await fetchClientMetadata(VSCODE_URL, mixedDeps), badIp).toBeNull();
      expect(mixedDeps.fetch).not.toHaveBeenCalled();
    }
  });

  it("prevents DNS rebinding by pinning the connection lookup to the pre-validated IP", async () => {
    // Even if a subsequent DNS lookup would return 127.0.0.1, the pinned lookup only returns the validated IP
    const pinnedLookup = createPinnedLookup(PUBLIC_DNS);
    const singleResult = await new Promise<{ address: unknown; family: unknown }>((resolve, reject) => {
      pinnedLookup("vscode.dev", {}, (err, address, family) => (err ? reject(err) : resolve({ address, family })));
    });
    expect(singleResult).toEqual({ address: "93.184.216.34", family: 4 });

    const allResult = await new Promise<LookupAddress[]>((resolve) => {
      (pinnedLookup as unknown as (h: string, o: { all: boolean }, cb: (err: null, list: LookupAddress[]) => void) => void)(
        "vscode.dev",
        { all: true },
        (_err, list) => resolve(list),
      );
    });
    expect(allResult).toEqual(PUBLIC_DNS);

    // Verify fetchClientMetadata only resolves DNS once and attaches a dispatcher
    let lookupCalls = 0;
    const deps = makeDeps({
      lookupAll: vi.fn(async () => {
        lookupCalls += 1;
        return lookupCalls === 1 ? PUBLIC_DNS : [{ address: "127.0.0.1", family: 4 }];
      }),
    });
    const client = await fetchClientMetadata(VSCODE_URL, deps);
    expect(client).not.toBeNull();
    expect(lookupCalls).toBe(1);
  });

  it("refuses 3xx redirects without following them", async () => {
    for (const status of [301, 302, 307, 308]) {
      const deps = makeDeps({
        fetch: vi.fn(async () =>
          jsonResponse(VSCODE_DOC, { status, headers: { "content-type": "application/json", location: "https://127.0.0.1/secret" } }),
        ),
      });
      expect(await fetchClientMetadata(VSCODE_URL, deps), `status ${status}`).toBeNull();
      expect(deps.fetch).toHaveBeenCalledTimes(1);
      expect(deps.fetch).toHaveBeenCalledWith(VSCODE_URL, expect.objectContaining({ redirect: "manual" }));
    }
  });

  it("rejects oversized bodies via Content-Length and via streaming > 64 KB", async () => {
    const headerOversized = makeDeps({
      fetch: vi.fn(async () =>
        jsonResponse(VSCODE_DOC, {
          headers: { "content-type": "application/json", "content-length": String(64 * 1024 + 1) },
        }),
      ),
    });
    expect(await fetchClientMetadata(VSCODE_URL, headerOversized)).toBeNull();

    const streamOversized = makeDeps({
      fetch: vi.fn(async () => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(40 * 1024).fill(97));
            controller.enqueue(new Uint8Array(30 * 1024).fill(97));
            controller.close();
          },
        });
        return new Response(stream, { status: 200, headers: { "content-type": "application/json" } });
      }),
    });
    expect(await fetchClientMetadata(VSCODE_URL, streamOversized)).toBeNull();
  });

  it("rejects slow responses that time out", async () => {
    const deps = makeDeps({
      fetch: vi.fn(async (_url, init) => {
        expect(init.signal).toBeDefined();
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      }),
    });
    expect(await fetchClientMetadata(VSCODE_URL, deps)).toBeNull();
  });

  it("rejects non-JSON content types", async () => {
    for (const ct of ["text/html", "text/plain", "application/octet-stream", ""]) {
      const deps = makeDeps({
        fetch: vi.fn(async () =>
          ct
            ? jsonResponse(VSCODE_DOC, { headers: { "content-type": ct } })
            : new Response(JSON.stringify(VSCODE_DOC), { status: 200 }),
        ),
      });
      expect(await fetchClientMetadata(VSCODE_URL, deps), ct || "missing").toBeNull();
    }
  });

  it("rejects invalid JSON, client_id mismatch, bad redirect_uris, and non-none token_endpoint_auth_method", async () => {
    const badPayloads: unknown[] = [
      "{not-json",
      { ...VSCODE_DOC, client_id: "https://vscode.dev/other.json" },
      { ...VSCODE_DOC, client_id: `${VSCODE_URL}/` },
      { ...VSCODE_DOC, redirect_uris: [] },
      { ...VSCODE_DOC, redirect_uris: [123] },
      { client_id: VSCODE_URL },
      { ...VSCODE_DOC, token_endpoint_auth_method: "client_secret_basic" },
      { ...VSCODE_DOC, token_endpoint_auth_method: "client_secret_post" },
    ];

    for (const payload of badPayloads) {
      clearCimdCache();
      const deps = makeDeps({
        fetch: vi.fn(async () => jsonResponse(payload)),
      });
      expect(await fetchClientMetadata(VSCODE_URL, deps)).toBeNull();
    }
  });
});
