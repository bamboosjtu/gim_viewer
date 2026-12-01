import { buildPatrolAsset } from '@gim/patrol-core/collision';
import type { PatrolPart } from '@gim/patrol-core/navigation';
self.onmessage = ({ data }: MessageEvent<{ id: number; parts: PatrolPart[] }>) => {
  try {
    const asset = buildPatrolAsset(data.parts);
    self.postMessage(
      { id: data.id, asset },
      {
        transfer: [
          ...new Set([
            asset.vertices.buffer,
            asset.order.buffer,
            ...(asset.displayParts ?? []).flatMap((p) => [p.vertices.buffer, p.indices.buffer]),
          ]),
        ] as ArrayBuffer[],
      },
    );
  } catch (error) {
    self.postMessage({ id: data.id, error: String(error) });
  }
};
