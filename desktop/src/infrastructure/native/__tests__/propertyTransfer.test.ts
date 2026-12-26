// @vitest-environment node
import { expect, it } from 'vitest';
import { gunzipSync } from 'node:zlib';
import type { SubstationSemanticRestPayload } from '@gim/contracts-native';
import { encodePropertyTransfer, needsPropertyTransfer } from '../projectFileEnvelope.js';

function sample(): SubstationSemanticRestPayload {
  return {
    properties_mode: 'replace',
    project_id: 2,
    source_sha256: 'source-a',
    refs: {
      project_id: 2,
      source_sha256: 'source-a',
      dev_solid_models: [],
      dev_sub_devices: [],
      phm_solid_models: [],
    },
    fam_properties: [],
    dev_properties: [],
    capability_summary_json: null,
  };
}
it('preserves rows, exact text and identity across multiple chunks and the postMessage fallback', async () => {
  const data = sample();
  for (let i = 0; i < 2500; i++)
    data.fam_properties.push({
      source_path: 'FAM/a.fam',
      section_name: '设备',
      prop_key: '名称',
      prop_value: '测试\n"端子"' + i,
      source_line: i + 1,
      raw_property_json: JSON.stringify({ label: 'x', i }),
      sort_order: i,
    });
  data.dev_properties.push({ dev_path: 'dev/a.dev', prop_key: 'B', prop_value: null });
  const compressed = await encodePropertyTransfer(data);
  expect(JSON.parse(gunzipSync(compressed).toString('utf8'))).toEqual(data);
  expect(Buffer.from(compressed.toJSON(), 'base64').equals(compressed)).toBe(true);
  expect(needsPropertyTransfer(data)).toBe(false);
  data.dev_properties = new Array(250000).fill(data.dev_properties[0]);
  expect(needsPropertyTransfer(data)).toBe(true);
});
it('preserves an empty replacement and rejects a superseded owner before transfer', async () => {
  const data = sample();
  expect(JSON.parse(gunzipSync(await encodePropertyTransfer(data)).toString('utf8'))).toEqual(data);
  await expect(encodePropertyTransfer(data, () => false)).rejects.toMatchObject({
    name: 'StaleSessionError',
  });
});
