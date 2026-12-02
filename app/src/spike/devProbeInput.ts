import { createEntryResolver } from "@gim/gim-sdk/source";

/** Local developer carrier. Each slice is the original entry, including binary STL. */
export function openProbeInput(input: ArrayBuffer) {
  if (input.byteLength < 4 || input.byteLength > 40 * 1024 * 1024)
    throw new Error("DEV 探针来源大小无效");
  const size = new DataView(input).getUint32(0, true);
  if (size > input.byteLength - 4 || size > 8 * 1024 * 1024)
    throw new Error("DEV 探针目录长度无效");
  const header = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(
      new Uint8Array(input, 4, size),
    ),
  );
  if (
    header.version !== 1 ||
    !/^[0-9a-f]{64}$/i.test(header.sourceSha256) ||
    typeof header.rootCbm !== "string" ||
    !Array.isArray(header.entries) ||
    header.entries.length > 100000
  )
    throw new Error("DEV 探针目录身份无效");
  const files = new Map<string, Uint8Array>();
  let offset = 4 + size;
  for (const entry of header.entries) {
    if (!Array.isArray(entry) || entry.length !== 2)
      throw new Error("DEV 探针条目无效");
    const [path, length] = entry;
    if (
      typeof path !== "string" ||
      !path ||
      files.has(path) ||
      !Number.isSafeInteger(length) ||
      length < 0 ||
      length > input.byteLength - offset
    )
      throw new Error("DEV 探针条目范围无效");
    files.set(path, new Uint8Array(input, offset, length));
    offset += length;
  }
  if (offset !== input.byteLength || !files.has(header.rootCbm))
    throw new Error("DEV 探针来源或根入口不完整");
  return {
    files,
    rootCbm: header.rootCbm as string,
    sourceSha256: header.sourceSha256 as string,
    resolve: createEntryResolver(files.keys()),
  };
}

export function readProbeText(bytes: Uint8Array) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("gb18030", { fatal: true }).decode(bytes);
  }
}
