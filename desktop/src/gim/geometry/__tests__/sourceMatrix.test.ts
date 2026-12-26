import { expect, it } from 'vitest';
import { parseXmlMod } from '../xmlModParser.js';
import { parseWorkerXmlMod } from '../xmlModWorkerParser.js';
import { readDomXmlMod } from '../xmlModParser.js';

const rotation = '0,-1,0,0,1,0,0,0,0,0,1,0,0,0,0,1';
const turned = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const row = '1,0,0,7,0,1,0,8,0,0,1,9,0,0,0,1';
const entity = (id: number, m: string) =>
  '<Entity ID="' +
  id +
  '"><Cuboid L="2" W="3" H="4"/><TransformMatrix Value="' +
  m +
  '"/></Entity>';
const xml = (extra = '') =>
  '<Device><Entities>' + entity(1, rotation) + extra + '</Entities></Device>';

it('uses consistent local evidence across DOM and worker and preserves source spelling', () => {
  const text = xml(entity(2, row));
  const doc = parseWorkerXmlMod(text, 'MOD/body.mod');
  expect(doc).toEqual(parseXmlMod(text, 'MOD/body.mod'));
  expect(doc.entities[0].transformMatrix).toEqual(turned);
  expect(doc.entities[1].transformMatrix.slice(12, 15)).toEqual([7, 8, 9]);
  expect(readDomXmlMod(text, 'MOD/body.mod', 'auto').entities[1].rawTransformMatrix).toBe(row);
});
it('inherits the project layout in a pure rotation file without leaking across sessions', () => {
  const policy = { inherited: 'a3-21-example' } as const;
  const doc = parseWorkerXmlMod(xml(), 'part.mod', undefined, policy);
  expect(doc).toEqual(parseXmlMod(xml(), 'part.mod', policy));
  expect(doc.entities[0].transformMatrix).toEqual(turned);
  expect(parseWorkerXmlMod(xml(), 'part.mod').entities[0].transformMatrix.join(',')).toBe(rotation);
});
