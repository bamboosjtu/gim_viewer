import { expect, it } from "vitest";
import { corridorFeatureType } from "../corridorFeatureCodes.js";

it.each([
  ["30", "220 V 电力线"],
  ["35", "220 kV 电力线"],
  ["39", "±400 kV 电力线"],
  ["127", "±1100 kV 电力线"],
  ["41", "一级通信线"],
  ["523", "地下通信线"],
  ["408", "高速铁路"],
  ["68", "地下隧道"],
  ["2001", "电缆隧道"],
  ["2002", "综合管廊"],
  ["201", "房屋"],
  ["1019", "林木区"],
])("maps corridor code %s to %s", (code, label) => {
  expect(corridorFeatureType(code)).toBe(label);
});

it("recognizes a trimmed code and leaves unknown codes available as source values", () => {
  expect(corridorFeatureType(" 191 ")).toBe("河流");
  for (const code of [undefined, "", "0", "40A", "999"]) {
    expect(corridorFeatureType(code)).toBeUndefined();
  }
});
