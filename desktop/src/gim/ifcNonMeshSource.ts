import { decodeIfcText, indexIfcStep } from '@gim/gim-sdk/parser';
import { ifcRepresentationEvidence } from '@gim/gim-sdk/source';
/** Only a zero-output source with an empty regional index needs a second look.
 * Keep large or unverified cases on the ordinary viewer path. */
export function nonMeshSource(input: {
  bytes: Uint8Array;
  indexedObjects: number;
  openings: readonly unknown[];
}) {
  if (
    input.indexedObjects !== 0 ||
    input.openings.length ||
    input.bytes.byteLength > 4 * 1024 * 1024
  )
    return;
  const { text } = decodeIfcText(input.bytes);
  if (!/^\s*ISO-10303-21\s*;/i.test(text) || !/ENDSEC\s*;\s*END-ISO-10303-21\s*;\s*$/i.test(text))
    return;
  return ifcRepresentationEvidence(indexIfcStep(text)).nonMesh;
}
