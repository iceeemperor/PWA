import { describe, expect, it } from 'vitest';
import { highlightRanges, normalize, queryTerms } from '../../src/search/normalize';

describe('normalize', () => {
  it('NFKC and lower case make full-width, half-width and case the same', () => {
    expect(normalize('ＡＢＣ　１２３')).toBe('abc 123');
  });
});

describe('queryTerms', () => {
  it('splits on any white space, the ideographic space too, and drops empties', () => {
    expect(queryTerms('  买　牛奶  Milk ')).toEqual(['买', '牛奶', 'milk']);
    expect(queryTerms(' 　 ')).toEqual([]);
  });
  it('drops repeated words', () => {
    expect(queryTerms('a A ａ b')).toEqual(['a', 'b']);
  });
});

describe('highlightRanges', () => {
  it('maps matches back onto the original text', () => {
    expect(highlightRanges('买ＡＢＣ牛奶', ['abc'])).toEqual([[1, 4]]);
    expect(highlightRanges('café café', ['café'])).toEqual([[0, 5], [6, 10]]);
    expect(highlightRanges('a.b a*b', ['.'])).toEqual([[1, 2]]);
    expect(highlightRanges('😀abc😀', ['abc'])).toEqual([[2, 5]]);
  });
  it('sorts and merges overlapping matches of different terms', () => {
    expect(highlightRanges('abcdef xx', ['cd', 'bc', 'xx'])).toEqual([[1, 4], [7, 9]]);
  });
  it('has nothing to mark for no terms or no text', () => {
    expect(highlightRanges('abc', [])).toEqual([]);
    expect(highlightRanges('', ['a'])).toEqual([]);
  });
});
