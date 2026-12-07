// Evaluate once in the diagnostic WebView before opening the project.
// Build with VITE_GIM_GPU_DIAGNOSTICS=1. Reload the document to stop recording.
(() => {
  if (window.gimGpuUploads) return;
  const owners = new WeakMap();
  const totals = {};
  const snapshot = { frames: 0, totals };
  window.gimGpuUploads = snapshot;

  function tag(object, source) {
    source = object.userData.gpuSource ?? source;
    const geometry = object.geometry;
    if (geometry) {
      for (const attribute of Object.values(geometry.attributes)) {
        const data = attribute.array ?? attribute.data?.array;
        if (data) owners.set(data, source + "/geometry");
      }
      if (geometry.index?.array)
        owners.set(geometry.index.array, source + "/index");
      for (const key of ["instanceMatrix", "instanceColor"]) {
        if (object[key]) owners.set(object[key].array, source + "/" + key);
      }
      for (const key of [
        "_indirectTexture",
        "_matricesTexture",
        "_colorsTexture",
      ]) {
        const pixels = object[key]?.image?.data;
        if (pixels) owners.set(pixels, source + "/" + key);
      }
    }
    for (const child of object.children) tag(child, source);
  }

  let context;
  window.addEventListener(
    "gim-before-gpu-frame",
    ({ detail: { scene, renderer } }) => {
      context = renderer.getContext();
      tag(scene, "other");
      snapshot.frames++;
      snapshot.resources = { ...renderer.info.memory };
      snapshot.lastDraw = { ...renderer.info.render };
    },
  );
  const prototype = WebGL2RenderingContext.prototype;
  for (const name of ["bufferData", "bufferSubData", "texSubImage2D"]) {
    const original = prototype[name];
    prototype[name] = function (...args) {
      if (this === context) {
        const array = args.find(ArrayBuffer.isView);
        const key = (owners.get(array) ?? "unassigned") + "/" + name;
        const row = (totals[key] ??= { calls: 0, suppliedBytes: 0 });
        row.calls++;
        row.suppliedBytes += array?.byteLength ?? 0;
      }
      return original.apply(this, args);
    };
  }
})();
