import { describe, expect, it } from 'vitest';
import { isPluginSettingValueValid, parsePluginManifest } from '../manifest';
import type { PluginManifestV1 } from '../manifest';

function manifest(): PluginManifestV1 {
  return {
    hostApi: 1,
    id: 'sample.notes',
    name: 'Project notes',
    version: '1.0.0',
    publisher: 'Sample',
    entry: 'lib/main.cjs',
    assets: ['assets/labels.json'],
    capabilities: ['resources', 'https', 'test-connection'],
    domains: ['notes.example'],
    settings: [
      {
        key: 'passphrase',
        label: 'Passphrase',
        type: 'secret',
        scope: 'installation',
        required: true,
      },
      {
        key: 'group',
        label: 'Group',
        type: 'text',
        scope: 'project',
        required: true,
        constraints: { length: 4, asciiAlphanumeric: true },
      },
    ],
    datasets: [
      {
        id: 'notes',
        label: 'Notes',
        inputs: [{ key: 'day', label: 'Day', type: 'date' }],
        columns: [{ key: 'summary', label: 'Note', type: 'text' }],
        details: [
          { key: 'summary', label: 'Note', type: 'text' },
          { key: 'count', label: 'Count', type: 'number' },
        ],
      },
    ],
  };
}

describe('plugin manifest v1', () => {
  it('copies declarations and discards extra properties instead of retaining source objects', () => {
    const source = { ...manifest(), name: 'Tools', domains: ['Notes.Example'], extra: 'ignored' };
    const parsed = parsePluginManifest(source);
    expect(parsed).toEqual({ ...manifest(), name: 'Tools' });
    expect(parsed.datasets[0].columns[0]).not.toBe(source.datasets[0].columns[0]);
    expect(parsed.settings[1].constraints).not.toBe(source.settings[1].constraints);
  });

  it.each([
    { hostApi: 2 },
    { id: 'constructor' },
    { capabilities: ['unrecognized'] },
    { capabilities: ['resources'], domains: ['notes.example'] },
    { domains: ['https://notes.example/x'] },
    { domains: ['*.example'] },
    { domains: ['notes.example', 'NOTES.EXAMPLE'] },
    { entry: '../another.js' },
    { entry: 'lib/native.node' },
    { assets: ['assets/../../file.json'] },
    { assets: ['/root/file.json'] },
    { assets: ['a\\b.json'] },
    { assets: ['assets/NUL.json'] },
    { assets: ['lib/MAIN.cjs'] },
  ])('rejects unsupported or ambiguous package metadata %o', (override) => {
    expect(() => parsePluginManifest({ ...manifest(), ...override })).toThrow();
  });

  it('rejects duplicate dataset/setting keys and conflicting declarations for a displayed field', () => {
    const source = manifest();
    const schema = source.datasets[0];
    const ambiguous = { ...schema, details: [{ ...schema.columns[0], type: 'number' }] };
    for (const override of [
      { datasets: [schema, schema] },
      { datasets: [ambiguous] },
      { settings: [source.settings[0], source.settings[0]] },
      { settings: [{ ...source.settings[0], constraints: { length: -1 } }] },
    ]) {
      expect(() => parsePluginManifest({ ...source, ...override })).toThrow();
    }
  });

  it('checks a value without rewriting its case or losing leading zeroes', () => {
    const field = parsePluginManifest(manifest()).settings[1];
    for (const code of ['00Az', '009b']) expect(isPluginSettingValueValid(field, code)).toBe(true);
    for (const code of ['', '00A', '00Az0', 'a-01', '零001']) {
      expect(isPluginSettingValueValid(field, code)).toBe(false);
    }
    expect(isPluginSettingValueValid({ ...field, required: false }, '')).toBe(true);
  });
});
