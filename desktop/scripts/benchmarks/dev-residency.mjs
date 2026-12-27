import { digest, sha } from './evidence.mjs';

const version = 'dev-residency-v1';
const decisions = ['explicit', 'base', 'pressure', 'outside', 'projected', 'unknown'];

// Only digests and levels leave the controller. Root IDs are scoped to the
// input, so rows from another source can never be joined by display name.
export async function readDevResidency(readPage, evidence) {
  const source = evidence.sourceSha256;
  const rows = [];
  const ids = new Set();
  const templates = new Map();
  let remaining, omitted;
  do {
    const page = await readPage();
    if (
      !page ||
      !Array.isArray(page.rows) ||
      page.rows.length > 512 ||
      !Number.isSafeInteger(page.remaining) ||
      page.remaining < 0 ||
      !Number.isSafeInteger(page.omitted) ||
      page.omitted < 0 ||
      (page.remaining && !page.rows.length) ||
      rows.length + page.rows.length + page.remaining > 65536 ||
      rows.length + page.rows.length + page.remaining + page.omitted !== evidence.geometry.roots ||
      (omitted !== undefined && page.omitted !== omitted)
    )
      throw Error('invalid-residency-page');
    for (const [key, text, decision] of page.rows) {
      const [id, lod, parts] = JSON.parse(text);
      if (
        typeof id !== 'string' ||
        !id ||
        ids.has(id) ||
        typeof key !== 'string' ||
        !key ||
        ![0, 1, 2].includes(lod) ||
        !Array.isArray(parts)
      )
        throw Error('invalid-residency-row');
      ids.add(id);
      if (!templates.has(key)) templates.set(key, digest([source, key]));
      rows.push({
        root: digest([source, id]),
        lod,
        template: templates.get(key),
        structure: digest(parts),
        decision: decisions.includes(decision) ? decision : 'unknown',
      });
    }
    ({ remaining, omitted } = page);
  } while (remaining);
  return {
    version,
    source,
    omitted,
    roots: evidence.geometry.roots,
    fingerprint: evidence.geometryStructuralFingerprint,
    rows,
  };
}

function index(detail) {
  if (
    detail.version !== version ||
    !sha(detail.source) ||
    !sha(detail.fingerprint) ||
    detail.omitted !== 0 ||
    !Array.isArray(detail.rows) ||
    detail.rows.length !== detail.roots ||
    detail.roots > 65536
  )
    throw Error('incomplete-residency');
  const rows = new Map();
  for (const row of detail.rows) {
    if (
      !sha(row.root) ||
      !sha(row.structure) ||
      !sha(row.template) ||
      ![0, 1, 2].includes(row.lod) ||
      !decisions.includes(row.decision) ||
      rows.has(row.root)
    )
      throw Error('invalid-residency-row');
    rows.set(row.root, row);
  }
  return rows;
}

export function compareResidency(before, after) {
  const left = index(before),
    right = index(after);
  if (before.source !== after.source) throw Error('residency-source-mismatch');
  const changes = [];
  const counts = { added: 0, removed: 0, level: 0, template: 0, structure: 0 };
  for (const root of new Set([...left.keys(), ...right.keys()])) {
    const a = left.get(root),
      b = right.get(root);
    let reason;
    if (!a) reason = 'added';
    else if (!b) reason = 'removed';
    else if (a.lod !== b.lod) reason = 'level';
    else if (a.template !== b.template) reason = 'template';
    else if (a.structure !== b.structure) reason = 'structure';
    else continue;
    counts[reason]++;
    changes.push({
      root,
      reason,
      from: a?.lod ?? null,
      to: b?.lod ?? null,
      was: a?.decision,
      now: b?.decision,
    });
  }
  return { fingerprintEqual: before.fingerprint === after.fingerprint, counts, changes };
}
