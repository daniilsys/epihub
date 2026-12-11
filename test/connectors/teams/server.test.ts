import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createTeamsMcpServer } from "../../../src/connectors/teams/server.ts";
import {
  FICTIVE_ACCOUNT,
  FICTIVE_CONVERSATIONS,
  FICTIVE_MESSAGES,
  FICTIVE_NOW_MS,
  FICTIVE_TENANT_ID,
  FICTIVE_VALID_TOKEN,
} from "./fixtures.ts";

describe("epihub-teams-mcp server", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it("exposes the 4 read-only tools and returns exact outputs without leaking the token", async () => {
    const recorded: Array<{ method: string; url: string }> = [];
    const httpServer = createServer((req, res) => {
      recorded.push({ method: req.method ?? "", url: req.url ?? "" });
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
    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", () => resolve()));
    const { port } = httpServer.address() as AddressInfo;
    cleanups.push(() => new Promise<void>((resolve, reject) => httpServer.close((e) => (e ? reject(e) : resolve()))));

    const mcpServer = createTeamsMcpServer({
      tokenSource: { getToken: async () => FICTIVE_VALID_TOKEN },
      expectedAccount: FICTIVE_ACCOUNT,
      expectedTenantId: FICTIVE_TENANT_ID,
      baseUrl: `http://127.0.0.1:${port}/v1/users/ME`,
      now: () => FICTIVE_NOW_MS,
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.1.0" });
    await Promise.all([mcpServer.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(async () => {
      await client.close();
      await mcpServer.close();
    });

    const listed = await client.listTools();
    expect(listed.tools.map((t) => t.name).sort()).toEqual([
      "teams_epitech_chats",
      "teams_epitech_messages",
      "teams_epitech_status",
      "teams_epitech_unread",
    ]);

    const statusRes = await client.callTool({ name: "teams_epitech_status", arguments: {} });
    const statusText = (statusRes.content as Array<{ type: string; text: string }>)[0]!.text;
    expect(JSON.parse(statusText)).toEqual({
      plugin: "teams_epitech",
      mode: "api_privee_chatsvc_lecture_seule",
      expectedAccount: FICTIVE_ACCOUNT,
      expectedTenantId: FICTIVE_TENANT_ID,
    });
    expect(recorded).toHaveLength(0);

    const unreadRes = await client.callTool({ name: "teams_epitech_unread", arguments: {} });
    const unreadText = (unreadRes.content as Array<{ type: string; text: string }>)[0]!.text;
    expect(unreadText).not.toContain(FICTIVE_VALID_TOKEN);
    expect(JSON.parse(unreadText)).toEqual({
      generatedAt: new Date(FICTIVE_NOW_MS).toISOString(),
      unreadCount: 2,
      dmCount: 1,
      channelCount: 1,
      unread: [
        {
          id: "19:dm-unread@unq.gbl.spaces",
          title: "Camille Martin",
          chatType: "dm",
          sender: "Camille Martin",
          timestampMs: 1_700_000_010_000,
          isoTime: "2023-11-14T22:13:30.000Z",
          snippet: "Salut & bonjour !\nTu viens 'demain' €",
        },
        {
          id: "19:channel-unread@thread.tacv2",
          title: "Projet C - Annonces",
          chatType: "channel",
          sender: "Encadrant Pedago",
          timestampMs: 1_700_000_020_000,
          isoTime: "2023-11-14T22:13:40.000Z",
          snippet: "Rendu repousse a vendredi.",
        },
      ],
    });

    const chatsRes = await client.callTool({ name: "teams_epitech_chats", arguments: {} });
    const chatsJson = JSON.parse((chatsRes.content as Array<{ type: string; text: string }>)[0]!.text);
    expect(chatsJson.count).toBe(5);
    expect(chatsJson.chats.map((c: { id: string; isUnread: boolean }) => [c.id, c.isUnread])).toEqual([
      ["19:dm-unread@unq.gbl.spaces", true],
      ["19:channel-unread@thread.tacv2", true],
      ["19:dm-read@unq.gbl.spaces", false],
      ["19:dm-own@unq.gbl.spaces", false],
      ["19:dm-activity@unq.gbl.spaces", false],
    ]);

    const msgsRes = await client.callTool({
      name: "teams_epitech_messages",
      arguments: { chat_id: "19:dm-unread@unq.gbl.spaces" },
    });
    const msgsText = (msgsRes.content as Array<{ type: string; text: string }>)[0]!.text;
    expect(JSON.parse(msgsText)).toEqual({
      generatedAt: new Date(FICTIVE_NOW_MS).toISOString(),
      chatId: "19:dm-unread@unq.gbl.spaces",
      count: 2,
      messages: [
        {
          id: "m-1",
          sender: "Etudiant Test",
          fromMe: true,
          messagetype: "Text",
          timestampMs: 1_700_000_010_000,
          isoTime: "2023-11-14T22:13:30.000Z",
          text: "Premier message",
        },
        {
          id: "m-2",
          sender: "Camille Martin",
          fromMe: false,
          messagetype: "RichText/Html",
          timestampMs: 1_700_000_020_000,
          isoTime: "2023-11-14T22:13:40.000Z",
          text: "Deuxieme <ok>",
        },
      ],
    });

    expect(recorded.every((r) => r.method === "GET")).toBe(true);
    expect(recorded.map((r) => r.url.split("?")[0])).toEqual([
      "/v1/users/ME/conversations",
      "/v1/users/ME/conversations",
      "/v1/users/ME/conversations/19%3Adm-unread%40unq.gbl.spaces/messages",
    ]);
  });

  it("starts as a standalone stdio process via node src/connectors/teams/server.ts", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["src/connectors/teams/server.ts"],
      env: { ...process.env, TEAMS_EXPECTED_ACCOUNT: FICTIVE_ACCOUNT },
    });
    const client = new Client({ name: "stdio-test-client", version: "0.1.0" });
    await client.connect(transport);
    cleanups.push(async () => {
      await client.close();
    });

    const listed = await client.listTools();
    expect(listed.tools.map((t) => t.name).sort()).toEqual([
      "teams_epitech_chats",
      "teams_epitech_messages",
      "teams_epitech_status",
      "teams_epitech_unread",
    ]);

    const unreadRes = await client.callTool({ name: "teams_epitech_unread", arguments: {} });
    expect(unreadRes.isError).toBe(true);
    const errText = (unreadRes.content as Array<{ type: string; text: string }>)[0]!.text;
    expect(errText).toContain("ouvre Teams Web et reconnecte-toi");
  });
});
