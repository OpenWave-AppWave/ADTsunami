/** Where a tab keeps the first step of an ad nobody has saved yet: one place per member and address, which says what the ad starts from. */
const PREFIX = "new-ad:";
export const unsavedAdKey = (memberId: string, search: string) => `${PREFIX}${memberId}${search}`;

/** Leaves nothing of a member behind in this tab (signed out, or the session ended); of anybody but `member`, when somebody is signed in. A browser that keeps nothing for a page refuses the access itself. */
export function forgetUnsavedAds(member?: string) {
  try {
    for (const key of Object.keys(sessionStorage)) if (key.startsWith(PREFIX) && !(member && key.startsWith(unsavedAdKey(member, "")))) sessionStorage.removeItem(key);
  } catch {
    // Then there is nothing to leave behind.
  }
}
