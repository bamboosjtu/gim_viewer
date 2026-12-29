import {
  categorySystemPurpose,
  declarationSystems,
  isSystemLabel,
  keyOf,
  normalize,
  validContextName as valid,
  type DeclaredSystemEvidence,
  type SystemDeclaration,
  type SystemPurpose as Purpose,
} from "../semantic/catalog/systemPurpose.js";
import type {
  EngineeringEntity,
  EngineeringSnapshot,
  EvidenceValue,
} from "../semantic/types.js";
import type {
  CompositionAssignment,
  CompositionGroup,
  CompositionDeclaration,
} from "./composition.js";
import { mainNumber } from "../shared/designation.js";
import {
  categoryLabel,
  recognitionCategory,
} from "../semantic/catalog/catalogLabels.js";

/** Format-neutral declarations describe project context, never entity identity. */
export interface CompositionContextEvidence {
  entityId: string;
  voltageGrade?: number;
  declarations: SystemDeclaration[];
  spaces: Array<{
    building: EvidenceValue;
    systemLabel?: boolean;
    storeys: Array<EvidenceValue & { elevationMetres?: number }>;
  }>;
  /** Named delivery context, adapted before entering the domain projection. */
  deliveryBuildingNames?: EvidenceValue[];
  /** Project-level building names from IFC delivery; used only to place a
   * room/MEP file under an already named building, never to invent identity. */
  availableBuildings?: EvidenceValue[];
  deliveryAreaNames?: EvidenceValue[];
  deliverySystems?: DeclaredSystemEvidence[];
  deliveryStructureNames?: EvidenceValue[];
  hostEntityIds: string[];
  /** Source track only breaks out unclassified members; it never changes identity. */
  track?: "dev" | "ifc" | "mixed";
}
type DeclaredContext = Omit<DeclaredSystemEvidence, "evidenceIds">;
const validBuilding = (name: string) =>
  valid(name) &&
  !/^(?:(?:Building|建筑)\s*s|新建(?:模(?:型)?|筑)\s*\d*|模型\s*\d*)$/i.test(
    normalize(name),
  ) &&
  !/总平面|总轴网|平面图|立面图|剖面图/.test(name);
const civil: CompositionGroup = {
  key: "civil",
  title: "建筑工程",
  kind: "discipline",
  order: 0,
};
const installation: CompositionGroup = {
  key: "installation",
  title: "安装工程",
  kind: "discipline",
  order: 1,
};
const unclassified: CompositionGroup = {
  key: "unclassified",
  title: "未分类",
  kind: "discipline",
  order: 2,
};
type SourceTrack = "dev" | "ifc" | "mixed";
function trackGroup(track: SourceTrack): CompositionGroup {
  return {
    key: `track:${track}`,
    title:
      track === "ifc"
        ? "IFC 轨道"
        : track === "dev"
          ? "DEV 轨道"
          : "DEV+IFC 轨道",
    kind: "track",
    order: 0,
  };
}
function categoryBucket(category: string): string {
  if (category.startsWith("E")) return "设备";
  if (category.startsWith("M")) return "装置性材料";
  if (category.startsWith("C")) return "构件";
  return "其他";
}
function unclassifiedPath(
  track: SourceTrack,
  category: string,
  entity: EngineeringEntity,
  input: CompositionContextEvidence | undefined,
): CompositionGroup[] {
  if (entity.browseClass || entity.standardClass?.status === "confirmed") {
    const code = entity.browseClass?.category ?? entity.category;
    const base =
      code.startsWith("C") || (track === "ifc" && code === "M09")
        ? civil
        : installation;
    const declared = input?.declarations
      .map((d) => d.names.map((n) => n.value.trim()).filter(valid))
      .filter((n) => n.length)
      .sort(
        (a, b) => b.length - a.length || a.join("/").localeCompare(b.join("/")),
      )[0];
    if (
      base === installation &&
      declared?.length &&
      !/^(电气系统|建筑物|构筑物|建筑工程|安装工程)$/.test(declared[0])
    )
      return [
        base,
        ...declared.map((title) => ({
          key: "declared:" + title,
          title,
          kind: "system" as const,
        })),
      ];
    if (code === "M10")
      return facility({
        purpose: /暖|风机|空调|通风|换气/.test(entity.name) ? "hvac" : "water",
      });
    if (code === "M09")
      return [
        base,
        { key: "installation-materials", title: "安装材料", kind: "bucket" },
      ];
    const title =
      entity.browseClass?.label ??
      entity.standardClass?.label ??
      categoryLabel(code);
    const family = code === "C02" ? "建筑构件" : categoryLabel(code);
    const group: CompositionGroup = {
      key: "family:" + code,
      title: family,
      kind: "bucket",
    };
    return title === family || title === categoryLabel(code)
      ? [base, group]
      : [base, group, { key: "type:" + title, title, kind: "bucket" }];
  }
  const bucket = categoryBucket(category);
  return [
    unclassified,
    trackGroup(track),
    {
      key: `unclassified:${bucket}`,
      title: bucket,
      kind: "bucket",
      order:
        bucket === "设备"
          ? 10
          : bucket === "装置性材料"
            ? 20
            : bucket === "构件"
              ? 30
              : 40,
    },
  ];
}
const systems: Record<
  Exclude<Purpose, "distribution">,
  { title: string; order: number; civil?: boolean }
