import { describe, expect, it } from 'vitest';
import { formatSize, summarize } from '../../src/ui/format';

describe('formatSize', () => {
  it.each([
    [0, '0 B'],
    [1023, '1023 B'],
    [1024, '1 KB'],
    [1536, '2 KB'],
    [1048576, '1.0 MB'],
    [1572864, '1.5 MB'],
  ])('formats %i bytes as %s', (bytes, expected) => {
    expect(formatSize(bytes)).toBe(expected);
  });

  it.each([
    [1048063, '1023 KB'],
    [1048064, '1.0 MB'],
    [1048575, '1.0 MB'],
    [1048576, '1.0 MB'],
  ])('switches to MB from the first value that rounds to 1024 KB: %i bytes as %s', (bytes, expected) => {
    expect(formatSize(bytes)).toBe(expected);
  });
});

describe('summarize', () => {
  it('joins key=value pairs in insertion order, including booleans', () => {
    expect(summarize({ country: 'Japan', emailNotifications: true, autoSave: false })).toBe(
      'country=Japan, emailNotifications=true, autoSave=false',
    );
  });

  it('returns an empty string for no values', () => {
    expect(summarize({})).toBe('');
  });
});
