import { loadXmlModFromFiles } from '../xmlModLoader.js';

export async function loadModFixture(text: string, path: string) {
  const files = new Map([[path, new File([text], path, { type: 'application/xml' })]]);
  const group = await loadXmlModFromFiles(path, files, undefined, undefined, { strict: true });
  if (!group) throw Error('Fixture did not produce a MOD group');
  return group;
}
