// The client side of the server's same-day journal merge (plan decisions 1 and 4). No imports: the sync engine uses it.

/** What the server puts between two bodies it merges (plan decision 1). */
export const JOURNAL_SEPARATOR = '\n\n---\n\n';

/**
 * The part of a merged body that is not the pushed body (plan decision 4), so a later edit of the pushed body can be
 * rebased onto the merge as `prefix + edit`:
 *   - the pushed body was blank, so the server changed nothing: the merged body plus a separator (empty when the merged
 *     body is blank too, since the server replaces a blank stored body);
 *   - the merged body is the pushed body (it replaced a blank one, or both were the same): empty;
 *   - the merged body ends with separator + pushed body: everything before the pushed body, separator included;
 *   - anything else: null (the later edit cannot be rebased).
 * "Blank" is JavaScript's trim(), the same set of characters the server uses.
 */
export function mergedPrefix(mergedBody: string, pushedBody: string): string | null {
  if (pushedBody.trim() === '') return mergedBody.trimEnd() === '' ? '' : mergedBody + JOURNAL_SEPARATOR;
  if (mergedBody === pushedBody) return '';
  if (mergedBody.endsWith(JOURNAL_SEPARATOR + pushedBody)) return mergedBody.slice(0, mergedBody.length - pushedBody.length);
  return null;
}
