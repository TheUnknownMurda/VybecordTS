/**
 * How often the profile can actually change, as Discord's own client allows it.
 *
 * Nothing about SET_ACTIVITY itself is limited: the client takes every one,
 * drops it if it is identical to what that socket already set, and otherwise
 * rebuilds the user's whole presence — every card, the custom status, a
 * detected game, Spotify — and hands it to the gateway through a sliding
 * window of five sends per twenty seconds. Past the fifth, it keeps only the
 * newest presence and sends that when the oldest of the five ages out. (Read
 * in its web bundle, `didCommit` on the presence it sends, in December 2026;
 * the old Game SDK docs gave the same figure for UpdateActivity.)
 *
 * So a card that changes faster than once every four seconds does not change
 * faster on the profile: it changes five times in quick succession and then
 * sits still for the rest of the twenty seconds, whatever the app keeps
 * sending. Replaying five minutes of a Kick past broadcast's captions, the app
 * sent 89% of what was said and the profile showed 72%, frozen for up to
 * thirty seconds at a time.
 *
 * The window belongs to the Discord client, not to a card: every application
 * this app publishes under goes through the same one. So the record of what
 * went out is kept here, once, and a card that wants to pace itself asks it
 * when it may change next.
 */

/**
 * Discord's window, with half a second to spare: the client stamps a change
 * when it commits it, a little after it came down the pipe, and a change that
 * arrives a hair early waits for the slot all the same.
 */
const WINDOW_MS = 20_500;
const CHANGES_PER_WINDOW = 5;
/** Spent evenly, the window allows one change this often, forever. */
export const PRESENCE_SPACING_MS = WINDOW_MS / CHANGES_PER_WINDOW;

interface Change {
  at: number;
  /** The application the change went out under: one card. */
  card: string;
}

export class PresenceBudget {
  private changes: Change[] = [];

  /** A card changed on Discord just now (a payload that differs from its last). */
  note(card: string, at = performance.now()): void {
    this.prune(at);
    this.changes.push({ at, card });
  }

  /**
   * How long `card` should wait before changing again, 0 if it may now.
   *
   * Two rules. Its own changes keep to the even spacing, so a card that has
   * something new every second gets a change every four seconds rather than a
   * burst of five and a long freeze. And all the cards together stay inside the
   * window — less one, while another card is changing too, so the other card's
   * next change goes through at once rather than waiting on this one's. But
   * never for longer than a window since this card last changed: next to a
   * card that spends the whole budget by itself (a song with lines a second
   * apart does), it would otherwise never change again. One change per window,
   * held back a moment by Discord if the window is full, is better than a
   * card stuck on old words.
   */
  wait(card: string, at = performance.now()): number {
    this.prune(at);
    let own = -Infinity;
    let others = false;
    for (const c of this.changes) {
      if (c.card === card) own = c.at;
      else others = true;
    }
    const spacing = own + PRESENCE_SPACING_MS - at;
    const window = others
      ? Math.min(this.freeIn(CHANGES_PER_WINDOW - 1, at), own + WINDOW_MS - at)
      : this.freeIn(CHANGES_PER_WINDOW, at);
    return Math.max(0, spacing, window);
  }

  /** How long until fewer than `limit` changes are in the window, as things stand. */
  private freeIn(limit: number, at: number): number {
    const n = this.changes.length;
    return n < limit ? 0 : this.changes[n - limit].at + WINDOW_MS - at;
  }

  private prune(at: number): void {
    let drop = 0;
    while (drop < this.changes.length && this.changes[drop].at <= at - WINDOW_MS) drop++;
    if (drop) this.changes = this.changes.slice(drop);
  }
}

/** The one Discord client every connection publishes through. */
export const presenceBudget = new PresenceBudget();
