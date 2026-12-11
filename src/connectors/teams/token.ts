/**
 * Token source abstraction for Teams chatsvc authentication.
 * Tokens are kept in memory only for the duration of a request and never logged or persisted.
 */
export interface TokenSource {
  getToken(): Promise<string>;
}

/**
 * Default MVP token source when no live browser/CDP token extractor is wired yet.
 */
export class MissingTokenSource implements TokenSource {
  async getToken(): Promise<string> {
    throw new Error("Jeton Teams absent : ouvre Teams Web et reconnecte-toi.");
  }
}
