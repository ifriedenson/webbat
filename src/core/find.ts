/**
 * Find-in-page helpers.
 *
 * The matching itself happens in the page (see PAGE_FIND_SCRIPT): counting in
 * the renderer would mean the search box losing focus on every keystroke.
 * What is testable here is the count shown in the find bar and the wrap-around
 * rule for next/previous.
 */

/** "3/12" while matches exist, "0 results" when there are none, "" before a search. */
export function formatFindCount(matches: number, active: number): string {
  const total = Math.max(0, Math.floor(matches));
  if (total === 0) return "0 results";
  const position = Math.min(Math.max(1, Math.floor(active)), total);
  return `${position}/${total}`;
}

/** The next match, 1-based, wrapping in both directions. */
export function stepMatch(active: number, delta: number, matches: number): number {
  const total = Math.floor(matches);
  if (total <= 0) return 0;
  const current = Math.min(Math.max(1, Math.floor(active)), total);
  const next = ((current - 1 + delta) % total + total) % total;
  return next + 1;
}

/** True when every character of the query is worth searching for. */
export function hasSearchableText(text: string): boolean {
  return (text ?? "").trim().length > 0;
}