> = {
  main: { title: "主变压器系统", order: 10 },
  reactive: { title: "无功补偿系统", order: 30 },
  auxiliary: { title: "站用电系统", order: 40 },
  secondary: { title: "二次及直流系统", order: 50 },
  cables: { title: "电缆", order: 60 },
  ground: { title: "接地系统", order: 70 },
  lighting: { title: "照明", order: 50, civil: true },
  hvac: { title: "采暖、通风、空调", order: 60, civil: true },
  water: { title: "给排水", order: 70, civil: true },
  fire: { title: "消防", order: 80, civil: true },
};
function system(context: DeclaredContext): CompositionGroup {
  if (context.purpose === "distribution")
    return {
      key: `distribution:${context.voltage}`,
      title: `${context.voltage}千伏配电装置`,
      kind: "system",
      order: 20 - (context.voltage ?? 0) / 10000,
    };
  const definition = systems[context.purpose];
  return {
    key: context.purpose,
    title: definition.title,
    kind: "system",
    order: definition.order,
  };
}
function areaTitle(group: CompositionGroup): string {
  return group.key === "main" ? "主变区域" : `${group.title}区域`;
}
export function supportTitle(
  entity: EngineeringEntity,
  category: string,
): string {
  if (category === "C-B1" || /支架/.test(entity.name)) return "支架";
  if (category === "C-B7" || /构架|桁架/.test(entity.name)) return "构架";
  return "构架";
}
function installationPath(context: DeclaredContext): CompositionGroup[] {
  const path = [installation, system(context)];
  if (context.unit) {
    const number = context.purpose === "main" ? mainNumber(context.unit) : "";
    path.push(
      number
        ? { key: `main:${number}`, title: `${number}号主变`, kind: "unit" }
        : {
            key: `unit:${keyOf(context.unit)}`,
            title:
              context.purpose === "distribution" &&
              !/间隔|母线|分段|系统|区域/.test(context.unit)
                ? `${context.unit}间隔`
                : context.unit,
            kind: "unit",
          },
    );
  }
  return path;
}
function facility(context: DeclaredContext): CompositionGroup[] {
  return [civil, system(context)];
}
export function canonicalBuildingName(text: string): string {
  const value = normalize(text);
  const voltage = value.match(/(\d+)\s*(?:kV|千伏)?\s*配电(?:装置)?楼/i);
  if (voltage) return `${voltage[1]}千伏配电装置楼`;
  const named = value.match(
    /警卫室|门卫室|警传室|消防泵房|主控(?:通信)?楼\d*|(?:一体化)?辅助用房|(?:\d+\s*[kK][vV](?:、主变)?)?(?:继电器|二次设备)?小室|消防小间|雨淋阀间|消防水池及泵房|配电(?:装置)?楼|配电室\d*|综合楼|生产(?:综合)?楼|控制楼/,
  );
  return named?.[0] ?? "";
}
/** A room-like delivery name, but not a standalone small building. */
export function isRoomBuildingName(text: string): boolean {
  const value = canonicalBuildingName(text) || normalize(text);
  return /室$/.test(value) && !isStandaloneBuildingName(value);
}
export function isStandaloneBuildingName(text: string): boolean {
  const value = canonicalBuildingName(text) || normalize(text);
  return /消防泵房|警传室|警卫室|门卫室|小室/.test(value);
}
export function buildingPaths(
  input: CompositionContextEvidence | undefined,
): CompositionGroup[][] {
  const candidates = input?.spaces ?? [];
  if (
    !candidates.length &&
    !input?.declarations.length &&
    !input?.deliveryBuildingNames?.length
  )
    return [];
  const names = candidates.filter(
    (space) =>
      validBuilding(space.building.value) &&
      (!(space.systemLabel ?? isSystemLabel(space.building.value)) ||
        isStandaloneBuildingName(space.building.value)) &&
      !/配电装置|开关场|构支架|构架|电缆沟/.test(space.building.value),
  );
  const roomPath = roomInBuilding(input, candidates);
  if (roomPath) return roomPath;
  if (names.length)
    return names.map((space) => [
      civil,
      {
        key: `building:${keyOf(canonicalBuildingName(space.building.value) || space.building.value)}`,
        title:
          canonicalBuildingName(space.building.value) ||
          normalize(space.building.value),
        kind: "building",
        order: 0,
      },
      ...space.storeys
        .filter(
          (item) =>
            valid(item.value) || /^(?:Storey|Level)\s*\d+$/i.test(item.value),
        )
        .map((item) => {
          const title = normalize(item.value).replace(
            /^(?:Storey|Level)\s*#?\s*(-?\d+)$/i,
            "$1层",
          );
          return {
            key: `floor:${keyOf(title)}`,
            title,
            kind: "storey" as const,
          };
        }),
    ]);
  // A placeholder IfcBuilding does not erase named storeys or the model's
  // architectural delivery name. Both remain source-backed building evidence.
  const floors = candidates
    .flatMap((space) =>
      space.storeys.map((floor) => ({
        floor,
        name: canonicalBuildingName(floor.value),
      })),
    )
    .filter((row) => row.name);
  if (floors.length)
    return floors.map(({ floor, name }) => [
      civil,
      {
        key: `building:${keyOf(name)}`,
        title: name,
        kind: "building",
        order: 0,
      },
      {
        key: `floor:${keyOf(floor.value)}`,
        title: floor.value,
        kind: "storey",
      },
    ]);
  const fileNames = [
    ...new Set(
      (input?.deliveryBuildingNames ?? []).map((n) => n.value).filter(Boolean),
    ),
  ];
  if (fileNames.length === 1)
    return [
      [
        civil,
        {
          key: `building:${keyOf(fileNames[0])}`,
          title: fileNames[0],
          kind: "building",
          order: 0,
        },
        ...candidates.flatMap((space) =>
          space.storeys
            .filter((f) => valid(f.value))
            .map((f) => ({
              key: `floor:${keyOf(f.value)}`,
              title: f.value,
              kind: "storey" as const,
            })),
        ),
      ],
    ];
  const labels = [...(input?.declarations ?? [])]
    .reverse()
    .flatMap((d) =>
      d.names.filter(
        (n) =>
          validBuilding(n.value) &&
          /楼|栋|房|室|车间/.test(n.value) &&
          !/系统|区域/.test(n.value),
      ),
    );
  const first = labels[0];
  return first
    ? [
        [
          civil,
          {
            key: `building:${keyOf(first.value)}`,
            title: first.value,
            kind: "building",
            order: 0,
          },
        ],
      ]
    : [];
}

