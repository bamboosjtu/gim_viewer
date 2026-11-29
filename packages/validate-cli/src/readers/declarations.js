const caches = new WeakMap();

// Read the declared value after the first equals sign, retaining its line.
// Each input has its own cache; entity recognition may parse the same file for identity.
export function rawDocument(reader, path) {
  let cache = caches.get(reader);
  if (!cache) {
    cache = new Map();
    caches.set(reader, cache);
  }
  if (!cache.has(path))
    cache.set(
      path,
      reader.readText(path).then((text) => {
        const fields = [];
        for (const [i, line] of text.split(/\r\n|[\r\n]/).entries()) {
          const eq = line.indexOf("=");
          if (eq < 1) continue;
          const key = line.slice(0, eq).trim().toUpperCase();
          if (key)
            fields.push({
              keys: [key],
              value: line.slice(eq + 1).trim(),
              line: i + 1,
            });
        }
        return { path, fields };
      }),
    );
  return cache.get(path);
}

export function declaredField(doc, key) {
  const values = new Set(
    doc.fields
      .filter((field) => field.keys[0] === key)
      .map((field) => field.value),
  );
  const [value] = values;
  return values.size > 1
    ? { status: "ambiguous", value: "" }
    : { status: value ? "resolved" : "empty", value: value ?? "" };
}
