import { readCardsAgain } from "./cardsReadAgain";
import type { ShellGet } from "./store";

/**
 * A card held off the stack - a plan card away for its critique, or a
 * crewmate's card waiting for its close-out - brought forward through the
 * request every surface's bring forward sends (`inf:cards:show`): the home
 * shows it now and tells the window to focus it, which the window does
 * again once it has read the card back, should the home's word arrive
 * first. Whether the card is shown; a refused request throws.
 */
export async function bringCardForward(cardId: string, get: ShellGet): Promise<boolean> {
  await window.infinitary.cards.show(cardId);
  if (get().focusCard(cardId)) return true;
  await readCardsAgain(get);
  return get().focusCard(cardId);
}