// Recognition codes denote roles. The public directory also includes
// provisional browse categories and is not a second recognition-code table.
function compositionRole(e: EngineeringEntity) {
  const role = recognitionCategory(e);
  if (role === "E-T" && e.category === "E01") {
    if (/站用变|所用变|厂用变/.test(e.name)) return "E03";
    if (!/接地变|消弧|中性点/.test(e.name)) return "E01";
  }
  if (
    role === "U-OBJECT" &&
    e.browseClass?.category === "E01" &&
    /主变|油浸式变压器/.test(e.name) &&
    !/站用|基础|中性点|间隔|套管|保护|绝缘子|端子箱/.test(e.name)
  )
    return "E01";
  if (role === "E-R" && e.category === "E02") return "E02";
  return role;
}

function browsePurpose(e: EngineeringEntity): Purpose | undefined {
  const code = e.browseClass?.category ?? e.standardClass?.category;
  if (code === "M08" || code === "E22") return "fire";
  if (code === "E17" || code === "E21") return "secondary";
  if (
    code === "C06" &&
    /排水|水池|水井|地漏|检查井|雨水|方形构筑物(?:井|垫层|顶板|底壁)/.test(
      e.name,
    )
  )
    return "water";
  if (code === "M05") return "lighting";
  if (code === "M10")
    return /暖|通风|风机|空调|换气|室内机|室外机/.test(e.name)
      ? "hvac"
      : "water";
  if (code === "C06" && /消防|灭火|消火栓|雨淋阀/.test(e.name)) return "fire";
  if (code === "M07") return "cables";
  if (code === "M06") return "ground";
  if (code === "E10") return "reactive";
  return;
}

