/**
 * Keeps the songs being skipped through off Discord.
 *
 * Every change of song used to go out at once. That is right for one change and
 * wrong for five in a row: a profile may change five times in twenty seconds,
 * all cards together (see presence-budget.ts), and each skipped song spent one
 * or two of those, plus a request to Discord for its cover. After a few quick
 * skips there were none left for the song the listener had stopped on, and
 * friends went on looking at one already skipped. Replayed against a model of
 * Discord's client, five skips in three seconds showed friends the right song
 * 2.6 s after the last one as a rule and 5.3 s at worst; with this, 1.2 and 1.4.
 *
 * So a song is left out when the one before it did not last a second: its card
 * waits until it has lasted that long itself. The first one skipped to still
 * goes up at once, because a single change of song looks exactly the same and
 * must not get slower. A listener who gives each song a couple of seconds sees
 * every one go up at once, as before: waiting was tried for them too, and it
 * only made the card later, for them and for their friends.
 *
 * Only what Discord is sent waits. The app's own window follows every skip.
 */

import { performance } from 'node:perf_hooks';

/** How long a song has to last not to have been skipped, and to be shown while skipping. */
const SETTLE_MS = 1_000;

export class SkipHold {
  private trackId = '';
  private startedAt = -Infinity;
  /** When the card may go out; in the past when nothing holds it. */
  private until = -Infinity;

  /**
   * A song started on this presence.
   *
   * @param readEvery  how far apart the player is looked at, 0 when it says so
   *   itself. A media session is read once a second, so a song seen on a single
   *   reading lasted anything from nothing to two seconds. It gets the benefit
   *   of the doubt: the readings already leave out most of what is skipped, and
   *   holding back the rest as well brought the right song up half a second
   *   later, sooner only after ten skips in a row.
   */
  started(trackId: string, readEvery = 0, at = performance.now()): void {
    // The same song under corrected details (a title the page showed late), or
    // played on after a pause: nothing was skipped, and the card is due.
    if (trackId === this.trackId) return;
    const skipped = at - this.startedAt + readEvery < SETTLE_MS;
    this.trackId = trackId;
    this.startedAt = at;
    this.until = skipped ? at + SETTLE_MS : at;
  }

  /** How long the card has to wait before it may go out, 0 for now. */
  wait(at = performance.now()): number {
    return Math.max(0, this.until - at);
  }

  /** The song stopped: whatever comes next is not held back on its account. */
  stopped(): void {
    this.until = -Infinity;
  }
}
