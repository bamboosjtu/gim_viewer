import { buildEquipment } from "./modelEquipment";
import { buildStation } from "./modelStation";
import type {
  MobileModel,
  MobileModelInput,
  MobileSemanticCache,
} from "./modelTypes";

export function buildMobileModel(
  input: MobileModelInput,
  cache?: MobileSemanticCache,
): Promise<MobileModel> {
  const context = cache ? { ...input, cache } : input;
  if (context.kind === "equipment") return buildEquipment(context);
  if (context.kind === "substation" || context.kind === "hybrid")
    return buildStation(context);
  throw Error("工程类型缺少对应的工程语义入口");
}
export type {
  MobileModel,
  MobileModelInput,
  MobileSemanticCache,
} from "./modelTypes";
