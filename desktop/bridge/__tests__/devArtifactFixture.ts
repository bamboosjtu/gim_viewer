import { prepareDevArtifact } from '../devLodCache.js';

export function packDevArtifact(key: string, value: unknown): Uint8Array {
  const prepared = prepareDevArtifact(key, value);
  const out = new Uint8Array(4 + prepared.retainedBytes);
  new DataView(out.buffer).setUint32(0, prepared.metadata.length, true);
  out.set(prepared.metadata, 4);
  if (prepared.data) out.set(prepared.data, 4 + prepared.metadata.length);
  return out;
}

export function batchEnvelope(items: { path: string; bytes: Uint8Array | null }[]): ArrayBuffer {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const header = new Uint8Array(57);
  header.set(encoder.encode('GIMR'), 0);
  header[4] = 1;
  new DataView(header.buffer).setUint32(5, items.length, true);
  chunks.push(header);
  for (const item of items) {
    const path = encoder.encode(item.path);
    const prefix = new Uint8Array(4 + path.length + 1 + 8);
    const view = new DataView(prefix.buffer);
    view.setUint32(0, path.length, true);
    prefix.set(path, 4);
    prefix[4 + path.length] = item.bytes ? 1 : 0;
    view.setBigUint64(5 + path.length, BigInt(item.bytes?.length ?? 0), true);
    chunks.push(prefix);
    if (item.bytes) chunks.push(item.bytes);
  }
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out.buffer;
}
