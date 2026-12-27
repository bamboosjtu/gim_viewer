import type { MatrixReadMode, MatrixLayout } from '@gim/gim-sdk/parser';
import { primitiveRepresentationQuality, interpretXmlModPrimitive } from '@gim/gim-sdk/geometry';
import { readWorkerXmlMod } from '../../gim/geometry/xmlModWorkerParser.js';

/** Only for explicitly selected source files. No geometry compilation or vertex audit. */
export function describeModQuality(
  text: string,
  path: string,
  mode: MatrixReadMode = 'auto',
  inherited?: MatrixLayout,
) {
  const doc = readWorkerXmlMod(text, path, mode, undefined, inherited);
  const rows: [string, string][] = [];
  let preview = 0,
    standard = 0,
    unknown = 0;
  for (const entity of doc.entities) {
    const p = entity.primitive && interpretXmlModPrimitive(entity.primitive).canonical;
    if (!p) {
      unknown++;
      continue;
    }
    const quality = primitiveRepresentationQuality(p);
    if (quality === 'standard-derived') {
      standard++;
      continue;
    }
    preview++;
    if (rows.length >= 64) continue;
    const reason =
      p.kind === 'Wire'
        ? '导线拟合，端部方向或弧垂约定需核对'
        : p.kind === 'PorcelainBushing'
          ? '瓷套伞裙中间厚度与轮廓为示意'
          : 'family' in p
            ? p.approximation
            : '';
    const fields = Object.entries(entity.primitive.rawAttributes)
      .slice(0, 12)
      .map(([k, v]) => k + '=' + v.slice(0, 80))
      .join(' · ');
    rows.push([
      '图元 ' + (entity.id ?? '#' + entity.ordinal) + ' · ' + p.kind + ' · ' + quality,
      (reason ?? '待复核') + ' · ' + fields,
    ]);
  }
  rows.unshift([
    '当前 MOD · 声明质量',
    '参数派生 ' +
      standard +
      ' · 近似或预览 ' +
      preview +
      ' · 未确认 ' +
      unknown +
      '。按声明统计，非放置数。近似项最多列 64 条。',
  ]);
  return rows;
}
