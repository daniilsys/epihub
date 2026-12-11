#!/usr/bin/env node
/**
 * Standalone stdio MCP server (`epihub-teams-mcp`) for read-only Teams access via `chatsvc`.
 * Exposes: teams_epitech_status, teams_epitech_chats, teams_epitech_unread, teams_epitech_messages.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { createChatsvcClient, type ChatsvcClient } from "./chatsvc.ts";
import {
  chatTitle,
  classifyChat,
  cleanHtml,
  formatMessage,
  isConversationUnread,
  isOwnMessage,
  isSystemMessageType,
  parseTimestampMs,
  toIsoTime,
} from "./logic.ts";
import { MissingTokenSource, type TokenSource } from "./token.ts";

export interface TeamsMcpServerOptions {
  tokenSource?: TokenSource;
  expectedAccount?: string;
  expectedTenantId?: string;
  accountMri?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;
}

function okJson(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errorResult(err: unknown) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: err instanceof Error ? err.message : String(err),
      },
    ],
  };
}

function serial() {
  let chain: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => undefined);
    return next;
  };
}

export function createTeamsMcpServer(options: TeamsMcpServerOptions = {}): McpServer {
  const now = options.now ?? Date.now;
  const runSerial = serial();
  const tokenSource = options.tokenSource ?? new MissingTokenSource();
  const expectedAccount = options.expectedAccount?.trim() || undefined;
  const expectedTenantId = options.expectedTenantId?.trim() || undefined;

  let cachedClient: ChatsvcClient | undefined;
  function getClient(): ChatsvcClient {
    if (!expectedAccount) {
      throw new Error(
        "Teams Epitech non configuré : TEAMS_EXPECTED_ACCOUNT requis.",
      );
    }
    if (!cachedClient) {
      cachedClient = createChatsvcClient({
        tokenSource,
        expectedAccount,
        expectedTenantId,
        accountMri: options.accountMri,
        baseUrl: options.baseUrl,
        fetchImpl: options.fetchImpl,
        sleep: options.sleep,
        now,
        timeoutMs: options.timeoutMs,
      });
    }
    return cachedClient;
  }

  const server = new McpServer({
    name: "epihub-teams-mcp",
    version: "0.1.0",
  });

  server.registerTool(
    "teams_epitech_status",
    {
      description:
        "État du connecteur Teams Epitech : mode lecture seule via chatsvc, compte et tenant attendus. N'appelle ni le navigateur ni Teams.",
      annotations: { readOnlyHint: true },
    },
    async () =>
      okJson({
        plugin: "teams_epitech",
        mode: "api_privee_chatsvc_lecture_seule",
        expectedAccount: expectedAccount ?? null,
        ...(expectedTenantId ? { expectedTenantId } : {}),
      }),
  );

  server.registerTool(
    "teams_epitech_chats",
    {
      description:
        "Liste les conversations Teams récentes (MP et canaux) via l'API chatsvc, en lecture seule sans marquer comme lu.",
      inputSchema: {
        pageSize: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Nombre de conversations (défaut 30, max 100)."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ pageSize }) =>
      runSerial(async () => {
        try {
          const { data, identity } = await getClient().listConversations(pageSize ?? 30);
          const chats = (data.conversations ?? []).map((conv) => {
            const last = conv.lastMessage;
            const lastTs = last ? parseTimestampMs(last.originalarrivaltime) : null;
            return {
              id: conv.id,
              title: chatTitle(conv),
              chatType: classifyChat(conv),
              isUnread: isConversationUnread(conv, identity.myMri),
              ...(last
                ? {
                    lastMessage: {
                      id: last.id ?? null,
                      sender: last.imdisplayname?.trim() || null,
                      fromMe: isOwnMessage(last.from, identity.myMri),
                      messagetype: last.messagetype ?? null,
                      timestampMs: lastTs,
                      isoTime: toIsoTime(lastTs),
                      snippet: cleanHtml(last.content, 160),
                    },
                  }
                : {}),
            };
          });
          return okJson({
            generatedAt: new Date(now()).toISOString(),
            count: chats.length,
            chats,
          });
        } catch (err) {
          return errorResult(err);
        }
      }),
  );

  server.registerTool(
    "teams_epitech_unread",
    {
      description:
        "Liste les chats Teams non lus (MP et canaux distingués) avec un extrait court nettoyé du HTML, sans ouvrir ni marquer comme lu.",
      inputSchema: {
        pageSize: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Nombre de conversations inspectées (défaut 30)."),
        snippetLength: z
          .number()
          .int()
          .min(40)
          .max(500)
          .optional()
          .describe("Longueur max de l'extrait (défaut 200)."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ pageSize, snippetLength }) =>
      runSerial(async () => {
        try {
          const maxLen = snippetLength ?? 200;
          const { data, identity } = await getClient().listConversations(pageSize ?? 30);
          const unread = (data.conversations ?? [])
            .filter((conv) => isConversationUnread(conv, identity.myMri))
            .map((conv) => {
              const last = conv.lastMessage!;
              const ts = parseTimestampMs(last.originalarrivaltime);
              return {
                id: conv.id,
                title: chatTitle(conv),
                chatType: classifyChat(conv),
                sender: last.imdisplayname?.trim() || null,
                timestampMs: ts,
                isoTime: toIsoTime(ts),
                snippet: cleanHtml(last.content, maxLen),
              };
            });
          const dmCount = unread.filter((u) => u.chatType === "dm").length;
          const channelCount = unread.filter((u) => u.chatType === "channel").length;
          return okJson({
            generatedAt: new Date(now()).toISOString(),
            unreadCount: unread.length,
            dmCount,
            channelCount,
            unread,
          });
        } catch (err) {
          return errorResult(err);
        }
      }),
  );

  server.registerTool(
    "teams_epitech_messages",
    {
      description:
        "Lit les derniers messages d'une conversation Teams (chat_id) en lecture seule, sans marquer comme lu. Exclut les activités système (ThreadActivity/*, Event/*).",
      inputSchema: {
        chat_id: z
          .string()
          .min(1)
          .describe("Identifiant de la conversation (retourné par teams_epitech_chats ou teams_epitech_unread)."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Nombre max de messages à récupérer (défaut 20, max 100)."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ chat_id, limit }) =>
      runSerial(async () => {
        try {
          const { data, identity } = await getClient().getMessages(chat_id, limit ?? 20);
          const messages = (data.messages ?? [])
            .filter((m) => !isSystemMessageType(m.messagetype))
            .map((m) => formatMessage(m, identity.myMri))
            .sort((a, b) => (a.timestampMs ?? 0) - (b.timestampMs ?? 0));
          return okJson({
            generatedAt: new Date(now()).toISOString(),
            chatId: chat_id,
            count: messages.length,
            messages,
          });
        } catch (err) {
          return errorResult(err);
        }
      }),
  );

  return server;
}

async function main(): Promise<void> {
  const server = createTeamsMcpServer({
    expectedAccount: process.env.TEAMS_EXPECTED_ACCOUNT,
    expectedTenantId: process.env.TEAMS_EXPECTED_TENANT_ID,
    accountMri: process.env.TEAMS_ACCOUNT_MRI,
    baseUrl: process.env.TEAMS_BASE_URL,
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
