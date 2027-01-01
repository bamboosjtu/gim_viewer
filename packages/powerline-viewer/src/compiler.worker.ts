import { compile, type Job } from "./compiler.js";
self.onmessage = ({ data }: { data: { id: number; job: Job } }) => {
  const { id, job } = data;
  try {
    const source = compile(job);
    const buffers = new Set<ArrayBuffer>();
    for (const tpl of source.templates.values()) {
      const arrays =
        tpl.kind === "mesh"
          ? [tpl.mesh.positions, tpl.mesh.normals, tpl.mesh.indices]
          : [tpl.positions];
      for (const a of arrays)
        if (a?.buffer instanceof ArrayBuffer) buffers.add(a.buffer);
    }
    self.postMessage({ id, source }, { transfer: [...buffers] });
  } catch (e) {
    self.postMessage({ id, error: String(e) });
  }
};
