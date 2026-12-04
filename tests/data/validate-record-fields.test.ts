import { describe, expect, it } from 'vitest';
import { validateRecordRowFields, validateRecordTableFields } from '../../src/data/validate-record-fields';
import { InvalidRecordError } from '../../src/data/validate-fields';
import { RECORD_COLORS, type RecordRowFields, type RecordTableFields } from '../../src/domain/types';
import { TABLE_DEFAULTS } from '../../src/domain/tables';
import { RECORD_ROW_CASES, RECORD_ROW_CLIENT_ONLY_CASES, RECORD_TABLE_CASES, goodRecordTable } from '../helpers/record-cases';

// The case tables live in tests/helpers/record-cases.ts so Task 2 can feed the same ones to the cloud.
export { RECORD_ROW_CASES, RECORD_TABLE_CASES } from '../helpers/record-cases';

const accepts = (fn: () => void): boolean => {
  try {
    fn();
    return true;
  } catch (e) {
    if (!(e instanceof InvalidRecordError)) throw e;
    return false;
  }
};

describe('validateRecordTableFields', () => {
  it.each(RECORD_TABLE_CASES)('table: %s', (_, fields, ok) => {
    expect(accepts(() => validateRecordTableFields(fields as unknown as RecordTableFields))).toBe(ok);
  });

  it('the default content is not a valid live table (the name is empty)', () => {
    expect(accepts(() => validateRecordTableFields(TABLE_DEFAULTS.record_tables))).toBe(false);
    expect(accepts(() => validateRecordTableFields({ ...TABLE_DEFAULTS.record_tables, name: 'x' }))).toBe(true);
  });

  it('the message names the rule, never the value', () => {
    expect(() => validateRecordTableFields(goodRecordTable({ name: '秘密'.repeat(60) }) as unknown as RecordTableFields)).toThrow(
      /^name /,
    );
    try {
      validateRecordTableFields(goodRecordTable({ name: '秘密'.repeat(60) }) as unknown as RecordTableFields);
    } catch (e) {
      expect((e as Error).message).not.toContain('秘密');
    }
  });
});

describe('validateRecordRowFields', () => {
  it.each(RECORD_ROW_CASES)('row: %s', (_, fields, ok) => {
    expect(accepts(() => validateRecordRowFields(fields as unknown as RecordRowFields))).toBe(ok);
  });

  it.each(RECORD_ROW_CLIENT_ONLY_CASES)('row (client only): %s', (_, fields, ok) => {
    expect(accepts(() => validateRecordRowFields(fields as unknown as RecordRowFields))).toBe(ok);
  });

  it('the default content is a valid row shape', () => {
    expect(accepts(() => validateRecordRowFields(TABLE_DEFAULTS.record_rows))).toBe(true);
  });
});

describe('RECORD_COLORS', () => {
  it('lists the eight colours in the fixed order', () => {
    expect([...RECORD_COLORS]).toEqual(['green', 'red', 'blue', 'yellow', 'orange', 'purple', 'gray', 'teal']);
  });
});
