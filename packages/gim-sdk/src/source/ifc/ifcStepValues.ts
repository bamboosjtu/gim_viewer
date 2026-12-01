import { decodeIfcString } from "../../parser/ifcString.js";
import { isIfcNavigationObjectType } from "../ifcProductTypes.js";

export function parseRefs(value: string | undefined): number[] {
  if (!value) return [];
  const refs: number[] = [];
  const regex = /#(\d+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(value)) !== null) refs.push(Number(match[1]));
  return refs;
}

export function parseRef(value: string | undefined): number | null {
  const match = value?.match(/^#(\d+)$/);
  return match ? Number(match[1]) : null;
}

export function parseString(value: string | undefined): string {
  if (!value || value === "$" || value === "*") return "";
  const trimmed = value.trim();
  if (
    trimmed.length < 2 ||
    trimmed[0] !== "'" ||
    trimmed[trimmed.length - 1] !== "'"
  )
    return "";
  return decodeIfcString(trimmed.slice(1, -1).replace(/''/g, "'"));
}

export function parseIfcNumber(value: string | undefined): number | null {
  if (!value || value === "$" || value === "*") return null;
  const number = Number(value.trim());
  return Number.isFinite(number) ? number : null;
}

export function isIfcPlaceholder(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return (
    normalized === "" ||
    normalized === "--" ||
    normalized === "-" ||
    normalized === "$" ||
    normalized === "*" ||
    normalized === "n/a" ||
    normalized === "other" ||
    normalized === "others"
  );
}

export function meaningfulIfcString(value: string): string {
  return isIfcPlaceholder(value) ? "" : shortenIfcLabel(value);
}

export function meaningfulIfcEnum(value: string | undefined): string {
  if (!value) return "";
  const normalized = value.trim();
  if (!normalized || normalized === "$" || normalized === "*") return "";
  return normalized.replace(/^\.|\.$/g, "");
}

export function shortenIfcLabel(value: string, maxLength = 180): string {
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length > maxLength
    ? `${compact.slice(0, maxLength - 1)}…`
    : compact;
}

/**
 * 判断 IFC 记录是否属于可在空间导航中浏览的产品/构件。
 *
 * IFC STEP 中并非所有实体的第一个参数都是 GlobalId：属性值、几何
 * 拓扑和关系记录都可能被错误地当成对象。这里采用“产品白名单 +
 * 空间关系兜底”的策略，避免把数万条资源记录刷进左树，同时保留
 * 没有空间容器的真实产品以便在“未落入空间”分组中检查。
 */
export function isIfcRootLikeType(ifcType: string): boolean {
  return isIfcNavigationObjectType(ifcType);
}
