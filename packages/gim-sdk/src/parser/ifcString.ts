/** Decode the byte carrier before interpreting STEP escape sequences. Never
 * substitute replacement characters as evidence of a successful decode. */
export function decodeIfcText(bytes: Uint8Array | ArrayBuffer) {
  try {
    return {
      text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      encoding: "utf-8" as const,
    };
  } catch {
    return {
      text: new TextDecoder("gb18030", { fatal: true }).decode(bytes),
      encoding: "gb18030" as const,
    };
  }
}

export function decodeIfcString(value: string): string {
  const decodedUnicode = value
    .replace(/\\X2\\([0-9a-fA-F]+)\\X0\\/g, (_match, hex: string) => {
      let output = "";
      for (let i = 0; i + 3 < hex.length; i += 4)
        output += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
      return output;
    })
    .replace(/\\X4\\([0-9a-fA-F]+)\\X0\\/g, (_match, hex: string) => {
      let output = "";
      for (let i = 0; i + 7 < hex.length; i += 8)
        output += String.fromCodePoint(parseInt(hex.slice(i, i + 8), 16));
      return output;
    });
  // 部分 Bentley/BIMBase IFC 使用 STEP 的单字节 \X\HH 编码保存中文。
  // 按连续字节段解码为 GB18030；浏览器不支持该编码时保留可读的 Latin-1 回退。
  return decodedUnicode.replace(/(?:\\X\\[0-9a-fA-F]{2})+/g, (segment) => {
    const bytes: number[] = [];
    const bytePattern = /\\X\\([0-9a-fA-F]{2})/g;
    let match: RegExpExecArray | null;
    while ((match = bytePattern.exec(segment)) !== null)
      bytes.push(parseInt(match[1], 16));
    if (bytes.length === 0) return segment;
    try {
      return new TextDecoder("gb18030").decode(new Uint8Array(bytes));
    } catch {
      return bytes.map((byte) => String.fromCharCode(byte)).join("");
    }
  });
}
