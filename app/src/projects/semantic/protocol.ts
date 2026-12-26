import type { MobileEntryRange } from "@gim/contracts-native";
import type { SourceEntry } from "../../native/projectSource";
import type { Detail, MobileSummary, Row, View } from "./modelTypes";
import type {
  MobilePhysicalPlan,
  MobileSceneBindings,
  MobileScenePlan,
} from "./scenePlan";

export type Query =
  | { method: "scene" }
  | { method: "scene-bindings" }
  | { method: "children" | "ancestors" | "detail"; view: View; key: string }
  | { method: "search"; view: View; text: string; limit: number };
export type Init = {
  type: "open";
  sourceSha256: string;
  kind: string;
  rootEntry?: string;
  entries: SourceEntry[];
};
export type Input =
  | Init
  | { type: "close" }
  | { type: "memory"; id: number; available: number | null }
  | { type: "query"; id: number; query: Query }
  | { type: "bytes"; id: number; bytes?: ArrayBuffer; error?: string };
export type Ready = MobileSummary & {
  cache: { reads: string[]; writes: string[]; failures: string[] };
  io: { batches: number; bytes: number };
};
export type Result =
  Row[] | string[] | Detail | MobileScenePlan | MobileSceneBindings;
export type Output =
  | { type: "closed" }
  | { type: "physical"; sourceSha256: string; plan: MobilePhysicalPlan }
  | { type: "memory"; id: number }
  | { type: "read"; id: number; ranges: MobileEntryRange[] }
  | {
      type: "ready";
      summary: Ready;
      roots: Record<View, Row[]>;
      reusablePhysical?: boolean;
    }
  | { type: "cache-settled"; cache: Ready["cache"] }
  | { type: "result"; id: number; value: Result }
  | { type: "error"; id?: number; message: string };
