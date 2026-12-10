import {
  paintChannels,
  stationColorMode,
  stationPartPaint,
  type StationPaint,
} from '@gim/gim-primitives/geometry/stationPalette.js';
import type { XmlModDocument } from '../gim/geometry/xmlModDocument.js';
import type { XmlModColor } from '../gim/geometry/ir.js';

export function stationModAppearance(
  doc: XmlModDocument,
  phm?: XmlModColor,
  maxA?: number,
  assembly?: StationPaint,
) {
  if (stationColorMode() !== 'standard') return { doc, phm };
  // Resolve the effective material before batching. Different parts sharing a source RGB may have different roles.
  const scale = (doc.colorMaxA ?? 100) > 100 ? 255 : 100;
  const sourceScale = (maxA ?? phm?.a ?? 100) > 100 ? 255 : 100;
  const fallback = phm && { ...phm, a: (phm.a * scale) / sourceScale };
  let changed = false;
  const entities = doc.entities.map((entity) => {
    if (entity.imageTexture) {
      changed = true;
      return fallback ? { ...entity, color: fallback } : entity;
    }
    const primitive = entity.primitive;
    const local = stationPartPaint(
      entity.sourceAttributes ?? {},
      primitive.type === 'Standard' ? primitive.canonical.kind : primitive.type,
    );
    const paint = local === null ? undefined : (local ?? assembly);
    if (paint) {
      changed = true;
      return {
        ...entity,
        color: { ...paintChannels(paint), a: paint.opacity * scale },
        standardColor: true as const,
      };
    }
    return fallback ? { ...entity, color: fallback } : entity;
  });
  return changed ? { doc: { ...doc, entities, colorMaxA: scale }, phm: undefined } : { doc, phm };
}
