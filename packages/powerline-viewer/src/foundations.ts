import {
  compileSelectedLineAssembly,
  identityPlacement,
  selectedFoundationParts,
  type SelectedSolid,
} from "@gim/gim-sdk/geometry";
import type { parseKeyValue } from "@gim/gim-sdk/parser";
type KeyValueModFile = ReturnType<typeof parseKeyValue>;
type Footing = Extract<KeyValueModFile, { type: string }>;
type Extra = Extract<Footing, { signature: "foundation" }>;
type XY = [number, number];
type XYZ = [number, number, number];

const at = (x: number, y: number, z: number) => [
  ...identityPlacement.slice(0, 12),
  x,
  y,
  z,
  1,
];
function lean(h: number, x = 0, y = 0): XY {
  if (Math.max(Math.abs(x), Math.abs(y)) >= 90) throw Error("基础倾角越界");
  return [x, y].map((a) => -h * Math.tan((a * Math.PI) / 180)) as XY;
}
class Model {
  solids: SelectedSolid[] = [];
  missing: string[] = [];
  add(shape: SelectedSolid["shape"], placement: number[]) {
    if (this.solids.length >= 4096) throw Error("基础构件超限");
    this.solids.push({
      key: "footing/" + this.solids.length,
      shape,
      placement,
      quality: "preview-only",
    });
  }
  box(
    w: number,
    l: number,
    h: number,
    depth: number,
    xy: XY = [0, 0],
    top: XY = [w, l],
    shift: XY = [0, 0],
  ) {
    if (!(Math.min(w, l, h, ...top) > 0)) throw Error("无效基础尺寸");
    this.add(
      {
        kind: "OffsetRectangularTable",
        bottomLength: w,
        bottomWidth: l,
        topLength: top[0],
        topWidth: top[1],
        height: h,
        offsetX: shift[0],
        offsetY: shift[1],
      },
      at(...xy, -depth - h),
    );
  }
  round(
    d: number,
    h: number,
    depth: number,
    xy: XY = [0, 0],
    top = d,
    shift: XY = [0, 0],
  ) {
    if (!(Math.min(d, h, top) > 0)) throw Error("无效桩径或高度");
    this.add(
      {
        kind: "EccentricTruncatedCone",
        bottomRadius: d / 2,
        topRadius: top / 2,
        height: h,
        offsetX: shift[0],
        offsetY: shift[1],
      },
      at(...xy, -depth - h),
    );
  }
  tube(d: number, t: number, h: number, depth: number) {
    if (!(t > 0 && d > 2 * t && h > 0)) throw Error("无效壁厚");
    this.add(
      {
        family: "profile",
        kind: "CircularGasket",
        outer: d / 2,
        inner: d / 2 - t,
        height: h,
        angle: 2 * Math.PI,
      },
      at(0, 0, -depth - h),
    );
  }
  post(w: number, h: number, shift: XY, circle = false) {
    const back: XY = [-shift[0], -shift[1]];
    if (circle) this.round(w, h, 0, shift, w, back);
    else this.box(w, w, h, 0, shift, [w, w], back);
  }
  brace(a: XYZ, b: XYZ, w: number) {
    if (!(w > 0)) throw Error("支架截面缺失");
    const delta = b.map((v, i) => v - a[i]);
    if (!delta[2]) throw Error("支架层高无效");
    this.add({ kind: "Cuboid", length: w, width: w, height: 1 }, [
      1,
      0,
      0,
      0,
      0,
      1,
      0,
      0,
      ...delta,
      0,
      ...a,
      1,
    ]);
  }
}
function piles(m: Model, v: Extract<Footing, { H1: number }>) {
  const c = v.pileCap;
  if (!v.D || (c && c.positions.length > 512))
    throw Error("桩组参数不全或超限");
  if (c) {
    m.post(c.b!, v.H1, [0, 0], c.cs === 0);
    m.box(c.B1!, c.L1!, v.H2, v.H1, [-v.e1!, -v.e2!]);
  }
  const profile = {
    shaftToRimMm: c ? v.H3 : v.H1,
    flareHeightMm: c ? v.H4 : v.H2,
    rimHeightMm: c ? v.H5! : v.H3,
    toeDepthMm: c ? v.H6! : v.H4,
    shaftDiameterMm: v.d,
    baseDiameterMm: v.D,
  };
  const points: XYZ[] = c?.positions ?? [[0, 0, 0]];
  const result = selectedFoundationParts({
    piles: points.map((topMm, i) => ({ key: "pile/" + i, topMm, profile })),
  });
  m.solids.push(...result.solids);
  m.missing.push(
    ...result.missing.filter((k) => !k.endsWith(":rounded-toe-profile")),
  );
  // The contour does not define a curvature. Approximate a rounded toe with rings.
  const toe = profile.toeDepthMm;
  if (toe > 0)
    for (const [x, y, z] of points) {
      const diameter = (n: number) => v.D! * Math.sqrt(1 - (n / 6) ** 2);
      for (let i = 0; i < 6; i++)
        m.round(
          Math.max(0.01, diameter(i + 1)),
          toe / 6,
          profile.shaftToRimMm - z + (i * toe) / 6,
          [x, y],
          diameter(i),
        );
    }
}
function rock(m: Model, { dimensions: v, table, positions }: Extra) {
  const { H1, H2, H3, d, D, e1, e2, B, L } = v;
  switch (table) {
    case 30:
    case 31: {
      return anchoredPiles(m, v, table, positions);
    }
    case 33: {
      m.box(B, L, H1, 0);
      const [x, y] = lean(H2, v.α1, v.α2);
      m.round(D, H2, H1, [e1 + x, e2 + y], d, [-x, -y]);
      return;
    }
    default: {
      const offset = table === 34 ? lean(H1, v.α1, v.α2) : ([0, 0] as XY);
      m.post(d, H1, offset, true);
      if (H2) m.round(D, H2, H1, offset, d);
      if (H3) m.round(D, H3, H1 + H2, offset);
    }
  }
}
function plates(m: Model, { table, dimensions: v }: Extra) {
  const { H1, H2, H3, H4, b, D, t, B1, B2, L1, L2, b1, b2 } = v;
  if (table === 39) {
    m.box(B1, L1, H2, H1);
    for (const i of [-1, 1]) {
      if (H3 > 0) {
        m.box(b2, L1, H3, H1 - H3, [(i * B2) / 2, 0]);
        m.box(B1, b2, H3, H1 - H3, [0, (i * L2) / 2]);
      }
      for (const j of [-1, 1])
        m.box(b1, b1, H1, 0, [(i * B2) / 2, (j * L2) / 2]);
    }
    return;
  }
  const tilt = table === 37 ? lean(H1, v.α1, v.α2) : ([0, 0] as XY);
  m.post(b, H1, tilt);
  m.box(B1, L1, H2, H1, tilt);
  m.box(B2, L2, H3, H1 + H2, tilt);
  if (table === 38) m.tube(D, t, H4, H1 + H2 + H3);
}
function sleeves(m: Model, { table, dimensions: v }: Extra) {
  const { H1, H2, H3, H4, d, t, D, B, B1, B2, D1, D2 } = v;
  m.tube(d, t, H1, 0);
  if (!H2) return;
  if (table === 40) {
    if (D) m.round(D, H2, 0);
    else m.box(B, B, H2, 0);
    return;
  }
  const z = (H3 ?? 0) + (H4 ?? 0);
  if (D1 && D2) {
    m.round(D1, H2, z);
    if (H3) m.round(D2, H3, H4 ?? 0, undefined, d + 2 * t);
  } else if (B1 && B2) {
    m.box(B1, B1, H2, z);
    if (H3) m.box(B2, B2, H3, H4 ?? 0, undefined, [d + 2 * t, d + 2 * t]);
  } else m.missing.push("collar");
}
function prefab(m: Model, { dimensions: v, table }: Extra) {
  const { D, d, H1, H2, H3, B1, B2, L1, L2, B, H, L } = v;
  m.round(D ?? d, H1, 0);
  m.box(B2, L2, H2, H1, [0, 0], [B1, L1]);
  if (table === 42) m.box(B2, L2, H3, H1 + H2);
  else if (B && H && L) m.box(B, L, H, H1 - H3 - H / 2, [(d + B) / 2, 0]);
}
function rack(m: Model, { dimensions: v, table, raw }: Extra) {
  const { H1, H2, H3, B1, B2, L2, b1, b2, n1 } = v;
  const steel = table === 44;
  const z = H1 + H2;
  rackBase(m, v, steel);
  const width = (s: string) => Number(s?.match(/[0-9.]+/)?.[0]);
  for (const i of [-1, 1]) {
    m.box(B1, steel ? b2 : b1, H3, z, [0, (i * L2) / 2]);
    for (const j of [-1, 1]) {
      const pt = (f: number): XYZ => [
        (i * B2 * f) / 2,
        (j * L2) / 2,
        -z + H2 * (1 - f),
      ];
      m.brace(pt(1), pt(0), width(raw.S1));
      if (!steel) continue;
      let h = 0;
      for (let k = 1; k <= n1; k++) {
        const a = pt(1 - h / H2);
        h += v["HX" + k];
        const b = pt(1 - h / H2);
        b[0] *= -1;
        m.brace(a, b, width(raw.S2));
      }
      if (Math.abs(h - H2) > 0.01) m.missing.push("layer-height");
    }
  }
}
function stepped(m: Model, v: Extract<Footing, { steps: unknown }>) {
  if (v.steps.length > 1024) throw Error("台阶数超限");
  const xy = lean(v.H!, v.slopeX, v.slopeY);
  m.post(v.b!, v.H!, xy);
  let h = v.H!;
  for (const step of v.steps) {
    m.box(step.B!, step.L!, step.H!, h, xy);
    h += step.H!;
  }
}
export function compileFooting(path: string, v: Footing) {
  const model = new Model();
  const notes = v.diagnostics ?? [];
  if (notes.length) model.missing.push(...notes.map((n) => n.reason));
  if (!notes.length) {
    if ("steps" in v) stepped(model, v);
    else if ("H1" in v) piles(model, v);
    else if (v.table <= 34) rock(model, v);
    else if (v.table <= 39) plates(model, v);
    else if (v.table <= 41) sleeves(model, v);
    else if (v.table <= 43) prefab(model, v);
    else rack(model, v);
  }
  return compileSelectedLineAssembly(
    path,
    "session",
    {
      selectionKey: v.type,
      sections: [],
      confirmed: !model.missing.length,
      solids: model.solids,
      missing: model.missing,
    },
    1,
  );
}

