import { invoke } from "@tauri-apps/api/core";
import {
  MOBILE_COMMANDS,
  type MobileSourceEntry,
  type MobileSourceSession,
} from "@gim/contracts-native";
import { nativeError } from "@gim/contracts-native/errors.js";

export type SourceEntry = MobileSourceEntry;
export type { MobileSourceSession };
async function request<T>(
  command: keyof typeof MOBILE_COMMANDS,
  args: Record<string, unknown>,
) {
  try {
    return await invoke<T>(MOBILE_COMMANDS[command], args);
  } catch (error) {
    throw nativeError(error);
  }
}
export const beginSourceSession = (id: string) =>
  request<MobileSourceSession>("begin_source_session", { id });
let memorySample: Promise<number | null> | undefined,
  sampledAt = -Infinity;
export function systemMemoryBytes() {
  if (!memorySample || performance.now() - sampledAt > 1000) {
    sampledAt = performance.now();
    memorySample = request<number | null>("available_model_memory", {}).catch(
      () => null,
    );
  }
  return memorySample;
}
export const sourceBatch = (
  session: MobileSourceSession,
  ranges: import("@gim/contracts-native").MobileEntryRange[],
) => request<ArrayBuffer>("project_source_batch", { session, ranges });
export const closeSourceSession = (session: MobileSourceSession) =>
  request<void>("close_source_session", { session });
export const prepareSourceCatalog = (
  session: MobileSourceSession,
  rebuild = false,
) => request<void>("prepare_source_catalog", { session, rebuild });
export const sourcePage = (
  session: MobileSourceSession,
  after: number,
  limit: number,
) => request<SourceEntry[]>("project_source_page", { session, after, limit });
export const sourceBytes = (
  session: MobileSourceSession,
  entryId: number,
  offset: number,
  length: number,
) =>
  request<ArrayBuffer>("project_source_bytes", {
    session,
    entryId,
    offset,
    length,
  });
export const publishProjectRoute = (
  session: MobileSourceSession,
  projectType: string,
  rootEntry?: string,
) =>
  request<void>("publish_project_route", { session, projectType, rootEntry });
