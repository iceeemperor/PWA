import { describe, expect, it } from 'vitest';
import { InvalidRecordError } from '../../src/data/validate-fields';
import { validateJournalFields } from '../../src/data/validate-journal-fields';

const good = (over: Record<string, unknown> = {}) => ({ date: '2026-11-30', body: '# 今天', encrypted: false, crypto: null, ...over }) as never;

describe('validateJournalFields', () => {
  it('accepts a normal entry, an empty body, leap days and the edges of the calendar', () => {
    for (const over of [{}, { body: '' }, { date: '2028-02-29' }, { date: '0001-01-01' }, { date: '9999-12-31' }]) {
      expect(() => validateJournalFields(good(over))).not.toThrow();
    }
  });

  it('refuses a bad date, body, encrypted or crypto, with an InvalidRecordError that does not echo the value', () => {
    const bad: Record<string, unknown>[] = [
      { date: '' }, { date: '2026-02-30' }, { date: '2027-02-29' }, { date: '2026-11-30T08:00' }, { date: '0000-01-01' },
      { date: '2026-1-5' }, { date: 20261130 }, { date: null },
      { body: 'a\u0000b' }, { body: 'a\uD800b' }, { body: 5 }, { body: null },
      { encrypted: true }, { encrypted: null }, { encrypted: 'false' },
      { crypto: {} }, { crypto: 'x' }, { crypto: undefined },
    ];
    for (const over of bad) {
      expect(() => validateJournalFields(good(over)), JSON.stringify(over)).toThrow(InvalidRecordError);
    }
    try {
      validateJournalFields(good({ body: 'secret\u0000' }));
    } catch (e) {
      expect((e as Error).message).not.toContain('secret');
    }
  });
});
