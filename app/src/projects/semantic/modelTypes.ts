import type { SourceEntry } from "../../native/projectSource";
import type { MobilePhysicalPlan, MobileScenePlan } from "./scenePlan";
import type { IfcTextSegments } from "./ifcTextSegments";

export type View = "inventory" | "composition" | "source" | "assembly";
export interface Row {
  key: string;
  title: string;
  hasChildren: boolean;
  sourceId?: string;
  entityId?: string;
  parentKey?: string;
}
export interface Detail {
  title: string;
  fields: Array<{ label: string; value: string; path?: string; line?: number }>;
  links: Array<{ title: string; key: string; view?: View }>;
  sources: string[];
}
export interface MobileSummary {
  kind: string;
  counts: Record<string, number>;
  partial: boolean;
  diagnostics: string[];
}
export interface MobileSemanticCache {
  load(domain: string, identity: string): Promise<unknown>;
  save(domain: string, identity: string, payload: unknown): Promise<void>;
}
export interface MobileModelInput {
  kind: string;
  rootEntry?: string;
  sourceSha256: string;
  entries: SourceEntry[];
  readText: (path: string) => Promise<string>;
  readIfcSegments?: (path: string) => Promise<IfcTextSegments> | undefined;
  prefetchDocuments?: (paths: readonly string[], start?: number) => number;
  publishPhysical?: (plan: MobilePhysicalPlan) => void;
  signal: AbortSignal;
  cache?: MobileSemanticCache;
}
export interface MobileModel {
  summary: MobileSummary;
  reusablePhysical?: boolean;
  roots(view: View): Row[];
  children(view: View, key: string): Row[];
  ancestors(view: View, key: string): string[];
  search(view: View, query: string, limit: number): Row[];
  detail(view: View, key: string): Promise<Detail>;
  scene?(): MobileScenePlan;
}
