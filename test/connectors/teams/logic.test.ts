import { describe, expect, it } from "vitest";
import {
  chatTitle,
  classifyChat,
  cleanHtml,
  isConversationUnread,
  isOwnMessage,
  isSystemMessageType,
  parseConversationsResponse,
  parseMessagesResponse,
  parseTimestampMs,
  verifyTokenIdentity,
} from "../../../src/connectors/teams/logic.ts";
import {
  FICTIVE_ACCOUNT,
  FICTIVE_CONVERSATIONS,
  FICTIVE_MY_MRI,
  FICTIVE_NOW_MS,
  FICTIVE_TENANT_ID,
  FICTIVE_VALID_TOKEN,
  makeJwt,
} from "./fixtures.ts";

describe("teams logic", () => {
  it("detects unread DM, unread channel, read chat, own message, and ThreadActivity", () => {
    const [dmUnread, channelUnread, dmRead, dmOwn, dmActivity] = FICTIVE_CONVERSATIONS.conversations;

    expect(isConversationUnread(dmUnread!, FICTIVE_MY_MRI)).toBe(true);
    expect(classifyChat(dmUnread!)).toBe("dm");
    expect(chatTitle(dmUnread!)).toBe("Camille Martin");

    expect(isConversationUnread(channelUnread!, FICTIVE_MY_MRI)).toBe(true);
    expect(classifyChat(channelUnread!)).toBe("channel");
    expect(chatTitle(channelUnread!)).toBe("Projet C - Annonces");

    expect(isConversationUnread(dmRead!, FICTIVE_MY_MRI)).toBe(false);
    expect(isConversationUnread(dmOwn!, FICTIVE_MY_MRI)).toBe(false);
    expect(isOwnMessage(dmOwn!.lastMessage?.from, FICTIVE_MY_MRI)).toBe(true);

    expect(isConversationUnread(dmActivity!, FICTIVE_MY_MRI)).toBe(false);
    expect(isSystemMessageType(dmActivity!.lastMessage?.messagetype)).toBe(true);
    expect(isSystemMessageType("Event/Call")).toBe(true);
  });

  it("cleans HTML scripts, tags, entities, newlines, out-of-range codepoints, and truncates", () => {
    const raw =
      "<script>alert('xss')</script><style>.a{}</style><p>Salut &amp; bonjour&nbsp;!<br/>Ligne 2 &#39;demain&#39; &#x20AC; &#99999999; &#x110000;</p>";
    expect(cleanHtml(raw)).toBe("Salut & bonjour !\nLigne 2 'demain' €");
    expect(cleanHtml(raw, 16)).toBe("Salut & bonjour…");
  });

  it("handles invalid timestamps at field level without throwing", () => {
    expect(parseTimestampMs("not-a-date")).toBeNull();
    expect(parseTimestampMs(-5)).toBeNull();
    expect(parseTimestampMs(Number.NaN)).toBeNull();
  });

  it("validates chatsvc response shapes with zod and rejects {} or unexpected shapes", () => {
    expect(() => parseConversationsResponse({})).toThrow(/Réponse chatsvc invalide/);
    expect(() => parseConversationsResponse({ conversations: "nope" })).toThrow(/Réponse chatsvc invalide/);
    expect(() => parseMessagesResponse({})).toThrow(/Réponse chatsvc invalide/);
    expect(() => parseMessagesResponse({ messages: null })).toThrow(/Réponse chatsvc invalide/);
  });

  it("enforces exact case-insensitive upn/preferred_username match, required tenant, and expiration", () => {
    const identity = verifyTokenIdentity(
      FICTIVE_VALID_TOKEN,
      FICTIVE_ACCOUNT,
      FICTIVE_TENANT_ID,
      FICTIVE_NOW_MS,
    );
    expect(identity).toEqual({ myMri: FICTIVE_MY_MRI, tenantId: FICTIVE_TENANT_ID });

    // Case-insensitive exact match on preferred_username
    const preferredToken = makeJwt({
      preferred_username: FICTIVE_ACCOUNT.toUpperCase(),
      tid: FICTIVE_TENANT_ID,
      exp: Math.floor((FICTIVE_NOW_MS + 60_000) / 1000),
    });
    expect(
      verifyTokenIdentity(preferredToken, FICTIVE_ACCOUNT, FICTIVE_TENANT_ID, FICTIVE_NOW_MS).tenantId,
    ).toBe(FICTIVE_TENANT_ID);

    // Substring match must be refused
    const substringAccount = makeJwt({
      upn: `not-${FICTIVE_ACCOUNT}`,
      tid: FICTIVE_TENANT_ID,
      exp: Math.floor((FICTIVE_NOW_MS + 60_000) / 1000),
    });
    expect(() =>
      verifyTokenIdentity(substringAccount, FICTIVE_ACCOUNT, FICTIVE_TENANT_ID, FICTIVE_NOW_MS),
    ).toThrow(/Compte Teams inattendu/);

    // Display name equal to expectedAccount (without upn/preferred_username) must be refused
    const displayNameOnly = makeJwt({
      name: FICTIVE_ACCOUNT,
      tid: FICTIVE_TENANT_ID,
      exp: Math.floor((FICTIVE_NOW_MS + 60_000) / 1000),
    });
    expect(() =>
      verifyTokenIdentity(displayNameOnly, FICTIVE_ACCOUNT, FICTIVE_TENANT_ID, FICTIVE_NOW_MS),
    ).toThrow(/Compte Teams non vérifiable/);

    // Wrong tenant must be refused
    const wrongTenant = makeJwt({
      upn: FICTIVE_ACCOUNT,
      tid: "99999999-9999-9999-9999-999999999999",
      exp: Math.floor((FICTIVE_NOW_MS + 60_000) / 1000),
    });
    expect(() =>
      verifyTokenIdentity(wrongTenant, FICTIVE_ACCOUNT, FICTIVE_TENANT_ID, FICTIVE_NOW_MS),
    ).toThrow(/Tenant Teams inattendu/);

    // Missing expectedTenantId must be refused
    expect(() =>
      verifyTokenIdentity(FICTIVE_VALID_TOKEN, FICTIVE_ACCOUNT, "", FICTIVE_NOW_MS),
    ).toThrow(/Tenant Teams requis/);

    // Expired JWT must be refused
    const expiredToken = makeJwt({
      upn: FICTIVE_ACCOUNT,
      tid: FICTIVE_TENANT_ID,
      exp: Math.floor((FICTIVE_NOW_MS - 1_000) / 1000),
    });
    expect(() =>
      verifyTokenIdentity(expiredToken, FICTIVE_ACCOUNT, FICTIVE_TENANT_ID, FICTIVE_NOW_MS),
    ).toThrow(/Jeton Teams expiré/);
  });
});
