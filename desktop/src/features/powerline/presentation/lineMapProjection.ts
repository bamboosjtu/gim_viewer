import { extractLineMapWithResolver, isLineMapDataValid } from '../../../gim/lineMapData.js';
/** Domain extraction and renderability are computed once, outside DOM views. */
export function buildLineMapProjection(...input: Parameters<typeof extractLineMapWithResolver>) {
  const { mapData, wireTower } = extractLineMapWithResolver(...input);
  return { mapData, wireTower, renderable: isLineMapDataValid(mapData) };
}
