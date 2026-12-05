import {GimError} from '@desktop/contracts.js';
import { describe, expect, it, vi } from 'vitest';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import {
  packBinaryCacheWrite,
  parseBatchCachePayload,
  parseLineSemanticPackFullPayload,
} from '../projectFileEnvelope.js';

/** 构造与 Rust read_line_semantic_pack_all 对齐的 GIMF v1 envelope。 */
function fullEnvelope(
  items: Array<{ path: string; packed: boolean; size: number; data?: Uint8Array }>,
  overrides: { count?: number; packedCount?: number; packedBytes?: bigint } = {},
): Uint8Array {
  const packed = items.filter((item) => item.packed);
  const packedBytes = overrides.packedBytes
    ?? BigInt(packed.reduce((sum, item) => sum + (item.data?.byteLength ?? item.size), 0));
  const packedCount = overrides.packedCount ?? packed.length;
  const count = overrides.count ?? items.length;
  const out = new Uint8Array(61);
  out.set(new TextEncoder().encode('GIMF'), 0);
  out[4] = 1;
  const view = new DataView(out.buffer);
  view.setUint32(5, count, true);
  view.setFloat64(9, 1.1, true);
  view.setFloat64(17, 2.2, true);
  view.setFloat64(25, 3.3, true);
  view.setFloat64(33, 4.4, true);
  view.setFloat64(41, 5.5, true);
  view.setBigUint64(49, packedBytes, true);
  view.setUint32(57, packedCount, true);
  const chunks: Uint8Array[] = [out];
  for (const item of items) {
    const path = new TextEncoder().encode(item.path);
    const data = item.packed ? (item.data ?? new Uint8Array(item.size)) : new Uint8Array(0);
    const header = new Uint8Array(4 + path.byteLength + 1 + 8 + 8);
    const headerView = new DataView(header.buffer);
    headerView.setUint32(0, path.byteLength, true);
    header.set(path, 4);
    header[4 + path.byteLength] = item.packed ? 1 : 0;
    headerView.setBigUint64(4 + path.byteLength + 1, BigInt(item.size), true);
    headerView.setBigUint64(4 + path.byteLength + 1 + 8, BigInt(data.byteLength), true);
    chunks.push(header, data);
  }
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
  return result;
}

describe('batch_read_cached_files envelope', () => {
  it('keeps default entries independent and bounds borrowed views to a nonzero-offset payload', () => {
    const path = new TextEncoder().encode('templates/a'), data = new Uint8Array([3, 4, 5]);
    const payload = new Uint8Array(57 + 4 + path.length + 9 + data.length);
    payload.set(new TextEncoder().encode('GIMR')); payload[4] = 1;
    const view = new DataView(payload.buffer); view.setUint32(5, 1, true);
    view.setUint32(57, path.length, true); payload.set(path, 61);
    payload[61 + path.length] = 1; view.setBigUint64(62 + path.length, BigInt(data.length), true);
    payload.set(data, 70 + path.length);
    const padded = new Uint8Array(payload.length + 17); padded.set(payload, 7);
    const input = padded.subarray(7, 7 + payload.length);
    const owned = parseBatchCachePayload(input).items[0].bytes!;
    const borrowed = parseBatchCachePayload(input, { copyBytes: false }).items[0].bytes!;
    expect(borrowed).toEqual(data); expect(borrowed.buffer).toBe(padded.buffer);
    expect(borrowed.byteOffset).toBe(7 + 70 + path.length);
    borrowed[0] = 99; expect(owned).toEqual(data);
    expect(() => parseBatchCachePayload(input.subarray(0, input.length - 1), { copyBytes: false })).toThrow('数据越界');
    const trailing = new Uint8Array(input.length + 1); trailing.set(input);
    expect(() => parseBatchCachePayload(trailing, { copyBytes: false })).toThrow('尾随数据');
  });

  it('解析 GIMR v1 Rust 内部计时头', () => {
    const bytes = new Uint8Array(57);
    bytes.set(new TextEncoder().encode('GIMR'), 0);
    bytes[4] = 1;
    const view = new DataView(bytes.buffer);
    view.setUint32(5, 0, true);
    view.setFloat64(9, 1.5, true);
    view.setFloat64(17, 2.5, true);
    view.setFloat64(25, 0.5, true);
    view.setFloat64(33, 4.5, true);
    view.setBigUint64(41, BigInt(2048), true);
    view.setUint32(49, 0, true);
    view.setUint32(53, 0, true);

    const result = parseBatchCachePayload(bytes);
    expect(result.items).toEqual([]);
    expect(result.profile).toEqual({
      readMs: 1.5,
      resolveMs: 2.5,
      encodeMs: 0.5,
      totalMs: 4.5,
      bytes: 2048,
      entryCount: 0,
      hitCount: 0,
    });
  });
});