function distributionContext(
  e: EngineeringEntity,
  levels: ReadonlySet<number>,
  input?: CompositionContextEvidence,
): DeclaredContext | undefined {
  if (!levels.size || !/^(?:E0[3-9]|E1[1245]|M0[123])$/.test(e.category))
    return;
  const cabinetBay =
    e.category === "E12" &&
    e.name.match(/(\d+)\s*(?:kV|千伏)(?:出线柜|进线柜|母线设备柜)/i);
  const voltage =
    input?.voltageGrade ?? (cabinetBay ? Number(cabinetBay[1]) : undefined);
  if (!voltage || !levels.has(voltage)) return;
  const unit = /母线设备|母设间隔/.test(e.name)
    ? "母线设备间隔"
    : /主变进线/.test(e.name)
      ? "主变进线间隔"
      : /出线柜/.test(e.name)
        ? "出线间隔"
        : /接地变|消弧线圈/.test(e.name)
          ? "接地变及消弧线圈间隔"
          : undefined;
  return { purpose: "distribution", voltage, unit };
}

function declaredContexts(
  input: CompositionContextEvidence | undefined,
): DeclaredSystemEvidence[] {
  if (!input) return [];
  const declared = input.declarations.flatMap(declarationSystems);
  const candidates = declared.length
    ? declared
    : (input.deliverySystems ??
      input.deliveryAreaNames?.flatMap((name) =>
        declarationSystems({ names: [name] }),
      ) ??
      []);
  if (candidates.length < 2) return candidates;
  const unique = new Map<string, DeclaredSystemEvidence>();
  for (const context of candidates) {
    const key = JSON.stringify([
      context.purpose,
      context.voltage,
      context.unit,
    ]);
    const evidenceIds = [
      ...new Set([
        ...(unique.get(key)?.evidenceIds ?? []),
        ...context.evidenceIds,
      ]),
    ].sort();
    unique.set(key, { ...context, evidenceIds });
  }
  return [...unique]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, context]) => context);
}

function commonSystem(
  contexts: readonly DeclaredSystemEvidence[],
): DeclaredSystemEvidence | undefined {
  const first = contexts[0];
  if (
    !first ||
    !contexts.every(
      (c) => c.purpose === first.purpose && c.voltage === first.voltage,
    )
  )
    return;
  return {
    purpose: first.purpose,
    voltage: first.voltage,
    unit: contexts.every((c) => c.unit === first.unit) ? first.unit : undefined,
    evidenceIds: [...new Set(contexts.flatMap((c) => c.evidenceIds))].sort(),
  };
}

