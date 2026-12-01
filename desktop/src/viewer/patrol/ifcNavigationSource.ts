import { inspectDoorCandidate, type DoorDescriptor } from '@gim/patrol-core/doors';
import type { ObjectFineResult } from '../ifcObjectFineData.js';
import { type MappedDoorLeaf } from '@gim/patrol-core/doors';
import type { DoorMotionDescriptor } from '@gim/patrol-core/doors';
import { IFCPRODUCT, IFCRELFILLSELEMENT, type IfcAPI } from 'web-ifc';
import { Box3, Matrix4, Vector3 } from 'three';
import type { RegionalIndex } from '../ifcRegionalData.js';
import { extractIfcObjectFine } from '../ifcObjectFineData.js';

export interface NavigationProduct {
  expressId: number;
  globalId: string;
  type: string;
  label: string;
  bounds: number[];
  door?: DoorMotionDescriptor;
  leaves?: MappedDoorLeaf[];
  allPartsMovable?: boolean;
  doorDescriptor?: DoorDescriptor;
  preparedDoor?: ObjectFineResult;
  openingHost?: number;
  windowRole?: 'window' | 'window-frame' | 'window-host';
}
export interface IfcNavigationCatalog {
  products: NavigationProduct[];
  unknown: string[];
}

/** Join fills and voids within this model. Ambiguous links cannot select a host wall. */
function openingHosts(api: IfcAPI, model: number, index: RegionalIndex) {
  const byDoor = new Map<number, number>();
  if (!index.openingRelations.length) return byDoor;
  const byOpening = new Map<number, number>();
  function record(map: Map<number, number>, key: number, value: number) {
    map.set(key, map.has(key) && map.get(key) !== value ? 0 : value);
  }
  for (const { opening, host } of index.openingRelations) record(byOpening, opening, host);
  const ids = api.GetLineIDsWithType(model, IFCRELFILLSELEMENT);
  try {
    for (let i = 0; i < ids.size(); i++) {
      try {
        const fill = api.GetLine(model, ids.get(i), false) as
          | {
              RelatingOpeningElement?: { value: number };
              RelatedBuildingElement?: { value: number };
            }
          | undefined;
        const opening = fill?.RelatingOpeningElement?.value;
        const host = opening === undefined ? undefined : byOpening.get(opening);
        const element = fill?.RelatedBuildingElement?.value;
        if (element !== undefined && Number.isSafeInteger(element))
          record(byDoor, element, host ?? 0);
      } catch {
        // An unreadable fill cannot associate a wall with this door.
      }
    }
  } finally {
    (ids as unknown as { delete?: () => void }).delete?.();
  }
  return byDoor;
}

function fileCenter(bounds: Iterable<number[]>) {
  const fileBounds = new Box3();
  for (const b of bounds) {
    fileBounds.expandByPoint(new Vector3().fromArray(b));
    fileBounds.expandByPoint(new Vector3().fromArray(b, 3));
  }
  return fileBounds.getCenter(new Vector3()).applyAxisAngle(new Vector3(1, 0, 0), Math.PI / 2);
}

/** The display index can omit products. Establish the expected physical source set from the original model. */
export function navigationCatalog(
  api: IfcAPI,
  model: number,
  index: RegionalIndex,
): IfcNavigationCatalog {
  const bounds = new Map(index.objects.map((o) => [o.expressId, o.bounds]));
  const center = fileCenter(bounds.values());
  const hosts = openingHosts(api, model, index);
  const windowHosts = new Set<number>();
  const ids = api.GetLineIDsWithType(model, IFCPRODUCT, true),
    products: NavigationProduct[] = [],
    unknown: string[] = [];
  try {
    for (let i = 0; i < ids.size(); i++) {
      const id = ids.get(i);
      try {
        const line = api.GetLine(model, id, false) as {
          type: number;
          Representation?: { value: number };
          GlobalId?: { value: string };
          Name?: { value: string };
          ObjectType?: { value: string };
        };
        const type = api.GetNameFromTypeCode(line.type).toUpperCase();
        if (
          !line.Representation ||
          /^(IFCOPENING(ELEMENT|STANDARDCASE)|IFCSPACE|IFCANNOTATION|IFCVIRTUALELEMENT|IFCSPATIALZONE|IFCGRID)$/.test(
            type,
          )
        )
          continue;
        const globalId = String(line.GlobalId?.value ?? '');
        let evaluated: ReturnType<typeof extractIfcObjectFine> | undefined;
        const read = () => (evaluated ??= extractIfcObjectFine(api, model, id, globalId));
        const box = bounds.get(id) ?? meshBounds(read());
        if (!globalId || box.length !== 6 || !box.every(Number.isFinite))
          throw Error('来源身份或范围未知');
        const label = [line.Name?.value, line.ObjectType?.value].filter(Boolean).join(' ');
        const candidate = inspectDoorCandidate(
          type,
          String(line.Name?.value ?? ''),
          id,
          globalId,
          read,
          center,
          String(line.ObjectType?.value ?? ''),
        );
        const windowRole = windowDisplayRole(type, label);
        const openingHost =
          windowRole || candidate?.leaves?.length ? hosts.get(id) || undefined : undefined;
        if (windowRole && openingHost) windowHosts.add(openingHost);
        products.push({
          expressId: id,
          globalId,
          type,
          label,
          bounds: box,
          leaves: candidate?.leaves,
          allPartsMovable: candidate?.allPartsMovable,
          doorDescriptor: candidate?.descriptor,
          preparedDoor: candidate?.mesh,
          openingHost,
          windowRole,
        });
      } catch {
        unknown.push(String(id));
      }
    }
  } finally {
    (ids as unknown as { delete?: () => void }).delete?.();
  }
  for (const product of products) {
    if (windowHosts.has(product.expressId) && !product.preparedDoor && !product.windowRole)
      product.windowRole = 'window-host';
  }
  return { products, unknown };
}

function windowDisplayRole(type: string, label: string) {
  const isWindow =
    /^IFCWINDOW(?:STANDARDCASE)?$/.test(type) ||
    (type === 'IFCBUILDINGELEMENTPROXY' &&
      /建筑窗定位|建筑窗|PBArchWindow|\bwindow\b/i.test(label) &&
      !/窗洞|窗框/.test(label));
  return isWindow ? (/百叶|louv[er]/i.test(label) ? 'window-frame' : 'window') : undefined;
}
function meshBounds(mesh: ObjectFineResult) {
  const extent = new Box3(),
    point = new Vector3();
  for (const part of mesh.parts) {
    const matrix = new Matrix4().fromArray(part.matrix);
    for (const index of part.indices)
      extent.expandByPoint(point.fromArray(part.vertices, index * 6).applyMatrix4(matrix));
  }
  if (extent.isEmpty()) throw Error('无可用空间范围');
  return [...extent.min.toArray(), ...extent.max.toArray()];
}
