import type { GimIndexResult } from './contracts.js';
function yieldIndex() {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  return scheduler?.yield?.() ?? new Promise<void>((r) => setTimeout(r, 0));
}
const decoder = new TextDecoder('utf-8', { fatal: true });
/** GIX1 keeps all source fields. No state is published until every table has arrived. */
export async function readIndexPages(
  buffer: ArrayBuffer,
  pause = yieldIndex,
): Promise<GimIndexResult> {
  const view = new DataView(buffer);
  let at = 0,
    until = performance.now() + 6;
  const word = () => {
    const n = view.getUint32(at, true);
    at += 4;
    return n;
  };
  if (word() !== 0x31584947) throw Error('无效工程索引');
  const page = (): unknown => {
    const size = word();
    const bytes = new Uint8Array(buffer, at, size);
    at += size;
    return JSON.parse(decoder.decode(bytes)) as unknown;
  };
  async function rows<T>() {
    const count = word(),
      result: T[] = [];
    while (result.length < count) {
      if (performance.now() >= until) {
        await pause();
        until = performance.now() + 6;
      }
      const data = page();
      if (
        !Array.isArray(data) ||
        !data.length ||
        data.length > 512 ||
        result.length + data.length > count
      )
        throw Error('工程索引页长度不符');
      result.push(...(data as T[]));
    }
    return result;
  }
  const summary = page();
  if (summary !== null && typeof summary !== 'string') throw Error('工程摘要无效');
  const index: GimIndexResult = {
    capability_summary_json: summary,
    entries: await rows(),
    cbm_nodes: await rows(),
    ifc_models: await rows(),
    file_dev_entries: await rows(),
    fam_properties: await rows(),
    dev_properties: await rows(),
  };
  if (at !== buffer.byteLength) throw Error('索引含额外数据');
  return index;
}
