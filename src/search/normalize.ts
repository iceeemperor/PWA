/** The form text is compared in: full-width and half-width forms and upper and lower case are the same. */
export function normalize(s: string): string {
  return s.normalize('NFKC').toLowerCase();
}

/** The distinct search words of a query: normalized, split on any white space (the ideographic space too). */
export function queryTerms(q: string): string[] {
  return [...new Set(normalize(q).split(/\s+/).filter((t) => t !== ''))];
}

let segmenter: Intl.Segmenter | null = null;

/**
 * The graphemes of `text` with their start offsets. Without Intl.Segmenter (older browsers) each code point counts as
 * one: a combining mark or an emoji sequence may then be cut, a surrogate pair never is.
 */
function* segments(text: string): Generator<{ segment: string; index: number }> {
  if (typeof Intl.Segmenter !== 'function') {
    let index = 0;
    for (const segment of text) {
      yield { segment, index };
      index += segment.length;
    }
    return;
  }
  segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  yield* segmenter.segment(text);
}

/** The start offset of every grapheme of `text`, then `text.length`: the places a cut does not split a character. */
export function graphemeBounds(text: string): number[] {
  const out: number[] = [];
  for (const { index } of segments(text)) out.push(index);
  out.push(text.length);
  return out;
}

/**
 * Where the terms occur in `text`, as half-open [start, end) ranges of the ORIGINAL text, sorted, overlaps merged.
 * The text is normalized grapheme by grapheme so a match in the normalized text maps back to the original characters
 * (a full-width 'ＡＢＣ' is found by 'abc'). Plain string matching: no term is a pattern. Meant for the few dozen
 * titles and snippets that are shown, not for whole tables.
 */
export function highlightRanges(text: string, terms: string[]): [number, number][] {
  const wanted = terms.filter((t) => t !== '');
  if (text === '' || wanted.length === 0) return [];
  let norm = '';
  // For each code unit of the normalized text: the original [start, end) of the grapheme it came from.
  const starts: number[] = [];
  const ends: number[] = [];
  for (const { segment, index } of segments(text)) {
    const n = normalize(segment);
    const end = index + segment.length;
    for (let i = 0; i < n.length; i++) {
      starts.push(index);
      ends.push(end);
    }
    norm += n;
  }
  const found: [number, number][] = [];
  for (const term of wanted) {
    for (let at = norm.indexOf(term); at >= 0; at = norm.indexOf(term, at + 1)) {
      found.push([starts[at], ends[at + term.length - 1]]);
    }
  }
  found.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const r of found) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}
