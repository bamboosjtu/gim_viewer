import {
  materializeIfcEntity,
  scanIfcEntityBoundaries,
  type ScannedIfcEntity,
  type ScannedIfcEntityCallback,
} from "../../parser/ifcStep.js";

/** Global offsets are UTF-16 offsets. Each nonempty segment contains whole STEP statements. */
export class IfcStepSegments {
  private readonly starts: number[] = [];
  private current = 0;
  readonly length: number;
  constructor(private readonly segments: readonly string[]) {
    let length = 0;
    for (const segment of segments) {
      this.starts.push(length);
      length += segment.length;
    }
    this.length = length;
  }
  scan(visit: ScannedIfcEntityCallback) {
    let count = 0;
    for (let i = 0; i < this.segments.length; i++) {
      this.current = i;
      const base = this.starts[i];
      count += scanIfcEntityBoundaries(
        this.segments[i],
        (id, type, start, end) =>
          visit(id, type, base + start, end < 0 ? end : base + end),
      );
    }
    return count;
  }
  private locate(offset: number) {
    const current = this.current;
    if (
      offset >= this.starts[current] &&
      offset < this.starts[current] + this.segments[current].length
    )
      return current;
    let low = 0,
      high = this.starts.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (this.starts[mid] <= offset) low = mid + 1;
      else high = mid;
    }
    this.current = low - 1;
    return this.current;
  }
  materialize(entity: ScannedIfcEntity) {
    const index = this.locate(entity.bodyStart),
      base = this.starts[index];
    return materializeIfcEntity(this.segments[index], {
      ...entity,
      bodyStart: entity.bodyStart - base,
      bodyEnd: entity.bodyEnd < 0 ? entity.bodyEnd : entity.bodyEnd - base,
    });
  }
  tokenAt(pattern: RegExp, offset: number) {
    const index = this.locate(offset);
    pattern.lastIndex = offset - this.starts[index];
    return pattern.exec(this.segments[index]);
  }
}

export type IfcModelText = string | IfcStepSegments;

export function scanModelText(
  text: IfcModelText,
  visit: ScannedIfcEntityCallback,
) {
  return typeof text === "string"
    ? scanIfcEntityBoundaries(text, visit)
    : text.scan(visit);
}
export function materializeModelEntity(
  text: IfcModelText,
  entity: ScannedIfcEntity,
) {
  return typeof text === "string"
    ? materializeIfcEntity(text, entity)
    : text.materialize(entity);
}
export function matchModelToken(
  text: IfcModelText,
  pattern: RegExp,
  offset: number,
) {
  if (typeof text !== "string") return text.tokenAt(pattern, offset);
  pattern.lastIndex = offset;
  return pattern.exec(text);
}
