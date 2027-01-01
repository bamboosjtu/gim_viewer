import { it, expect } from 'vitest';
import {
  buildLineAttributeIndex,
  lineAttributeNumber,
  lineBundleSpacing,
} from '../lineAttributeIndex.js';
import type { LineFamPropertyRecord } from '@gim/contracts-native';
it('uses resolved FAM spelling for the wire and rejects an ambiguous basename', () => {
  const sources = new Map(
    ['CBM/w.fam', 'DEV/w.fam'].map((source_path, i) => {
      const fields = ['XDSAG', 'BUNDLESPACING'].map(
        (prop_key) =>
          ({
            source_path,
            prop_key,
            normalized_path: source_path.toLowerCase(),
            file_name_lower: 'w.fam',
            prop_value: prop_key === 'XDSAG' ? String(3 + i) : '500',
          }) as LineFamPropertyRecord,
      );
      return [source_path, new Map(fields.map((row) => [row.prop_key, [row]]))];
    }),
  );
  const attrs = buildLineAttributeIndex({
    properties: {
      cachedLineFamProperties: sources,
      cachedLineDevProperties: new Map(),
      cachedLineFamDisplayKeys: new Map(),
    },
  });
  expect(lineAttributeNumber(attrs, ['CBM/w.fam'], 'CBM/o.cbm', 'XDSAG')?.value).toBe(3);
  expect(lineBundleSpacing(attrs, ['CBM/w.fam'], 'CBM/o.cbm')?.mm).toBe(500);
  expect(lineBundleSpacing(attrs, ['w.fam'], 'other/o.cbm')).toBeUndefined();
});