function anchoredPiles(
  m: Model,
  v: Extra["dimensions"],
  table: number,
  positions: XYZ[],
) {
  const { B1, L1, b, cs, H1, H2, H3, d, e1, e2 } = v;
  if (positions.length > 1024) throw Error("桩组超限");
  const cap = table === 31;
  if (cap) m.post(b, H1, [0, 0], cs === 0);
  m.box(B1, L1, cap ? H2 : H1, cap ? H1 : 0, cap ? [-e1, -e2] : [0, 0]);
  for (const [x, y, z] of positions) m.round(d, cap ? H3 : H2, -z, [x, y]);
}

function rackBase(m: Model, v: Extra["dimensions"], steel: boolean) {
  const { H1, H2, H3, H4, H5, B1, L1, b1, b2, b3, n1, n2 } = v;
  const count = steel ? n2 : n1;
  const w = steel ? b1 : b2;
  const z = H1 + H2;
  if (count > 1024 || n1 > 256) throw Error("支架构件超限");
  for (let i = 0; i < count; i++) {
    const x = count === 1 ? 0 : (B1 - w) * (i / (count - 1) - 0.5);
    m.box(w, L1, H4, z + H3, [x, 0]);
    if (!steel) {
      for (const sign of [-1, 1])
        m.box(b3, b3, H5, z + H3 + H4, [x + (sign * (w - b3)) / 2, 0]);
    }
  }
}
