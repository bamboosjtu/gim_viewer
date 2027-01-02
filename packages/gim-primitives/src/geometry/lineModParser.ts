import { pointTable, stringContacts } from "./lineTopology.js";
import { foundation } from "./lineFoundation.js";
/**
 * 线路 MOD 文本格式族解析器（5 类格式族）。
 *
 * 详见 docs/schema/powerline-mod.md。
 *
 * 5 类格式族（按线路 MOD 文档分类规则）：
 * - text-hnum-comma-record：杆塔主体分段构件（HNum → H → Body → P/R/G）
 * - text-string-connection：五列串接线点
 * - text-point-line：经纬度点线表（CODE/POINTNUM/LINENUM + POINTn/LINEn）
 * - text-section-kv-record：螺栓参数表（Bolt/BoltNum/BoltN）
 * - text-key-value：Tower_Device 基础参数 / WIRE 导线参数（按字段集合识别）
 *
 * 设计原则：
 * - 强类型优先：五类格式族投影为对应 IR，未知记录保留来源
 * - 弱 schema 兜底：R 9 token 罕见变体 + 未识别 KV 签名保留原始字符串
 * - 数值字段可保留 NaN；结构不符合、计数越限或缺少必要值时可以抛错
 * - 数值字段缺失或解析失败时：float → NaN, int → NaN
 */

import type {
  BodySection,
  BoltModFile,
  BoltPosition,
  BoltRecord,
  GRecord,
  HLegRecord,
  HNumModFile,
  HRecord,
  HSubLegRecord,
  KeyValueModFile,
  LineModFormat,
  LineTextModGeometrySource,
  PRecord,
  PointLineModFile,
  RRecord,
  WireModFile,
} from "./ir.js";
import { PARSER_LIMITS, parseBoundedCount } from "../parserLimits.js";

// ============================================================================
// §1 分类器 + 主入口
// ============================================================================

/**
 * 按线路 MOD 文档分类 MOD 文本内容。
 *
 * 分类规则（优先级从上到下）：
 * 1. 同时含 `^CODE=` + `^POINTNUM=` + `^LINENUM=` → text-point-line
 * 2. 含 `^HNum,` → text-hnum-comma-record
 * 3. 含 `^Bolt$`（section header）→ text-section-kv-record
 * 4. 全行为 KEY=VALUE 形式 → text-key-value
 * 5. 无法识别 → null（调用方应处理为 NoneGeometrySource）
 *
 * @param text MOD 文件原始文本
 * @returns 格式族标识，无法识别返回 null
 */
