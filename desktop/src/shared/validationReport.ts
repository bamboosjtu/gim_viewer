export type ResultStatus = 'PASS' | 'FAIL' | 'NOT_APPLICABLE' | 'NEEDS_REVIEW';
export const reportMaxBytes = 96 * 1024 * 1024;
export interface ReportLocation {
  locationId: string;
  sourceId: string;
  path: string;
  carrier: string;
  address: {
    kind: string;
    modelId?: string;
    expressId?: number;
    rootSourceId?: string;
    assemblyPath?: string;
    objectId?: string;
    field?: string;
    line?: number;
    recordOrdinal?: number;
    section?: string;
    [key: string]: unknown;
  };
}
export interface ReportReference {
  referenceId: string;
  fromLocationId: string;
  field: string;
  rawValue: string;
  status: string;
  toLocationIds: string[];
}
export interface ReportDiagnostic {
  diagnosticId: string;
  code: string;
  message: string;
  severity: string;
  scopeIds: string[];
  locationIds: string[];
  referenceIds: string[];
}
export interface ValidationResult {
  resultId: string;
  ruleId: string;
  entityTypeId: string;
  dimension: string;
  item: string;
  status: ResultStatus;
  reason: string;
  target: {
    id: string;
    level: string;
    name?: string;
    sourceIds: string[];
    devices: Array<{ id: string; name?: string; entityTypeId: string; sourcePath?: string }>;
  };
  effectiveContext: { discipline: { value: string } };
  expected: unknown;
  actual: unknown;
  sourceRef: {
    workbook: string;
    sheet: string;
    row: number;
  };
  evidence: Array<{ locationId: string; key?: string; raw?: string; unit?: string }>;
  scopeIds: string[];
  diagnosticIds: string[];
  referenceIds: string[];
}
export interface LocalValidationReport {
  schemaVersion: 1;
  reportProfile: 'local-full';
  runId: string;
  input: { sha256: string; magic: string; path: string };
  addressContract: { version: string; sdkVersion: string };
  ruleSet: { edition: string; version: string; fingerprint: string };
  context: {
    defaults?: { stage?: string; modelType?: string };
    deliveryProfile: { id: string } | null;
  };
  runStatus: 'COMPLETE' | 'PARTIAL';
  summary: { qualityStatus: string; byStatus: Record<ResultStatus, number> };
  coverage: {
    unidentifiedSourceIds: string[];
    unsupportedTypeDimensions: unknown[];
    incompleteScopeIds: string[];
    deferredAttributeRequirements?: Array<{
      entityTypeId: string;
      count: number;
      example: { sheet: string; row: number; reason: string };
    }>;
  };
  results: ValidationResult[];
  diagnostics: ReportDiagnostic[];
  locations: ReportLocation[];
  references: ReportReference[];
}
export interface ReportSource {
  generation: number;
  projectId: number | null;
  sha256: string | null;
  magic: string;
}
export function matchReport(report: LocalValidationReport, source: ReportSource | null) {
  if (!source) return '未打开工程';
  if (!source.sha256 || !source.magic) return '身份待确认';
  return report.input.sha256 === source.sha256 && report.input.magic === source.magic
    ? '已匹配'
    : '与当前工程不匹配';
}
export function canLocateReport(report: LocalValidationReport, source: ReportSource | null) {
  return (
    report.addressContract.version === 'gim-address-v1' && matchReport(report, source) === '已匹配'
  );
}

export interface ValidationOptions {
  scope: 'substation-basic' | 'line-basic';
  stage?: string;
  model?: string;
}
