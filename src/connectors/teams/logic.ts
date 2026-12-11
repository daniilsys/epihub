/**
 * Pure business logic for Teams chatsvc: JWT claim verification, zod response validation,
 * unread detection, DM/channel classification, HTML cleaning, and tool payload formatting.
 */

import { z } from "zod";
import { TeamsConnectorError } from "./token.ts";

export interface RawMessage {
  id?: string;
  messagetype?: string;
  content?: string;
  from?: string;
  imdisplayname?: string;
  composetime?: string;
  originalarrivaltime?: string | number;
}

export interface RawConversation {
  id: string;
  type?: string;
  threadProperties?: {
    threadType?: string;
    topic?: string;
    productThreadType?: string;
    [k: string]: unknown;
  };
  properties?: {
    consumptionhorizon?: string;
    lastimreceivedtime?: string | number;
    [k: string]: unknown;
  };
  lastMessage?: RawMessage;
}

export interface ConversationsResponse {
  conversations: RawConversation[];
  _metadata?: {
    forwardLink?: string;
    syncState?: string;
  };
}

export interface MessagesResponse {
  messages: RawMessage[];
  _metadata?: {
    backwardLink?: string;
    syncState?: string;
  };
}

export interface TokenIdentity {
  myMri?: string;
  tenantId: string;
}

export interface FormattedMessage {
  id: string | null;
  sender: string | null;
  fromMe: boolean;
  messagetype: string | null;
  timestampMs: number | null;
  isoTime: string | null;
  text: string;
}

const rawMessageSchema = z
  .object({
    id: z.string().optional(),
    messagetype: z.string().optional(),
    content: z.string().optional(),
    from: z.string().optional(),
    imdisplayname: z.string().optional(),
    composetime: z.string().optional(),
    originalarrivaltime: z.union([z.string(), z.number()]).optional(),
  })
  .passthrough();

const rawConversationSchema = z
  .object({
    id: z.string(),
    type: z.string().optional(),
    threadProperties: z
      .object({
        threadType: z.string().optional(),
        topic: z.string().optional(),
        productThreadType: z.string().optional(),
      })
      .passthrough()
      .optional(),
    properties: z
      .object({
        consumptionhorizon: z.string().optional(),
        lastimreceivedtime: z.union([z.string(), z.number()]).optional(),
      })
      .passthrough()
      .optional(),
    lastMessage: rawMessageSchema.optional(),
  })
  .passthrough();

