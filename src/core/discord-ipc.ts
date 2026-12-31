/**
 * Minimal Discord IPC client — zero external dependencies.
 * Communicates via named pipes (Windows) or Unix sockets.
 * Only implements: connect, setActivity, clearActivity, close.
 */

import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { createLogger } from './logger.js';
import { presenceBudget } from './presence-budget.js';
import type { DiscordActivity } from './types.js';

const log = createLogger('DiscordIPC');

const enum Opcode {
  HANDSHAKE = 0,
  FRAME = 1,
  CLOSE = 2,
  PING = 3,
  PONG = 4,
}

/** Strip control chars that Discord's JSON parser rejects (U+0000–001F, U+007F–009F, line/para separators). */
const RE_CONTROL = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/g;
/**
 * Half an emoji, left behind by something that cut a string by UTF-16 unit.
 *
 * A high surrogate with no low after it \u2014 or a low with no high before it \u2014 is
 * not a character. JSON.stringify writes it as a bare `\ud83d`, which no
 * encoder can turn into valid UTF-8, so this is the last place to catch one
 * before the bytes go down the pipe.
 *
 * The truncation in lyrics-engine.ts no longer produces these, but it is not
 * the only thing that shortens a string on the way here, and this is the point
 * where being wrong costs the whole presence update rather than one field.
 */
const RE_LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
/**
 * Explicit bidirectional embedding and override codes.
 *
 * Every string that reaches here came from a web page the app does not own:
 * a stream title, a video title, whatever a tab put in its metadata. One
 * RIGHT-TO-LEFT OVERRIDE reverses the display of everything after it, so
 * "Just Chatting \u202Emoc.tfarcnim\u202C" reads as a different domain entirely --
 * in a presence other people see.
 *
 * Only this range goes. Arabic and Hebrew titles need none of it: the bidi
 * algorithm derives direction from the characters themselves, and UAX #9
 * deprecates these five in favour of the isolates, which are left alone.
 */
const RE_BIDI_OVERRIDE = /[\u202A-\u202E]/g;
function sanitize(s: string): string {
  return s.replace(RE_CONTROL, '').replace(RE_LONE_SURROGATE, '').replace(RE_BIDI_OVERRIDE, '');
}

/** Discord requires details/state to be at least 2 characters — pad with a trailing space if needed. */
function padMin2(s: string): string { return s.length < 2 ? s + ' ' : s; }

/**
 * Discord's ceiling on a link field. A URL past it fails the *whole* payload
 * with error 4000, so the card never updates — seen with a stream title long
 * enough that the search URL built from it ran to 300 characters. Better to
 * publish the card without that one link than not at all.
 */
const MAX_URL_LEN = 256;
const urlOk = (u: string | undefined): u is string => !!u && u.length <= MAX_URL_LEN;

/** Burst guard: payloads closer than this are coalesced into the newest. */
const SET_ACTIVITY_COOLDOWN_MS = 200;
/**
 * How long a card waits for Discord to answer the one before it (see holdMs).
 *
 * The answer takes a few milliseconds when Discord knows the cover and one
 * request to its servers when it does not. Past this, that request is stuck,
 * and the newest card may well need none.
 */
const REPLY_WAIT_MS = 1_500;
/** First wait before a card Discord refused is sent again; doubled at each refusal in a row. */
const RETRY_MS = 2_000;
const RETRY_MAX_MS = 30_000;

/**
 * What Discord made of a SET_ACTIVITY: it is on the profile; it failed for a
 * reason that may pass; it was refused for what it holds; or it was, and the
 * same card without the offending field will do.
 */
type Answer = 'shown' | 'failed' | 'invalid' | 'fixed';