/** The construction/operations template organizes existing wholes. Categories,
 * memberships and physical roots are untouched by business mapping. */
export function assignEngineeringComposition(
  snapshot: EngineeringSnapshot,
  evidence: readonly CompositionContextEvidence[],
  declarations: readonly CompositionDeclaration[] = [],
): CompositionAssignment[] {
  const levels = new Set<number>();
  for (const d of declarations) {
    const group = d.path[1];
    if (group?.key.startsWith("distribution:"))
      levels.add(Number(group.key.slice(13)));
  }
  const facts = new Map(evidence.map((item) => [item.entityId, item])),
    entities = new Map(snapshot.entities.map((entity) => [entity.id, entity]));
  const cache = new Map<string, CompositionAssignment>(),
    visiting = new Set<string>();
  function assign(entity: EngineeringEntity): CompositionAssignment {
    const found = cache.get(entity.id);
    if (found) return found;
    if (visiting.has(entity.id)) return { entityId: entity.id, paths: [] };
    visiting.add(entity.id);
    const input = facts.get(entity.id);
    const track: SourceTrack = input?.track ?? "mixed";
    const contexts = declaredContexts(input);
    const nearest = commonSystem(contexts);
    let chosen: DeclaredContext | undefined = nearest;
    const category = compositionRole(entity);
    const hostIds = [...new Set(input?.hostEntityIds ?? [])].filter(
      (id) => id !== entity.id && entities.has(id),
    );
    const host =
      hostIds.length === 1 ? assign(entities.get(hostIds[0])!) : undefined;
    const hostPaths =
      host?.paths.filter((path) => path[0]?.key === "installation") ?? [];
    const fixedPurpose =
      categorySystemPurpose(category, entity.standardClass) ??
      (!nearest ? browsePurpose(entity) : undefined);
    if (fixedPurpose) chosen = { purpose: fixedPurpose };
    let paths: CompositionGroup[][] = [];
    const civilCode = entity.browseClass?.category ?? entity.category;
    const isCivil =
      category.startsWith("C") ||
      civilCode.startsWith("C") ||
      (track === "ifc" && civilCode === "M09") ||
      !!(
        chosen &&
        systems[chosen.purpose as Exclude<Purpose, "distribution">]?.civil
      );
    const explicitBuilding = buildingPaths(input);
    if (isCivil) {
      paths = civilPaths(
        entity,
        input,
        category,
        chosen,
        nearest,
        hostPaths,
        explicitBuilding,
      );
    } else {
      // Clear material/system roles stand on their own. An independently
      // identified cabinet may share its actual host's project context.
      if (fixedPurpose) paths = [installationPath(chosen!)];
      else if (hostPaths.length === 1) {
        paths = hostPaths;
      } else if (chosen) paths = contexts.map(installationPath);
      else {
        const distribution =
          !contexts.length && distributionContext(entity, levels, input);
        if (distribution) {
          paths = [installationPath(distribution)];
        } else if (!contexts.length && category.startsWith("E16"))
          paths = [installationPath({ purpose: "secondary" })];
        else if (explicitBuilding.length) paths = explicitBuilding;
        else if (
          !contexts.length &&
          (entity.browseClass || entity.standardClass) &&
          /^(?:M04|E17|E21)$/.test(civilCode)
        )
          paths = [installationPath({ purpose: "secondary" })];
        else if (
          !contexts.length &&
          (entity.browseClass || entity.standardClass) &&
          /^(?:E0[3-9]|E1[1245]|M0[123])$/.test(civilCode)
        )
          paths = [
            [
              installation,
              {
                key: "distribution",
                title: "配电装置",
                kind: "system",
                order: 20,
              },
            ],
          ];
        else paths = [unclassifiedPath(track, category, entity, input)];
      }
    }
    // Preserve explicit unit context under fixed-purpose systems (main bank,
    // capacitor bank, station auxiliary unit), without manufacturing identity.
    if (
      fixedPurpose &&
      chosen &&
      !isCivil &&
      nearest?.purpose === chosen.purpose &&
      contexts.every((context) => context.unit)
    )
      paths = contexts.map(installationPath);
    if (category === "E01" && !contexts.length) {
      const number = mainNumber(entity.name);
      if (number)
        paths = [
          [
            installation,
            system({ purpose: "main" }),
            { key: `main:${number}`, title: `${number}号主变`, kind: "unit" },
          ],
        ];
    }
    const unique = new Map(
      paths.map((path) => [path.map((part) => part.key).join("/"), path]),
    );
    const result = {
      entityId: entity.id,
      paths: [...unique.values()],
    };
    cache.set(entity.id, result);
    visiting.delete(entity.id);
    return result;
  }
  return snapshot.entities.map(assign);
}

