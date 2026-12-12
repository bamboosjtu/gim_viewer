import { hasImageTexture } from "../imageTextureReference";
import { afterEach, expect, it, vi } from "vitest";
import table from "../geometry/stationPalette.json";
import {
  beginStationColors,
  savedStationColorMode,
  saveStationColorMode,
  stationColorMode,
  stationPaint,
  stationPaletteCacheSuffix,
} from "../geometry/stationPalette";
import { stationIfcMesh } from "../geometry/ifcStationPalette";

afterEach(() => {
  beginStationColors("original");
  vi.unstubAllGlobals();
});
it("uses the explicitly associated IFC system and preserves a pump with conflicting assignments", () => {
  const rows: Record<number, object> = {
    1: { type: 10 },
    2: { type: 10 },
    3: { type: 10 },
    4: { type: 11, Name: { value: "消防系统" } },
    5: { type: 11, PredefinedType: { value: "DRAINAGE" } },
    20: {
      RelatingGroup: { value: 4 },
      RelatedObjects: [{ value: 1 }, { value: 2 }],
    },
    21: { RelatingGroup: { value: 5 }, RelatedObjects: [{ value: 2 }] },
  };
  const api = {
    GetLine: (_m: number, id: number) => rows[id],
    GetNameFromTypeCode: (code: number) =>
      code === 10 ? "IFCPUMP" : "IFCDISTRIBUTIONSYSTEM",
    GetTypeCodeFromName: (name: string) =>
      name === "IFCRELASSIGNSTOGROUP" ? 99 : 0,
    GetLineIDsWithType: (_m: number, t: number) => {
      const keys = t === 99 ? [20, 21] : [];
      return { size: () => keys.length, get: (i: number) => keys[i] };
    },
  };
  const red = { x: 204 / 255, y: 6 / 255, z: 5 / 255, w: 1 },
    source = { x: 0.5, y: 0.3, z: 0.2, w: 1 };
  const flat = {
    expressID: 1,
    geometries: {
      size: () => 1,
      get: () => ({ geometryExpressID: 77, color: source }),
    },
    delete() {},
  };
  beginStationColors("standard");
  expect(stationIfcMesh(api, 0, flat).geometries.get(0).color).toEqual(red);
  for (const expressID of [2, 3])
    expect(
      stationIfcMesh(api, 0, { ...flat, expressID }).geometries.get(0).color,
    ).toBe(source);
});
it("resolves the printed RGB bytes, opacity, component qualifiers and allowed variants", () => {
  expect(stationPaint(["绝缘子|MOD"])).toEqual({ hex: 0x5b3a29, opacity: 1 });
  expect(stationPaint(["户外箱体"])).toEqual({ hex: 0x8a9597, opacity: 0.4 });
  expect(
    ["A", "B", "C", "N"].map((p) => stationPaint([p + "相母线"])?.hex),
  ).toEqual([0xfad201, 0x308446, 0xcc0605, 0x3b83bd]);
  expect(stationPaint(["导体", "B相"])?.hex).toBe(0x308446);
  expect(stationPaint(["导体", "A相", "B相"])).toBeUndefined();
  for (const other of ["B相", "B相母线", "母线B相", "导线（B相）", "B相母线-1"]) {
    expect(stationPaint(["A相母线", other])).toBeUndefined();
    expect(stationPaint([other, "A相母线"])).toBeUndefined();
  }
  expect(stationPaint(["母线", "A相母线"])?.hex).toBe(0xfad201);
  expect(stationPaint(["A相母线", "B相绝缘子"])?.hex).toBe(0xfad201);
  expect(stationPaint(["导体"])).toBeUndefined();
  expect(stationPaint(["支架（灰色）"])?.hex).toBe(0x8a9597);
  expect(stationPaint(["支架"])?.hex).toBe(0xe7ebda);
  expect(stationPaint(["灯具（底座）"])?.hex).toBe(0x1e1e1e);
  expect(stationPaint(["水泵（给水）"])?.hex).toBe(0x2271b3);
  expect(stationPaint(["水泵"])).toBeUndefined();
  expect(stationPaint(["百叶窗", "风口"])).toBeUndefined();
  expect(stationPaint(["电缆沟盖板", "楼板"])).toBeUndefined();
  expect(stationPaint(["未知设备", "圆柱"])).toBeUndefined();
  for (const rgb of Object.values(table.ral))
    expect(rgb.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)).toBe(
      true,
    );
});
it("defaults to standard and keeps the open session and its cache policy stable until reopening", () => {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => data.get(k),
    setItem: (k: string, v: string) => data.set(k, v),
  });
  expect(savedStationColorMode()).toBe("standard");
  beginStationColors(savedStationColorMode());
  const policy = stationPaletteCacheSuffix();
  saveStationColorMode("original");
  expect(stationColorMode()).toBe("standard");
  expect(stationPaletteCacheSuffix()).toBe(policy);
  beginStationColors(savedStationColorMode());
  expect(stationPaletteCacheSuffix()).toBe("");
  expect(policy).not.toBe("");
});
it("keeps explicitly textured parts and preserves the original IFC data", () => {
  expect(
    hasImageTexture({
      attrs: {},
      children: [{ tagName: "Texture", attrs: { Path: "t.jpg" } }],
    }),
  ).toBe(true);
  expect(hasImageTexture({ attrs: { UV: "1,0" }, children: [] })).toBe(false);
  const rows: Record<number, object> = {
    1: { type: 1, Name: { value: "户外箱体" } },
    12: { MappedTo: { value: 7 } },
  };
  const types = new Map<string, number>();
  const api = {
    GetLine: (_m: number, id: number) => rows[id],
    GetNameFromTypeCode: () => "IFCBUILDINGELEMENTPROXY",
    GetTypeCodeFromName: (n: string) => {
      if (!types.has(n)) types.set(n, types.size + 1);
      return types.get(n)!;
    },
    GetLineIDsWithType: vi.fn((_m: number, t: number) => {
      const values = t === types.get("IFCINDEXEDTEXTUREMAP") ? [12] : [];
      return { size: () => values.length, get: (i: number) => values[i] };
    }),
  };
  const old = { x: 1, y: 0, z: 0, w: 0.6 },
    get = (i: number) => ({ geometryExpressID: 7 + i, color: old });
  const flat = {
    expressID: 1,
    geometries: { size: () => 2, get },
    delete() {},
  };
  expect(stationIfcMesh(api, 0, flat)).toBe(flat);
  beginStationColors("standard");
  const shown = stationIfcMesh(api, 0, flat);
  expect(shown.geometries.get(0).color).toBe(old);
  expect(shown.geometries.get(1).color).toEqual({
    x: 138 / 255,
    y: 149 / 255,
    z: 151 / 255,
    w: 0.4,
  });
  expect(
    stationIfcMesh(api, 0, flat, true).geometries.get(1).color.x,
  ).toBeLessThan(138 / 255);
  expect(api.GetLineIDsWithType.mock.calls.length).toBe(3);
  expect(flat.geometries.get(1).color).toBe(old);
});
