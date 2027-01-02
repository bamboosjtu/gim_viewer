import { expect, it } from 'vitest';
import { resolveProjectName } from '../gimOpenCore.js';

it('uses the actual file title even when the archive provides a generated name or ID', () => {
  expect(resolveProjectName('GIM-123', 'id', 'folder/示例模型.GIM')).toBe('示例模型');
  expect(resolveProjectName(undefined, 'gim-abc', 'folder\\设备.1.gim')).toBe('设备.1');
  expect(resolveProjectName('工程', 'identifier', '')).toBe('工程');
});
