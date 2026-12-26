/** An action's answer; without a connection the usual error instead of nothing at all. */
export const answered = <T>(action: Promise<T>): Promise<T | { ok: false; error: "network" }> => action.catch(() => ({ ok: false, error: "network" }) as const);

/** Moves the focus to the element with this id once the page has settled, else to the start of the page. */
export const focusOn = (id: string) => void setTimeout(() => (document.getElementById(id) ?? document.getElementById("main"))?.focus());

/** The same after a button brought more, only while the focus is still on it or, with the button gone, nowhere: who types meanwhile goes on typing. */
export function focusAfter(button: Element | null, id: string) {
  const at = document.activeElement;
  if (!at || at === document.body || at === button) focusOn(id);
}

/** The id of a card by its place in the list. */
export const cardId = (index: number) => `library-card-${index}`;
/** The id of the heading of the followed companies. */
export const FOLLOWED = "followed-title";