describe('read_line_semantic_pack_all GIMF v1 envelope', () => {
  it('解析 packed 与 metadata-only 条目，并保留性能阶段计时', () => {
    const payload = fullEnvelope([
      { path: 'Cbm/project.cbm', packed: true, size: 3, data: new TextEncoder().encode('A=B') },
      { path: 'Mod/tower.STL', packed: false, size: 1234 },
    ]);
    const result = parseLineSemanticPackFullPayload(payload);
    expect(result.items.map((item) => ({
      entry_path: item.entry_path,
      packed: item.packed,
      size: item.size,
      bytes: item.bytes ? Array.from(item.bytes) : null,
    }))).toEqual([
      { entry_path: 'Cbm/project.cbm', packed: true, size: 3, bytes: [65, 61, 66] },
      { entry_path: 'Mod/tower.STL', packed: false, size: 1234, bytes: null },
    ]);
    expect(result.profile).toMatchObject({
      indexMs: 1.1,
      resolveMs: 2.2,
      readMs: 3.3,
      encodeMs: 4.4,
      totalMs: 5.5,
      bytes: 3,
      entryCount: 2,
      packedCount: 1,
    });
  });

  it.each([
    ['empty index', () => fullEnvelope([], { count: 0, packedCount: 0, packedBytes: 0n }), 'INDEX_INVALID'],
    ['empty packed CBM', () => fullEnvelope([{ path: 'CBM/project.cbm', packed: true, size: 0, data: new Uint8Array(0) }]), 'INDEX_INVALID'],
    ['truncated item', () => fullEnvelope([], { count: 1 }), 'PACK_TRUNCATED'],
    ['data truncated', () => fullEnvelope([{ path: 'CBM/a.cbm', packed: true, size: 4, data: new Uint8Array([1, 2]) }], { packedBytes: 2n }), 'PACK_INVALID'],
    ['data length mismatch', () => fullEnvelope([{ path: 'CBM/a.cbm', packed: true, size: 3, data: new Uint8Array([1, 2]) }], { packedBytes: 2n }), 'PACK_INVALID'],
    ['packed count mismatch', () => fullEnvelope([{ path: 'CBM/a.cbm', packed: true, size: 1, data: new Uint8Array([1]) }], { packedCount: 0, packedBytes: 1n }), 'PACK_INVALID'],
  ])('%s 被识别为整体损坏而不是逐条 fallback', (_name, makePayload, kind) => {
    expect(() => parseLineSemanticPackFullPayload(makePayload())).toThrow(GimError);
    try { parseLineSemanticPackFullPayload(makePayload()); } catch (error) {
      expect((error as GimError).code).toBe(kind);
    }
  });

  it('拒绝非法 flags、重复大小写路径和路径穿越', () => {
    const flagsPayload = fullEnvelope([{ path: 'CBM/a.cbm', packed: true, size: 1, data: new Uint8Array([1]) }]);
    flagsPayload[61 + 4 + 'CBM/a.cbm'.length] = 2;
    expect(() => parseLineSemanticPackFullPayload(flagsPayload)).toThrow(GimError);
    try { parseLineSemanticPackFullPayload(flagsPayload); } catch (error) {
      expect((error as GimError).code).toBe('INDEX_INVALID');
    }

    const duplicatePayload = fullEnvelope([
      { path: 'CBM/a.cbm', packed: true, size: 1, data: new Uint8Array([1]) },
      { path: String.raw`cbm\A.CBM`, packed: true, size: 1, data: new Uint8Array([2]) },
    ]);
    expect(() => parseLineSemanticPackFullPayload(duplicatePayload)).toThrow(GimError);
    try { parseLineSemanticPackFullPayload(duplicatePayload); } catch (error) {
      expect((error as GimError).code).toBe('INDEX_INVALID');
    }

    const traversalPayload = fullEnvelope([{ path: 'CBM/../a.cbm', packed: true, size: 1, data: new Uint8Array([1]) }]);
    expect(() => parseLineSemanticPackFullPayload(traversalPayload)).toThrow(GimError);
    try { parseLineSemanticPackFullPayload(traversalPayload); } catch (error) {
      expect((error as GimError).code).toBe('INDEX_INVALID');
    }
  });
});

it.each([0, 1, 2, 24575, 24576, 24577, 65537])('keeps the binary cache envelope byte-exact on postMessage (%i payload bytes)', size => {
  const payload = Uint8Array.from({length:size}, (_, i) => i & 255);
  const packet = packBinaryCacheWrite(7, 'cache/模型', payload, 'a'.repeat(64));
  expect(ArrayBuffer.isView(packet)).toBe(true);
  const encoded = JSON.parse(JSON.stringify({ payload:packet })).payload;
  expect(typeof encoded).toBe('string');
  expect(Buffer.from(encoded, 'base64').equals(Buffer.from(packet))).toBe(true);
});