/** A declared project unit may have no reliably associated products yet. It is
 * still visible as a source-backed group, with zero confirmed whole members. */
export function declaredEngineeringComposition(
  inputs: readonly (SystemDeclaration & { contextId: string })[],
): CompositionDeclaration[] {
  const result: CompositionDeclaration[] = [];
  for (const input of inputs) {
    const evidence: CompositionContextEvidence = {
      entityId: "",
      declarations: [input],
      spaces: [],
      hostEntityIds: [],
    };
    const candidates = declarationSystems(input);
    const contexts = commonSystem(candidates) ? candidates : [];
    const civilBuilding = input.names.some((name) =>
      /^(?:建构筑物|建筑物|建筑)(?:系统|工程)?$/.test(normalize(name.value)),
    );
    const buildings = civilBuilding ? buildingPaths(evidence) : [];
    for (const path of buildings.length
      ? buildings
      : contexts.map((context) =>
          systems[context.purpose as Exclude<Purpose, "distribution">]?.civil
            ? facility(context)
            : installationPath(context),
        ))
      result.push({ path, sourceContextIds: [input.contextId] });
    for (const context of contexts.filter(
      (c) => c.purpose === "main" || c.purpose === "distribution",
    )) {
      const group = system(context);
      for (const [index, title] of (context.purpose === "main"
        ? ["构架", "支架", "基础", "防火墙"]
        : ["构架", "支架", "基础"]
      ).entries())
        result.push({
          path: [
            civil,
            {
              key: `area:${group.key}`,
              title: areaTitle(group),
              kind: "area",
              order: 20,
            },
            {
              key: `area:${group.key}:${title === "基础" ? "foundation" : title === "防火墙" ? "firewall" : title}`,
              title,
              kind: "structure",
              order: index * 10,
            },
          ],
          sourceContextIds: [input.contextId],
        });
    }
  }
  return result;
}

function civilPaths(
  entity: EngineeringEntity,
  input: CompositionContextEvidence | undefined,
  category: string,
  chosen: DeclaredContext | undefined,
  nearest: DeclaredContext | undefined,
  hostPaths: CompositionGroup[][],
  explicitBuilding: CompositionGroup[][],
): CompositionGroup[][] {
  const civilCode = entity.browseClass?.category ?? entity.category;
  if (explicitBuilding.length) return explicitBuilding;
  if (
    chosen &&
    systems[chosen.purpose as Exclude<Purpose, "distribution">]?.civil
  )
    return [facility(chosen)];
  if (
    !nearest &&
    /主变(?:压器)?基础|主变油池|油池底板|油池侧壁/.test(entity.name)
  ) {
    return [structurePath(entity, "C-B2", system({ purpose: "main" }), input)];
  }
  if (category === "C-C1" || /电缆沟|沟盖板/.test(entity.name))
    return [
      [
        civil,
        { key: "cable-trenches", title: "电缆沟", kind: "facility", order: 30 },
      ],
    ];
  if (
    civilCode === "C01" ||
    ["C-C4", "C-C5"].includes(category) ||
    /围墙|围栏|道路|大门/.test(entity.name)
  )
    return [
      [
        civil,
        { key: "site-works", title: "站区性建筑", kind: "facility", order: 40 },
      ],
    ];
  const structure =
    category.startsWith("C-B") ||
    !!input?.deliveryAreaNames?.length ||
    /支架|基础|构架|桁架|防火墙/.test(entity.name) ||
    /支架|基础|构架/.test(nearest?.unit ?? "");
  const group =
    structure &&
    nearest &&
    ["main", "distribution", "reactive", "auxiliary"].includes(nearest.purpose)
      ? system(nearest)
      : hostPaths.length === 1
        ? hostPaths[0][1]
        : undefined;
  if (group?.kind === "system" && group.key !== "installation-unassigned")
    return [structurePath(entity, category, group, input)];
  return [unclassifiedPath(input?.track ?? "mixed", category, entity, input)];
}

