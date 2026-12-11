import type { ConversationsResponse, MessagesResponse } from "../../../src/connectors/teams/logic.ts";

export const FICTIVE_ACCOUNT = "etudiant@example.edu";
export const FICTIVE_TENANT_ID = "00000000-0000-0000-0000-000000000000";
export const FICTIVE_OID = "11111111-1111-1111-1111-111111111111";
export const FICTIVE_MY_MRI = `8:orgid:${FICTIVE_OID}`;
export const FICTIVE_OTHER_MRI = "8:orgid:22222222-2222-2222-2222-222222222222";
export const FICTIVE_NOW_MS = 1_700_000_100_000;

export function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

export const FICTIVE_VALID_TOKEN = makeJwt({
  upn: FICTIVE_ACCOUNT,
  tid: FICTIVE_TENANT_ID,
  oid: FICTIVE_OID,
  exp: Math.floor((FICTIVE_NOW_MS + 3_600_000) / 1000),
});

export const FICTIVE_CONVERSATIONS: ConversationsResponse = {
  conversations: [
    {
      id: "19:dm-unread@unq.gbl.spaces",
      type: "Conversation",
      threadProperties: { threadType: "chat" },
      properties: { consumptionhorizon: "1700000000000;1700000000000;m-0" },
      lastMessage: {
        id: "m-dm-1",
        messagetype: "RichText/Html",
        content: "<script>alert('xss')</script><p>Salut &amp; bonjour&nbsp;!<br/>Tu viens &#39;demain&#39; &#x20AC;</p>",
        from: `https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/${FICTIVE_OTHER_MRI}`,
        imdisplayname: "Camille Martin",
        originalarrivaltime: 1_700_000_010_000,
      },
    },
    {
      id: "19:channel-unread@thread.tacv2",
      type: "Conversation",
      threadProperties: { threadType: "topic", topic: "Projet C - Annonces" },
      properties: { consumptionhorizon: "1700000000000;1700000000000;m-0" },
      lastMessage: {
        id: "m-chan-1",
        messagetype: "Text",
        content: "Rendu repousse a vendredi.",
        from: `https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/${FICTIVE_OTHER_MRI}`,
        imdisplayname: "Encadrant Pedago",
        originalarrivaltime: 1_700_000_020_000,
      },
    },
    {
      id: "19:dm-read@unq.gbl.spaces",
      type: "Conversation",
      threadProperties: { threadType: "chat" },
      properties: { consumptionhorizon: "1700000050000;1700000050000;m-read" },
      lastMessage: {
        id: "m-read",
        messagetype: "Text",
        content: "Deja lu",
        from: `https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/${FICTIVE_OTHER_MRI}`,
        imdisplayname: "Alex Durand",
        originalarrivaltime: 1_700_000_050_000,
      },
    },
    {
      id: "19:dm-own@unq.gbl.spaces",
      type: "Conversation",
      threadProperties: { threadType: "chat" },
      properties: { consumptionhorizon: "1700000000000;1700000000000;m-0" },
      lastMessage: {
        id: "m-own",
        messagetype: "Text",
        content: "Mon propre message",
        from: `https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/${FICTIVE_MY_MRI}`,
        imdisplayname: "Etudiant Test",
        originalarrivaltime: 1_700_000_030_000,
      },
    },
    {
      id: "19:dm-activity@unq.gbl.spaces",
      type: "Conversation",
      threadProperties: { threadType: "chat" },
      properties: { consumptionhorizon: "1700000000000;1700000000000;m-0" },
      lastMessage: {
        id: "m-sys",
        messagetype: "ThreadActivity/AddMember",
        content: "<addmember/>",
        from: `https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/${FICTIVE_OTHER_MRI}`,
        imdisplayname: "System",
        originalarrivaltime: 1_700_000_040_000,
      },
    },
  ],
};

export const FICTIVE_MESSAGES: MessagesResponse = {
  messages: [
    {
      id: "m-2",
      messagetype: "RichText/Html",
      content: "<script>evil()</script><p>Deuxieme &lt;ok&gt;</p>",
      from: `https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/${FICTIVE_OTHER_MRI}`,
      imdisplayname: "Camille Martin",
      originalarrivaltime: 1_700_000_020_000,
    },
    {
      id: "m-sys",
      messagetype: "ThreadActivity/TopicUpdate",
      content: "<topicupdate/>",
      from: `https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/${FICTIVE_OTHER_MRI}`,
      imdisplayname: "System",
      originalarrivaltime: 1_700_000_015_000,
    },
    {
      id: "m-1",
      messagetype: "Text",
      content: "Premier message",
      from: `https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/${FICTIVE_MY_MRI}`,
      imdisplayname: "Etudiant Test",
      originalarrivaltime: 1_700_000_010_000,
    },
  ],
};
