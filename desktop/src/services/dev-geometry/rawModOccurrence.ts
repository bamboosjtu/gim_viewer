import type { SourceMatrixPolicy } from '@gim/gim-sdk/parser';
import type { Group } from 'three';
import { stationModAppearance } from '../../geometry-compiler/stationModAppearance.js';
import {
  compileGeometrySource,
  placeGeometrySource,
  identityPlacement,
} from '@gim/gim-sdk/geometry';
import {
  parseXmlMod,
  readDomXmlMod,
  type XmlModDocument,
} from '../../gim/geometry/xmlModParser.js';
import { projectXmlMod } from '../../gim/geometry/xmlModDocument.js';
import { geometryBatchToGroup } from '../../geometry-compiler/geometryBatch.js';
import { applyPhmColorOverride, colorToMaterial } from '../../geometry-compiler/xmlModGeometry.js';
import {
  loadXmlModFromFiles,
  XML_MOD_GEOMETRY_DIAGNOSTICS_KEY,
} from '../../geometry-compiler/xmlModLoader.js';
import type { DiscoveredModGeometry } from './modGeometryDiscovery.js';

/** Raw inspection uses local SDK buffers for standard solids. Composite/compatibility documents keep their browser evaluator. */
export async function readStandardMod(
  file: File,
  path: string,
  sourceVersion: string,
  policy?: SourceMatrixPolicy,
) {
  const raw = readDomXmlMod(await file.text(), path, policy?.mode ?? 'auto', policy?.inherited);
  const doc = projectXmlMod(raw);
  if (
    !doc.entities.length ||
    doc.status !== 'ok' ||
    doc.entities.some(
      (e) =>
        e.primitive.type !== 'Standard' ||
        ['Wire', 'CurveCable', 'Cable'].includes(e.primitive.canonical.kind),
    ) ||
    doc.diagnostics.some((d) => d.code === 'confirmed-compatibility')
  )
    return { doc };
  let source;
  try {
    source = compileGeometrySource({ format: 'xml-mod', sourceVersion, document: raw }, { lod: 2 });
  } catch (error) {
    return { doc, fallback: String(error) };
  }
  if (source.objects.some((o) => o.availability !== 'available')) return { doc };
  const sourceColors = new Map(doc.entities.map((e) => [e.id, e.color]));
  return {
    doc,
    place(geo: DiscoveredModGeometry, rootPath: string) {
      const display = stationModAppearance(doc, geo.phmColor, geo.phmColorMaxA, geo.standardPaint);
      const colors =
        display.doc === doc
          ? sourceColors
          : new Map(display.doc.entities.map((e) => [e.id, e.color]));
      const batch = placeGeometrySource(source, [
        {
          rootOccurrence: geo.rootOccurrence ?? rootPath,
          assemblyPath: geo.assemblyPath ?? '',
          referencePath: geo.referencePath ?? geo.instanceKey,
          localToParent: geo.placementTransformMatrix ?? identityPlacement,
        },
      ]);
      const group = geometryBatchToGroup(batch, (p) =>
        colorToMaterial(colors.get(p.address.entityId!), display.doc.colorMaxA),
      );
      group.name = 'xml-mod:' + path;
      group.userData.modPath = path;
      const unavailable = batch.objects.some((o) => o.availability === 'unavailable');
      group.userData[XML_MOD_GEOMETRY_DIAGNOSTICS_KEY] = {
        status: unavailable ? 'unsupported' : group.children.length ? 'renderable' : 'empty',
        ...(unavailable
          ? {
              sourceDiagnostics: [
                {
                  kind: 'invalid-source-matrix',
                  path,
                  field: 'TransformMatrix',
                  lines: [],
                  values: [],
                },
              ],
            }
          : {}),
        entityCount: doc.declaredEntityCount,
        renderableEntityCount: group.children.length,
        malformedEntityCount: 0,
        unsupportedEntityCount: 0,
        unsupportedPrimitiveTypeCounts: {},
      };
      applyPhmColorOverride(group, display.phm, geo.phmColorMaxA);
      return group;
    },
  };
}

interface BrowserMod {
  doc?: XmlModDocument;
  place?: (geo: DiscoveredModGeometry, rootPath: string) => Group;
  fallback?: string;
  failure?: string;
}

/** Share the retry per source, including a failed retry. The host parser keeps the same XML guards. */
export async function prepareBrowserMod(
  file: File,
  path: string,
  version: string,
  current: () => boolean,
  policy?: SourceMatrixPolicy,
): Promise<BrowserMod> {
  try {
    return await readStandardMod(file, path, version, policy);
  } catch (error) {
    const fallback = String(error);
    if (!current()) return { fallback };
    if (error instanceof Error && 'code' in error && error.code === 'invalid-xml')
      return { failure: `${path}：${error.message}` };
    try {
      return { doc: parseXmlMod(await file.text(), path, policy), fallback };
    } catch (hostError) {
      return {
        failure: `${path}：G0 读取失败（${fallback}），宿主读取失败（${String(hostError)}）。`,
      };
    }
  }
}

export async function placeBrowserMod(
  prepared: BrowserMod | undefined,
  geo: DiscoveredModGeometry,
  files: Map<string, File>,
  rootPath: string,
): Promise<{ group: Group | null; failure?: string }> {
  if (prepared?.failure) return { group: null, failure: prepared.failure };
  if (prepared?.place) return { group: prepared.place(geo, rootPath) };
  const group = await loadXmlModFromFiles(geo.modPath, files, geo.phmColor, geo.phmColorMaxA, {
    document: prepared?.doc,
    standardPaint: geo.standardPaint,
  });
  if (prepared?.fallback) {
    const detail = `${geo.modPath}：G0 失败（${prepared.fallback}）`;
    if (!group) return { group: null, failure: detail + '，宿主无法生成几何。' };
    group.userData.modFallbackDetail = detail + '，已使用宿主回退。';
  }
  return { group };
}