function structurePath(
  entity: EngineeringEntity,
  category: string,
  group: CompositionGroup,
  input?: CompositionContextEvidence,
): CompositionGroup[] {
  const foundation =
    (entity.browseClass?.category ?? entity.category) === "C04" ||
    ["C-B2", "C-B3", "C-B4"].includes(category) ||
    (!["C-B1", "C-B5", "C-B6", "C-B7"].includes(category) &&
      /基础|杯口|支墩|桩|承台|筏板|垫层/.test(entity.name) &&
      !/支架|构架/.test(entity.name));
  const firewall =
    !foundation &&
    (input?.deliveryStructureNames?.some((n) => n.value === "防火墙") ||
      (category === "C-A1" && /防火墙|防火.*墙|墙.*防火/.test(entity.name)));
  const title = firewall
    ? "防火墙"
    : foundation
      ? "基础"
      : supportTitle(entity, category);
  const part = firewall ? "firewall" : foundation ? "foundation" : title;
  return [
    civil,
    {
      key: `area:${group.key}`,
      title: areaTitle(group),
      kind: "area",
      order: 20,
    },
    {
      key: `area:${group.key}:${part}`,
      title,
      kind: "structure",
      order: firewall ? 30 : foundation ? 20 : 10,
    },
  ];
}

function roomInBuilding(
  input: CompositionContextEvidence | undefined,
  candidates: CompositionContextEvidence["spaces"],
): CompositionGroup[][] | undefined {
  // A room/electrical-mechanical delivery file is not a peer building when a
  // project-level building name is available. Keep the room as a child storey.
  const room =
    candidates
      .map((space) => ({
        space,
        name:
          canonicalBuildingName(space.building.value) ||
          normalize(space.building.value),
      }))
      .find((row) => isRoomBuildingName(row.name)) ??
    [...(input?.declarations ?? [])]
      .reverse()
      .flatMap((declaration) => declaration.names)
      .map((name) => ({
        name: canonicalBuildingName(name.value) || normalize(name.value),
        evidenceId: name.evidenceId,
      }))
      .find((row) => isRoomBuildingName(row.name)) ??
    (input?.deliveryBuildingNames ?? [])
      .map((row) => ({ name: row.value, evidenceId: row.evidenceId }))
      .find((row) => isRoomBuildingName(row.name));
  if (!room) return;
  const projectBuildings = [
    ...new Map(
      (input?.availableBuildings ?? []).map((row) => [row.value, row]),
    ).values(),
  ].filter(
    (row) =>
      canonicalBuildingName(row.value) &&
      !isRoomBuildingName(canonicalBuildingName(row.value)),
  );
  const towers = projectBuildings.filter((row) =>
    /楼$/.test(canonicalBuildingName(row.value)),
  );
  const candidatesForRoom = towers.length ? towers : projectBuildings;
  const roomBuilding =
    room && candidatesForRoom.length === 1 ? candidatesForRoom[0] : undefined;
  if (room && roomBuilding)
    return [
      [
        civil,
        {
          key: `building:${keyOf(canonicalBuildingName(roomBuilding.value))}`,
          title: canonicalBuildingName(roomBuilding.value),
          kind: "building",
          order: 0,
        },
        {
          key: `room:${keyOf(room.name)}`,
          title: room.name,
          kind: "storey",
          order: 0,
        },
      ],
    ];
}
