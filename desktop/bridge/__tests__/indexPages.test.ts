import { expect, it } from 'vitest';
import { readIndexPages } from '../indexPages.js';

function wire() {
  const bytes: number[] = [71, 73, 88, 49];
  const word = (n: number) => bytes.push(n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24);
  const json = (value: unknown) => {
    const v = new TextEncoder().encode(JSON.stringify(value));
    word(v.byteLength);
    bytes.push(...v);
  };
  json('摘要');
  word(2);
  json([{ entry_path: '源/一.dev' }]);
  json([{ entry_path: '二.dev' }]);
  for (let i = 0; i < 4; i++) word(0);
  word(1);
  json([{ prop_value: 'line\nvalue' }]);
  return new Uint8Array(bytes);
}
it('decodes indexed tables in order, including multi-page UTF-8 and empty tables', async () => {
  const result = await readIndexPages(wire().buffer);
  expect(result.entries.map((x) => x.entry_path)).toEqual(['源/一.dev', '二.dev']);
  expect(result.cbm_nodes).toEqual([]);
  expect(result.fam_properties).toEqual([]);
  expect(result.capability_summary_json).toBe('摘要');
  expect(result.dev_properties[0].prop_value).toBe('line\nvalue');
});
it('rejects incomplete, excess and wrongly framed input before publishing', async () => {
  const v = wire();
  await expect(readIndexPages(v.slice(0, -1).buffer)).rejects.toThrow();
  await expect(readIndexPages(Uint8Array.from([...v, 0]).buffer)).rejects.toThrow();
  v[0] = 0;
  await expect(readIndexPages(v.buffer)).rejects.toThrow();
});
