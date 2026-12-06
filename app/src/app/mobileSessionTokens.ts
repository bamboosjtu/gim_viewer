/**
 * One monotonic generation counter. Work captures `current`, and every
 * `begin`/`invalidate` makes previously captured tokens stale.
 */
export class SessionToken {
  private value = 0;

  get current(): number {
    return this.value;
  }

  /** Opens a new generation and returns the token that belongs to it. */
  begin(): number {
    return ++this.value;
  }

  /** Opens a new generation when the caller does not need its token. */
  invalidate(): void {
    ++this.value;
  }

  isCurrent(token: number): boolean {
    return token === this.value;
  }
}

/**
 * Generations that reject stale mobile work: the shell session (import token
 * and UI-task token) and the independent inspector preview generation.
 * Starting an import begins a new session because it invalidates pending UI
 * work, so the import token is the session token.
 */
export class MobileSessionTokens {
  readonly session = new SessionToken();
  readonly preview = new SessionToken();

  beginImport(): number {
    return this.session.begin();
  }

  isImportCurrent(token: number): boolean {
    return this.session.isCurrent(token);
  }
}
