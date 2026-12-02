import { IfcAPI } from 'web-ifc';
let installed = false;
/** Installed 0.0.78 browser WASM exposes StreamMeshes(3), while its JS passes
 * the fourth scaling argument. Node WASM accepts four. Inspect the actual
 * embind signature, preserving default metre scaling in the browser. */
export function installWebIfcStreamCompatibility(): void {
  if (installed) return;
  installed = true;
  // Call the saved method with the current IFC API as the receiver.
  const original = Object.getOwnPropertyDescriptor(IfcAPI.prototype, 'StreamMeshes')!
    .value as IfcAPI['StreamMeshes'];
  IfcAPI.prototype.StreamMeshes = function (model, ids, callback, applyLinearScalingFactor = true) {
    const wasm = this.wasmModule as {
      StreamMeshes: IfcAPI['StreamMeshes'] & { argCount?: number };
    };
    if (wasm.StreamMeshes.argCount === 3) {
      if (!applyLinearScalingFactor)
        throw Error('Installed browser WASM cannot disable StreamMeshes scaling');
      wasm.StreamMeshes(model, ids, callback);
    } else original.call(this, model, ids, callback, applyLinearScalingFactor);
  };
}
