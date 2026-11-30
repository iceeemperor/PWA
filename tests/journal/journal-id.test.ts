import { describe, expect, it } from 'vitest';
import { MAX_JOURNAL_IDS, journalChain, journalId } from '../../src/journal/journal-id';

const U1 = '00000000-0000-4000-8000-0000000000a1';
const U2 = '00000000-0000-4000-8000-0000000000a2';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('journalId', () => {
  it('is stable, lowercase, and differs by user, date and n', async () => {
    const a = await journalId(U1, '2026-11-30');
    expect(a).toMatch(UUID);
    expect(await journalId(U1, '2026-11-30')).toBe(a);
    expect(await journalId(U1, '2026-11-30', 0)).toBe(a);
    expect(await journalId(U1.toUpperCase(), '2026-11-30')).toBe(a);
    const others = [await journalId(U2, '2026-11-30'), await journalId(U1, '2026-12-01'), await journalId(U1, '2026-11-30', 1), await journalId(U1, '2026-11-30', 2)];
    expect(new Set([a, ...others]).size).toBe(5);
  });
});

describe('journalChain', () => {
  it('is the 20 ids of the day, n = 0 first', async () => {
    const chain = await journalChain(U1, '2026-11-30');
    expect(chain).toHaveLength(MAX_JOURNAL_IDS);
    expect(chain[0]).toBe(await journalId(U1, '2026-11-30'));
    expect(chain[19]).toBe(await journalId(U1, '2026-11-30', 19));
    expect(new Set(chain).size).toBe(20);
  });
});