export function classifyLineMod(text: string, role = ""): LineModFormat | null {
  // 去除 BOM + 统一换行
  const normalized = normalizeText(text);
  // 多行模式（m 标志）
  if (
    /^CODE\s*=/im.test(normalized) &&
    /^POINTNUM\s*=/im.test(normalized) &&
    /^LINENUM\s*=/im.test(normalized)
  ) {
    return "text-point-line";
  }
  if (/^[ \t]*HNum\s*,/im.test(normalized)) {
    return "text-hnum-comma-record";
  }
  if (/^[ \t]*G\s*,/im.test(normalized)) {
    const rows = normalized
      .split("\n")
      .map((s) => s.trim())
      .filter((s) => s && !/^(?:#|;|\/\/)/.test(s));
    if (rows.some((s) => /^G\s*,/i.test(s) && s.split(",", 7).length === 6))
      return "text-hnum-comma-record";
    if (role.toUpperCase() === "STRING" || rows.every((s) => /^G\s*,/i.test(s)))
      return "text-string-connection";
  }
  // section header：行首为 Bolt（独立行，非 BoltN=...）
  if (/^Bolt\s*$/im.test(normalized)) {
    return "text-section-kv-record";
  }
  // KEY=VALUE 形式：至少有一行匹配 KEY=VALUE
  if (/^[A-Za-z][A-Za-z0-9_]*\s*=/m.test(normalized)) {
    return "text-key-value";
  }
  return null;
}

/**
 * 解析线路 MOD 文本为 LineTextModGeometrySource。
 *
 * 内部先调用 classifyLineMod 分发到对应解析函数。
 * 无法识别格式时抛错（调用方应处理为 NoneGeometrySource）。
 *
 * @param text MOD 文件原始文本
 * @param modPath MOD 文件路径（如 "MOD/abc.mod"）
 * @throws 当格式无法识别时抛错
 */
export function parseLineMod(
  text: string,
  modPath: string,
  role = "",
): LineTextModGeometrySource {
  const format = classifyLineMod(text, role);
  if (format === null) {
    throw new Error(`Unrecognized line MOD format in ${modPath}`);
  }
  let records: LineTextModGeometrySource["records"];
  switch (format) {
    case "text-hnum-comma-record":
      records = parseHNumCommaRecord(text, modPath);
      break;
    case "text-string-connection":
      records = stringContacts(splitLines(text), modPath);
      break;
    case "text-point-line":
      records = parsePointLine(text, modPath, role);
      break;
    case "text-section-kv-record":
      records = parseSectionKvRecord(text, modPath);
      break;
    case "text-key-value":
      records = parseKeyValue(text, modPath);
      break;
  }
  return { kind: "line-text-mod", format, modPath, records };
}

// ============================================================================
// §2 TEXT_HNUM_COMMA_RECORD 解析
// ============================================================================

/** H 记录正则：H,<height>,<body>[,<leg>]；导出器可能使用 body/leg 小写，Leg 可省略。 */
const RE_H_RECORD =
  /^H\s*,\s*(-?[\d.]+)\s*,\s*Body(\d+)(?:\s*,\s*Leg(\d+))?\s*$/i;
/** HNum 行正则：HNum,<n>（对字段名大小写不敏感） */
const RE_HNUM = /^HNum\s*,\s*(\d+)\s*$/i;
/** BodyN 独立行正则：Body1 / Body2 ...（对字段名大小写不敏感） */
const RE_BODY_HEADER = /^(Body\d+)$/i;
/** HBodyN 行正则：HBody1,26720.401（对字段名大小写不敏感） */
const RE_HBODY = /^HBody(\d+)\s*,\s*(-?[\d.]+)\s*$/i;
/** P 记录正则：P,<id>,<X>,<Y>,<Z> */
const RE_P_RECORD =
  /^P\s*,\s*(\d+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)(?:\s*,\s*[^,]+)?\s*$/i;
/** G 记录正则：G,<type>,<name>,<X>,<Y>,<Z> */
const RE_G_RECORD =
  /^G\s*,\s*([^,]+)\s*,\s*([^,]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*$/i;
/** HSubLegN 行正则：HSubLeg1,-3000（对字段名大小写不敏感） */
const RE_HSUBLEG = /^HSubLeg(\d+)\s*,\s*(-?[\d.]+)\s*$/i;
/** HLegN 行正则：HLeg1,0,7997.065（对字段名大小写不敏感） */
const RE_HLEG = /^HLeg(\d+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*$/i;

/**
 * 解析 TEXT_HNUM_COMMA_RECORD 文本为 HNumModFile。
 *
 * 状态机：
 * - 扫描行，按行首特征分发到 HNum/H/Body/HBody/P/R/G/HSubLeg/HLeg 处理分支
 * - Body 段靠 BodyN 独立行界定边界：遇到 BodyN 时 push 上一个 Body 段，开新段
 * - 文件末尾 push 最后一个 Body 段
 *
 * @param text MOD 文件原始文本
 * @param modPath MOD 文件路径，仅用于错误诊断
 */
export function parseHNumCommaRecord(
  text: string,
  modPath: string,
  onRod?: (
    section: number,
    ordinal: number,
    rawLine: string,
    lineNumber: number,
  ) => void,
): HNumModFile {
  const lines = splitLines(text);
  let hNum = 0;
  const hRecords: HRecord[] = [];
  const bodySections: BodySection[] = [];
  const hSubLegs: HSubLegRecord[] = [];
  const hLegs: HLegRecord[] = [];
  let currentBody: BodySection | null = null;

  /** push 当前 Body 段（如有）到 bodySections，并清空 currentBody */
  const flushCurrentBody = (): void => {
    if (currentBody) {
      bodySections.push(currentBody);
      currentBody = null;
    }
  };

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const rawLine = lines[lineIndex];
    const line = rawLine.trim();
    if (line === "") continue;

    // HNum,10
    let m = RE_HNUM.exec(line);
    if (m) {
      hNum = parseBoundedCount(m[1], "HNum");
      continue;
    }
    // H,27000,Body1,Leg1
    m = RE_H_RECORD.exec(line);
    if (m) {
      if (hRecords.length >= PARSER_LIMITS.maxGeometryInstances)
        throw new Error(
          `H 记录数超过安全上限 ${PARSER_LIMITS.maxGeometryInstances}`,
        );
      hRecords.push({
        height: parseFloat(m[1]),
        // 统一为 IR 约定的规范名称，兼容 line03 中的 body1/leg1 变体。
        body: `Body${m[2]}`,
        ...(m[3] ? { leg: `Leg${m[3]}` } : {}),
      });
      continue;
    }
    // Body1（独立行，开启新 Body 段）
    m = RE_BODY_HEADER.exec(line);
    if (m) {
      if (bodySections.length >= PARSER_LIMITS.maxGeometryInstances)
        throw new Error(
          `Body 段数超过安全上限 ${PARSER_LIMITS.maxGeometryInstances}`,
        );
      flushCurrentBody();
      currentBody = {
        // 与 H 记录一样规范化名称，避免 body1 与 Body1 无法关联。
        name: `Body${m[1].slice(4)}`,
        points: [],
        rods: [],
        groundPoints: [],
      };
      continue;
    }
    if (currentBody && startPart(line, currentBody)) continue;
    // HBody1,26720.401
    m = RE_HBODY.exec(line);
    if (m) {
      if (
        currentBody &&
        currentBody.points.length >= PARSER_LIMITS.maxGeometryInstances
      )
        throw new Error(
          `P 点记录数超过安全上限 ${PARSER_LIMITS.maxGeometryInstances}`,
        );
      // 若未开启 Body 段，忽略（不应发生，但兜底）
      if (
        currentBody &&
        currentBody.name.toLowerCase() === `body${m[1]}`.toLowerCase()
      ) {
        currentBody.hBody = parseFloat(m[2]);
      }
      continue;
    }
    // P,1,X,Y,Z
    m = RE_P_RECORD.exec(line);
    if (m) {
      const p: PRecord = {
        id: parseInt(m[1], 10),
        x: parseFloat(m[2]),
        y: parseFloat(m[3]),
        z: parseFloat(m[4]),
      };
      // 若未开启 Body 段，创建匿名 Body 段兜底
      if (!currentBody) {
        currentBody = { name: "Body0", points: [], rods: [], groundPoints: [] };
      }
      currentBody.points.push(p);
      continue;
    }
    // R,...
    if (/^R\s*,/i.test(line)) {
      const r = parseRRecord(line);
      if (r) {
        if (
          currentBody &&
          currentBody.rods.length >= PARSER_LIMITS.maxGeometryInstances
        )
          throw new Error(
            `R 记录数超过安全上限 ${PARSER_LIMITS.maxGeometryInstances}`,
          );
        if (!currentBody) {
          currentBody = {
            name: "Body0",
            points: [],
            rods: [],
            groundPoints: [],
          };
        }
        onRod?.(
          bodySections.length,
          currentBody.rods.length,
          rawLine,
          lineIndex + 1,
        );
        currentBody.rods.push(r);
      }
      continue;
    }
    // G,type,name,X,Y,Z
    m = RE_G_RECORD.exec(line);
    if (m) {
      if (
        currentBody &&
        currentBody.groundPoints.length >= PARSER_LIMITS.maxGeometryInstances
      )
        throw new Error(
          `G 记录数超过安全上限 ${PARSER_LIMITS.maxGeometryInstances}`,
        );
      if (!currentBody) {
        currentBody = { name: "Body0", points: [], rods: [], groundPoints: [] };
      }
      const g = groundPoint(m);
      currentBody.groundPoints.push(g);
      continue;
    }
    readLegHeight(line, currentBody, hSubLegs, hLegs);
    // 其他行：忽略（保留扩展空间）
  }
  flushCurrentBody();

  if (hNum === 0 && hRecords.length === 0 && bodySections.length === 0) {
    throw new Error(`Empty HNum MOD file: ${modPath}`);
  }

  const mixed = mixedContacts(lines, modPath);
  return { hNum, hRecords, bodySections, hSubLegs, hLegs, ...mixed };
}

/**
 * 解析 R 记录为三变体联合类型。
 *
 * 线路 MOD 文档的 "token 数" 包含 R 前缀本身。
 * 去掉 "R," 后的 token 数：
 * - 10（对应含 R 的 11 token）→ angle（角钢，含双方向单位向量）
 * - 4（对应含 R 的 5 token）→ tube（钢管，规格前缀 `φ`）
 * - 其他 → unknown（保留原始记录文本，覆盖 9 token 罕见变体）
 */
function parseRRecord(line: string): RRecord | null {
  // 去掉开头的 "R,"
  const body = line.substring(2);
  const tokens = body.split(",").map((t) => t.trim());
  if (tokens.length === 10) {
    // 角钢：id1,id2,spec,material,dx,dy,dz,dx2,dy2,dz2
    return {
      kind: "angle",
      id1: parseInt(tokens[0], 10),
      id2: parseInt(tokens[1], 10),
      spec: tokens[2],
      material: tokens[3],
      dir1: [
        parseFloat(tokens[4]),
        parseFloat(tokens[5]),
        parseFloat(tokens[6]),
      ],
      dir2: [
        parseFloat(tokens[7]),
        parseFloat(tokens[8]),
        parseFloat(tokens[9]),
      ],
    };
  }
  if (tokens.length === 4) {
    // 钢管：id1,id2,spec,material
    return {
      kind: "tube",
      id1: parseInt(tokens[0], 10),
      id2: parseInt(tokens[1], 10),
      spec: tokens[2],
      material: tokens[3],
    };
  }
  // 9 token 罕见变体（去掉 R 后 8 token）或其他：保留原始文本。
  // 大多数变体仍以 id1,id2 开头，提取端点可让骨架预览绘制该杆件，
  // 但不对其余字段做未经证实的语义解释。
  const id1 = Number.parseInt(tokens[0] ?? "", 10);
  const id2 = Number.parseInt(tokens[1] ?? "", 10);
  return {
    kind: "unknown",
    ...(Number.isFinite(id1) ? { id1 } : {}),
    ...(Number.isFinite(id2) ? { id2 } : {}),
    raw: line,
  };
}

// ============================================================================
// §3 TEXT_POINT_LINE 解析
// ============================================================================

export function parsePointLine(
  text: string,
  modPath: string,
  role = "",
): PointLineModFile {
  return pointTable(splitLines(text), modPath, role);
}

// §4 TEXT_SECTION_KV_RECORD 解析
// ============================================================================

/** BoltNum 行正则 */
const RE_BOLTNUM = /^BoltNum\s*=\s*(\d+)\s*$/i;
/** BoltN 行正则（前缀，值部分按分号拆分） */
const RE_BOLT_N = /^Bolt(\d+)\s*=\s*(.*)$/i;

/**
 * 解析 TEXT_SECTION_KV_RECORD 文本为 BoltModFile。
 *
 * BoltN 记录结构：`BoltN=<seg1>;<seg2>`
 * - seg1：12 个逗号 token（spec/length + 10 个 restFields）
 * - seg2：4 个逗号 token（code/x/y/z）
 *
 * 线路 MOD 文档实测：12 token + 分号 + 4 token = 16 总 token。
 * 当前只消费首个位置段，额外分号段的覆盖边界见线路 MOD 文档。
 */
export function parseSectionKvRecord(
  text: string,
  modPath: string,
): BoltModFile {
  const lines = splitLines(text);
  let boltNum = 0;
  const bolts: BoltRecord[] = [];

  const diagnostics: NonNullable<BoltModFile["diagnostics"]> = [];
  let standard = false;
  for (const [i, rawLine] of lines.entries()) {
    const line = rawLine.trim();
    if (line === "") continue;

    // 跳过 section header 行（"Bolt"）
    if (/^Bolt$/i.test(line)) continue;

    let m = RE_BOLTNUM.exec(line);
    if (m) {
      boltNum = parseBoundedCount(m[1], "BoltNum");
      continue;
    }

    m = RE_BOLT_N.exec(line);
    if (m) {
      if (bolts.length >= PARSER_LIMITS.maxGeometryInstances)
        throw new Error(
          `Bolt 记录数超过安全上限 ${PARSER_LIMITS.maxGeometryInstances}`,
        );
      const index = parseInt(m[1], 10);
      const value = m[2];
      const parsed = parseBoltValue(value, modPath, index);
      bolts.push({ index, ...parsed });
      continue;
    }
    if (!line.includes(",") || /^(#|;|\/\/)/.test(line)) continue;
    const parts = line.split(/[,，]/).map((v) => v.trim());
    const [x, y, z] = parts.slice(-3).map((v) => (v ? Number(v) : NaN));
    const projectionMm = Number(parts[1]),
      anchorMm = Number(parts[9]);
    if (
      parts.length >= 15 &&
      /^M\d+$/i.test(parts[0]) &&
      [x, y, z, projectionMm, anchorMm].every(Number.isFinite) &&
      projectionMm >= 0 &&
      anchorMm > 0
    ) {
      if (bolts.length >= PARSER_LIMITS.maxGeometryInstances)
        throw Error("螺栓数量超过安全上限");
      bolts.push({
        index: bolts.length + 1,
        spec: parts[0],
        length: projectionMm,
        projectionMm,
        anchorMm,
        restFields: parts.slice(2, -3),
        position: { code: 0, x, y, z },
      });
      standard = true;
    } else if (diagnostics.length < 256)
      diagnostics.push({
        path: modPath,
        line: i + 1,
        reason: "unsupported-bolt-fields",
        raw: rawLine,
      });
  }

  return {
    section: "Bolt",
    boltNum: boltNum || (standard ? bolts.length : 0),
    bolts,
    ...(diagnostics.length ? { diagnostics } : {}),
  };
}

/**
 * 解析 BoltN 的值部分为 spec/length/restFields/position。
 *
 * 值结构：`spec,length,grade,d1,d2,type,flag1,d3,d4,d5,flag2,angle;code,x,y,z`
 * - seg1（;前）：12 token
 * - seg2（;后）：4 token
 */
function parseBoltValue(
  value: string,
  modPath: string,
  index: number,
): Omit<BoltRecord, "index"> {
  const semiIdx = value.indexOf(";");
  let seg1: string;
  let seg2: string;
  if (semiIdx < 0) {
    // 无分号：异常格式，但兜底处理（seg2 为空）
    seg1 = value;
    seg2 = "";
  } else {
    seg1 = value.substring(0, semiIdx);
    seg2 = value.substring(semiIdx + 1);
  }
  const seg1Tokens = seg1.split(",").map((t) => t.trim());
  const seg2Tokens = seg2.split(",").map((t) => t.trim());

  if (seg1Tokens.length < 2) {
    throw new Error(`Invalid Bolt${index} seg1 in ${modPath}: ${value}`);
  }
  const spec = seg1Tokens[0];
  const length = parseFloat(seg1Tokens[1]);
  // restFields：位置 3-12（索引 2-11），共 10 个 token
  const restFields = seg1Tokens.slice(2, 12);

  if (seg2Tokens.length < 4) {
    throw new Error(`Invalid Bolt${index} seg2 in ${modPath}: ${value}`);
  }
  const position: BoltPosition = {
    code: parseInt(seg2Tokens[0], 10),
    x: parseFloat(seg2Tokens[1]),
    y: parseFloat(seg2Tokens[2]),
    z: parseFloat(seg2Tokens[3]),
  };

  const anchorMm = Number(seg1Tokens[9]);
  const dimensions =
    seg1Tokens.length === 12 &&
    /^M\d+$/i.test(spec) &&
    Number.isFinite(length) &&
    length >= 0 &&
    Number.isFinite(anchorMm) &&
    anchorMm > 0
      ? { projectionMm: length, anchorMm }
      : {};
  return { spec, length, ...dimensions, restFields, position };
}

// ============================================================================
// §5 TEXT_KEY_VALUE 解析
// ============================================================================

/** KV 行正则：KEY=VALUE */
const RE_KV = /^([A-Za-zα][A-Za-z0-9_]*)\s*=\s*(.*)$/;

/** WIRE 签名 */
const WIRE_SIGNATURE =
  "TYPE,SECTIONALAREA,OUTSIDEDIAMETER,WIREWEIGHT,COEFFICIENTOFELASTICITY,EXPANSIONCOEFFICIENTOFWIRE,RATEDSTRENGTH";

/**
 * 解析 TEXT_KEY_VALUE 文本为 KeyValueModFile。
 *
 * 签名判别（线路 MOD 文档）：
 * - key 集合包含 type/H1/d → Tower_Device
 * - key 集合包含 TYPE/SECTIONALAREA → WIRE
 * - 其他 → UnknownKvModFile（弱 schema 兜底）
 */
export function parseKeyValue(text: string, _modPath: string): KeyValueModFile {
  const lines = splitLines(text);
  /** 按首次出现顺序记录 key */
  const orderedKeys: string[] = [];
  const kv: Record<string, string> = Object.create(null) as Record<
    string,
    string
  >;
  /** key 集合（用于签名判别） */
  const keySet = new Set<string>();

  const sourceLines = new Map<string, number>(),
    conflicts = new Set<string>();
  for (const [i, rawLine] of lines.entries()) {
    const line = rawLine.trim();
    if (line === "") continue;
    const m = RE_KV.exec(line);
    if (!m) continue;
    const key = m[1];
    const value = m[2].trim();
    if (!keySet.has(key)) {
      keySet.add(key);
      orderedKeys.push(key);
    }
    if (sourceLines.has(key) && kv[key] !== value) conflicts.add(key);
    sourceLines.set(key, i + 1);
    kv[key] = value;
  }

  const signature = orderedKeys.join(",");

  // 签名 2：WIRE（全大写 key）
  if (keySet.has("TYPE") && keySet.has("SECTIONALAREA")) {
    return parseWire(kv);
  }
  if (kv.TYPE != null) {
    if (kv.type != null && kv.type !== kv.TYPE) conflicts.add("type");
    if (conflicts.has("TYPE")) conflicts.add("type");
    kv.type ??= kv.TYPE;
    if (!sourceLines.has("type"))
      sourceLines.set("type", sourceLines.get("TYPE")!);
  }
  return foundation(kv, signature, _modPath, sourceLines, conflicts);
}

/** 解析 WIRE 导线参数 */
function parseWire(kv: Record<string, string>): WireModFile {
  return {
    signature: WIRE_SIGNATURE,
    TYPE: kv["TYPE"] ?? "",
    SECTIONALAREA: parseFloat(kv["SECTIONALAREA"] ?? ""),
    OUTSIDEDIAMETER: parseFloat(kv["OUTSIDEDIAMETER"] ?? ""),
    WIREWEIGHT: parseFloat(kv["WIREWEIGHT"] ?? ""),
    COEFFICIENTOFELASTICITY: parseFloat(kv["COEFFICIENTOFELASTICITY"] ?? ""),
    EXPANSIONCOEFFICIENTOFWIRE: parseFloat(
      kv["EXPANSIONCOEFFICIENTOFWIRE"] ?? "",
    ),
    RATEDSTRENGTH: parseFloat(kv["RATEDSTRENGTH"] ?? ""),
  };
}

// ============================================================================
// §6 辅助函数
// ============================================================================

/** 去除 BOM + 统一换行符为 \n */
function normalizeText(text: string): string {
  let t = text;
  // 去除 UTF-8 BOM
  if (t.charCodeAt(0) === 0xfeff) {
    t = t.substring(1);
  }
  // 统一 \r\n / \r → \n
  t = t.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return t;
}

/** 按行分割文本（去除 BOM + 统一换行） */
function splitLines(text: string): string[] {
  return normalizeText(text).split("\n");
}

function mixedContacts(lines: string[], modPath: string) {
  const mixed = lines.some(
    (s) => /^\s*G\s*,/i.test(s) && s.split(",", 7).length !== 6,
  )
    ? stringContacts(lines, modPath, true)
    : undefined;
  return mixed;
}

function groundPoint(m: RegExpExecArray) {
  const g: GRecord = {
    type: m[1],
    name: m[2],
    x: parseFloat(m[3]),
    y: parseFloat(m[4]),
    z: parseFloat(m[5]),
  };
  return g;
}

function startPart(line: string, currentBody: BodySection) {
  const partHeader = /^(SubLeg|Leg)(\d+)$/i.exec(line);
  if (partHeader) {
    const starts = (currentBody.partStarts ??= [
      { kind: "body", point: 0, rod: 0, port: 0 },
    ]);
    const sub = partHeader[1].toLowerCase() === "subleg",
      index = Number(partHeader[2]);
    starts.push({
      kind: sub ? "subleg" : "leg",
      leg: sub ? starts[starts.length - 1].leg : index,
      subleg: sub ? index : undefined,
      point: currentBody.points.length,
      rod: currentBody.rods.length,
      port: currentBody.groundPoints.length,
    });
    return true;
  }
  return false;
}
function readLegHeight(
  line: string,
  currentBody: BodySection | null,
  hSubLegs: HSubLegRecord[],
  hLegs: HLegRecord[],
) {
  // HSubLegN,offset
  let m = RE_HSUBLEG.exec(line);
  if (m) {
    if (hSubLegs.length >= PARSER_LIMITS.maxGeometryInstances)
      throw new Error(
        `HSubLeg 记录数超过安全上限 ${PARSER_LIMITS.maxGeometryInstances}`,
      );
    const starts = currentBody?.partStarts;
    const part = starts?.[starts.length - 1];
    if (part?.kind === "subleg" && part.subleg === Number(m[1]))
      part.offsetMm = Number(m[2]);
    hSubLegs.push({
      index: parseInt(m[1], 10),
      offset: parseFloat(m[2]),
    });
    return;
  }
  // HLegN,X,Y
  m = RE_HLEG.exec(line);
  if (m) {
    if (hLegs.length >= PARSER_LIMITS.maxGeometryInstances)
      throw new Error(
        `HLeg 记录数超过安全上限 ${PARSER_LIMITS.maxGeometryInstances}`,
      );
    hLegs.push({
      index: parseInt(m[1], 10),
      commonHeight: parseFloat(m[2]),
      nonCommonHeight: parseFloat(m[3]),
    });
    return;
  }
}
