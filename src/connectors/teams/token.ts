/**
 * Token source abstraction and safe business error class for Teams chatsvc.
 * Tokens are kept in memory only for the duration of a request and never logged or persisted.
 */

/**
 * Planned business error whose message is safe to surface to MCP callers and stderr.
 * Unexpected/external errors are converted to fixed French messages so secrets never leak.
 */
export class TeamsConnectorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TeamsConnectorError";
  }
}

export interface TokenSource {
  getToken(): Promise<string>;
}

/**
 * Default MVP token source when no live browser/CDP token extractor is wired yet.
 */
export class MissingTokenSource implements TokenSource {
  async getToken(): Promise<string> {
    throw new TeamsConnectorError("Jeton Teams absent : ouvre Teams Web et reconnecte-toi.");
  }
}
