import { expect, it } from 'vitest';
import { transferBytes } from '../ownedBytes.js';

it('moves complete owned results once and keeps the bytes intact at the receiver', () => {
  const result = new Uint8Array([7, 8, 9]);
  const bytes = transferBytes(result, true);
  expect(bytes).toBe(result);
  const received = structuredClone(bytes, { transfer: [bytes.buffer] });
  expect(result.byteLength).toBe(0);
  expect([...received]).toEqual([7, 8, 9]);
});

it('does not detach borrowed inputs or expose the unused part of a backing store', () => {
  const whole = new Uint8Array([1, 2, 3, 4]);
  for (const source of [whole, whole.subarray(0, 2), whole.subarray(1)]) {
    const bytes = transferBytes(source, source !== whole);
    expect(bytes.buffer).not.toBe(whole.buffer);
    expect(bytes.buffer.byteLength).toBe(source.byteLength);
    const received = structuredClone(bytes, { transfer: [bytes.buffer] });
    expect([...received]).toEqual([...source]);
    expect([...whole]).toEqual([1, 2, 3, 4]);
  }
});

it('always isolates a shared backing store', () => {
  const source = new Uint8Array(new SharedArrayBuffer(2));
  source.set([4, 5]);
  const copy = transferBytes(source, true);
  expect(copy.buffer).not.toBe(source.buffer);
  source.fill(0);
  expect([...structuredClone(copy, { transfer: [copy.buffer] })]).toEqual([4, 5]);
});
