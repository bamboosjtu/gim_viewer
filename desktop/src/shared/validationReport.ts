// Full linked presence reports for large stations can exceed 110 MiB.
export const reportMaxBytes = 160 * 1024 * 1024;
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
export interface ValidationTarget {
  id: string;
  level: string;
  name?: string;
  sourceIds: string[];
  devices: Array<{ id: string; name?: string; entityTypeId: string; sourcePath?: string }>;
}
export type FailureKind =
  | 'IDENTITY_UNRESOLVED'
  | 'RULE_VIOLATION'
  | 'EVIDENCE_UNAVAILABLE'
  | 'SOURCE_AMBIGUOUS'
  | 'APPLICABILITY_UNRESOLVED'
  | 'RULE_COVERAGE_GAP';
export interface ValidationHierarchyNode {
  id: string;
  label: string;
  parentIds: string[];
}
export interface EntityIssue {
  subject?: {
    id: string;
    name: string | null;
    level: string;
    entityTypeId?: string | null;
    sourceIds: string[];
  };
  issueId: string;
  failureKind: FailureKind;
  item: string;
  dimension: string;
  message: string;
  ruleId: string | null;
  sourceRef: { workbook: string; sheet: string; row: number } | null;
  actual: unknown;
  expected: unknown;
  evidence: Array<{ locationId: string; key?: string; raw?: string; unit?: string }>;
  scopeIds: string[];
  referenceIds: string[];
  diagnosticIds: string[];
  relatedInstances?: ValidationTarget['devices'];
  requirements?: { row: number; item: string }[];
}
export interface FailedEntity {
  entityKey: string;
  verdict: 'FAIL';
  missingAttributes?: string[];
  identity: {
    id: string;
    displayName: string;
    displayTypeName: string;
    entityTypeId: string | null;
    discipline: string;
    level: string;
    sourceIds: string[];
    locationIds: string[];
    modelGroupIds?: string[];
    candidates?: unknown[];
  };
  relationships: {
    parentEntityKey: string | null;
    parentName: string | null;
    relatedInstances: ValidationTarget['devices'];
  };
  failureKinds: FailureKind[];
  issues: EntityIssue[];
}
export interface ComponentReviewRow {
  id: string;
  name: string;
  ownerId: string | null;
  parentId: string | null;
  ownerName: string | null;
  entityTypeId: string | null;
  ownerTypeId: string | null;
  parentTypeId: string | null;
  ancestorTypes: (string | null)[];
  state: 'complete' | 'missing' | 'foreign' | 'cycle' | 'depth' | 'unowned';
  role?: 'mainBlade' | 'earthBlade' | 'breaker' | 'unknown' | 'conflict';
  phase?: string | null;
  roleLocationIds?: string[];
  sourceIds?: string[];
  paths: string[];
  status: 'checked' | 'blocked' | 'unowned' | 'untyped' | 'hostMismatch' | 'noRule' | 'excluded';
  reason?: string;
  matched: string[];
  skipped: { ruleId: string; reason: string }[];
  preview?:
    | { reason: string }
    | {
        sheet: string;
        fields: {
          key: string;
          row: number;
          state: 'present' | 'missing' | 'incomplete';
          values?: string[];
          locationIds: string[];
        }[];
      };
}
export interface ComponentReview {
  advisory: true;
  fingerprint: string;
  stage: 'construction' | 'preliminary';
  rows: ComponentReviewRow[];
  rules: {
    id: string;
    sheet: string;
    row: number;
    parentTypeId?: string | null;
    directParentTypeId?: string | null;
    ancestorTypeId?: string | null;
    role?: string | null;
  }[];
  trial: {
    components: number;
    checked: number;
    present: number;
    missing: number;
    incomplete: number;
  };
}

export interface ValidationReport {
  componentReview?: ComponentReview;
  schemaVersion: 1;
  runId: string;
  input: { sha256: string; magic: string; path: string };
  addressContract: { version: string; sdkVersion: string };
  ruleSet: { edition: string; version: string; fingerprint: string };
  locations: ReportLocation[];
  diagnostics: ReportDiagnostic[];
  references: ReportReference[];
  scopeCoverage: Array<{
    scopeId: string;
    sourceId: string;
    sourcePath: string;
    selector: { section?: string };
    readStatus: string;
    parseStatus: string;
  }>;
  context: {
    defaults?: { stage?: string; modelType?: string };
    deliveryProfile: { id: string } | null;
  };
  reportProfile: 'local-issues';
  runStatus: 'COMPLETE' | 'PARTIAL' | 'FAILED';
  modelHierarchy?: ValidationHierarchyNode[];
  failedEntities: FailedEntity[];
  assessment?: 'attribute-presence';
  lineRecognition?: Array<{
    id: string;
    level: string;
    source: string;
    status: string;
    slot?: string;
    types?: string[];
    expected?: string;
    models?: string[];
    family?: string;
    familySources?: string[];
    installation?: 'unknown' | 'underground';
    feature?: { code: string; source: string; label?: string; conflict: boolean };
  }>;
  valueReview?: {
    advisory: true;
    fingerprint: string;
    checked: number;
    rows: Array<{
      entityId: string;
      ownerId: string;
      ruleId: string;
      field: string;
      reason: string;
      locationId: string;
      raw: unknown;
      state?: 'review';
      expected?: string;
      parsed?: number;
      unit?: string | null;
      components?: string[];
    }>;
  };
  applicability?: {
    advisory: true;
    fingerprint: string;
    rows: Array<{
      entityId: string;
      ownerId: string;
      ruleId: string;
      field: string;
      issueId?: string;
      state: 'pending' | 'not-applicable' | 'applicable';
      reason: string;
      evidence: Array<{ locationId: string; key?: string; raw: unknown; complete: boolean }>;
    }>;
  };
  summary: {
    componentCoverage?: Record<ComponentReviewRow['status'] | 'total', number>;
    candidateEntityCount: number;
    checkedEntityCount?: number;
    checkedPassedEntityCount?: number;
    uncheckedEntityCount?: number;
    uncheckedUnidentifiedCount?: number;
    uncheckedNoRuleCount?: number;
    scopeExcludedCount?: number;
    genericEntityCount?: number;
    unidentifiedTemplateCount?: number;
    ruleCoverageRate?: number | null;
    identifiedEntityCount: number;
    passedEntityCount: number;
    failedEntityCount: number;
    unidentifiedEntityCount: number;
    issueCount: number;
    checkedRuleCount: number;
    failedRuleCount: number;
  };
}

export interface ReportSource {
  generation: number;
  projectId: number | null;
  sha256: string | null;
  magic: string;
}
export function matchReport(report: ValidationReport, source: ReportSource | null) {
  if (!source) return '未打开工程';
  if (!source.sha256 || !source.magic) return '身份待确认';
  return report.input.sha256 === source.sha256 && report.input.magic === source.magic
    ? '已匹配'
    : '与当前工程不匹配';
}
export function canLocateReport(report: ValidationReport, source: ReportSource | null) {
  return (
    report.addressContract.version === 'gim-address-v1' && matchReport(report, source) === '已匹配'
  );
}

export interface ValidationOptions {
  stage: 'preliminary' | 'construction';
}
