import { describe, expect, it } from "vitest";
import { MobileSessionTokens, SessionToken } from "../mobileSessionTokens";

describe("mobile session tokens", () => {
  it("starts at zero and issues increasing tokens", () => {
    const token = new SessionToken();
    expect(token.current).toBe(0);
    expect(token.begin()).toBe(1);
    expect(token.begin()).toBe(2);
    expect(token.current).toBe(2);
  });

  it("rejects tokens from an earlier generation", () => {
    const token = new SessionToken();
    const first = token.begin();
    const second = token.begin();
    expect(token.isCurrent(first)).toBe(false);
    expect(token.isCurrent(second)).toBe(true);
  });

  it("invalidates pending tokens without issuing one", () => {
    const token = new SessionToken();
    const pending = token.begin();
    token.invalidate();
    expect(token.isCurrent(pending)).toBe(false);
    expect(token.current).toBe(2);
  });

  it("keeps preview generations independent from shell work", () => {
    const tokens = new MobileSessionTokens();
    const shell = tokens.beginImport();
    const preview = tokens.preview.begin();
    tokens.preview.begin();
    expect(tokens.isImportCurrent(shell)).toBe(true);
    expect(tokens.preview.isCurrent(preview)).toBe(false);
    tokens.session.invalidate();
    expect(tokens.isImportCurrent(shell)).toBe(false);
    expect(tokens.preview.current).toBe(2);
  });

  it("uses the session generation as the import token", () => {
    const tokens = new MobileSessionTokens();
    expect(tokens.beginImport()).toBe(tokens.session.current);
    expect(tokens.isImportCurrent(tokens.session.current)).toBe(true);
    tokens.beginImport();
    expect(tokens.isImportCurrent(tokens.session.current - 1)).toBe(false);
  });
});
