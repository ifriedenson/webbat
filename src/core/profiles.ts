/**
 * Profiles: separate cookie, storage and history jars.
 *
 * The default profile keeps the partition the pane has always used, so an
 * upgrade does not sign anyone out. A new profile gets its own persistent
 * partition, and history rows carry the profile they were visited in.
 */

export interface Profile {
  id: string;
  name: string;
  /**
   * The profile's own bookmarks and browser settings, kept as a snapshot so a
   * switch is a swap: the values live in the flat settings while the profile
   * is in use, and here while it is not.
   */
  data?: Record<string, unknown>;
}

export const DEFAULT_PROFILE_ID = "default";

export function defaultProfiles(): Profile[] {
  return [{ id: DEFAULT_PROFILE_ID, name: "Default" }];
}

/** The Chromium partition a profile's pages run in. */
export function profilePartition(profileId: string, base: string): string {
  if (!profileId || profileId === DEFAULT_PROFILE_ID) return base;
  const clean = String(profileId).replace(/[^a-z0-9-]/gi, "").toLowerCase();
  return `persist:webbat-profile-${clean}`;
}

export function profileById(list: Profile[], id: string): Profile {
  return list.find((item) => item.id === id) ?? list[0] ?? { id: DEFAULT_PROFILE_ID, name: "Default" };
}

/** A name that is not taken, and a matching id. */
export function makeProfile(name: string, list: Profile[]): Profile {
  const wanted = String(name ?? "").trim() || `Profile ${list.length + 1}`;
  let finalName = wanted;
  let suffix = 2;
  while (list.some((item) => item.name.toLowerCase() === finalName.toLowerCase())) {
    finalName = `${wanted} ${suffix}`;
    suffix += 1;
  }
  const stem = finalName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "profile";
  let id = stem;
  let counter = 2;
  while (list.some((item) => item.id === id)) {
    id = `${stem}-${counter}`;
    counter += 1;
  }
  return { id, name: finalName };
}

/** Rows that belong to one profile. Older rows have no profile and are default. */
export function belongsToProfile(row: { profile?: string }, profileId: string): boolean {
  const rowProfile = row.profile || DEFAULT_PROFILE_ID;
  return rowProfile === (profileId || DEFAULT_PROFILE_ID);
}
