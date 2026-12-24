import { describe, it, expect } from 'vitest';
import { parseMemoryHash, memoryHash } from '../src/utils/memoryLink';

describe('memory hash links', () => {
  it('parses a memory id', () => {
    expect(parseMemoryHash('#/memory/abc-123')).toBe('abc-123');
  });

  it('round-trips ids with special characters', () => {
    expect(parseMemoryHash(memoryHash('a b/c'))).toBe('a b/c');
  });

  it('ignores other hashes', () => {
    expect(parseMemoryHash('')).toBeNull();
    expect(parseMemoryHash('#/memory/')).toBeNull();
    expect(parseMemoryHash('#section')).toBeNull();
  });
});