export class DiscordIPC {
  private socket: net.Socket | null = null;
  private clientId: string;
  private readBuffer = Buffer.allocUnsafe(4096);
  private readLen = 0;   // valid bytes in readBuffer
  private readOffset = 0; // consumed bytes (leading slack)
  private pendingResolves: Map<string, { resolve: (data: unknown) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }> = new Map();
  private connected = false;
  private _onReady?: () => void;
  private _onError?: (err: Error) => void;
  private _onDisconnect?: () => void;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Wakes connectWithRetry() out of its wait when the socket is being closed.
   *
   * Clearing the timer alone is not enough: the retry loop awaits a promise the
   * timer was going to resolve, so cancelling it left that promise pending
   * forever and the loop suspended with it. Every App ID switch closes an
   * instance, so one of those was stranded on each change of player.
   */
  private reconnectWake: (() => void) | null = null;
  private shouldReconnect = true;

  // Hot-path optimization: monotonic nonce counter (cheaper than randomUUID)
  private nonceCounter = 0;
  // Cached setActivity state: skip full rebuild + JSON.stringify when activity unchanged
  private lastActivityJson = '';
  /** Last large_image written to the log — see the [ASSET] line in setActivity. */
  private lastLoggedLargeImage = '';
  private lastActivityArgs = '';
  private readonly pid = process.pid;
  /** When a card last went out. */
  private lastSetActivityTime = 0;
  /**
   * The card this connection should be showing, null for none: the newest one
   * asked for, sent or not. Kept because sending it once is not always enough
   * (see answered).
   */
  private wanted: DiscordActivity | null = null;
  /** Whether `wanted` still has to go out, and the timer that will see to it. */
  private pending = false;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  /** Number of the newest card sent, until Discord answers it; 0 after. */
  private cardInFlight = 0;
  /** The next go at a card Discord refused, and how many it refused in a row. */
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private refusals = 0;
  // Activity types Discord's IPC actually accepts for third-party Rich
  // Presence — Streaming(1) and Custom(4) are hard-rejected (error code 4000).
  private static readonly VALID_ACTIVITY_TYPES = new Set([0, 2, 3, 5]);
  // status_display_type: NAME(0) / STATE(1) / DETAILS(2) — anything else is dropped
  // rather than sent, so a bad config value can't sink the whole payload.
  private static readonly VALID_STATUS_DISPLAY_TYPES = new Set([0, 1, 2]);
  private loggedInvalidActivityType = false;
  /**
   * Set once Discord's validator refuses `assets.large_url`.
   *
   * The field is what makes the cover clickable, and the client has accepted it
   * since it started taking details_url and state_url. A client old enough to
   * predate it rejects the whole payload with error 4000 rather than ignoring
   * one key, which would take the card down with it — so on that answer the
   * field is dropped for the rest of the connection and the card carries on
   * with a cover that simply does not link.
   */
  private largeUrlRejected = false;

  constructor(clientId: string) {
    this.clientId = clientId;
  }

  onReady(cb: () => void): this { this._onReady = cb; return this; }
  onError(cb: (err: Error) => void): this { this._onError = cb; return this; }
  onDisconnect(cb: () => void): this { this._onDisconnect = cb; return this; }

  get isConnected(): boolean { return this.connected; }

  // ── Connection ──

  async connect(): Promise<void> {
    for (let i = 0; i < 10; i++) {
      try {
        await this.tryPipe(i);
        await this.handshake();
        this.setupSocketHandlers();
        this.connected = true;
        log.info(`Connected to Discord IPC pipe ${i}`);
        this._onReady?.();
        return;
      } catch {
        // Destroy socket from failed attempt before trying next pipe
        if (this.socket) {
          this.socket.removeAllListeners();
          this.socket.destroy();
          this.socket = null;
        }
      }
    }
    throw new Error('Could not connect to Discord — is Discord running?');
  }

