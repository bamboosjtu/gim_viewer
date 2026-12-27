import { chunkCandidates } from '../../infrastructure/native/boundedFileBatch.js';
import { isSemanticPackBackedFile } from '../../infrastructure/native/gimExtract.js';
import { readLineSemanticPack } from '../../infrastructure/native/projectFiles.js';

// Only the detection slow path requests these small CBM/DEV/FAM records. Never
// replace the original files or hold decoded pack pages for the session.
export async function* probePackedTexts(
  candidates: { path: string; file: File }[],
  projectId: number,
  isCurrent: () => boolean,
) {
  const decoder = new TextDecoder();
  for (const chunk of chunkCandidates(candidates, 8192, 16 * 1024 * 1024)) {
    if (!isCurrent()) return;
    const paths = chunk.filter((c) => isSemanticPackBackedFile(c.file)).map((c) => c.path);
    const results = paths.length
      ? await readLineSemanticPack(projectId, paths, isCurrent).catch(() => undefined)
      : undefined;
    for (const { path, file } of chunk) {
      if (!isCurrent()) return;
      const data = results?.get(path);
      yield {
        file,
        text: data && data.byteLength === file.size ? decoder.decode(data) : undefined,
      };
    }
  }
}
