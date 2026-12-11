import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createChatsvcClient, validateBaseUrl } from "../../../src/connectors/teams/chatsvc.ts";
import { MissingTokenSource, type TokenSource } from "../../../src/connectors/teams/token.ts";
import {
  FICTIVE_ACCOUNT,
  FICTIVE_CONVERSATIONS,
  FICTIVE_MESSAGES,
  FICTIVE_NOW_MS,
  FICTIVE_TENANT_ID,
  FICTIVE_VALID_TOKEN,
  makeJwt,
} from "./fixtures.ts";

interface RecordedRequest {
  method: string;
  url: string;
}

async function startFakeServer(
  handler: (req: IncomingMessage, res: ServerResponse, requests: RecordedRequest[]) => void,
) {
  const requests: RecordedRequest[] = [];
  const server = createServer((req, res) => {
    requests.push({ method: req.method ?? "", url: req.url ?? "" });
    handler(req, res, requests);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1/users/ME`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

describe("chatsvc client", () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) {
      await closers.pop()!();
    }
  });

  it("rejects loopback http unless explicitly enabled for tests", () => {
    expect(() => validateBaseUrl("http://127.0.0.1:8080/v1/users/ME")).toThrow(/non autorisé/);
    expect(
      validateBaseUrl("http://127.0.0.1:8080/v1/users/ME", { allowLoopbackHttp: true }),
    ).toBe("http://127.0.0.1:8080/v1/users/ME");
    expect(() =>
      validateBaseUrl("https://teams.cloud.microsoft/api/chatsvc/emea/v1/users/ME?foo=1"),
    ).toThrow(/invalide/);
  });

  it("only sends GET requests with exact query parameters to /conversations and /conversations/<id>/messages", async () => {
    const srv = await startFakeServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url?.startsWith("/v1/users/ME/conversations?")) {
        res.end(JSON.stringify(FICTIVE_CONVERSATIONS));
        return;
      }
      if (req.url?.startsWith("/v1/users/ME/conversations/")) {
        res.end(JSON.stringify(FICTIVE_MESSAGES));
        return;
      }
      res.end("{}");
    });
    closers.push(srv.close);

    const tokenSource: TokenSource = { getToken: async () => FICTIVE_VALID_TOKEN };
    const client = createChatsvcClient({
      tokenSource,
      expectedAccount: FICTIVE_ACCOUNT,
      expectedTenantId: FICTIVE_TENANT_ID,
      baseUrl: srv.baseUrl,
      allowLoopbackHttp: true,
      now: () => FICTIVE_NOW_MS,
    });

    const convs = await client.listConversations(30);
    expect(convs.data.conversations).toHaveLength(5);

    const msgs = await client.getMessages("19:dm-unread@unq.gbl.spaces", 20);
    expect(msgs.data.messages).toHaveLength(3);

    expect(srv.requests.every((r) => r.method === "GET")).toBe(true);
    expect(srv.requests.map((r) => r.url)).toEqual([
      "/v1/users/ME/conversations?view=msnp24Equivalent&pageSize=30",
      "/v1/users/ME/conversations/19%3Adm-unread%40unq.gbl.spaces/messages?pageSize=20&startTime=1&view=msnp24Equivalent|supportsExtendedHistory|supportsMessageProperties",
    ]);
  });

  it("refuses 302 redirects without following them", async () => {
    const srv = await startFakeServer((req, res) => {
      if (req.url?.startsWith("/v1/users/ME/conversations")) {
        res.writeHead(302, { location: "/v1/users/ME/other" });
        res.end("redirect");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(FICTIVE_CONVERSATIONS));
    });
    closers.push(srv.close);

    const client = createChatsvcClient({
      tokenSource: { getToken: async () => FICTIVE_VALID_TOKEN },
      expectedAccount: FICTIVE_ACCOUNT,
      expectedTenantId: FICTIVE_TENANT_ID,
      baseUrl: srv.baseUrl,
      allowLoopbackHttp: true,
      now: () => FICTIVE_NOW_MS,
    });

    await expect(client.listConversations()).rejects.toThrow(/Redirection/);
    expect(srv.requests).toHaveLength(1);
    expect(srv.requests.some((r) => r.url.includes("/other"))).toBe(false);
  });

  it("retries once on 401 and fails after max 401 retries", async () => {
    let calls = 0;
    const srv = await startFakeServer((_req, res) => {
      calls += 1;
      if (calls === 1) {
        res.writeHead(401);
        res.end("unauthorized");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(FICTIVE_CONVERSATIONS));
    });
    closers.push(srv.close);

    let tokenCalls = 0;
    const tokenSource: TokenSource = {
      getToken: async () => {
        tokenCalls += 1;
        return FICTIVE_VALID_TOKEN;
      },
    };
    const client = createChatsvcClient({
      tokenSource,
      expectedAccount: FICTIVE_ACCOUNT,
      expectedTenantId: FICTIVE_TENANT_ID,
      baseUrl: srv.baseUrl,
      allowLoopbackHttp: true,
      now: () => FICTIVE_NOW_MS,
    });

    const res = await client.listConversations();
    expect(res.data.conversations).toHaveLength(5);
    expect(tokenCalls).toBe(2);
    expect(srv.requests).toHaveLength(2);

    // Exhaust 401 retries
    const srv401 = await startFakeServer((_req, res2) => {
      res2.writeHead(401);
      res2.end("still 401");
    });
    closers.push(srv401.close);
    const client401 = createChatsvcClient({
      tokenSource: { getToken: async () => FICTIVE_VALID_TOKEN },
      expectedAccount: FICTIVE_ACCOUNT,
      expectedTenantId: FICTIVE_TENANT_ID,
      baseUrl: srv401.baseUrl,
      allowLoopbackHttp: true,
      now: () => FICTIVE_NOW_MS,
    });
    await expect(client401.listConversations()).rejects.toThrow(/401/);
    expect(srv401.requests).toHaveLength(2);
  });

  it("retries up to 2 times on 429 and fails on 3rd 429", async () => {
    let calls = 0;
    const srv = await startFakeServer((_req, res) => {
      calls += 1;
      if (calls <= 2) {
        res.writeHead(429, { "retry-after": "1" });
        res.end("rate limited");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(FICTIVE_CONVERSATIONS));
    });
    closers.push(srv.close);

    const waits: number[] = [];
    const client = createChatsvcClient({
      tokenSource: { getToken: async () => FICTIVE_VALID_TOKEN },
      expectedAccount: FICTIVE_ACCOUNT,
      expectedTenantId: FICTIVE_TENANT_ID,
      baseUrl: srv.baseUrl,
      allowLoopbackHttp: true,
      now: () => FICTIVE_NOW_MS,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });

    const res = await client.listConversations();
    expect(res.data.conversations).toHaveLength(5);
    expect(waits).toEqual([1000, 1000]);
    expect(srv.requests).toHaveLength(3);

    // Exhaust 429 retries
    const srv429 = await startFakeServer((_req, res2) => {
      res2.writeHead(429, { "retry-after": "1" });
      res2.end("rate limited");
    });
    closers.push(srv429.close);
    const client429 = createChatsvcClient({
      tokenSource: { getToken: async () => FICTIVE_VALID_TOKEN },
      expectedAccount: FICTIVE_ACCOUNT,
      expectedTenantId: FICTIVE_TENANT_ID,
      baseUrl: srv429.baseUrl,
      allowLoopbackHttp: true,
      now: () => FICTIVE_NOW_MS,
      sleep: async () => {},
    });
    await expect(client429.listConversations()).rejects.toThrow(/429/);
    expect(srv429.requests).toHaveLength(3);
  });

  it("enforces timeout through body read", async () => {
    const srv = await startFakeServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"conversations":[');
      // Never finish body so timeout fires during body read
      setTimeout(() => {
        if (!res.writableEnded) res.end("]}");
      }, 500);
    });
    closers.push(srv.close);

    const client = createChatsvcClient({
      tokenSource: { getToken: async () => FICTIVE_VALID_TOKEN },
      expectedAccount: FICTIVE_ACCOUNT,
      expectedTenantId: FICTIVE_TENANT_ID,
      baseUrl: srv.baseUrl,
      allowLoopbackHttp: true,
      timeoutMs: 30,
      now: () => FICTIVE_NOW_MS,
    });

    await expect(client.listConversations()).rejects.toThrow(/Erreur réseau/);
  });

  it("throws clear French error on MissingTokenSource without HTTP calls", async () => {
    const srv = await startFakeServer((_req, res) => {
      res.writeHead(200);
      res.end("{}");
    });
    closers.push(srv.close);

    const client = createChatsvcClient({
      tokenSource: new MissingTokenSource(),
      expectedAccount: FICTIVE_ACCOUNT,
      expectedTenantId: FICTIVE_TENANT_ID,
      baseUrl: srv.baseUrl,
      allowLoopbackHttp: true,
      now: () => FICTIVE_NOW_MS,
    });

    await expect(client.listConversations()).rejects.toThrow("ouvre Teams Web et reconnecte-toi");
    expect(srv.requests).toHaveLength(0);
  });

  it("refuses every invalid identity/tenant/expired case before any HTTP call", async () => {
    const srv = await startFakeServer((_req, res) => {
      res.writeHead(200);
      res.end("{}");
    });
    closers.push(srv.close);

    const cases: Array<{ token: string; tenantId?: string }> = [
      // Substring account
      {
        token: makeJwt({
          upn: `prefix-${FICTIVE_ACCOUNT}`,
          tid: FICTIVE_TENANT_ID,
          exp: Math.floor((FICTIVE_NOW_MS + 60_000) / 1000),
        }),
        tenantId: FICTIVE_TENANT_ID,
      },
      // Display name equal
      {
        token: makeJwt({
          name: FICTIVE_ACCOUNT,
          tid: FICTIVE_TENANT_ID,
          exp: Math.floor((FICTIVE_NOW_MS + 60_000) / 1000),
        }),
        tenantId: FICTIVE_TENANT_ID,
      },
      // Wrong tenant
      {
        token: makeJwt({
          upn: FICTIVE_ACCOUNT,
          tid: "99999999-9999-9999-9999-999999999999",
          exp: Math.floor((FICTIVE_NOW_MS + 60_000) / 1000),
        }),
        tenantId: FICTIVE_TENANT_ID,
      },
      // Missing tenant in config
      {
        token: FICTIVE_VALID_TOKEN,
        tenantId: "",
      },
      // Expired token
      {
        token: makeJwt({
          upn: FICTIVE_ACCOUNT,
          tid: FICTIVE_TENANT_ID,
          exp: Math.floor((FICTIVE_NOW_MS - 1_000) / 1000),
        }),
        tenantId: FICTIVE_TENANT_ID,
      },
    ];

    for (const c of cases) {
      const client = createChatsvcClient({
        tokenSource: { getToken: async () => c.token },
        expectedAccount: FICTIVE_ACCOUNT,
        expectedTenantId: c.tenantId,
        baseUrl: srv.baseUrl,
        allowLoopbackHttp: true,
        now: () => FICTIVE_NOW_MS,
      });
      await expect(client.listConversations()).rejects.toThrow();
    }
    expect(srv.requests).toHaveLength(0);
  });
});