  async connectWithRetry(intervalMs = 5000): Promise<void> {
    this.shouldReconnect = true;
    while (this.shouldReconnect) {
      try {
        await this.connect();
        return;
      } catch {
        log.warn(`Discord not available, retrying in ${intervalMs / 1000}s...`);
        await new Promise<void>(resolve => {
          this.reconnectWake = resolve;
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.reconnectWake = null;
            resolve();
          }, intervalMs);
        });
      }
    }
  }

  /** Stop retrying, and release anything waiting on the retry timer. */
  private cancelReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    // Resolve rather than drop: the loop re-checks shouldReconnect and exits.
    const wake = this.reconnectWake;
    this.reconnectWake = null;
    wake?.();
  }

  private tryPipe(n: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const pipePath = process.platform === 'win32'
        ? `\\\\?\\pipe\\discord-ipc-${n}`
        : `/tmp/discord-ipc-${n}`;

      const sock = net.createConnection(pipePath);
      const timeout = setTimeout(() => {
        sock.destroy();
        reject(new Error('Connection timeout'));
      }, 2000);

      sock.once('connect', () => {
        clearTimeout(timeout);
        this.socket = sock;
        this.readLen = 0;
        this.readOffset = 0;
        resolve();
      });

      sock.once('error', (err) => {
        clearTimeout(timeout);
        reject(err);
      });
    });
  }

  private setupSocketHandlers(): void {
    if (!this.socket) return;

    this.socket.on('data', (chunk: Buffer) => {
      // Grow buffer if needed, then copy chunk in-place (avoids Buffer.concat alloc)
      const needed = this.readLen + chunk.length;
      if (needed > this.readBuffer.length) {
        // Compact first: shift valid data to front, then resize if still insufficient
        if (this.readOffset > 0) {
          this.readBuffer.copyWithin(0, this.readOffset, this.readLen);
          this.readLen -= this.readOffset;
          this.readOffset = 0;
        }
        if (this.readLen + chunk.length > this.readBuffer.length) {
          const newBuf = Buffer.allocUnsafe(Math.max(this.readBuffer.length * 2, this.readLen + chunk.length));
          this.readBuffer.copy(newBuf, 0, 0, this.readLen);
          this.readBuffer = newBuf;
        }
      }
      chunk.copy(this.readBuffer, this.readLen);
      this.readLen += chunk.length;
      this.processBuffer();
    });

    this.socket.on('close', () => {
      this.connected = false;
      this.forgetCards();
      this.rejectPending('IPC disconnected');
      // A close we asked for — an idle socket the pool let go — is not a
      // warning; only Discord dropping us is.
      if (this.shouldReconnect) log.warn('Discord IPC disconnected');
      else log.debug('Discord IPC closed');
      this._onDisconnect?.();
      if (this.shouldReconnect) {
        this.scheduleReconnect();
      }
    });

    this.socket.on('error', (err) => {
      log.error(`IPC socket error: ${err.message}`);
      this._onError?.(err);
    });
  }

  /** Reject all pending request promises (socket closed/disconnected). */
  private rejectPending(reason: string): void {
    if (this.pendingResolves.size === 0) return;
    const err = new Error(reason);
    for (const [, entry] of this.pendingResolves) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pendingResolves.clear();
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      try {
        await this.connect();
      } catch {
        this.scheduleReconnect();
      }
    }, 5000);
  }

  private processBuffer(): void {
    const buf = this.readBuffer;
    while (this.readLen - this.readOffset >= 8) {
      const opcode = buf.readUInt32LE(this.readOffset);
      const length = buf.readUInt32LE(this.readOffset + 4);
      const frameEnd = this.readOffset + 8 + length;

      if (this.readLen < frameEnd) break; // Incomplete frame

      const payload = buf.toString('utf-8', this.readOffset + 8, frameEnd);
      this.readOffset = frameEnd;

      try {
        const data = JSON.parse(payload) as Record<string, unknown>;
        this.handleMessage(opcode, data);
      } catch (e) {
        log.error(`Failed to parse IPC message: ${e}`);
      }
    }

    // Compact when >50% consumed (amortized — avoids copy on every frame)
    if (this.readOffset > 0 && this.readOffset >= (this.readLen >> 1)) {
      buf.copyWithin(0, this.readOffset, this.readLen);
      this.readLen -= this.readOffset;
      this.readOffset = 0;
    }
  }

  private handleMessage(opcode: number, data: Record<string, unknown>): void {
    if (opcode === Opcode.PING) {
      this.send(Opcode.PONG, data).catch(() => {});
      return;
    }

    if (opcode === Opcode.CLOSE) {
      log.warn(`Discord sent CLOSE: ${JSON.stringify(data)}`);
      this.socket?.destroy();
      return;
    }

    // Log Discord errors (SET_ACTIVITY rejections, etc.)
    const evt = data.evt as string | undefined;
    const code = Number((data.data as Record<string, unknown>)?.code) || 0;
    let answer: Answer = 'shown';
    if (evt === 'ERROR' || code) {
      log.warn(`Discord IPC error: ${JSON.stringify(data)}`);
      const message = String((data.data as Record<string, unknown>)?.message ?? '');
      // From 4000 up it is the card itself Discord objects to, and it would
      // object again; below, something went wrong on its side.
      answer = code >= 4000 ? 'invalid' : 'failed';
      if (!this.largeUrlRejected && message.includes('large_url')) {
        this.largeUrlRejected = true;
        // The rejected payload never reached the card; let the next push through
        // as new rather than deduplicated against it.
        this.lastActivityJson = '';
        answer = 'fixed';
        log.warn('This Discord client does not accept a link on the cover — sending the cover without one.');
      }
    }

    const nonce = data.nonce as string | undefined;
    if (nonce?.startsWith('sa-')) this.answered(Number(nonce.slice(3)), answer);

    // Resolve pending request by nonce
    if (nonce && this.pendingResolves.has(nonce)) {
      const entry = this.pendingResolves.get(nonce)!;
      clearTimeout(entry.timer);
      this.pendingResolves.delete(nonce);
      entry.resolve(data);
    }
  }

  // ── Framing ──

  private send(opcode: number, data: unknown): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.socket || this.socket.destroyed) {
        return reject(new Error('Not connected'));
      }
      const json = JSON.stringify(data);
      const len = Buffer.byteLength(json, 'utf-8');
      const buf = Buffer.allocUnsafe(8 + len);
      buf.writeUInt32LE(opcode, 0);
      buf.writeUInt32LE(len, 4);
      buf.write(json, 8, 'utf-8');
      this.socket.write(buf, (err) => (err ? reject(err) : resolve()));
    });
  }

  /** Fire-and-forget write: no Promise allocation, no nonce tracking. */
  private sendFast(opcode: number, json: string): void {
    const sock = this.socket;
    if (!sock || sock.destroyed) return;
    const len = Buffer.byteLength(json, 'utf-8');
    const buf = Buffer.allocUnsafe(8 + len);
    buf.writeUInt32LE(opcode, 0);
    buf.writeUInt32LE(len, 4);
    buf.write(json, 8, 'utf-8');
    const t0 = performance.now();
    sock.write(buf, () => {
      this._lastWriteLatencyMs = performance.now() - t0;
    });
  }

  private request(opcode: number, data: Record<string, unknown>, timeoutMs = 5000): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const nonce = (data.nonce as string) ?? randomUUID();
      data.nonce = nonce;

      const timer = setTimeout(() => {
        this.pendingResolves.delete(nonce);
        reject(new Error(`IPC request timeout (${timeoutMs}ms)`));
      }, timeoutMs);

      this.pendingResolves.set(nonce, { resolve, reject, timer });

      this.send(opcode, data).catch((err) => {
        clearTimeout(timer);
        this.pendingResolves.delete(nonce);
        reject(err);
      });
    });
  }

  // ── Discord commands ──

  private async handshake(): Promise<void> {
    const data = { v: 1, client_id: this.clientId };
    await this.send(Opcode.HANDSHAKE, data);
    // Wait for DISPATCH READY
    await new Promise<void>((resolve, reject) => {
      const onData = (chunk: Buffer) => {
        // Append chunk using the shared offset-based buffer
        if (this.readLen + chunk.length > this.readBuffer.length) {
          const newBuf = Buffer.allocUnsafe(Math.max(this.readBuffer.length * 2, this.readLen + chunk.length));
          this.readBuffer.copy(newBuf, 0, this.readOffset, this.readLen);
          this.readLen -= this.readOffset;
          this.readOffset = 0;
          this.readBuffer = newBuf;
        }
        chunk.copy(this.readBuffer, this.readLen);
        this.readLen += chunk.length;

        while (this.readLen - this.readOffset >= 8) {
          const op = this.readBuffer.readUInt32LE(this.readOffset);
          const len = this.readBuffer.readUInt32LE(this.readOffset + 4);
          const frameEnd = this.readOffset + 8 + len;
          if (this.readLen < frameEnd) return;
          const raw = this.readBuffer.toString('utf-8', this.readOffset + 8, frameEnd);
          this.readOffset = frameEnd;
          let payload: Record<string, unknown>;
          try {
            payload = JSON.parse(raw) as Record<string, unknown>;
          } catch (e) {
            // A malformed frame here used to throw straight out of the socket
            // 'data' listener and crash the whole process — skip it instead
            // and keep waiting for READY (the 5s timeout still bounds us).
            log.error(`Failed to parse IPC handshake frame: ${e}`);
            continue;
          }
          if (op === Opcode.FRAME && payload.evt === 'READY') {
            clearTimeout(timeout);
            this.socket!.removeListener('data', onData);
            resolve();
            return;
          }
        }
      };
      const timeout = setTimeout(() => {
        this.socket?.removeListener('data', onData);
        reject(new Error('Handshake timeout'));
      }, 5000);
      this.socket!.on('data', onData);
    });
  }

  /**
   * Set Discord Rich Presence activity.
   * This is the hot-path — called on every lyric line change.
   */
  setActivity(activity: DiscordActivity): void {
    if (!this.connected) return;

    /*
     * Coalesce, never drop.
     *
     * This used to `return` inside the cooldown, which threw the payload away.
     * The lyric line it carried was simply gone: nothing re-sent it, and the
     * caller had no way to find out — lyrics-engine had already recorded the
     * push as done — so the presence sat on a line the song had left until some
     * later change happened to move the text again. On a slow song that is
     * several seconds of showing the wrong words.
     *
     * Bursts inside 200ms are routine rather than exceptional: a track change
     * fires album art, play mode and the first lyric in the same tick, and a
     * drift correction fires another on top. Holding the newest payload and
     * sending it when the window opens costs one timer and loses nothing that
     * matters — only the intermediate states go, which is what a coalescing
     * throttle is for.
     */
    this.wanted = activity;
    this.pending = true;
    this.flush();
  }

  /**
   * How long the newest card has to wait before it may go out: 200 ms after the
   * one before it, and until Discord has answered that one.
   *
   * Discord works on every update at once. It looks up a card's pictures first,
   * with a request to its own servers for a cover it has not seen, and puts the
   * card on the profile when that comes back (read in its web client, December
   * 2026). So cards sent back to back landed in whatever order their covers did:
   * after a few quick skips, the card of a song already skipped came down on top
   * of the one playing and stayed there until the next push, up to ten seconds
   * later in a song with lyrics. The answer is sent once the card is up, so one
   * card at a time keeps them in order, and what was skipped while it waited is
   * never sent.
   *
   * Not for ever, though. Past REPLY_WAIT_MS the newest goes without its answer,
   * and answered() puts right whatever lands after it.
   *
   * None of this is Discord's limit, which is five changes per twenty seconds
   * for the whole profile (see presence-budget.ts); a payload past that is held
   * by Discord.
   */
  private holdMs(): number {
    const since = performance.now() - this.lastSetActivityTime;
    return (this.cardInFlight ? REPLY_WAIT_MS : SET_ACTIVITY_COOLDOWN_MS) - since;
  }

  /** Send the newest card if it may go, else come back when it may. */
  private flush(): void {
    this.stopTimers();
    if (!this.pending) return;
    const wait = this.holdMs();
    if (wait > 0) {
      this.pendingTimer = setTimeout(() => this.flush(), wait);
      return;
    }
    this.sendWanted();
  }

  /**
   * Discord answered update number `n`.
   *
   * The card on the profile is the last one *answered*, not the last one sent,
   * so this is where the two are brought back together: an older card that
   * landed late is covered by the current one again, and so is a clear that a
   * card still waiting for its cover came back after. Clearing takes effect at
   * once, which let a song skipped just before a pause go up again on a profile
   * already cleared, and stay for as long as the music was paused.
   */
  private answered(n: number, answer: Answer): void {
    const newest = n === this.nonceCounter;
    if (n === this.cardInFlight) this.cardInFlight = 0;
    if (newest && answer === 'shown') this.refusals = 0;
    // Whatever is waiting, or on its way, lands on top of this one.
    if (this.pending) return this.flush();
    if (this.cardInFlight) return;

    if (answer === 'shown') {
      if (newest) return;
      log.info('[PRESENCE] An older card landed late — putting the current one back');
      // One more change of the profile, though the card itself did not move.
      presenceBudget.note(this.clientId);
      this.resend();
    } else if (newest) {
      if (answer === 'fixed') this.resend();
      else if (answer === 'failed') this.retryLater();
    }
  }

  /** Put the profile back to what it should show, card or no card. */
  private resend(): void {
    if (this.wanted) this.sendWanted();
    else void this.sendClear();
  }

  /**
   * Discord could not put the card up: have another go in a moment.
   *
   * Seen in a real log as "Unknown Error", soon after a change to a song whose
   * cover was new to it: when the request for a cover fails, the card goes with
   * it, and the profile keeps the one before. Nothing sent it again until the
   * next lines of the lyrics. Later each time, because its servers limit those
   * requests and asking faster would only make it last.
   */
  private retryLater(): void {
    const wait = Math.min(RETRY_MS * 2 ** this.refusals++, RETRY_MAX_MS);
    this.stopTimers();
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.resend();
    }, wait);
  }

  private stopTimers(): void {
    if (this.pendingTimer) clearTimeout(this.pendingTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.pendingTimer = null;
    this.retryTimer = null;
  }

  /** Nothing is wanted and nothing is on its way any more. */
  private forgetCards(): void {
    this.stopTimers();
    this.wanted = null;
    this.pending = false;
    this.cardInFlight = 0;
    this.refusals = 0;
    this.lastActivityJson = '';
    this.lastActivityArgs = '';
  }

  /**
   * Send `wanted`, now.
   * Optimized: builds JSON string directly to avoid intermediate object allocations.
   * A change is recorded in presenceBudget.
   */
  private sendWanted(): void {
    const activity = this.wanted;
    if (!activity) return;
    this.stopTimers();
    this.pending = false;
    this.lastSetActivityTime = performance.now();

    // Build the RPC activity object (Discord IPC SET_ACTIVITY format)
    const rpcActivity: Record<string, unknown> = {};
    if (activity.type != null) {
      let type = activity.type;
      if (!DiscordIPC.VALID_ACTIVITY_TYPES.has(type)) {
        // Discord's IPC hard-rejects Streaming(1) and Custom(4) for third-party
        // Rich Presence (confirmed via error code 4000: "type must be one of
        // [0, 2, 3, 5]"). Retrying with the same value would just fail forever
        // and spam the log every ~5s — fall back once, silently after that.
        if (!this.loggedInvalidActivityType) {
          log.warn(`Activity type ${type} is rejected by Discord for third-party Rich Presence (only Playing/Listening/Watching/Competing are allowed) — falling back to Listening.`);
          this.loggedInvalidActivityType = true;
        }
        type = 2; // Listening
      }
      rpcActivity.type = type;
    }
    // Discord's IPC accepts a `name` override even though the docs present it as
    // fixed to the application name — verified against the live client, which
    // echoes back the supplied value instead of the app's own name. It drives
    // both the presence card header and the "Listening to …" status line.
    if (activity.name) rpcActivity.name = padMin2(sanitize(activity.name)).slice(0, 128);
    // Which field the status line reads from: 0 = name, 1 = state, 2 = details.
    if (activity.status_display_type != null && DiscordIPC.VALID_STATUS_DISPLAY_TYPES.has(activity.status_display_type)) {
      rpcActivity.status_display_type = activity.status_display_type;
    }
    // Discord requires details/state to be at least 2 characters — pad if needed
    if (activity.details) rpcActivity.details = padMin2(sanitize(activity.details));
    if (activity.state) rpcActivity.state = padMin2(sanitize(activity.state));
    if (activity.timestamps) rpcActivity.timestamps = activity.timestamps;

    if (activity.assets) {
      const a = activity.assets;
      const assets: Record<string, string> = {};
      // Always set large_image (use default if not provided to avoid app logo)
      assets.large_image = a.large_image || 'https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/zkR9FspOnC79sb6532RdH.gif';
      /*
       * Say which cover went out, once per change.
       *
       * "The cover is missing on Discord" is otherwise unanswerable from the
       * log: the presence line records the words on the card and nothing about
       * the image, so there is no way to tell a cover that never resolved from
       * one Discord was handed and would not fetch. Those have different causes
       * and only one of them is ours.
       */
      if (assets.large_image !== this.lastLoggedLargeImage) {
        this.lastLoggedLargeImage = assets.large_image;
        log.info(`[ASSET] Large image: ${assets.large_image}`);
      }
      if (a.large_text) assets.large_text = sanitize(a.large_text);
      if (a.small_image) assets.small_image = a.small_image;
      if (a.small_text) assets.small_text = sanitize(a.small_text);
      // Clicking the cover opens this. metadata.large_image_url below was sent
      // alone until 2.8, and the cover was still not clickable on the profile.
      if (!this.largeUrlRejected && urlOk(activity.large_url)) assets.large_url = activity.large_url;
      rpcActivity.assets = assets;
    }

    // Button URLs have a wider ceiling (512) but the same failure mode.
    const buttons = (activity.buttons ?? []).filter(b => !!b.url && b.url.length <= 512);
    if (buttons.length) {
      rpcActivity.buttons = buttons.map(b => ({
        label: sanitize(b.label), url: b.url,
      }));
      const meta: Record<string, unknown> = {
        button_urls: buttons.map(b => b.url),
      };
      if (urlOk(activity.large_url)) meta.large_image_url = activity.large_url;
      rpcActivity.metadata = meta;
    } else if (urlOk(activity.large_url)) {
      rpcActivity.metadata = { large_image_url: activity.large_url };
    }

    if (urlOk(activity.details_url)) rpcActivity.details_url = activity.details_url;
    if (urlOk(activity.state_url)) rpcActivity.state_url = activity.state_url;

    // Serialize the activity body; skip full re-stringify if unchanged (heartbeats)
    const activityJson = JSON.stringify(rpcActivity);
    const nonce = `sa-${++this.nonceCounter}`;
    this.cardInFlight = this.nonceCounter;
    let payload: string;
    if (activityJson === this.lastActivityJson) {
      // Reuse cached args portion, only swap nonce
      payload = `{"cmd":"SET_ACTIVITY","args":${this.lastActivityArgs},"nonce":"${nonce}"}`;
    } else {
      // The presence content genuinely changed — worth one line. Heartbeats take
      // the branch above and stay silent, so this reads as a history of what the
      // profile actually showed, which is the only way to answer "Discord is
      // showing the wrong player" without guessing.
      // A card naming a site the extension saw keeps the site out of the log:
      // the header and the second line are where its name goes.
      log.info(activity.names_site
        ? `[PRESENCE] (a site, not logged) | ${rpcActivity.details || ''} | (not logged)`
        : `[PRESENCE] ${rpcActivity.name || '(app name)'} | ${rpcActivity.details || ''} | ${rpcActivity.state || ''}`);
      this.lastActivityJson = activityJson;
      this.lastActivityArgs = `{"pid":${this.pid},"activity":${activityJson}}`;
      payload = `{"cmd":"SET_ACTIVITY","args":${this.lastActivityArgs},"nonce":"${nonce}"}`;
      // Only a change spends Discord's budget: it drops a repeat unseen.
      presenceBudget.note(this.clientId);
    }
    this.sendFast(Opcode.FRAME, payload);
  }

  /** Last measured IPC pipe write latency in ms (for lyrics-engine EMA). */
  get lastWriteLatencyMs(): number { return this._lastWriteLatencyMs; }
  private _lastWriteLatencyMs = 0;

  async clearActivity(): Promise<void> {
    /*
     * Nothing queued may outlive the clear.
     *
     * setActivity() holds a payload back for up to 200ms when one has just
     * gone out, and two go out back to back whenever a card changes position
     * — so the clear that follows a pause landed *between* a push and its
     * held-back twin, and the twin then put the paused song straight back on
     * the profile, timer running, for as long as it stayed paused. The card
     * looked like it had never noticed the pause.
     */
    this.stopTimers();
    if (this.pending) {
      log.debug('[PRESENCE] Dropped a queued update — the card is being cleared');
      this.pending = false;
    }
    this.wanted = null;
    // The next payload is a fresh card, not a repeat of the one just cleared:
    // let it be logged as such rather than deduplicated into silence.
    const shown = this.lastActivityJson !== '';
    this.lastActivityJson = '';
    this.lastActivityArgs = '';
    if (!this.connected) return;
    // Taking a card down is a change too; clearing one already gone is not.
    if (shown) presenceBudget.note(this.clientId);
    await this.sendClear();
  }

  /** Not held back by a card still in flight: a clear applies at once, whatever that card does. */
  private async sendClear(): Promise<void> {
    // Use request() to wait for Discord's ACK (not just the write callback).
    // Short timeout — if Discord doesn't respond, we still proceed with shutdown.
    await this.request(Opcode.FRAME, {
      cmd: 'SET_ACTIVITY',
      args: { pid: process.pid },
      nonce: `sa-${++this.nonceCounter}`,
    }, 1500).catch(() => {});
  }

  /**
   * Graceful shutdown: clear presence, wait for Discord to process, then close.
   * Use this instead of clearActivity() + close() during shutdown.
   */
  async gracefulClose(): Promise<void> {
    this.shouldReconnect = false;
    this.cancelReconnect();
    if (this.connected && this.socket) {
      // Send clear and wait for Discord's response
      await this.clearActivity();
      // Extra drain time — let the IPC pipe fully flush
      await new Promise(r => setTimeout(r, 250));
    }
    this.closeSocket();
  }

  close(): void {
    this.shouldReconnect = false;
    this.cancelReconnect();
    this.closeSocket();
  }

  private closeSocket(): void {
    this.forgetCards();
    if (this.socket) {
      const sock = this.socket;
      this.socket = null;
      sock.end(() => sock.destroy());
      // Backstop for a pipe that never finishes flushing. Unref'd so it cannot
      // hold the process open for half a second on the way out.
      const hardClose = setTimeout(() => { if (!sock.destroyed) sock.destroy(); }, 500);
      hardClose.unref?.();
    }
    this.connected = false;
    this.rejectPending('IPC closed');
  }
}
