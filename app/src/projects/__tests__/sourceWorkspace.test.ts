import { describe, expect, it, vi } from "vitest";
import type { ProjectMeta } from "@gim/contracts-native";
import { inspectSourceProject, decodeEntryText } from "../sourceWorkspace";
import {
  sourcePage,
  sourceBytes,
  systemMemoryBytes,
} from "../../native/projectSource";

vi.mock("../../native/projectSource", () => ({
  sourcePage: vi.fn(),
  sourceBytes: vi.fn(),
  systemMemoryBytes: vi.fn().mockResolvedValue(null),
}));
const session = { id: "p", generation: 1, sourceSha256: "sha" };
const meta = { sourceMagic: "GIMPKGS" } as ProjectMeta;

describe("mobile source inspection", () => {
  it("keeps the native paged directory when the complete catalog cannot fit", async () => {
    vi.mocked(systemMemoryBytes).mockResolvedValueOnce(0);
    vi.mocked(sourcePage).mockResolvedValueOnce([
      { id: 1, path: "root.cbm", bytes: 20 },
    ]);
    const result = await inspectSourceProject(
      meta,
      session,
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      directoryOnly: true,
      paged: true,
      entries: [],
    });
  });
  it("continues through short native pages and only reads the device CBM", async () => {
    vi.mocked(sourcePage).mockClear();
    const text = "ENTITYNAME=Device\nOBJECTMODELPOINTER=part.dev",
      bytes = new TextEncoder().encode(text);
    vi.mocked(sourcePage)
      .mockResolvedValueOnce([
        { id: 3, path: "device.cbm", bytes: bytes.length },
      ])
      .mockResolvedValueOnce([{ id: 9, path: "part.dev", bytes: 8 }])
      .mockResolvedValueOnce([]);
    vi.mocked(sourceBytes).mockResolvedValueOnce(bytes.buffer);
    const got = await inspectSourceProject(
      meta,
      session,
      new AbortController().signal,
    );
    expect(got.kind).toBe("equipment");
    expect(got.entries).toHaveLength(2);
    expect(vi.mocked(sourcePage).mock.calls.map((call) => call[1])).toEqual([
      0, 3, 9,
    ]);
    expect(sourceBytes).toHaveBeenCalledTimes(1);
    expect(sourceBytes).toHaveBeenCalledWith(session, 3, 0, bytes.length);
  });
  it("stops a stale session after an in-flight native page", async () => {
    const request = new AbortController();
    vi.mocked(sourcePage).mockImplementationOnce(async () => {
      request.abort();
      return [];
    });
    await expect(
      inspectSourceProject(meta, session, request.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
  it("decodes GBK evidence and truncated UTF-8 text without corrupting its prefix", () => {
    expect(decodeEntryText(Uint8Array.from([0xb5, 0xe7]).buffer)).toBe("电");
    expect(decodeEntryText(Uint8Array.from([0x61, 0xe4]).buffer, true)).toBe(
      "a",
    );
  });
});
