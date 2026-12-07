import { describe, expect, it } from 'vitest';
import { createPortBinding } from '../portBinding.js';

describe('presentation port binding', () => {
  it('restores the previous port and ignores a stale release', () => {
    const binding = createPortBinding<number>();
    const first = binding.bind(1);
    expect(binding.require('missing')).toBe(1);
    const second = binding.bind(2);
    first();
    expect(binding.require('missing')).toBe(2);
    second();
    expect(binding.require('missing')).toBe(1);
    first();
    expect(() => binding.require('missing')).toThrow('missing');
  });

  it('checks the binding owner when the same port is bound again', () => {
    const binding = createPortBinding<{ label: string }>();
    const port = { label: 'shared port' };
    const first = binding.bind(port);
    const second = binding.bind(port);
    first();
    expect(binding.require('missing')).toBe(port);
    second();
    expect(binding.require('missing')).toBe(port);
    first();
    expect(() => binding.require('missing')).toThrow('missing');
  });
});
