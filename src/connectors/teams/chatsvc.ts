/**
 * Read-only Teams `chatsvc` HTTP client.
 *
 * - GET requests only (never POST/PUT/DELETE, never marks messages as read).
 * - Injectable base URL (allows official Teams hosts over HTTPS or loopback for tests).
 * - Verifies JWT account/tenant claims in memory before every HTTP call.
 * - Bounded retries on 401 (1 token re-fetch) and 429 (2 retries with bounded Retry-After).
 */

import {
  verifyTokenIdentity,
  type ConversationsResponse,
  type MessagesResponse,
  type TokenIdentity,
} from "./logic.ts";
import type { TokenSource } from "./token.ts";

export const PRIMARY_CHATSVC_BASE = "https://teams.cloud.microsoft/api/chatsvc/emea/v1/users/ME";
export const ALT_CHATSVC_BASE = "https://emea.ng.msg.teams.microsoft.com/v1/users/ME";

const ALLOWED_API_HOSTS = new Set([
  "teams.cloud.microsoft",
  "emea.ng.msg.teams.microsoft.com",
  "teams.microsoft.com",
]);

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export interface ChatsvcClientOptions {
  tokenSource: TokenSource;
  expectedAccount: string;
  expectedTenantId?: string;
  accountMri?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;
  max429Retries?: number;
  max401Retries?: number;
}

export interface ChatsvcClient {
  listConversations(
    pageSize?: number,
    signal?: AbortSignal,
  ): Promise<{ data: ConversationsResponse; identity: TokenIdentity }>;
  getMessages(
    chatId: string,
    limit?: number,
    signal?: AbortSignal,
  ): Promise<{ data: MessagesResponse; identity: TokenIdentity }>;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_429_RETRIES = 2;
const DEFAULT_MAX_401_RETRIES = 1;

const sleepReal = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function validateBaseUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`URL chatsvc invalide : ${raw}`);
  }
  const isOfficialHttps = u.protocol === "https:" && ALLOWED_API_HOSTS.has(u.hostname);
  const isLoopbackHttp = u.protocol === "http:" && LOOPBACK_HOSTS.has(u.hostname);
  if (!isOfficialHttps && !isLoopbackHttp) {
    throw new Error(`Hôte chatsvc non autorisé : ${u.hostname}`);
  }
  return raw.replace(/\/+$/, "");
}

function parseRetryAfterMs(header: string | null, nowMs: number): number {
  if (!header) return 1500;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.min(Math.max(Number(trimmed) * 1000, 500), 10_000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(Math.max(dateMs - nowMs, 500), 10_000);
  }
  return 1500;
}

export function createChatsvcClient(options: ChatsvcClientOptions): ChatsvcClient {
  const baseUrl = validateBaseUrl(options.baseUrl ?? PRIMARY_CHATSVC_BASE);
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? sleepReal;
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const max429 = options.max429Retries ?? DEFAULT_MAX_429_RETRIES;
  const max401 = options.max401Retries ?? DEFAULT_MAX_401_RETRIES;

  async function getJson<T>(
    path: string,
    externalSignal?: AbortSignal,
  ): Promise<{ data: T; identity: TokenIdentity }> {
    let retries401 = 0;
    let retries429 = 0;

    while (true) {
      if (externalSignal?.aborted) {
        throw new Error("Requête Teams annulée.");
      }

      // Fetch and verify token in memory right before each attempt; never log or persist it.
      const token = await options.tokenSource.getToken();
      const identity = verifyTokenIdentity(
        token,
        options.expectedAccount,
        options.expectedTenantId,
        now(),
        options.accountMri,
      );

      const url = `${baseUrl}${path}`;
      const ac = new AbortController();
      const onAbort = () => ac.abort();
      externalSignal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => ac.abort(), timeoutMs);

      let res: Response;
      try {
        res = await fetchImpl(url, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
          },
          signal: ac.signal,
        });
      } finally {
        clearTimeout(timer);
        externalSignal?.removeEventListener("abort", onAbort);
      }

      if (res.status === 401) {
        if (retries401 < max401) {
          retries401 += 1;
          continue;
        }
        throw new Error("Session Teams expirée ou refusée (401) : ouvre Teams Web et reconnecte-toi.");
      }

      if (res.status === 429) {
        if (retries429 < max429) {
          retries429 += 1;
          const waitMs = parseRetryAfterMs(res.headers.get("retry-after"), now());
          await sleep(waitMs);
          continue;
        }
        throw new Error("Limite de requêtes Teams atteinte (429) : réessaie dans quelques instants.");
      }

      if (!res.ok) {
        throw new Error(`Erreur API Teams chatsvc (${res.status}).`);
      }

      const data = (await res.json()) as T;
      return { data, identity };
    }
  }

  return {
    listConversations(pageSize = 30, signal) {
      const clamped = Math.min(Math.max(Math.trunc(pageSize), 1), 100);
      return getJson<ConversationsResponse>(
        `/conversations?view=msnp24Equivalent&pageSize=${clamped}`,
        signal,
      );
    },
    getMessages(chatId: string, limit = 20, signal) {
      if (!chatId || !chatId.trim()) {
        throw new Error("chat_id requis.");
      }
      const clamped = Math.min(Math.max(Math.trunc(limit), 1), 100);
      const encodedId = encodeURIComponent(chatId);
      return getJson<MessagesResponse>(
        `/conversations/${encodedId}/messages?pageSize=${clamped}&startTime=1&view=msnp24Equivalent|supportsExtendedHistory|supportsMessageProperties`,
        signal,
      );
    },
  };
}
