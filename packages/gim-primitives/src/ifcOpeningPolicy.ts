const name = "IFCRELVOIDSELEMENT";
const decoder = new TextDecoder();
const digit = (v: number) => v >= 48 && v <= 57;
const whitespace = (v: number) => v === 32 || v === 9 || v === 10 || v === 13;
type Opening = { id: number; host: number; opening: number };

// Numeric STEP geometry can contain millions of records without a single
// opening relation. Only a negative result is conclusive. A hit (even in a
// literal/comment) still requires the normal lexical scan and endpoint checks.
function mayHaveOpening(bytes: Uint8Array): boolean {
  const offset = name.indexOf("V");
  for (const v of [86, 118]) {
    let remaining = 4096;
    let i = bytes.indexOf(v, offset);
    while (i >= 0) {
      if (--remaining === 0 || matchesName(bytes, i - offset)) return true;
      i = bytes.indexOf(v, i + 1);
    }
  }
  return false;
}

function matchesName(bytes: Uint8Array, start: number): boolean {
  for (let k = 0; k < name.length; k++)
    if ((bytes[start + k] & 223) !== name.charCodeAt(k)) return false;
  return true;
}

function endQuoted(bytes: Uint8Array, start: number, end: number) {
  for (let i = start + 1; i < end; i++) {
    if (bytes[i] !== 39) continue;
    if (bytes[i + 1] !== 39) return i;
    i++;
  }
  return end;
}
function endComment(bytes: Uint8Array, start: number, end: number) {
  for (let i = start + 2; i < end; i++)
    if (bytes[i] === 42 && bytes[i + 1] === 47) return i + 1;
  return end;
}
function openingHeader(bytes: Uint8Array, start: number) {
  let p = start + 1;
  while (digit(bytes[p])) p++;
  const idEnd = p;
  while (whitespace(bytes[p])) p++;
  if (bytes[p++] !== 61) return;
  while (whitespace(bytes[p])) p++;
  if (!matchesName(bytes, p)) return;
  p += name.length;
  while (whitespace(bytes[p])) p++;
  if (bytes[p] === 40)
    return {
      id: Number(decoder.decode(bytes.subarray(start + 1, idEnd))),
      body: p + 1,
    };
}
function openingEndpoints(
  bytes: Uint8Array,
  start: number,
  end: number,
  id: number,
): Opening {
  let field = 0,
    depth = 0;
  const refs = new Map<number, number>();
  for (let p = start; p < end; p++) {
    const c = bytes[p];
    if (c === 39) p = endQuoted(bytes, p, end);
    else if (c === 47 && bytes[p + 1] === 42) p = endComment(bytes, p, end);
    else if (c === 40) depth++;
    else if (c === 41) depth--;
    else if (c === 44 && !depth) field++;
    else if (c === 35 && !depth) {
      let next = p + 1;
      while (digit(bytes[next])) next++;
      refs.set(field, Number(decoder.decode(bytes.subarray(p + 1, next))));
      p = next - 1;
    }
  }
  const host = refs.get(4),
    opening = refs.get(5);
  if (field !== 5 || !host || !opening)
    throw Error(`Invalid IFC opening relation #${id}`);
  return { id, host, opening };
}
function blankRecord(bytes: Uint8Array, start: number, end: number) {
  for (let i = start; i < end; i++)
    if (bytes[i] !== 10 && bytes[i] !== 13) bytes[i] = 32;
}
/** Operates on an owned Worker input. STEP IDs and byte offsets stay stable.
 * Quoted strings and comments are never interpreted as records. Source disk
 * bytes remain intact; only geometry's derived input loses opening relations. */
export function omitIfcOpeningRelations(
  bytes: Uint8Array,
  retainRelation: (id: number) => boolean = () => false,
  onRelation?: (relation: Opening) => void,
  onSpan?: (id: number, start: number, end: number) => void,
) {
  if (!mayHaveOpening(bytes)) return 0;
  let start = -1,
    removed = 0;
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (c === 39) i = endQuoted(bytes, i, bytes.length);
    else if (c === 47 && bytes[i + 1] === 42)
      i = endComment(bytes, i, bytes.length);
    else if (c === 35 && start < 0) start = i;
    else if (c === 59 && start >= 0) {
      const head = openingHeader(bytes, start);
      if (head) {
        onSpan?.(head.id, start, i + 1);
        if (onRelation)
          onRelation(openingEndpoints(bytes, head.body, i, head.id));
        if (!retainRelation(head.id)) {
          blankRecord(bytes, start, i + 1);
          removed++;
        }
      }
      start = -1;
    }
  }
  return removed;
}
/** Owns offsets for one mutable derived input. The first change scans STEP;
 * subsequent changes touch only relation spans, preserving byte-for-byte
 * equivalence with repeated omitIfcOpeningRelations calls and stable IDs.
 * Do not use this editor after replacing or resizing its input. */
export class IfcOpeningRelationEditor {
  private spans: Map<number, readonly [number, number]> | null = null;
  private removed = new Set<number>();
  private originals = new Map<number, Uint8Array>();

  constructor(private readonly bytes: Uint8Array) {}

  restoreOriginal(): boolean {
    for (const [start, data] of this.originals) this.bytes.set(data, start);
    const changed = this.originals.size > 0;
    this.originals.clear();
    this.removed.clear();
    return changed;
  }

  omit(ids: Iterable<number>): number {
    if (!this.spans) {
      const spans = new Map<number, readonly [number, number]>();
      omitIfcOpeningRelations(
        this.bytes,
        () => true,
        undefined,
        (id, start, end) => spans.set(id, [start, end]),
      );
      this.spans = spans;
    }
    let count = 0;
    for (const id of ids) {
      const span = this.spans.get(id);
      if (!span || this.removed.has(id)) continue;
      this.originals.set(span[0], this.bytes.slice(span[0], span[1]));
      blankRecord(this.bytes, span[0], span[1]);
      this.removed.add(id);
      count++;
    }
    return count;
  }
}
