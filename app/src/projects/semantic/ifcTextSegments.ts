import limits from "../../../../contracts/gim-limits.json";
import { heapHeadroom, requireMemory } from "../modelMemory";

export interface IfcTextSegments {
  segments: string[];
  sourceBytes: number;
}

// Separators inside quoted strings, binary literals and comments belong to the
// current declaration. Keep the lexical state across decoder and IPC boundaries.
class StepBoundaries {
  private quote = 0;
  private comment = false;
  private previous = 0;
  private depth = 0;

  private inLiteral(code: number) {
    if (this.quote) {
      // Doubled apostrophes close and immediately reopen the same quoted span.
      if (code === this.quote) this.quote = 0;
      return true;
    }
    if (this.comment) {
      this.comment = !(this.previous === 42 && code === 47);
      this.previous = this.comment ? code : 0;
      return true;
    }
    if (this.previous === 47 && code === 42) {
      this.previous = 0;
      this.comment = true;
      return true;
    }
    this.previous = code;
    if (code !== 39 && code !== 34) return false;
    this.quote = code;
    return true;
  }

  scan(text: string) {
    let first = 0,
      last = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (this.inLiteral(code)) continue;
      if (code === 40) this.depth++;
      else if (code === 41 && this.depth) this.depth--;
      else if (code === 59 && !this.depth) {
        last = i + 1;
        if (!first) first = last;
      }
    }
    return { first, last };
  }
}

class StepSegments {
  readonly complete: string[] = [];
  private tail: string[] = [];
  private boundaries = new StepBoundaries();

  append(text: string) {
    if (!text) return;
    const { first, last } = this.boundaries.scan(text);
    if (!first) {
      this.tail.push(text);
      return;
    }
    let start = 0;
    if (this.tail.length) {
      // Even one very large legal statement is joined only once, at its end.
      this.tail.push(text.slice(0, first));
      this.complete.push(this.tail.join(""));
      this.tail = [];
      start = first;
    }
    if (last > start) this.complete.push(text.slice(start, last));
    if (last < text.length) this.tail.push(text.slice(last));
  }
  finish() {
    if (this.tail.length) this.complete.push(this.tail.join(""));
    this.tail = [];
    return this.complete;
  }
}

class InvalidEncoding extends Error {}

function decode(decoder: TextDecoder, bytes?: Uint8Array) {
  try {
    return decoder.decode(bytes, { stream: bytes !== undefined });
  } catch (error) {
    throw new InvalidEncoding(String(error));
  }
}

type ReadRange = (offset: number, length: number) => Promise<Uint8Array>;

async function decodedSegments(
  encoding: string,
  size: number,
  read: ReadRange,
  batchBytes: number,
  signal?: AbortSignal,
  systemAvailable?: number | null,
) {
  const decoder = new TextDecoder(encoding, { fatal: true });
  const result = new StepSegments();
  const initialHeap = heapHeadroom();
  let retainedUnits = 0;
  for (let offset = 0; offset < size; offset += batchBytes) {
    if (signal?.aborted) throw new DOMException("工程已关闭", "AbortError");
    const length = Math.min(batchBytes, size - offset);
    requireMemory(retainedUnits + length, systemAvailable, "IFC 分段读取");
    const bytes = await read(offset, length);
    if (signal?.aborted) throw new DOMException("工程已关闭", "AbortError");
    // Decode smaller views of this existing transport buffer. A non-ASCII
    // string then needs wide characters only in the segments containing it.
    for (let i = 0; i < bytes.length; i += limits.smallTextBytes) {
      const part = bytes.subarray(i, i + limits.smallTextBytes);
      requireMemory(part.length, heapHeadroom(), "IFC 文本解码");
      const text = decode(decoder, part);
      retainedUnits += text.length;
      // One byte per UTF-16 unit is the minimum resident string representation.
      // Wide strings and indices also consume the live heap checked above.
      requireMemory(retainedUnits, initialHeap, "IFC 语义解析");
      result.append(text);
    }
  }
  result.append(decode(decoder));
  return { segments: result.finish(), sourceBytes: size };
}

export async function readLargeIfc(
  size: number,
  read: ReadRange,
  batchBytes: number,
  signal?: AbortSignal,
  systemAvailable?: number | null,
): Promise<IfcTextSegments> {
  try {
    return await decodedSegments(
      "utf-8",
      size,
      read,
      batchBytes,
      signal,
      systemAvailable,
    );
  } catch (error) {
    if (!(error instanceof InvalidEncoding)) throw error;
    // Encoding is a property of the entire entry. Replay from byte zero, even
    // if the invalid UTF-8 sequence was found in the last transport batch.
    return decodedSegments(
      "gb18030",
      size,
      read,
      batchBytes,
      signal,
      systemAvailable,
    );
  }
}
