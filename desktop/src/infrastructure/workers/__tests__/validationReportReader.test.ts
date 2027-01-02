import { expect, it } from 'vitest';
import fixture from '../../../../../contracts/validation-report-v1.example.json';
import { decodeValidationReport, reportLimits } from '../validationReportReader.js';
import { canLocateReport } from '../../../shared/validationReport.js';
const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
it('reads the same local-issues fixture as the CLI and qualifies geometry navigation independently', () => {
  const r = decodeValidationReport(bytes(fixture));
  const source = { generation: 2, projectId: 7, sha256: r.input.sha256, magic: r.input.magic };
  expect(canLocateReport(r, source)).toBe(true);
  expect(canLocateReport(r, { ...source, magic: 'GIMPKGT' })).toBe(false);
  const unknown = structuredClone(fixture);
  unknown.addressContract.version = 'future-address';
  expect(canLocateReport(decodeValidationReport(bytes(unknown)), source)).toBe(false);
});
it('rejects unsupported schema, broken links and corrupted summary', () => {
  const bad = structuredClone(fixture);
  bad.schemaVersion = 2;
  expect(() => decodeValidationReport(bytes(bad))).toThrow(/版本/);
  expect(() => decodeValidationReport(bytes({ ...fixture, reportProfile: 'local-full' }))).toThrow(
    /结构/,
  );
  expect(() =>
    decodeValidationReport(
      bytes({ ...fixture, summary: { ...fixture.summary, uncheckedEntityCount: 0 } }),
    ),
  ).toThrow(/结构/);
  bad.schemaVersion = 1;
  bad.failedEntities[0].issues[0].scopeIds.push('missing');
  expect(() => decodeValidationReport(bytes(bad))).toThrow(/关联/);
  bad.failedEntities[0].issues[0].scopeIds.pop();
  bad.summary.issueCount++;
  expect(() => decodeValidationReport(bytes(bad))).toThrow(/汇总/);
});
it('enforces byte, depth, array count and element budgets before publishing', () => {
  const text = bytes(fixture);
  for (const cap of [
    { bytes: text.length - 1 },
    { depth: 3 },
    { arrays: 3 },
    { arrayItems: 1 },
    { totalItems: 4 },
  ]) {
    expect(() => decodeValidationReport(text, { ...reportLimits, ...cap })).toThrow();
  }
  const extension = { ...fixture, extension: 'escaped " and [,]' };
  expect(() => decodeValidationReport(bytes(extension))).toThrow(/结构/);
});