const conversationsResponseSchema = z
  .object({
    conversations: z.array(rawConversationSchema),
    _metadata: z
      .object({
        forwardLink: z.string().optional(),
        syncState: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

const messagesResponseSchema = z
  .object({
    messages: z.array(rawMessageSchema),
    _metadata: z
      .object({
        backwardLink: z.string().optional(),
        syncState: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export function parseConversationsResponse(raw: unknown): ConversationsResponse {
  const parsed = conversationsResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new TeamsConnectorError("Réponse chatsvc invalide (conversations attendues).");
  }
  return parsed.data as ConversationsResponse;
}

export function parseMessagesResponse(raw: unknown): MessagesResponse {
  const parsed = messagesResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new TeamsConnectorError("Réponse chatsvc invalide (messages attendus).");
  }
  return parsed.data as MessagesResponse;
}

/**
 * Decode a JWT payload in memory.
 * Signature is intentionally not verified: the token comes from the user's browser session via TokenSource.
 */
export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const json = Buffer.from(parts[1], "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Verify that the JWT matches the expected account (exact case-insensitive `upn` or `preferred_username`)
 * and required tenant (`tid`), and is not expired.
 * Never reveals the observed account, tenant, or token in error messages.
 */
export function verifyTokenIdentity(
  token: string,
  expectedAccount: string,
  expectedTenantId: string | undefined,
  nowMs: number,
  fallbackMri?: string,
): TokenIdentity {
  const targetAccount = expectedAccount.trim().toLowerCase();
  if (!targetAccount) {
    throw new TeamsConnectorError("Compte Teams requis dans la configuration.");
  }
  const targetTenantId = expectedTenantId?.trim().toLowerCase();
  if (!targetTenantId) {
    throw new TeamsConnectorError("Tenant Teams requis dans la configuration.");
  }

  const payload = decodeJwtPayload(token);
  if (!payload) {
    throw new TeamsConnectorError(
      "Compte Teams non vérifiable (jeton illisible) : ouvre Teams Web et reconnecte-toi.",
    );
  }

  const expSec = typeof payload.exp === "number" ? payload.exp : Number(payload.exp);
  if (Number.isFinite(expSec) && expSec > 0 && expSec * 1000 <= nowMs) {
    throw new TeamsConnectorError("Jeton Teams expiré : ouvre Teams Web et reconnecte-toi.");
  }

  const tenantId = typeof payload.tid === "string" && payload.tid.trim() ? payload.tid.trim() : undefined;
  if (!tenantId) {
    throw new TeamsConnectorError(
      "Tenant Teams non vérifiable : ouvre Teams Web sur le compte Epitech et reconnecte-toi.",
    );
  }
  if (tenantId.toLowerCase() !== targetTenantId) {
    throw new TeamsConnectorError(
      "Tenant Teams inattendu : ouvre Teams Web sur le compte Epitech et reconnecte-toi.",
    );
  }

  const accountClaims = [payload.upn, payload.preferred_username].filter(
    (v): v is string => typeof v === "string" && v.trim().length > 0,
  );

  if (accountClaims.length === 0) {
    throw new TeamsConnectorError("Compte Teams non vérifiable : ouvre Teams Web et reconnecte-toi.");
  }

  const matchesAccount = accountClaims.some((claim) => claim.trim().toLowerCase() === targetAccount);
  if (!matchesAccount) {
    throw new TeamsConnectorError(
      "Compte Teams inattendu : ouvre Teams Web sur le compte Epitech et reconnecte-toi.",
    );
  }

  const oid = typeof payload.oid === "string" && payload.oid.trim() ? payload.oid.trim() : undefined;
  const myMri = oid ? `8:orgid:${oid}` : fallbackMri;
  return { myMri, tenantId };
}

/** Parse an ISO date string or numeric epoch timestamp into milliseconds. */
export function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      return Number.isFinite(n) && n > 0 ? n : null;
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

/**
 * Parse `consumptionhorizon` (`"<ts1>;<ts2>;<id>"`).
 * `ts1` is the user's read cursor timestamp in ms; `ts2` is not used for unread detection.
 */
export function parseConsumptionHorizon(raw?: string): {
  ts1: number | null;
  ts2: number | null;
  messageId?: string;
} {
  if (!raw || typeof raw !== "string") return { ts1: null, ts2: null };
  const parts = raw.split(";");
  const ts1 = parseTimestampMs(parts[0]);
  const ts2 = parseTimestampMs(parts[1]);
  const messageId = parts[2]?.trim() || undefined;
  return { ts1, ts2, ...(messageId ? { messageId } : {}) };
}

export function isSystemMessageType(messagetype?: string): boolean {
  if (!messagetype) return false;
  return messagetype.startsWith("ThreadActivity/") || messagetype.startsWith("Event/");
}

function extractMriCore(raw: string): string {
  const m = raw.match(/(8:orgid:[^/\s]+)/i);
  return (m && m[1] ? m[1] : raw).trim().toLowerCase();
}

export function isOwnMessage(from: string | undefined, myMri: string | undefined): boolean {
  if (!from || !myMri) return false;
  return extractMriCore(from) === extractMriCore(myMri);
}

export function classifyChat(conv: RawConversation): "dm" | "channel" {
  const tt = conv.threadProperties?.threadType?.toLowerCase();
  if (tt === "topic" || tt === "space") return "channel";
  if (conv.id.includes("@thread.tacv2")) return "channel";
  return "dm";
}

export function chatTitle(conv: RawConversation): string {
  const topic = conv.threadProperties?.topic?.trim();
  if (topic) return topic;
  const sender = conv.lastMessage?.imdisplayname?.trim();
  if (sender) return sender;
  return conv.id;
}

const HTML_ENTITIES: Record<string, string> = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
};

function safeFromCodePoint(code: number): string {
  if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return "";
  if (code >= 0xd800 && code <= 0xdfff) return "";
  return String.fromCodePoint(code);
}

/** Strip HTML tags/scripts, decode entities, normalize line breaks, and optionally truncate. */
export function cleanHtml(html: string | undefined, maxLength?: number): string {
  if (!html) return "";
  let text = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "");

  text = text
    .replace(/&(?:nbsp|amp|lt|gt|quot|apos|#39);/gi, (m) => HTML_ENTITIES[m.toLowerCase()] ?? m)
    .replace(/&#(\d+);/g, (_, dec: string) => safeFromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => safeFromCodePoint(parseInt(hex, 16)));

  text = text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (maxLength !== undefined && maxLength > 0 && text.length > maxLength) {
    return `${text.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
  }
  return text;
}

/**
 * A conversation is unread when its lastMessage:
 * 1. is neither ThreadActivity/* nor Event/*,
 * 2. is not from our own MRI,
 * 3. has originalarrivaltime (ms) strictly greater than `ts1` in consumptionhorizon.
 */
export function isConversationUnread(conv: RawConversation, myMri: string | undefined): boolean {
  const last = conv.lastMessage;
  if (!last) return false;
  if (isSystemMessageType(last.messagetype)) return false;
  if (isOwnMessage(last.from, myMri)) return false;
  const msgTs = parseTimestampMs(last.originalarrivaltime);
  if (msgTs === null) return false;
  const { ts1 } = parseConsumptionHorizon(conv.properties?.consumptionhorizon);
  if (ts1 === null) return true;
  return msgTs > ts1;
}

export function toIsoTime(tsMs: number | null): string | null {
  return tsMs !== null ? new Date(tsMs).toISOString() : null;
}

export function formatMessage(m: RawMessage, myMri: string | undefined): FormattedMessage {
  const ts = parseTimestampMs(m.originalarrivaltime) ?? parseTimestampMs(m.composetime);
  return {
    id: m.id ?? null,
    sender: m.imdisplayname?.trim() || null,
    fromMe: isOwnMessage(m.from, myMri),
    messagetype: m.messagetype ?? null,
    timestampMs: ts,
    isoTime: toIsoTime(ts),
    text: cleanHtml(m.content),
  };
}
