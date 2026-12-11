import { describe, expect, it } from "vitest";
import {
  chatTitle,
  classifyChat,
  cleanHtml,
  isConversationUnread,
  isOwnMessage,
  isSystemMessageType,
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

  it("cleans HTML scripts, tags, entities, newlines, and truncates", () => {
    const raw =
      "<script>alert('xss')</script><style>.a{}</style><p>Salut &amp; bonjour&nbsp;!<br/>Ligne 2 &#39;demain&#39; &#x20AC;</p>";
    expect(cleanHtml(raw)).toBe("Salut & bonjour !\nLigne 2 'demain' €");
    expect(cleanHtml(raw, 16)).toBe("Salut & bonjour…");
  });

  it("verifies JWT account, tenant, and expiration without leaking claims", () => {
    const identity = verifyTokenIdentity(
      FICTIVE_VALID_TOKEN,
      FICTIVE_ACCOUNT,
      FICTIVE_TENANT_ID,
      FICTIVE_NOW_MS,
    );
    expect(identity).toEqual({ myMri: FICTIVE_MY_MRI, tenantId: FICTIVE_TENANT_ID });

    const wrongAccount = makeJwt({
      upn: "autre@example.edu",
      tid: FICTIVE_TENANT_ID,
      exp: Math.floor((FICTIVE_NOW_MS + 60_000) / 1000),
    });
    expect(() =>
      verifyTokenIdentity(wrongAccount, FICTIVE_ACCOUNT, FICTIVE_TENANT_ID, FICTIVE_NOW_MS),
    ).toThrow(/Compte Teams inattendu/);

    const wrongTenant = makeJwt({
      upn: FICTIVE_ACCOUNT,
      tid: "99999999-9999-9999-9999-999999999999",
      exp: Math.floor((FICTIVE_NOW_MS + 60_000) / 1000),
    });
    expect(() =>
      verifyTokenIdentity(wrongTenant, FICTIVE_ACCOUNT, FICTIVE_TENANT_ID, FICTIVE_NOW_MS),
    ).toThrow(/Tenant Teams inattendu/);
  });
});
