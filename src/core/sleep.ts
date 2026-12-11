/**
 * Sleeping background tabs, the honest version of Chrome's tab freezing.
 *
 * Chromium can freeze a renderer, but Electron does not expose that to a
 * plugin. What a pane can do is drop the page and keep the tab: the address
 * and title stay, the memory goes, and the page loads again when the tab is
 * picked. That is "sleep", and the rules below decide when it is safe.
 */

export interface SleepCandidate {
  sleeping: boolean;
  private: boolean;
  pinned: boolean;
  audible: boolean;
  /** When the tab was last the active one, in milliseconds. */
  lastActive: number;
}

/**
 * Whether one tab may sleep.
 *
 * `minutes <= 0` turns the feature off. A private tab is never unloaded
 * because its session is the point of it, a pinned tab is never unloaded
 * because the user asked for it to stay, and a tab that is playing sound is
 * still in use.
 */
export function shouldSleep(tab: SleepCandidate, now: number, minutes: number): boolean {
  if (!(minutes > 0)) return false;
  if (tab.sleeping || tab.private || tab.pinned || tab.audible) return false;
  const idle = now - tab.lastActive;
  return idle >= minutes * 60_000;
}

/** Ids of the tabs that may sleep now, in the order they were given. */
export function sleepCandidates<T extends SleepCandidate & { id: string }>(
  tabs: T[],
  activeId: string | null,
  now: number,
  minutes: number,
): string[] {
  if (!(minutes > 0)) return [];
  const out: string[] = [];
  for (const tab of tabs) {
    if (tab.id === activeId) continue;
    if (shouldSleep(tab, now, minutes)) out.push(tab.id);
  }
  return out;
}
