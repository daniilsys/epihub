import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createChatsvcClient } from "../../../src/connectors/teams/chatsvc.ts";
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
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1/users/ME`,
    requests,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

describe("chatsvc client", () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) {
      await closers.pop()!();
    }
  });

  it("only sends GET requests to /conversations and /conversations/<id>/messages", async () => {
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
      now: () => FICTIVE_NOW_MS,
    });

    const convs = await client.listConversations(30);
    expect(convs.data.conversations).toHaveLength(5);

    const msgs = await client.getMessages("19:dm-unread@unq.gbl.spaces", 20);
    expect(msgs.data.messages).toHaveLength(3);

    expect(srv.requests.every((r) => r.method === "GET")).toBe(true);
    expect(srv.requests.map((r) => r.url.split("?")[0])).toEqual([
      "/v1/users/ME/conversations",
      "/v1/users/ME/conversations/19%3Adm-unread%40unq.gbl.spaces/messages",
    ]);
  });

  it("retries once on 401 by re-fetching the token", async () => {
    let calls = 0;
    const srv = await startFakeServer((_req, res) => {
      calls += 1;
      if (calls === 1) {
        res.writeHead(401);
        res.end();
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
      now: () => FICTIVE_NOW_MS,
    });

    const res = await client.listConversations();
    expect(res.data.conversations).toHaveLength(5);
    expect(tokenCalls).toBe(2);
    expect(srv.requests).toHaveLength(2);
  });

  it("retries up to 2 times on 429 with bounded Retry-After", async () => {
    let calls = 0;
    const srv = await startFakeServer((_req, res) => {
      calls += 1;
      if (calls <= 2) {
        res.writeHead(429, { "retry-after": "1" });
        res.end();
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
      now: () => FICTIVE_NOW_MS,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });

    const res = await client.listConversations();
    expect(res.data.conversations).toHaveLength(5);
    expect(waits).toEqual([1000, 1000]);
    expect(srv.requests).toHaveLength(3);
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
      now: () => FICTIVE_NOW_MS,
    });

    await expect(client.listConversations()).rejects.toThrow("ouvre Teams Web et reconnecte-toi");
    expect(srv.requests).toHaveLength(0);
  });

  it("refuses wrong account or tenant before any HTTP call", async () => {
    const srv = await startFakeServer((_req, res) => {
      res.writeHead(200);
      res.end("{}");
    });
    closers.push(srv.close);

    const wrongToken = makeJwt({
      upn: "intrus@example.edu",
      tid: FICTIVE_TENANT_ID,
      exp: Math.floor((FICTIVE_NOW_MS + 60_000) / 1000),
    });

    const client = createChatsvcClient({
      tokenSource: { getToken: async () => wrongToken },
      expectedAccount: FICTIVE_ACCOUNT,
      expectedTenantId: FICTIVE_TENANT_ID,
      baseUrl: srv.baseUrl,
      now: () => FICTIVE_NOW_MS,
    });

    await expect(client.listConversations()).rejects.toThrow(/Compte Teams inattendu/);
    expect(srv.requests).toHaveLength(0);
  });
});
