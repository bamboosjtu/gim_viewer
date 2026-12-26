import type { MobileEntryRange } from "@gim/contracts-native";
import type { GeometryLod } from "@gim/gim-sdk/geometry";
import type { SourceEntry } from "../../native/projectSource";
import type { DevTemplate } from "./devTemplate";

export const DEV_BUILD_WINDOW = 2;

export type DevInput =
  | {
      type: "open";
      matrixLayout?: import("@gim/gim-sdk/parser").MatrixLayout;
      entries: SourceEntry[];
      sha: string;
    }
  | { type: "trim" }
  | {
      type: "build";
      id: number;
      path: string;
      lod: GeometryLod;
      availableMemory?: number | null;
    }
  | { type: "bytes"; id: number; data?: ArrayBuffer; error?: string };
export type DevOutput =
  | { type: "read"; id: number; ranges: MobileEntryRange[] }
  | { type: "template"; id: number; cached: boolean; template: DevTemplate }
  | { type: "error"; id: number; message: string; memoryDeferred?: boolean };
