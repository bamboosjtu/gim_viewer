/**
 * 规范化 GIM 包内路径，作为 IFC 资源身份的唯一输入。
 *
 * GIM 导出器可能混用反斜杠、大小写和 `./` 前缀；模型运行时 ID 必须在
 * Windows/Linux 以及同一个工程的二次打开之间保持一致。
 */
export function normalizeEntryPath(path: string): string {
  let normalized = path.trim().replace(/\\/g, "/");
  while (normalized.startsWith("./")) normalized = normalized.slice(2);
  return normalized.replace(/^\/+/, "").toLowerCase();
}

/**
 * 生成稳定且与文件名无关的 IFC logical modelId。
 *
 * FNV-1a 64 位无需异步 WebCrypto，适合在解析索引阶段同步生成；规范化
 * 路径仍保存在 entry_path 中，因此 hash 只承担短 ID 作用，不替代资源身份。
 */
export function createIfcModelId(entryPath: string): string {
  const input = normalizeEntryPath(entryPath);
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < input.length; i++) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = BigInt.asUintN(64, hash * prime);
  }
  return `ifc_${hash.toString(16).padStart(16, "0")}`;
}
