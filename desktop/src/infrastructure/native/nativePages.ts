import { StaleSessionError } from '../../shared/sessionScope.js';
const MAX = 512 * 1024 * 1024,
  PAGE = 1024 * 1024;
const marker = 0x31535747;
export class NativePages {
  private bytes?: Uint8Array;
  private offset = 0;
  private done?: () => void;
  private error?: Error;
  constructor(private current?: () => boolean) {}
  accept(raw: ArrayBuffer) {
    if (this.error) return;
    try {
      if (this.current && !this.current()) throw new StaleSessionError();
      if (!(raw instanceof ArrayBuffer) || raw.byteLength <= 8 || raw.byteLength > 8 + PAGE)
        throw Error('Invalid native page');
      const header = new DataView(raw),
        total = header.getUint32(0, true),
        at = header.getUint32(4, true);
      const size = raw.byteLength - 8;
      if (
        !total ||
        total > MAX ||
        at !== this.offset ||
        size > total - at ||
        (this.bytes && total !== this.bytes.length)
      )
        throw Error('Invalid native page range');
      this.bytes ??= new Uint8Array(total);
      this.bytes.set(new Uint8Array(raw, 8), at);
      this.offset += size;
      if (this.offset === total) this.done?.();
    } catch (e) {
      this.error = e instanceof Error ? e : Error(String(e));
      this.bytes = undefined;
      this.done?.();
    }
  }
  private requireHealthy() {
    if (this.error) throw this.error;
  }
  async finish(reply: ArrayBuffer) {
    this.requireHealthy();
    if (reply.byteLength !== 8 || new DataView(reply).getUint32(0, true) !== marker) {
      if (this.bytes) throw Error('Unexpected native reply');
      return reply;
    }
    const size = new DataView(reply).getUint32(4, true);
    if (!size || size > MAX) throw Error('Invalid native reply length');
    if (this.offset !== size) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 15000);
        this.done = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
    this.requireHealthy();
    if (!this.bytes || this.bytes.length !== size || this.offset !== size)
      throw Error('Native pages incomplete');
    return this.bytes.buffer as ArrayBuffer;
  }
}
