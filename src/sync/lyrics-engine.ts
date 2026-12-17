/**
 * High-precision lyrics sync engine.
 *
 * Design:
 *   - Event-driven (setTimeout-based), NOT polling — zero CPU between updates
 *   - Binary search for O(log n) initial positioning
 *   - Schedules next update at the exact ms when the next lyric line begins
 *   - Compensates for measured Discord IPC latency (EMA)
 *   - Drift detection + recalibration from Spotify progress updates
 *
 * This is the performance-critical path. Every optimization matters here.
 */

import { performance } from 'node:perf_hooks';
import { findLyricIndex } from '../core/lrc-parser.js';
import { createLogger } from '../core/logger.js';
import { PRESENCE_SPACING_MS } from '../core/presence-budget.js';
import { romanize } from '../core/romanize.js';
import { getCachedTranslation, isTranslationWorthFetching, translateText } from '../core/translate.js';
import { evictOldest } from '../core/utils.js';
import { coverTone, type CoverTone } from '../core/cover-tone.js';
import type { LyricLine, DiscordActivity, TrackData } from '../core/types.js';
import { isFilmSource } from '../core/film-source.js';
import { FILM_SITES } from '../core/film-sites.js';

const log = createLogger('LyricsEngine');

// Status message types for unified status system
 type StatusType = 'fetching' | 'found' | 'noLyrics' | 'flagged' | 'disabled';

// ── Timing constants ──
const BASE_OFFSET_MS = 100;       // Compensate for IPC + display delay (fire-and-forget ~10-30ms)
const DRIFT_THRESHOLD_MS = 500;   // Recalibrate if drift > 500ms (tighter sync)
const CC_DRIFT_THRESHOLD_MS = 800; // YouTube CC: tolerate poll jitter, only recalib on real desync
// Push sources don't use a cooldown at all — they report exact player position,
// so syncProgress() recalibrates on every drift above threshold (see syncProgress).
const RECALIB_COOLDOWN_MS = 120_000;  // Max 1 recalibration per 2 minutes (SMTC/desktop)
/**
 * Disagreement large enough that the playhead moved, rather than the clock slipping.
 *
 * The cooldown above exists so a burst of coarse OS readings cannot cascade
 * into a burst of re-seeks. It is the wrong answer for a user dragging the
 * progress bar: the engine's own clock is free-running, so a seek leaves it
 * describing a position the song left seconds ago, and under the cooldown the
 * lyrics stayed wrong for up to two minutes — for the rest of most songs.
 *
 * Four seconds separates the two cases with room to spare. The monotonic timer
 * drifts against a player by hundreds of milliseconds over a whole track, never
 * by seconds; a seek, a stall or a buffering pause clears this on the first
 * reading. isRepeatJump below catches the one shape this does not — a jump back
 * to the very start, which is a repeat rather than a seek and resets more state.
 */
const SEEK_DRIFT_MS = 4_000;
const MIN_UPDATE_INTERVAL_MS = 800;  // Discord rate-limit protection (~6 updates/5s)
const CC_UPDATE_INTERVAL_MS = 250;   // Fast updates for YouTube CC (lines change every 200-500ms)
/**
 * Closest two presence pushes may be.
 *
 * Mostly moot now that the card advances a pair at a time: the pair cadence is
 * half the line rate, which for any real song is already slower than this. It
 * stays as a burst guard — a seek, an album cover resolving and a pair change
 * can still land together — with the IPC layer's own 200ms floor underneath.
 *
 * Both values sit below the pair cadence of the content they apply to, so the
 * floor never throttles the pairs themselves. Throttling those would make the
 * window fall behind the song, which is the one thing the pair rule cannot
 * absorb.
 */
const RPC_MIN_PUSH_MS = 1_000;
/** Captions run several lines a second; their pairs need the room. */
const CC_RPC_MIN_PUSH_MS = 400;
/**
 * How far the contiguous window may fall behind the music before it gives up
 * and jumps.
 *
 * The window advances at most two lines per push so that nothing is skipped
 * (see pickDisplayIdx). On content dense enough that two lines per push is
 * slower than the song itself, holding the invariant would mean drifting
 * further behind with every push until the card was reading words from a
 * different verse. Past this much lag, showing the right line matters more
 * than showing every line.
 */
const MAX_COVERAGE_LAG_MS = 2_500;
/**
 * How far Kick's captions on the card may fall behind what is being said
 * before the card skips ahead to the newest lines.
 *
 * Paced at one change every four seconds (see paceLive), a card shows two
 * lines per change, eighty characters: faster than anyone speaks for long, so
 * a card that fell behind during a burst catches up. Showing every line costs
 * that delay; past this much, the card reads like a replay rather than what
 * the stream is saying, and the lines in between are given up.
 */
const LIVE_MAX_LAG_MS = 12_000;
const RPC_HEARTBEAT_MS = 5_000;       // Force RPC push every 5s even if text unchanged (keeps Discord UI fresh)
const EMA_ALPHA = 0.3;            // Exponential moving average weight for latency
const LYRIC_GAP_MS = 25_000;      // Switch to no-lyrics RPC display during gaps longer than this
// Floor between a normal push and the extra one a late-arriving translation
// asks for — see onTranslationArrived().
const TRANSLATION_REPUSH_MIN_MS = 400;

// ── Default album art (animated GIF) ──
const DEFAULT_ART = 'https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/zkR9FspOnC79sb6532RdH.gif';

// ── Random icon pool (all custom small image modes) ──
const RANDOM_ICON_POOL: [string, string][] = [
  ['https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/CmyJXMf4iahs7L24VfYDQ.gif', '🎧 Club Mode'],
  ['https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/VVjYzmfdMIF5hHA8SUnbi.gif', '✨ Radiate'],
  ['https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/I9CeTrPc17wqbDilQPN9K.gif', '💜 Purple Rad'],
  ['https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/HrMk6Gy5NrHDuNewWnUOR.gif', '🔴 Rouge'],
  ['https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/BUo3vfJ4QVWlghZJYuyIB.gif', '💙 Blue Rad'],
];

// ── Icons the 'auto' mode picks from, by the cover's colour (see cover-tone.ts) ──
const TONE_ICONS: Record<CoverTone, [string, string]> = {
  red: ['https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/HrMk6Gy5NrHDuNewWnUOR.gif', '🔴 Rouge'],
  dark_red: ['https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/6sALSWqWzao3chNZzHCXy.gif', '🩸 Bleeding'],
  blue: ['https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/BUo3vfJ4QVWlghZJYuyIB.gif', '💙 Blue Rad'],
  purple: ['https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/I9CeTrPc17wqbDilQPN9K.gif', '💜 Purple Rad'],
  green: ['https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/VVjYzmfdMIF5hHA8SUnbi.gif', '✨ Radiate'],
};

/**
 * Prime Video's logo: the icon of its Discord application (see
 * PLATFORM_DISCORD_APP_IDS in backend.ts), served by Discord itself, so the
 * card's badge and the icon Discord's Active Now list shows are one picture.
 * A new icon set in the Developer Portal gets a new address: this one keeps
 * showing the old picture until it is changed here.
 */
const PRIME_VIDEO_LOGO = 'https://cdn.discordapp.com/app-icons/1572804675755966535/5c8868e507c774a2036deac4811a328e.png';

/**
 * Netflix's logo, the picture Sam chose for the card's badge (2026-11-20),
 * on the host the other platforms' badges use. Also the large image of a
 * film the page names no poster for, which on Netflix is most of them: its
 * watch page has none to give (see sites/netflix.js).
 */
const NETFLIX_LOGO = 'https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/tkkhcznpSMvHxK9zQFk3l.png';

/**
 * Where each film site's verb is set (Watching or Listening to, on every
 * card): its own key, as a Short has rpc_shorts_activity_type. The window
 * sets them all together (see FILM_ACTIVITY_KEYS in ui/src/card-editor.js).
 */
const FILM_ACTIVITY_KEYS: Record<string, string> = Object.fromEntries(FILM_SITES.map(s => [s.source, String(s.activityKey)]));

/**
 * The "logo" asset Sam put on each of these platforms' Discord applications
 * (2026-11-22, see PLATFORM_DISCORD_APP_IDS in backend.ts), as the address
 * Discord serves it at rather than by its key. A key names an asset of the
 * application the card is published under, and a card does not always land
 * on its own: a second Disney+ tab borrows another application, where "logo"
 * would be that application's picture or none at all. The address is the
 * same picture on any of them. Replaced in the Developer Portal, an asset
 * gets a new id, and this keeps showing the old one until it is changed here.
 * A film site's logo is also the large picture of a film its page names no
 * poster for, as Netflix's is (PLATFORM_LARGE_IMAGES).
 */
const appAsset =(appId: string, assetId: string) => `https://cdn.discordapp.com/app-assets/${appId}/${assetId}.png`;
const AMAZON_MUSIC_LOGO = appAsset('1573933460308107434', '1573937101358108772');
const DISNEY_PLUS_LOGO = appAsset('1573934489686638652', '1573937559925563402');
const APPLE_TV_LOGO = appAsset('1573935003824562286', '1573937359999996054');
const PARAMOUNT_PLUS_LOGO = appAsset('1573935828713996442', '1573937290399711382');
const CRUNCHYROLL_LOGO = appAsset('1573936266884423680', '1573937220673609738');
const CRAVE_LOGO = appAsset('1573936483268820992', '1573936998178234529');

/**
 * Vybecord's own logo: the badge of every card whose player has no Discord
 * application of its own, and so goes up under Vybecord's (ownAppIds in
 * backend.ts), whose icon is the same V. Sam's picture (2026-12-17). Those
 * players used to wear Radiate's animated badge as a stand-in, and a browser
 * tab nobody could name wore YouTube's.
 */
const VYBECORD_LOGO = 'https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/kzWDAx29cZj5uygeMd2Bu.png';

// ── Platform icons (external URLs — rendered by Discord image proxy) ──
// Note: Discord no longer supports external URLs for small_image. Using compatible host.
//
// One per platform with a Discord application of its own (PLATFORM_DISCORD_APP_IDS
// in backend.ts), and only those: a source missing here is a Vybecord card, with
// VYBECORD_LOGO for its badge and Vybecord in its header (see rebuildTrackCache).
const PLATFORM_ICONS: Record<string, [string, string]> = {
  // Streaming services
  spotify: ['https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/ynkf4PMICGeuMIvv7CXpC.png', 'Spotify'],
  apple_music: ['https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/ICa0AUJOip2kfiPnSCfDq.png', 'Apple Music'],
  amazon_music: [AMAZON_MUSIC_LOGO, 'Amazon Music'],
  soundcloud: ['https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/AUyaLDvEnlp1O2fX4HTvX.png', 'SoundCloud'],
  youtube_music: ['https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/2Fhe7kDaQIQjvCtdlhlmo.png', 'YouTube Music'],
  youtube: ['https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/2Fhe7kDaQIQjvCtdlhlmo.png', 'YouTube'],
  kick: ['https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/MUt6rne1YSKthqduqQF4N.jpg', 'Kick'],
  twitch: ['https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/VGmX6BMle1xqCoM7LDX4w.png', 'Twitch'],
  prime_video: [PRIME_VIDEO_LOGO, 'Prime Video'],
  netflix: [NETFLIX_LOGO, 'Netflix'],
  disney_plus: [DISNEY_PLUS_LOGO, 'Disney+'],
  paramount_plus: [PARAMOUNT_PLUS_LOGO, 'Paramount+'],
  apple_tv: [APPLE_TV_LOGO, 'Apple TV'],
  crave: [CRAVE_LOGO, 'Crave'],
  crunchyroll: [CRUNCHYROLL_LOGO, 'Crunchyroll'],
};

/**
 * What the players with no application of their own are called, for the
 * badge's hover text and the button. A browser is named after itself: a tab
 * whose site nobody could tell is not YouTube, which is what all of them were
 * called until the extension could name the site (web-pages.ts).
 */
const PLAYER_NAMES: Record<string, string> = {
  deezer: 'Deezer', tidal: 'Tidal', bandcamp: 'Bandcamp',
  browser_chrome: 'Chrome', browser_firefox: 'Firefox', browser_edge: 'Edge', browser_brave: 'Brave',
  browser_opera: 'Opera', browser_vivaldi: 'Vivaldi', browser_zen: 'Zen',
  vlc: 'VLC', foobar2000: 'foobar2000', musicbee: 'MusicBee', aimp: 'AIMP', winamp: 'Winamp',
  mediamonkey: 'MediaMonkey', groove: 'Groove Music', wmp: 'Windows Media Player',
};

/** A browser tab Windows could not name and the extension did not either. */
const isUnnamedTab = (d: TrackData) => !d.web_page && (d.media_source.startsWith('browser_') || d.media_source === 'unknown');

/** Where a track plays, as the card names it: the site, the service, the player. */
function whereName(d: TrackData): string {
  const src = d.media_source || '';
  return d.web_page?.name || PLATFORM_ICONS[src]?.[1] || PLAYER_NAMES[src] || '';
}

/** The placeholder a media session with no artist gets (buildTrack in native-media-source.ts). */
const NO_ARTIST = 'Unknown';

/**
 * What the card shows where the artist goes, and whether it is a place rather
 * than a person (no microphone in front of it, and no search for it behind).
 *
 * A page on a site Vybecord has no script for shows the site (Sam,
 * 2026-12-17): its artist field holds whatever the page published, an
 * uploader or nothing at all. A tab nobody could name shows its own artist
 * when it has one, and otherwise the browser, where it used to say
 * "🎤 Unknown".
 */
function cardArtist(d: TrackData): { text: string; place: boolean } {
  if (d.web_page) return { text: d.web_page.name, place: true };
  const artist = deduplicateArtist(d.track_name, d.artist_name);
  if (isUnnamedTab(d) && (!artist || artist === NO_ARTIST)) {
    return { text: PLAYER_NAMES[d.media_source] ?? '', place: true };
  }
  return { text: artist, place: false };
}

// ── Platform-specific large images, for a card with no picture of its own ──
// An asset name uploaded to the platform's Discord application, or a full URL.
const PLATFORM_LARGE_IMAGES: Record<string, string> = {
  kick: 'kicklogo.png',
  // A film the page names no poster for: the player moved on to it by itself.
  prime_video: PRIME_VIDEO_LOGO,
  // Netflix's watch page names none.
  netflix: NETFLIX_LOGO,
  // Nor does Disney+'s, as far as anyone has found; the others name one on
  // some pages and not on others (see their scripts in extension/src/sites).
  disney_plus: DISNEY_PLUS_LOGO,
  paramount_plus: PARAMOUNT_PLUS_LOGO,
  apple_tv: APPLE_TV_LOGO,
  crave: CRAVE_LOGO,
  crunchyroll: CRUNCHYROLL_LOGO,
};

export interface LyricsEngineCallbacks {
  /** Called when the lyric display should update. Return measured RPC latency in ms (or 0). */
  onLyricChange: (current: string, next: string, prev: string) => number;
  /** Called to update Discord RPC with the full activity payload. */
  onRpcUpdate: (activity: DiscordActivity) => void;
  /**
   * How long this card should wait before it changes on Discord again, 0 if it
   * may now (presence-budget.ts). Asked by live captions only, which have
   * something new more often than Discord shows a change.
   */
  presenceWait?: () => number;
}

export class LyricsEngine {
  private lyrics: LyricLine[] = [];
  private currentIdx = -1;
  private timer: ReturnType<typeof setTimeout> | null = null;

  // High-resolution timing
  private trackStartHr = 0;      // performance.now() at track start
  private initialProgressMs = 0; // progress_ms at track start
  private trackStartUnix = 0;    // unix second the track began — Discord's progress bar reads this

  // Track metadata (for building RPC payloads)
  private trackData: TrackData | null = null;
  private rpcConfig: Record<string, unknown> = {};

  // RPC latency compensation
  private measuredLatencyMs = 0;

  // Rate limiting
  private lastUpdateTime = 0;
  private lastCurrentText = '';
  private lastNextText = '';
  private lastEmittedIdx = -1;

  // Timer optimization: avoid re-scheduling if target unchanged
  private nextFireTimeMs = -1;

  // RPC dedup (match Python: only push when content actually changes)
  private lastRpcDetails = '';
  private lastRpcState = '';
  private lastLargeImage = '';
  private lastLargeText = '';
  private lastRpcIdx = -1;
  private lastRpcStartTs = 0;
  /** The line the card is currently showing in `details`. */
  private shownIdx = -1;
  /** Highest line index that has appeared on the card in either field. */
  private lastCoveredIdx = -1;
  private lastRpcPushTime = 0; // Monotonic timestamp of last RPC push (for heartbeat)
  private rpcFlushTimer: ReturnType<typeof setTimeout> | null = null; // trailing push — see emitUpdate
  private forceRpc = false;    // next emit publishes whatever the floor says — see forceRpcPush

  // Per-track cached constants (avoid re-computing on every lyric line change)
  private cachedSpotifySearch = '';
  private cachedArtistSearch = '';
  private cachedButtons: { label: string; url: string }[] = [];
  private cachedLargeImage = '';
  private cachedIcon: [string, string] | null = null;
  private cachedPlatText = '';  // Pre-built "Playing on X" string (avoids concat per emit)

  // Pre-resolved per-track URLs — see the note on the three fields below.
  /**
   * Where each field points.
   *
   * Each one follows what the field shows rather than a setting, because the
   * two used to be able to disagree: the state field shows the artist whenever
   * the context is redundant, and shows a lyric line whenever lyrics are on,
   * while its link went to the playlist in both cases. Clicking a name took
   * you somewhere it did not name.
   *
   * cachedDetailsUrl is the track: the details field shows the title, or a
   * line of that track's lyrics. cachedStateUrl is the metadata answer only --
   * the context or the artist, matching the branch in rebuildNoLyricsCache;
   * while lyrics are showing, the state field is a lyric line and takes the
   * track link instead. cachedLargeUrl depends on the platform: see
   * largeImageUrl.
   */
  private cachedDetailsUrl = '';
  private cachedStateUrl = '';
  private cachedLargeUrl = '';

  // Pre-computed no-lyrics display parts (avoid deduplicateArtist + toLowerCase per emit)
  private cachedDisplayArtist = '';
  /** cachedDisplayArtist names a site or a browser, not an artist (cardArtist). */
  private cachedArtistIsPlace = false;
  private cachedHasAlbum = false;
  private cachedInfoText = '';
  private cachedIsRedundantCtx = true;  // Pre-computed per track (avoids 3× toLowerCase per emit)
  private cachedContextName = '';  // Displayable context name (with Liked Songs fallback)
  private cachedPlayModeSuffix = '';  // '🔀' or '🔂' appended to playlist/album in RPC

  private callbacks: LyricsEngineCallbacks | null = null;
  private running = false;

  // Unified status message system with priority (higher = more important)
  // Priority: disabled(50) > flagged(40) > noLyrics(30) > found(20) > fetching(10) > none(0)
  private statusMessage: { type: StatusType; text: string; priority: number } | null = null;
  private statusMessageTimer: ReturnType<typeof setTimeout> | null = null;
  private statusMessageExpiry = 0; // timestamp when current message expires

  // Instrumental gap: switch RPC to no-lyrics display when gap between lines > LYRIC_GAP_MS
  private inLyricGap = false;
  private gapTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  // CC-sourced lyrics use faster update interval
  private isCC = false;
  // Push sources skip the recalibration cooldown entirely: they report the
  // player's own position, so there is nothing to debounce. Set for every
  // extension-fed source (Spicetify, YouTube, SoundCloud, Bandcamp, Kick,
  // Twitch) — see _from_push in types.ts.
  private isPushSource = false;
  /**
   * The lyrics are captions from setLiveLines: shown as they are said, not
   * timed against the playhead, so nothing that walks the lines by position
   * may touch them.
   */
  private liveLines = false;
  /**
   * The time of the first caption line shown after the card last went back to
   * the title: no line older than this goes on top of a newer one.
   */
  private liveFloor = 0;
  /**
   * Kick's captions: the time of the newest line the card has shown in full,
   * or skipped. Lines are told apart by time, since every report brings a new
   * array and old lines drop off its front.
   */
  private liveShownThrough = 0;
  /** The caption lines on the card, as they read when it was pushed. */
  private liveCard: { time: number; text: string }[] = [];
  /** When captions last changed the card, for their own spacing. */
  private lastLivePushAt = -Infinity;
  /** A line on the card has a translation now: worth a change of its own, in turn. */
  private liveRedraw = false;
  private lastRecalibTime = 0;

  // Auto-offset detection: compensates for systematically early/late lyrics
  private autoOffsetMs = 0;

  // Random icon mode: icon picked once per track
  private randomIconPick: [string, string] | null = null;

  // Pre-computed repeat group table (built once per lyrics load, O(1) lookups on emit)
  private groupStart: Int32Array = new Int32Array(0);  // groupStart[i] = first index of the group containing i
  private groupDisplay: string[] = [];                 // groupDisplay[i] = display text for line i (with xN suffix)
  private groupMultiplier: number[] = [];               // groupMultiplier[i] = multiplier value for line i (0 = no multiplier)

  // Romanization cache: avoids re-computing romanize() for the same lyric text
  private romanizeCache = new Map<string, string>();

  // Cached config flags (rebuilt on config change, avoid per-emit boolean casts)
  private cfgShowLyrics = true;
  private cfgRomanize = false;
  private cfgActivityType = 2;
  /** A Short's verb on any card: Watching (3), or Listening (2) when set so. */
  private cfgShortsActivityType = 3;
  /** The same for a film or an episode, on the film site's own key (FILM_ACTIVITY_KEYS). */
  private cfgFilmActivityType = 3;
  private cfgStatusDisplay = 'app';
  private cachedStatusName = '';
  private cfgShowPlaylist = true;
  private cfgHideSmallIcon = false;
  private cfgIconMode: 'default' | 'dance' | 'radiate' | 'purple_rad' | 'rouge' | 'lrc_off' | 'bleeding' | 'blue_rad' | 'random' | 'auto' = 'default';
  /** The cover's colour, for the 'auto' icon mode; null until known, or when no icon matches. */
  private cachedTone: CoverTone | null = null;
  private cfgRpcTranslate = false;
  private cfgTranslateLang = '';
  /**
   * The platform's name, for the header, when the card is published under
   * some other application — see borrowed_app in backend.ts. Empty otherwise,
   * and the application's own name shows as it always has.
   */
  private cfgBorrowedName = '';

  setCallbacks(cbs: LyricsEngineCallbacks): void {
    this.callbacks = cbs;
  }

  /**
   * Unified status message handler with priority system.
   * Higher priority messages override lower priority ones.
   * Messages auto-expire after durationMs.
   */
  private setStatusMessage(type: StatusType, text: string, priority: number, durationMs: number): void {
    const now = performance.now();

    // Check if a higher priority message is currently active and not expired
    if (this.statusMessage && this.statusMessage.priority > priority && now < this.statusMessageExpiry) {
      return; // Don't override higher priority message
    }

    // Update unified status
    this.statusMessage = { type, text, priority };
    this.statusMessageExpiry = now + durationMs;

    // Clear existing timer
    if (this.statusMessageTimer) {
      clearTimeout(this.statusMessageTimer);
      this.statusMessageTimer = null;
    }

    this.forceRpcPush(); // bypass rate limiter and push floor
    this.emitUpdate();

    // Set expiry timer
    if (durationMs > 0 && durationMs < 60000) { // sanity check: max 60s
      this.statusMessageTimer = setTimeout(() => {
        // Only clear if this message is still the current one
        if (this.statusMessage?.type === type) {
          this.clearStatusMessage();
        }
      }, durationMs);
    }
  }

  /** Clear current status message and reset to normal display. */
  private clearStatusMessage(): void {
    this.statusMessage = null;
    this.statusMessageExpiry = 0;
    if (this.statusMessageTimer) {
      clearTimeout(this.statusMessageTimer);
      this.statusMessageTimer = null;
    }
    this.forceRpcPush();
    this.emitUpdate();
  }

  /** Flash "🚩 Lyrics Not Matching" for 5s when the user flags bad lyrics. */
  setLyricsFlagged(): void {
    // Clear lyrics first so they stop displaying before the message appears
    this.lyrics = [];
    this.currentIdx = -1;
    this.setStatusMessage('flagged', '🚩 Lyrics Not Matching', 40, 5000);
  }

  /**
   * Flash "🚫 Lyrics Disabled" for 7s when lyrics are toggled off.
   * Currently unused — kept as the entry point for the `disabled` status type.
   */
  setLyricsDisabled(): void {
    this.setStatusMessage('disabled', '🚫 Lyrics Disabled', 50, 7000);
  }

  /**
   * Start syncing lyrics for a new track.
   * Called when a new track is detected.
   */
  startTrack(
    lyrics: LyricLine[],
    trackData: TrackData,
    rpcConfig: Record<string, unknown>,
  ): void {
    // Preserve status message when restarting (e.g., when flagging lyrics)
    const preserveStatus = this.statusMessage !== null;
    this.stop(preserveStatus);
    this.running = true;
    this.lyrics = lyrics;
    this.isCC = lyrics.length > 0 && lyrics[0].source === 'cc';
    this.isPushSource = !!trackData._from_push;
    this.lastRecalibTime = 0;
    this.buildGroupTable();
    this.detectAutoOffset();
    this.trackData = trackData;
    this.rpcConfig = rpcConfig;
    this.anchorClock(trackData.progress_ms);
    this.lastCurrentText = '';
    this.lastNextText = '';
    this.lastUpdateTime = 0;
    this.lastEmittedIdx = -1;
    this.lastRpcDetails = '';
    this.lastRpcState = '';
    this.lastLargeText = '';
    this.lastLargeImage = '';
    this.lastRpcIdx = -1;
    this.lastRpcPushTime = 0;
    this.nextFireTimeMs = -1;
    this.inLyricGap = false;
    this.romanizeCache.clear();

    // Pick random icon for this track (if random mode is on)
    if ((rpcConfig.random_icon_mode as boolean) === true) {
      this.randomIconPick = RANDOM_ICON_POOL[Math.floor(Math.random() * RANDOM_ICON_POOL.length)];
    } else {
      this.randomIconPick = null;
    }

    // Pre-compute per-track constants (hot-path optimization)
    this.rebuildTrackCache();
    this.rebuildNoLyricsCache();

    // Find initial position
    const baseMs = this.isCC ? 50 : BASE_OFFSET_MS;
    const offset = baseMs + this.measuredLatencyMs + this.getTotalOffsetMs();
    this.currentIdx = findLyricIndex(lyrics, trackData.progress_ms + offset);
    this.resetCoverage();

    // Don't force display of first line if before its timestamp
    // Let it display naturally when its time comes to avoid showing it too early

    log.info(`[START] Track "${trackData.track_name}" | ${lyrics.length} lyrics | progress=${trackData.progress_ms}ms | idx=${this.currentIdx} | autoOffset=${this.autoOffsetMs}ms`);

    // Emit initial state immediately
    this.emitUpdate();

    // Schedule next
    if (lyrics.length > 0) {
      this.scheduleNext();
    }

    // Start RPC heartbeat — forces Discord to refresh display periodically
    this.clearHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.running) this.emitUpdate();
    }, RPC_HEARTBEAT_MS);
  }

  /**
   * Apply a different RPC config to the track already running, in place.
   *
   * For the moment a presence changes position on the profile: the two cards
   * may run under different lyric settings, and the one that just moved has
   * to take up the setting of the position it landed on. Restarting the track
   * would re-anchor the clock on a reading up to a poll old and blank the
   * card for a beat; rebuilding the caches and republishing does neither.
   */
  updateConfig(rpcConfig: Record<string, unknown>): void {
    // Most swaps change nothing for the card — the two positions run under
    // the same settings — and a republish for nothing is one more payload
    // for the rate limiter to hold back.
    if (JSON.stringify(rpcConfig) === JSON.stringify(this.rpcConfig)) return;
    this.rpcConfig = rpcConfig;
    if (!this.running || !this.trackData) return;
    this.rebuildTrackCache();
    this.rebuildNoLyricsCache();
    this.pushRpcNow();
  }

  /**
   * Take up changed settings on the track already running, without restarting it.
   *
   * For a change made in Settings or the tray while a card is up. startTrack()
   * would re-anchor the clock on the track's last reading — seconds old for a
   * Spotify push held back by a minimised window — and blank the card for a
   * beat. This keeps the clock and the line, rebuilds what the settings feed,
   * and republishes to the window as well as to Discord, since a romanisation
   * or translation switch changes what both show. Unlike updateConfig() it
   * publishes even when the card's own settings did not move: the change may be
   * to whether the card is up at all, and an unchanged payload costs nothing,
   * the IPC layer drops it.
   */
  applyConfig(rpcConfig: Record<string, unknown>): void {
    const offsetMs = (rpcConfig.lyrics_offset_ms as number) || 0;
    const offsetMoved = offsetMs !== this.getUserOffsetMs();
    this.rpcConfig = rpcConfig;
    if (!this.running || !this.trackData) return;
    this.rebuildTrackCache();
    this.rebuildNoLyricsCache();
    // The offset decides which line is due: re-seat the index and the timer.
    if (offsetMoved && this.lyrics.length && !this.liveLines) {
      this.updateOffset(offsetMs);
      return;
    }
    this.resetDedup();
    this.emitUpdate();
  }

  /**
   * Hot-inject lyrics into the running engine without restarting timing.
   * Called when lyrics arrive asynchronously after startTrack([], ...).
   * Avoids the stop/start gap that causes a visible Discord freeze.
   */
  injectLyrics(lyrics: LyricLine[], trackData?: TrackData): void {
    if (!this.running) return;
    if (trackData) {
      this.trackData = trackData;
      this.rebuildTrackCache();
    }
    this.lyrics = lyrics;
    this.liveLines = false;
    const wasCC = this.isCC;
    this.isCC = lyrics.length > 0 && lyrics[0].source === 'cc';
    this.buildGroupTable();
    this.detectAutoOffset();

    // Rebuild buttons when CC state changed (e.g. "Listen on Spotify" → "Watch on YouTube")
    if (this.isCC !== wasCC && this.trackData) {
      this.rebuildButtons(this.trackData, this.trackData.media_source || 'spotify');
    }

    // Position within the lyrics using current elapsed time
    const baseMs = this.isCC ? 50 : BASE_OFFSET_MS;
    const offset = baseMs + this.measuredLatencyMs + this.getTotalOffsetMs();
    this.currentIdx = findLyricIndex(lyrics, this.getElapsedMs() + offset);
    this.resetCoverage();

    // Don't force display of first line if before its timestamp
    // Let it display naturally when its time comes

    // Reset dedup so the first lyric pushes immediately
    this.lastRpcDetails = '';
    this.lastRpcState = '';
    this.lastRpcIdx = -1;
    this.lastEmittedIdx = -1;
    this.forceRpcPush();

    log.info(`[INJECT] ${lyrics.length} lyrics injected at idx=${this.currentIdx}`);
    this.emitUpdate();

    // Reschedule from current position
    this.cancelTimer();
    if (lyrics.length > 0) {
      this.scheduleNext();
    }
  }

  /**
   * Captions, as they are spoken (see live-captions.ts): a live stream's, or a
   * past broadcast's as it plays. A film's subtitles too, as its player shows
   * them (see subtitle-lines.ts): read off the player for the same reason.
   *
   * Not injectLyrics: those lines are timed against a song and the scheduler
   * walks them, while these arrive already in the past and the newest is always
   * where the stream is. So the scheduler stays out of it (liveLines), and the
   * card shows the two newest lines, the newer one under the arrow where a
   * song's next line goes. A past broadcast's captions are read off its player
   * the same way, rather than timed against its position: they are only known
   * once the player has shown them.
   *
   * Every new line turns the page, where a song's card turns one every two
   * lines. A song can afford that because its next line is known in advance; a
   * stream's is not. Held back for the line after it, the newest line reached
   * the card three to five seconds late, and never at all when the streamer
   * stopped talking there (replaying a real Kick tab's pushes). And the newest
   * line is the one being said, growing as the words come (`open`), so the
   * card scrolls the way Kick's own two-line captions do: a push each time it
   * grows, about one every three seconds on a real broadcast's captions, well
   * under what a song with fast lyrics sends.
   *
   * The array is replaced, never edited, so an unchanged transcript is the
   * same array and costs nothing.
   */
  setLiveLines(lines: LyricLine[]): void {
    if (!this.running || !this.trackData) return;
    if (lines === this.lyrics || (!lines.length && !this.lyrics.length)) return;
    /*
     * How long nothing new has been said. A line this call brought was cut
     * just now. Lines handed to an engine that had none are as old as they
     * are: a card started again — a paused past broadcast playing on — takes
     * up the transcript it left, and under a fresh wait the last thing said
     * before the pause went back on the card as if it were being said.
     */
    const quietMs = this.lyrics.length || !lines.length ? 0 : performance.now() - lines[lines.length - 1].time;
    /*
     * The line before the newest goes on top, as the context it is — unless
     * it was said before the card went back to the title: before a quiet, a
     * seek or a pause. On top of the newest it read as said just now. The
     * newest line grows where it stands, so the first one after the title
     * stays alone through every report of it, not only the first, until the
     * line after it starts.
     */
    const showing = !this.inLyricGap;
    /*
     * A subtitle's two rows came on together and are one thing said: the
     * first stays on top of the second even right after the title, where
     * Kick's line before the newest would not (see subtitle-lines.ts).
     */
    const together = lines.length > 1 && !!lines[lines.length - 1].withPrevious;
    if (!showing && lines.length) this.liveFloor = lines[lines.length - (together ? 2 : 1)].time;
    const paired = lines.length > 1 && (showing || together) && lines[lines.length - 2].time >= this.liveFloor;
    this.lyrics = lines;
    this.liveLines = lines.length > 0;
    this.cancelTimer();
    this.buildGroupTable();
    this.currentIdx = paired ? lines.length - 2 : lines.length - 1;
    this.resetCoverage();
    // Indexes move as old lines drop off the front: find the card's top line
    // again by its time, so a republish shows what the card shows.
    const top = this.liveCard.length ? lines.findIndex(l => l.time === this.liveCard[0].time) : -1;
    if (top >= 0) this.shownIdx = top;
    else this.liveCard = [];
    /*
     * A stream that has gone quiet goes back to its title and category after
     * the same wait as a song's instrumental break, rather than leaving the
     * last thing said on the card for the rest of the stream.
     */
    this.inLyricGap = quietMs >= LYRIC_GAP_MS;
    if (lines.length && !this.inLyricGap) {
      this.gapTimer = setTimeout(() => {
        if (!this.running) return;
        this.inLyricGap = true;
        this.resetDedup();
        this.emitUpdate();
      }, LYRIC_GAP_MS - quietMs);
    }
    // Lines taken away (a past broadcast skipped through) make no new pair
    // due, and without this the card kept them until the next heartbeat.
    if (!lines.length && showing) this.forceRpcPush();
    this.emitUpdate();
  }

  /**
   * Hot-update track metadata (e.g. enriched album art) without restarting the engine.
   */
  updateTrackData(trackData: TrackData): void {
    if (!this.running) return;
    this.trackData = trackData;
    /*
     * Which clock the positions are now coming from.
     *
     * Set at startTrack for the ordinary case, and it used to stay there for
     * the life of the track — right until a source handed the song over
     * mid-play (see isHandoff in backend.ts). Then the engine went on trusting
     * an OS session's coarse readings the way it trusts a push source's exact
     * ones, or holding a push source's exact ones behind the cooldown meant for
     * coarse ones. Everything else that calls this passes a track derived from
     * the one already playing, so for those the value is simply unchanged.
     */
    this.isPushSource = !!trackData._from_push;
    // Refresh cached values (album art, URLs, display text may have changed)
    this.rebuildTrackCache();
    this.rebuildNoLyricsCache();
    // Reset RPC dedup + rate limiter so the enriched art pushes immediately
    this.lastLargeImage = '';
    this.forceRpcPush();
    this.emitUpdate();
  }

  /**
   * Live-update the lyrics offset without restarting the engine.
   * Called when the user drags the offset slider.
   */
  updateOffset(offsetMs: number): void {
    this.rpcConfig.lyrics_offset_ms = offsetMs;
    // Captions are not timed against anything an offset could move.
    if (!this.running || !this.lyrics.length || this.liveLines) return;

    // Re-position within lyrics
    const baseMs = this.isCC ? 50 : BASE_OFFSET_MS;
    const offset = baseMs + this.measuredLatencyMs + offsetMs + this.autoOffsetMs;
    this.currentIdx = findLyricIndex(this.lyrics, this.getElapsedMs() + offset);
    this.resetCoverage();

    // Reset dedup so the new position pushes immediately
    this.lastRpcDetails = '';
    this.lastRpcState = '';
    this.lastRpcIdx = -1;
    this.forceRpcPush();

    this.emitUpdate();

    // Reschedule from new position
    this.cancelTimer();
    this.nextFireTimeMs = -1;
    this.scheduleNext();
  }

  /**
   * Update progress from a Spotify poll (drift correction).
   * Called periodically with fresh progress from the API.
   */
  syncProgress(progressMs: number, trackData?: TrackData): void {
    if (!this.running) return;

    let artChanged = false;
    let modeChanged = false;
    let linkChanged = false;
    let whereChanged = false;

    if (trackData) {
      /*
       * Keep the resolved cover across polls.
       *
       * The OS session hands over a fresh object every tick carrying the local
       * '/api/thumbnail' placeholder, which would otherwise overwrite the public
       * URL resolved for this track and blank the art on Discord.
       *
       * This used to test for 'catbox.moe' specifically, from when covers were
       * uploaded to that host. Uploading is gone — covers now come from a music
       * CDN — so that test could never fire again. Matching any resolved http(s)
       * URL is what was meant all along, and it does not care where it came from.
       */
      const resolvedArt = /^https?:\/\//.test(this.trackData?.album_art_url ?? '')
        ? this.trackData!.album_art_url
        : null;
      if (resolvedArt && !/^https?:\/\//.test(trackData.album_art_url ?? '')) {
        trackData.album_art_url = resolvedArt;
      }

      // Compare AFTER the restore, not before: the OS hands us a fresh object
      // every poll carrying the local '/api/thumbnail' placeholder, so comparing the
      // raw incoming value would report a change on every tick and force a redundant
      // RPC push. What matters is whether the *effective* art actually moved.
      if (this.trackData) {
        artChanged = trackData.album_art_url !== this.trackData.album_art_url
          // Where the cover leads can arrive after the track does, the way the
          // cover itself can: a stream's category page is looked up by name
          // and moves when the streamer switches game, without the stream
          // becoming a new track (twitch-source.ts).
          || (trackData.album_url ?? '') !== (this.trackData.album_url ?? '');
        modeChanged = trackData.is_shuffle !== this.trackData.is_shuffle ||
                      trackData.repeat_mode !== this.trackData.repeat_mode ||
                      // The Web API names a playlist a beat after the song
                      // starts (it is a second request), so the name can
                      // arrive mid-track. Spotify only: on a stream this field
                      // is a follower count, which is not worth a push.
                      (trackData.media_source === 'spotify'
                        && (trackData.context_name ?? '') !== (this.trackData.context_name ?? ''));
        // A Short's channel page can come a beat after the Short does: YouTube
        // is asked for it when the extension could not read it off the page
        // (youtube-channel.ts). The words stay, where the line leads changes.
        // Shorts only: one source sets it, once, so it cannot flicker.
        linkChanged = !!trackData.is_short
          && (trackData.artist_url ?? '') !== (this.trackData.artist_url ?? '');
        // Where a tab plays can be learnt after it started: the extension
        // reports its tabs on its own timing (web-pages.ts), and its report
        // can name the site, or show the tab to be on a service after all.
        // Badge, header, artist line, links and button all follow.
        whereChanged = trackData.media_source !== this.trackData.media_source
          || (trackData.web_page?.url ?? '') !== (this.trackData.web_page?.url ?? '')
          || (trackData.web_page?.name ?? '') !== (this.trackData.web_page?.name ?? '');
      }
      this.trackData = trackData;
    }

    if (whereChanged) {
      this.rebuildTrackCache();
      this.rebuildNoLyricsCache();
      this.lastLargeImage = '';
      this.resetDedup();
      this.emitUpdate();
    }

    // Force RPC update when album art changes (even without lyrics)
    if (artChanged) {
      this.rebuildTrackCache();   // rebuild cached image BEFORE emitting
      this.lastLargeImage = '';   // reset dedup so the new art actually pushes
      this.forceRpcPush();
      this.emitUpdate();
    }

    // Force RPC update when shuffle/repeat mode changes
    if (modeChanged) {
      this.rebuildNoLyricsCache();
      this.lastRpcDetails = '';   // reset dedup so new suffix pushes
      this.forceRpcPush();
      this.emitUpdate();
    }

    // The link is not part of what the dedup compares, so the push is forced.
    if (linkChanged) {
      this.rebuildNoLyricsCache();
      this.resetDedup();
      this.emitUpdate();
    }

    // progressMs = -1 means "metadata-only update, skip drift recalibration"
    // Used by web sources (SoundCloud, browser) where SMTC position is unreliable
    if (progressMs < 0) return;

    // Live streams: no lyrics, no duration — skip drift recalibration entirely
    if (this.trackData?.is_live) return;

    const currentElapsed = this.getElapsedMs();
    const drift = Math.abs(currentElapsed - progressMs);
    const threshold = this.isCC ? CC_DRIFT_THRESHOLD_MS : DRIFT_THRESHOLD_MS;
    const now = performance.now();

    /*
     * A past broadcast showing its captions: the clock follows the player as
     * for any video, but the lines are not looked up by position, which
     * captions do not have. A seek puts the title back until the player shows
     * what is said where it landed — the source starts the lines over then
     * (see KickSource), and this push would otherwise go out first, with the
     * lines from before the jump.
     */
    if (this.liveLines) {
      if (drift > threshold) {
        this.anchorClock(progressMs);
        if (drift > SEEK_DRIFT_MS) {
          this.inLyricGap = true;
          this.clearGapTimer();
        }
        this.forceRpcPush();
        this.emitUpdate();
      }
      return;
    }

    // Detect track repeat/loop: progress jumped far backward (e.g. 240s → 0s).
    // This bypasses the cooldown — the track genuinely restarted.
    //
    // A Short loops by itself, and some last three seconds: any second back is
    // a loop there, or a seek the same branch serves as well.
    const loopedShort = !!this.trackData?.is_short && progressMs + 1000 < currentElapsed;
    const isRepeatJump = loopedShort || (currentElapsed > 5000 && progressMs < currentElapsed * 0.5 && drift > 3000);

    if (isRepeatJump) {
      log.info(`[REPEAT] Progress jumped ${currentElapsed.toFixed(0)}ms → ${progressMs}ms — track looped, force recalibrating`);
      this.lastRecalibTime = now;
      this.anchorClock(progressMs);
      this.inLyricGap = false;
      this.clearGapTimer();
      this.romanizeCache.clear();

      // Reset to the beginning of the lyrics
      const baseMs = this.isCC ? 50 : BASE_OFFSET_MS;
      const offset = baseMs + this.measuredLatencyMs + this.getTotalOffsetMs();
      this.currentIdx = findLyricIndex(this.lyrics, progressMs + offset);
      this.resetCoverage();
      // A Short with nothing to sing changes too: its bar starts over.
      this.resetDedup();
      this.emitUpdate();
      this.cancelTimer();
      this.scheduleNext();
      return;
    }

    // Push sources: always trust the player's reported progress (no cooldown).
    // The free-running timer inevitably drifts vs. the real player position.
    // Only log when drift is significant to avoid spam.
    if (this.isPushSource && drift > threshold) {
      this.anchorClock(progressMs);
      if (drift > threshold * 4) {
        log.info(`[DRIFT] ${drift.toFixed(0)}ms (engine=${currentElapsed.toFixed(0)} vs player=${progressMs}) — push recalib`);
      }

      // Reschedule from new position. The offsets count here as everywhere
      // else: without them a recalibration — every half second of drift, for a
      // push source — put the card a line ahead of where a user's "lyrics
      // later" offset holds it, and the timer, which never moves backwards,
      // could not take that line back.
      const newIdx = findLyricIndex(this.lyrics, progressMs + this.positionOffsetMs());
      if (newIdx !== this.currentIdx) this.currentIdx = newIdx;
      this.resetCoverage();
      this.forceRpcPush();
      this.emitUpdate();
      this.cancelTimer();
      this.scheduleNext();
      return;
    }

    // Desktop/SMTC sources: cooldown to prevent poll-burst cascades — waived
    // when the gap is too large to be drift. See SEEK_DRIFT_MS.
    const cooldown = drift > SEEK_DRIFT_MS ? 0 : RECALIB_COOLDOWN_MS;
    /*
     * 0 means "not yet recalibrated on this track", which has to read as
     * "the cooldown has expired", not as a timestamp.
     *
     * It was compared directly against `now`, which is performance.now() —
     * milliseconds since the process started. For the first two minutes of the
     * app's life `now - 0` is below the cooldown, so the very first drift
     * correction of a session was refused whatever its size. Launch the app,
     * start a song, seek: nothing happened, and it looked like seeking simply
     * was not supported.
     */
    const sinceLast = this.lastRecalibTime === 0 ? Infinity : now - this.lastRecalibTime;
    if (drift > threshold && sinceLast >= cooldown) {
      const direction = currentElapsed > progressMs ? 'AHEAD' : 'BEHIND';
      log.info(`[DRIFT] ${drift.toFixed(0)}ms ${direction} (engine=${currentElapsed.toFixed(0)} vs player=${progressMs}) after ${Number.isFinite(sinceLast) ? (sinceLast / 1000).toFixed(1) + "s" : "first sync"} — recalibrating`);
      this.lastRecalibTime = now;
      this.anchorClock(progressMs);

      // Reschedule from new position (offsets included — see the push branch above)
      const newIdx = findLyricIndex(this.lyrics, progressMs + this.positionOffsetMs());
      if (newIdx !== this.currentIdx) this.currentIdx = newIdx;
      this.resetCoverage();
      this.forceRpcPush();
      this.emitUpdate();
      this.cancelTimer();
      this.scheduleNext();
    }
  }

  /**
   * Stop the engine (pause/track end).
   */
  stop(preserveStatus = false): void {
    this.running = false;
    if (!preserveStatus) {
      /*
       * Dropped silently, not through clearStatusMessage(): that one
       * republishes, and at this point the engine still holds the track that
       * is ending. Every stop — a pause, the start of the next song — used to
       * put one more card of the old track on the socket, forced past the
       * rate limiter, after the backend had already taken it down. With one
       * presence that was a flicker; with two it put a paused video back on
       * its card for the second and a half before the next switch.
       */
      this.statusMessage = null;
      this.statusMessageExpiry = 0;
      if (this.statusMessageTimer) {
        clearTimeout(this.statusMessageTimer);
        this.statusMessageTimer = null;
      }
    }
    this.inLyricGap = false;
    this.cancelTimer();
    this.clearHeartbeat();
    this.clearRpcFlush();
    this.forceRpc = false;
    this.lyrics = [];
    this.liveLines = false;
    this.liveFloor = 0;
    this.liveShownThrough = 0;
    this.liveCard = [];
    this.liveRedraw = false;
    this.currentIdx = -1;
    this.lastEmittedIdx = -1;
  }

  /** Whether the engine is currently running (not stopped). */
  isRunning(): boolean { return this.running; }

  /** Get real-time playback position (public, for SSE progress emission). */
  getElapsed(): number {
    if (!this.running) return 0;
    return this.getElapsedMs();
  }

  /** Get the current lyrics array (for server-side pre-translation). */
  getLyrics(): LyricLine[] {
    return this.lyrics;
  }

  /** Get the current lyric index (for server-side pre-translation). */
  getCurrentIndex(): number {
    return this.currentIdx;
  }

  // ── Core scheduling ──

  /**
   * Re-anchor the playback clock to a position the player just reported.
   *
   * The three fields move together or not at all: the monotonic pair that
   * getElapsedMs() reads, and the wall-clock second Discord draws its progress
   * bar from. Setting one without the others is how the bar came to disagree
   * with the lyrics running above it.
   */
  private anchorClock(progressMs: number): void {
    this.initialProgressMs = progressMs;
    this.trackStartHr = performance.now();
    this.trackStartUnix = Math.round((Date.now() - progressMs) / 1000);
  }

  /** Get current playback position using high-res timer. */
  private getElapsedMs(): number {
    return this.initialProgressMs + (performance.now() - this.trackStartHr);
  }

  /** User lyrics offset: negative = lyrics earlier, positive = later. */
  private getUserOffsetMs(): number {
    return (this.rpcConfig.lyrics_offset_ms as number) || 0;
  }

  /** Get the total combined offset (auto + user). */
  private getTotalOffsetMs(): number {
    return this.getUserOffsetMs() + this.autoOffsetMs;
  }

  /** How far ahead of the clock a line is looked up: display delay, measured latency, offsets. */
  private positionOffsetMs(): number {
    return (this.isCC ? 50 : BASE_OFFSET_MS) + this.measuredLatencyMs + this.getTotalOffsetMs();
  }

  /**
   * Auto-detect if lyrics have a systematic timing offset.
   * Heuristics:
   *   - CC lyrics that start at t=0 but actual vocal starts later → shift forward
   *   - LRC lyrics where first line starts > 30s → likely has long intro, no correction needed
   *   - Detect if timestamps cluster suspiciously early (all < 500ms apart, starting at 0)
   * Sets this.autoOffsetMs (0 if no correction needed).
   */
  private detectAutoOffset(): void {
    this.autoOffsetMs = 0;
    const lyrics = this.lyrics;
    if (lyrics.length < 4) return;

    // Only auto-correct CC lyrics — LRC from providers is generally well-timed
    if (!this.isCC) return;

    // Check if CC timestamps start at 0 or near-0 and have very small initial gaps
    // This pattern indicates auto-generated captions that don't account for intro
    const firstTime = lyrics[0].time;
    if (firstTime > 2000) return; // First line already > 2s in — no correction needed

    // Compute median gap between first 10 lines
    const gaps: number[] = [];
    const sampleSize = Math.min(10, lyrics.length - 1);
    for (let i = 0; i < sampleSize; i++) {
      gaps.push(lyrics[i + 1].time - lyrics[i].time);
    }
    gaps.sort((a, b) => a - b);
    const medianGap = gaps[Math.floor(gaps.length / 2)];

    // If CC lines are very dense (< 400ms median gap) and start near 0,
    // they're likely auto-generated with a systematic early bias
    if (medianGap < 400 && firstTime < 500) {
      // Apply a small forward shift to compensate for CC display delay
      this.autoOffsetMs = -200;
      log.info(`[AUTO-OFFSET] CC lyrics start at ${firstTime}ms with ${medianGap}ms median gap → auto offset ${this.autoOffsetMs}ms`);
    }
  }

  /** Get the detected auto-offset (exposed for dashboard display). */
  getAutoOffset(): number {
    return this.autoOffsetMs;
  }

  /** Schedule a timeout for exactly when the next lyric line begins. */
  private scheduleNext(): void {
    if (!this.running || !this.lyrics.length || this.liveLines) return;

    const nextIdx = this.currentIdx + 1;
    if (nextIdx >= this.lyrics.length) {
      // Last line — schedule end-of-track check
      const remaining = this.trackData ? this.trackData.duration_ms - this.getElapsedMs() - this.getUserOffsetMs() : 0;
      if (remaining > 0) {
        this.cancelTimer();
        this.nextFireTimeMs = -1;
        // Always schedule song title display 5 seconds after last line
        this.gapTimer = setTimeout(() => {
          if (!this.running) return;
          this.inLyricGap = true;
          this.resetDedup();
          this.emitUpdate();
        }, 5000);
        // Not a Short's: it loops instead of ending, and a stopped engine
        // read as a track that had ended, so the card came down at the end of
        // every loop and went back up with the next push. Running on, the
        // clock is brought back to the start by that push (see loopedShort).
        if (!this.trackData?.is_short) {
          this.timer = setTimeout(() => {
            log.info('[END] Track duration reached');
            this.stop();
          }, remaining);
        }
      }
      return;
    }

    const nextTime = this.lyrics[nextIdx].time;

    // Skip re-schedule if we're already targeting the same lyric line AND timer is live
    if (nextTime === this.nextFireTimeMs && this.timer !== null) return;
    this.nextFireTimeMs = nextTime;

    this.cancelTimer();
    const elapsed = this.getElapsedMs();
    const baseMs = this.isCC ? 50 : BASE_OFFSET_MS;
    const dynamicOffset = baseMs + this.measuredLatencyMs + this.getTotalOffsetMs();
    const delay = nextTime - dynamicOffset - elapsed;

    // Schedule gap display if the delay until next line exceeds threshold
    if (delay > LYRIC_GAP_MS) {
      this.gapTimer = setTimeout(() => {
        if (!this.running) return;
        this.inLyricGap = true;
        this.resetDedup();
        this.emitUpdate();
      }, LYRIC_GAP_MS);
    }

    this.timer = setTimeout(() => {
      if (!this.running) return;
      this.inLyricGap = false;
      this.clearGapTimer();
      /*
       * Show the line the clock says, not the one that was booked.
       *
       * setTimeout only promises not to fire early. A busy event loop — lyrics
       * resolving for the next track, a cover being decoded, the Japanese
       * tokenizer waking up — can hold this well past its slot, and advancing
       * by exactly one line then leaves the display a line behind with no way
       * back: the following line is scheduled from the one just shown, so the
       * lag rides along to the end of the song. Reading the index off the clock
       * absorbs a late fire in a single step. Dense captions, whose lines are a
       * few hundred milliseconds apart, are where it shows first.
       *
       * Never backwards: this ran because nextIdx came due, and a timer that
       * fires a hair early must still advance rather than re-show the line
       * already on screen.
       */
      const due = this.getElapsedMs() + dynamicOffset;
      this.currentIdx = Math.max(nextIdx, findLyricIndex(this.lyrics, due));
      this.emitUpdate();
      this.scheduleNext();
    }, Math.max(0, delay));
  }

  // ── Pre-computed group table (built once per lyrics set) ──

  /** Build group lookup tables from current lyrics array. O(n) once, then O(1) per emit. */
  private buildGroupTable(): void {
    const n = this.lyrics.length;
    if (n === 0) {
      this.groupStart = new Int32Array(0);
      this.groupDisplay = [];
      this.groupMultiplier = [];
      return;
    }
    const gs = new Int32Array(n);
    const gd: string[] = new Array(n);
    const gm: number[] = new Array(n); // Multiplier values (0 = no multiplier)

    // Detect 2-line consecutive repeats (A, B, A, B pattern) - ONLY consecutive repeats
    // Mark second line of each occurrence with decreasing multiplier (x3, x2, then none)
    // NEVER show multiplier on first line of any pair
    // IGNORE pairs where both lines are identical (handled by consecutive repeat logic)
    const pairRepeatMultipliers = new Map<number, number>(); // index -> multiplier value
    const pairRepeatFirstLines = new Set<number>(); // First lines of pairs to exclude from consecutive logic
    const processedIndices = new Set<number>(); // Indices already part of a detected pair
    let pairIdx = 0;
    while (pairIdx < n - 1) {
      // Skip if this index is already part of a detected pair
      if (processedIndices.has(pairIdx)) {
        pairIdx++;
        continue;
      }

      const text1 = this.lyrics[pairIdx].text;
      const text2 = this.lyrics[pairIdx + 1].text;

      // Skip if both lines are identical (handled by consecutive repeat logic)
      if (text1 === text2) {
        pairIdx++;
        continue;
      }

      // Find only CONSECUTIVE occurrences of this pair (i+2, i+4, i+6, etc.)
      const occurrences: number[] = [pairIdx]; // Start with first occurrence
      let j = pairIdx + 2;
      while (j < n - 1) {
        if (this.lyrics[j].text === text1 && this.lyrics[j + 1].text === text2) {
          occurrences.push(j);
          j += 2; // Check next consecutive pair
        } else {
          break; // Stop if pattern breaks
        }
      }

      // If we have multiple consecutive occurrences, assign decreasing multipliers
      if (occurrences.length > 1) {
        for (let occ = 0; occ < occurrences.length; occ++) {
          const idx = occurrences[occ];
          const remaining = occurrences.length - occ;
          // Mark both lines of each occurrence as processed to avoid overlapping pairs
          processedIndices.add(idx);
          processedIndices.add(idx + 1);
          // Mark first line to exclude from consecutive repeat logic
          pairRepeatFirstLines.add(idx);
          // Only show multiplier on second line if more than 1 remaining (skip last occurrence)
          if (remaining > 1) {
            pairRepeatMultipliers.set(idx + 1, remaining); // Mark second line of pair
          }
        }
      }

      // Move to next line
      pairIdx++;
    }

    let i = 0;
    while (i < n) {
      const text = this.lyrics[i].text;
      let j = i + 1;
      while (j < n && this.lyrics[j].text === text) j++;
      const count = j - i;
      for (let k = i; k < j; k++) {
        gs[k] = i;
        const lineText = this.lyrics[k].text;
        // Check if this line has a pair repeat multiplier
        const pairMultiplier = pairRepeatMultipliers.get(k);
        // Check if this line is a first line of a pair (exclude from consecutive logic)
        const isFirstLineOfPair = pairRepeatFirstLines.has(k);
        // For pair repeat, use the assigned multiplier
        // For consecutive repeats, use total remaining count (like pair style)
        // BUT exclude first line if it's part of a pair repeat
        let shouldShowMultiplier = false;
        let multiplier = count - k + i; // Total remaining from current position
        if (pairMultiplier !== undefined) {
          shouldShowMultiplier = true;
          multiplier = pairMultiplier;
        } else if (count > 1 && multiplier > 1 && !isFirstLineOfPair) {
          shouldShowMultiplier = true;
        }
        // Store multiplier separately, don't include in text
        gm[k] = shouldShowMultiplier ? multiplier : 0;
        gd[k] = !lineText ? '♪♪' : lineText;
      }
      i = j;
    }
    this.groupStart = gs;
    this.groupDisplay = gd;
    this.groupMultiplier = gm;
  }

  // ── Consecutive repeat helpers (O(1) via pre-computed table) ──

  private getDisplayText(idx: number): string {
    if (idx < 0 || idx >= this.groupDisplay.length) return '♪♪';
    return this.groupDisplay[idx];
  }

  private getPrevGroupEnd(idx: number): number {
    if (idx <= 0 || idx >= this.groupStart.length) return -1;
    const start = this.groupStart[idx];
    return start > 0 ? start - 1 : -1;
  }

  /**
   * Publish the current presence again immediately.
   *
   * Discord drops the activity when the socket closes, and the app closes it on
   * purpose every time the announced player changes — a different platform means
   * a different Discord application, so switching player means reconnecting.
   * Nothing else republishes until the next heartbeat, which is long enough that
   * pinning a player looks like it did nothing, and long enough for the new
   * player's track to arrive under the old one's app name.
   *
   * The heartbeat clock is reset rather than the dedupe fields: buildActivity
   * suppresses an unchanged payload, and after a reconnect the payload is
   * unchanged by definition — it is the socket underneath that is new.
   *
   * Returns false when there is nothing to publish, so the caller can fall back
   * to whatever it shows when no track is playing.
   */
  pushRpcNow(): boolean {
    if (!this.running || !this.trackData || !this.callbacks) return false;
    // Republish what the card is showing, which after a coalesced passage is
    // not always the line the clock is on.
    const idx = this.shownIdx >= 0 ? this.shownIdx : this.currentIdx;
    const [current, next] = this.displayPair(idx);
    /*
     * Clear what buildActivity compares against, rather than backdating its
     * heartbeat clock.
     *
     * Setting lastRpcPushTime = 0 was meant to read as "long ago", and for most
     * of a run it does. It does not for the first five seconds of one: that
     * clock is performance.now(), whose origin is process start, so 0 is only
     * ever RPC_HEARTBEAT_MS in the past once the process has been alive that
     * long. Before then the heartbeat is not due, nothing else has changed —
     * same line, same text, same cover — and the republish deduped itself away.
     *
     * Which is exactly the window this is called in. The first App ID switch of
     * a session lands about a second and a half after the first track is
     * announced, and the backend reads a false return here as "there is nothing
     * playing" and clears the presence. The card went blank on the fresh socket
     * and stayed blank until the next lyric line happened to come round.
     */
    this.lastRpcDetails = '';
    this.lastRpcState = '';
    this.lastLargeText = '';
    this.lastLargeImage = '';
    this.lastRpcIdx = -1;
    const activity = this.buildActivity(current, next, idx);
    if (!activity) return false;
    this.callbacks.onRpcUpdate(activity);
    // Paced captions: what the card now shows, and a change in their spacing.
    if (this.pacesLive() && idx >= 0) {
      this.liveCard = this.liveLinesAt(idx);
      this.lastLivePushAt = performance.now();
    }
    return true;
  }

  /** The current and next lines as the presence should show them. */
  private displayPair(idx: number = this.currentIdx): [current: string, next: string] {
    if (!this.lyrics.length) return ['♪♪', ''];
    if (idx < 0) return ['♪♪', this.getDisplayText(0)];
    const nextIdx = idx + 1;
    return [
      this.getDisplayText(idx),
      nextIdx < this.lyrics.length ? this.getDisplayText(nextIdx) : '',
    ];
  }

  /**
   * Which line to put in `details`, given where the song actually is.
   *
   * The card is a two-line window, not one line: `state` carries "→ next". So a
   * push showing line N puts both N and N+1 in front of the reader, and a
   * following push at N+2 has skipped nothing between them. That is what the
   * old every-second-line rule was buying, and replacing it with "always show
   * the line the clock says" gave it away: once the floor coalesced, the lines
   * jumped over were gone from the card entirely, in neither field, rather than
   * merely arriving a moment late. Measured on 300ms captions, five lines in
   * twenty-four were never shown at all.
   *
   * So the window advances contiguously — never further than one line past what
   * has already been covered. When the song is slow enough that this is no
   * constraint, which is nearly always, the answer is the clock's own line and
   * the sync is exact. When it is not, the window falls back to two lines at a
   * time: the old behaviour, arrived at from the invariant rather than from
   * counting, and only where the pace actually calls for it.
   *
   * The exception is lag. Holding the invariant through a passage the window
   * cannot keep up with would eventually have the card reading from a different
   * part of the song, which is wrong in a way that missing an ad-lib is not.
   */
  private pickDisplayIdx(): number {
    const clock = this.currentIdx;
    if (clock < 0 || !this.lyrics.length) return clock;
    /*
     * The pair on the card still covers where the song is: show it again.
     *
     * A republish that is not a pair change — an album cover arriving late, a
     * heartbeat, a shuffle toggle — must not re-anchor the pairs to wherever
     * the clock happens to be standing. Doing so would restart the pairing
     * mid-stride and put a line that was just the "next" one back as the
     * current one, which is the shuffle the pair rule exists to avoid.
     */
    if (clock <= this.lastCoveredIdx && this.shownIdx >= 0) return this.shownIdx;
    const contiguous = Math.max(this.lastCoveredIdx + 1, 0);
    if (clock <= contiguous) return contiguous;
    const lagMs = this.lyrics[clock].time - this.lyrics[contiguous].time;
    return lagMs > MAX_COVERAGE_LAG_MS ? clock : contiguous;
  }

  /**
   * Publish one line, and remember how much of the song the card now covers.
   *
   * Returns whether the display is still behind the music, which is the
   * caller's cue to come back for the rest rather than wait for the next line
   * change to carry it.
   */
  private pushLine(): boolean {
    const idx = this.pickDisplayIdx();
    const [current, next] = this.displayPair(idx);
    const activity = this.buildActivity(current, next, idx);
    if (activity) this.callbacks!.onRpcUpdate(activity);
    this.shownIdx = idx;
    // Whatever went out (the title, through a quiet), it was not paced lines.
    this.liveCard = [];
    /*
     * Only a push that actually printed a lyric may claim to have covered one.
     *
     * buildActivity falls back to title-and-artist whenever there is no line to
     * show — before the first one starts, through an instrumental gap, with
     * lyrics switched off — and counting those as coverage skipped a real line
     * later. The opening push of a track is exactly that case: it lands with
     * the index still at -1, and claiming line 0 meant line 0 was never shown.
     */
    const showedLyric = this.cfgShowLyrics && idx >= 0 && !this.inLyricGap
      && !!current && current !== '♪♪';
    this.lastCoveredIdx = showedLyric ? Math.min(idx + 1, this.lyrics.length - 1) : -1;
    // Behind means the song has left the pair just published, not merely that
    // it has left its first line — the second line is on the card too.
    return showedLyric && this.currentIdx > this.lastCoveredIdx;
  }

  /**
   * Whether the card is showing Kick's captions, which pace themselves.
   *
   * Only Kick's, for now: a film's subtitles go through setLiveLines too, but
   * a subtitle stays up for seconds and was not what this was measured on.
   */
  private pacesLive(): boolean {
    return this.liveLines && this.cfgShowLyrics && !this.inLyricGap && this.lyrics.length > 0
      && this.trackData?.media_source === 'kick';
  }

  /**
   * Kick's captions onto the card, at the pace Discord actually shows a change.
   *
   * Discord changes a profile at most five times in twenty seconds, and past
   * that holds the newest change back until a slot frees (presence-budget.ts).
   * The captions used to go out as fast as they came, up to once a second, so
   * the card made five quick changes and then sat on old words for the rest of
   * the twenty seconds: replaying five minutes of a real broadcast's captions
   * through that limit, the profile showed 72% of what was said, against the
   * 89% the app sent, and stood still for up to thirty seconds.
   *
   * So the card changes once every four seconds at most, with whatever is new
   * by then, and each change carries on from where the last one stopped (see
   * pickLiveIdx) instead of jumping to the newest two lines and leaving out
   * the ones said in between. On the same replay the profile then shows 90%,
   * every line the app made, and is never more than one change behind the
   * newest words for long: 1.9 s on average, against 1.5 s before, when
   * the bursts were fresh and the freezes were not. Kick's speech-recognition
   * captions, which change every few hundred milliseconds, went from 71% to
   * 97% in a simulation of them over the same speech.
   *
   * With another card changing too (a song's lyrics), the captions take only
   * what that card leaves: its changes go through on time, where before the
   * captions' flood held them back by up to thirteen seconds.
   */
  private paceLive(forced: boolean): void {
    const idx = this.pickLiveIdx();
    if (this.cfgRpcTranslate && this.cfgTranslateLang) {
      /*
       * Ask for a line's translation as soon as it is finished, rather than
       * when it goes on the card: by its turn on top, seconds later, it is
       * there. Asked only at the push, the answer lands after it, and the
       * change that would show it waits its turn four seconds on, when the
       * card has usually moved on to the next lines.
       */
      for (let i = Math.max(idx, 0); i < this.lyrics.length; i++) {
        if (!this.lyrics[i].open) this.translateForRpc(this.getDisplayText(i), this.cfgTranslateLang);
      }
    }
    if (!forced && !this.liveDue(idx)) return;
    if (!forced) {
      /*
       * The card's own spacing as well as the budget's: the budget only hears
       * of a change once it has gone down the pipe, and the pipe holds one
       * back for up to 200 ms when another went just before. Two pushes inside
       * that would be one on Discord, and the lines the first one claimed to
       * show would never have been there.
       */
      const now = performance.now();
      const wait = Math.max(this.lastLivePushAt + PRESENCE_SPACING_MS - now, this.callbacks?.presenceWait?.() ?? 0);
      if (wait > 0) {
        if (!this.rpcFlushTimer) this.rpcFlushTimer = setTimeout(() => this.flushRpc(), wait);
        return;
      }
    }
    this.clearRpcFlush();
    this.pushLive(idx);
    // Still behind: come back for the rest as soon as the card may change,
    // rather than whenever the next report or heartbeat happens along.
    if (this.liveDue(this.pickLiveIdx())) {
      this.rpcFlushTimer = setTimeout(() => this.flushRpc(), PRESENCE_SPACING_MS);
    }
  }

  /**
   * Which caption line goes on top of the card, the one after it under it.
   *
   * The newest pair, as setLiveLines found it — unless a line before it was
   * never on the card in full. A line on the card while it was being said
   * shows the words it had then; one said in full between two changes was
   * never there at all. Then the card goes on from the oldest such line, two
   * lines a change, until it has caught up: eighty characters every four
   * seconds is more than anyone says for long. Unless that line is old enough
   * that the card would read like a replay (LIVE_MAX_LAG_MS): then it skips.
   */
  private pickLiveIdx(): number {
    const newest = this.currentIdx;
    this.markLiveShown();
    const lines = this.lyrics;
    let oldest = -1;
    for (let i = 0; i < lines.length; i++) {
      // A line from before the card last went back to the title is not owed.
      if (lines[i].time > this.liveShownThrough && lines[i].time >= this.liveFloor) {
        oldest = i;
        break;
      }
    }
    if (oldest < 0 || oldest >= newest) return newest;
    if (performance.now() - lines[oldest].time > LIVE_MAX_LAG_MS) return newest;
    return oldest;
  }

  /** The caption lines a push at `idx` puts on the card: that one and the next. */
  private liveLinesAt(idx: number): { time: number; text: string }[] {
    return this.lyrics.slice(Math.max(idx, 0), idx + 2).map(l => ({ time: l.time, text: l.text }));
  }

  /** Whether the card shows other caption lines, or the same ones as they read before. */
  private liveDue(idx: number): boolean {
    if (this.liveRedraw) return true;
    const want = this.liveLinesAt(idx);
    const card = this.liveCard;
    return want.length !== card.length
      || want.some((l, i) => l.time !== card[i].time || l.text !== card[i].text);
  }

  /** A line on the card that has since finished as the card shows it is covered. */
  private markLiveShown(): void {
    for (const shown of this.liveCard) {
      const line = this.lyrics.find(l => l.time === shown.time);
      if (line && !line.open && line.text === shown.text) {
        this.liveShownThrough = Math.max(this.liveShownThrough, shown.time);
      }
    }
  }

  private pushLive(idx: number): void {
    const [current, next] = this.displayPair(idx);
    const activity = this.buildActivity(current, next, idx);
    if (activity) this.callbacks!.onRpcUpdate(activity);
    this.lastLivePushAt = performance.now();
    this.liveRedraw = false;
    this.shownIdx = idx;
    this.liveCard = this.liveLinesAt(idx);
    // The lines above the top one were shown before, or are being skipped.
    if (idx > 0) this.liveShownThrough = Math.max(this.liveShownThrough, this.lyrics[idx - 1].time);
    this.markLiveShown();
  }

  /**
   * Forget what the card covered, because the playhead moved.
   *
   * Coverage is a claim about the lines just behind the current one, and a seek
   * or a new track makes it meaningless — the next push should show where the
   * song is now, not resume filling a window from somewhere the listener left.
   */
  private resetCoverage(): void {
    this.shownIdx = -1;
    // Never below -1: pickDisplayIdx indexes the line just past this one.
    this.lastCoveredIdx = Math.max(this.currentIdx - 1, -1);
  }

  /** Emit the current lyric state to callbacks. */
  private emitUpdate(): void {
    if (!this.callbacks || !this.trackData) return;

    // Build display text with consecutive repeat collapsing
    const [current, next] = this.displayPair();
    const prevGroupIdx = this.lyrics.length && this.currentIdx >= 0
      ? this.getPrevGroupEnd(this.currentIdx)
      : -1;
    const prev = prevGroupIdx >= 0 ? this.getDisplayText(prevGroupIdx) : '';

    // Rate limiting: protect Discord from too-frequent updates.
    // Bypass conditions (always allow update):
    //   - Lyric INDEX changed (new line scheduled by timer)
    //   - Display TEXT changed (new group for CC, or different line)
    //   - Heartbeat due (>5s since last RPC push — keeps Discord UI fresh)
    const now = performance.now();
    const minInterval = this.isCC ? CC_UPDATE_INTERVAL_MS : MIN_UPDATE_INTERVAL_MS;
    const tooSoon = now - this.lastUpdateTime < minInterval;
    const idxChanged = this.currentIdx !== this.lastEmittedIdx;
    /*
     * The next line counts too: a caption line grows where it stands (see
     * setLiveLines), under a current line that has not changed, and every
     * tab's report of it is news. Counting only the current line dropped
     * those that came within the interval of the one before, the last words
     * of a sentence among them.
     */
    const textChanged = current !== this.lastCurrentText || next !== this.lastNextText;
    const heartbeatDue = now - this.lastRpcPushTime >= RPC_HEARTBEAT_MS;
    // A forced push is let through by name, not only by the zeroed
    // lastUpdateTime: that reads as "long ago" only once the process has been
    // up longer than the interval — the same performance.now() origin trap
    // pushRpcNow describes — so in an app's first moments it was dropped here.
    if (tooSoon && !idxChanged && !textChanged && !heartbeatDue && !this.forceRpc) {
      return;
    }

    const forced = this.forceRpc;
    this.forceRpc = false;

    this.lastEmittedIdx = this.currentIdx;
    this.lastCurrentText = current;
    this.lastNextText = next;
    this.lastUpdateTime = now;

    // Beautiful lyrics log display — same columns as a real log line, so it
    // never looks like a stray/cut-off line between real log messages.
    if (current && current !== '♪♪' && idxChanged) {
      log.lyrics(current);
    }

    // Heartbeat only applies when NOT showing lyrics (keeps Discord UI fresh during gaps/no-lyrics)
    const isShowingLyrics = !!current && current !== '♪♪' && !this.inLyricGap;
    const shouldHeartbeat = heartbeatDue && !isShowingLyrics;

    /*
     * The card turns a page at a time, not a line at a time.
     *
     * `details` carries a line and `state` carries the one after it, so every
     * push already puts two lines in front of the reader. Publishing on each
     * line change therefore sends each line twice — once as the next line,
     * again as the current one — and doubles how often the card redraws to say
     * something the reader could already see. Advancing a pair at a time is the
     * deliberate trade: the presence redraws half as often, and in exchange
     * `details` names the line the song is on only every other line.
     *
     * So the trigger is the pair, not the line: publish once the song has moved
     * past what the last push covered, and let the intervening line change go
     * by in silence. Lines 1-2, then 3-4, then 5-6.
     *
     * Nothing is skipped and nothing is dropped. pickDisplayIdx starts the new
     * pair where the last one ended rather than at the clock, and a push held
     * back by the floor schedules the trailing flush instead of being discarded
     * — which is what used to leave the presence sitting on a line the song had
     * long left.
     */
    const pairDue = this.currentIdx > this.lastCoveredIdx;
    if (this.pacesLive()) {
      this.paceLive(forced);
    } else if (pairDue || shouldHeartbeat || forced) {
      const floorMs = forced ? 0 : this.isCC ? CC_RPC_MIN_PUSH_MS : RPC_MIN_PUSH_MS;
      const sinceRpc = now - this.lastRpcPushTime;
      if (sinceRpc >= floorMs) {
        this.clearRpcFlush();
        // CRITICAL ORDER: RPC first (latency-sensitive), then SSE (latency-tolerant).
        // Build and emit full RPC activity before onLyricChange triggers EventEmitter + SSE.
        // A push that could not carry the window all the way up to the clock
        // books the next one itself, instead of waiting on the next line change
        // to carry the rest.
        if (this.pushLine()) {
          this.rpcFlushTimer = setTimeout(() => this.flushRpc(), floorMs);
        }
      } else if (!this.rpcFlushTimer) {
        this.rpcFlushTimer = setTimeout(() => this.flushRpc(), floorMs - sinceRpc);
      }
    }

    // SSE broadcast + dashboard update (every line, never floored — the dashboard
    // renders locally and has no reason to wait on Discord's push budget)
    // Dashboard gets lyrics WITHOUT music notes (clean display)
    const latencyMs = this.callbacks.onLyricChange(current, next, prev);
    if (latencyMs > 0 && latencyMs < 500) {
      this.measuredLatencyMs = EMA_ALPHA * latencyMs + (1 - EMA_ALPHA) * this.measuredLatencyMs;
    }
  }

  // ── Per-track cache (rebuilt on track change / metadata update) ──

  private rebuildTrackCache(): void {
    const d = this.trackData;
    if (!d) return;

    // Clickable URLs — platform-aware
    const source = d.media_source || 'spotify';

    // /api/thumbnail is a local-only path (SMTC thumb) — Discord needs a public URL
    // Also spotify:localfileimage:... are internal Spotify URLs that Discord cannot access
    const isLocalFileImage = d.album_art_url?.startsWith('spotify:localfileimage:');
    const art = d.album_art_url && d.album_art_url !== '/api/thumbnail' && !isLocalFileImage
      ? d.album_art_url
      : '';
    // Use platform-specific large image if available, but prioritize actual album art for Kick/Twitch
    // Kick/Twitch use streamer profile pictures as album art, so don't override with platform logo
    const platformLargeImage = PLATFORM_LARGE_IMAGES[source];
    this.cachedLargeImage = art || platformLargeImage || DEFAULT_ART;

    // A film is found by its title alone: the episode line under it is no
    // artist, and "S1 E3 · Name" in front of it finds nothing. Nor is the
    // placeholder of a session that named no artist: a tab's title searched
    // as "Unknown <title>".
    this.cachedSpotifySearch = platformSearchUrl(source, isFilmSource(source) || d.artist_name === NO_ARTIST
      ? d.track_name
      : `${d.artist_name} ${d.track_name}`);
    this.cachedArtistSearch = platformSearchUrl(source, d.artist_name);

    // Buttons (stable per-track + config)
    this.rebuildButtons(d, source);

    // Platform icon (reuse `source` from above). A player with no logo of its
    // own has no application of its own either, and wears Vybecord's V on the
    // Vybecord card: a site the extension has no script for, a tab nobody
    // could name, Deezer, Tidal, a desktop player.
    const ownLogo = PLATFORM_ICONS[source];
    this.cachedIcon = ownLogo ?? [VYBECORD_LOGO, whereName(d) || 'Vybecord'];
    // Read here, before the hover text, which repeats a Short's verb. Anything
    // but Listening is Watching: those two are all a Short is offered.
    this.cfgShortsActivityType = (this.rpcConfig.rpc_shorts_activity_type as number) === 2 ? 2 : 3;
    const filmKey = FILM_ACTIVITY_KEYS[source];
    this.cfgFilmActivityType = filmKey && (this.rpcConfig[filmKey] as number) === 2 ? 2 : 3;
    this.cachedPlatText = !this.cachedIcon ? ''
      : d.is_short ? `${this.cfgShortsActivityType === 2 ? 'Listening to' : 'Watching'} ${SHORTS_NAME}`
      : isFilmSource(source) ? `${this.cfgFilmActivityType === 2 ? 'Listening' : 'Watching'} on ${this.cachedIcon[1]}`
      : `Playing on ${this.cachedIcon[1]}`;

    // Cache config flags to avoid per-emit boolean casts
    this.cfgShowLyrics = (this.rpcConfig.show_lyrics as boolean) !== false;
    this.cfgRomanize = (this.rpcConfig.romanize_lyrics as boolean) === true;
    this.cfgRpcTranslate = (this.rpcConfig.rpc_translate_lyrics as boolean) === true;
    this.cfgTranslateLang = (this.rpcConfig.translate_target_lang as string) || 'en';
    // On another platform's application, a Vybecord card says Vybecord: the
    // header of a borrowed one used to read the name of whichever platform it
    // borrowed (a desktop player has no name in PLATFORM_NAMES), or YouTube
    // for a browser tab.
    this.cfgBorrowedName = (this.rpcConfig.borrowed_app as boolean) === true
      ? (ownLogo ? PLATFORM_NAMES[source] ?? '' : 'Vybecord')
      : '';
    this.cfgActivityType = (this.rpcConfig.rpc_activity_type as number) ?? 2;
    this.cfgStatusDisplay = (this.rpcConfig.rpc_status_display as string) || 'app';
    this.cfgShowPlaylist = (this.rpcConfig.rpc_show_playlist as boolean) !== false;
    // Resolved once per track — the status line only depends on metadata, never on
    // the current lyric, so it never needs rebuilding between lines.
    const statusTpl = this.cfgStatusDisplay === 'custom'
      ? (this.rpcConfig.rpc_status_template as string) || ''
      : STATUS_TEMPLATES[this.cfgStatusDisplay] || '';
    this.cachedStatusName = statusTpl
      ? truncate(renderStatusTemplate(statusTpl, statusVars(d, this.cfgShowPlaylist)), 128)
      : '';
    this.cfgHideSmallIcon = (this.rpcConfig.hide_small_icon as boolean) === true;
    // Custom icon modes are Spotify-specific — force 'default' (platform icon) for other sources
    const isSpotify = source === 'spotify';
    this.cfgIconMode =
      this.cfgHideSmallIcon ? 'default' :
      !isSpotify ? 'default' :
      (this.rpcConfig.auto_icon_mode as boolean) ? 'auto' :
      (this.rpcConfig.random_icon_mode as boolean) ? 'random' :
      (this.rpcConfig.lrc_off_mode as boolean) ? 'lrc_off' :
      (this.rpcConfig.rouge_mode as boolean) ? 'rouge' :
      (this.rpcConfig.bleeding_mode as boolean) ? 'bleeding' :
      (this.rpcConfig.blue_rad_mode as boolean) ? 'blue_rad' :
      (this.rpcConfig.purple_rad_mode as boolean) ? 'purple_rad' :
      (this.rpcConfig.radiate_mode as boolean) ? 'radiate' :
      (this.rpcConfig.dance_mode as boolean) ? 'dance' : 'default';
    // Asked again on every rebuild, which includes the one that follows the
    // cover resolving to a URL: the tone belongs to that URL, not the track.
    const toneUrl = this.cachedLargeImage;
    this.cachedTone = this.cfgIconMode === 'auto'
      ? coverTone(toneUrl, () => {
          if (!this.running || this.cachedLargeImage !== toneUrl || this.cfgIconMode !== 'auto') return;
          this.cachedTone = coverTone(toneUrl, () => {});
          this.pushRpcNow();
        })
      : null;

    // Pre-resolve clickable URLs (avoids 3× config lookups + switch per emit)
    // Kick/Twitch: make only state non-clickable (details remains clickable to profile)
    // Local files: make both details and state non-clickable
    // The details field shows the title, or a line of this track's lyrics, so
    // it points at the track either way. The state link is settled in
    // rebuildNoLyricsCache, where the choice between context and artist is made.
    if (d.is_local) {
      this.cachedDetailsUrl = '';
      this.cachedStateUrl = '';
    } else if (d.web_page) {
      // The page, and the site's front page behind its name: the one place
      // that is sure to be where the tab was.
      this.cachedDetailsUrl = d.web_page.url;
      this.cachedStateUrl = d.web_page.home;
    } else if (d.media_source === 'kick' || d.media_source === 'twitch') {
      this.cachedDetailsUrl = d.spotify_url || d.context_url || '';
      // A stream's state field carries its category, which nothing links to.
      this.cachedStateUrl = '';
    } else if (isFilmSource(d.media_source)) {
      // Both lines are the title's: its name, then the episode of it. Both
      // open its page, or a search for it on a page that did not say which.
      this.cachedDetailsUrl = d.video_url || this.cachedSpotifySearch;
      this.cachedStateUrl = this.cachedDetailsUrl;
    } else {
      // A video's own page before a search for it: the extension always names
      // the video, and a title search can land on somebody's re-upload.
      this.cachedDetailsUrl = d.spotify_url || d.video_url || this.cachedSpotifySearch;
    }
    this.cachedLargeUrl = largeImageUrl(d, this.cachedSpotifySearch);
  }

  /** Pre-compute no-lyrics display parts (avoid deduplicateArtist + toLowerCase per emit). */
  private rebuildNoLyricsCache(): void {
    const d = this.trackData;
    if (!d) return;
    const shown = cardArtist(d);
    this.cachedDisplayArtist = shown.text;
    this.cachedArtistIsPlace = shown.place;
    this.cachedHasAlbum = !!(d.album_name && d.album_name.trim());
    this.cachedContextName = getContextDisplayName(d, this.cfgShowPlaylist);
    // Mark context as redundant if empty OR if it matches album name exactly
    const ctxMatchesAlbum = !!(this.cachedContextName && d.album_name && this.cachedContextName.toLowerCase() === d.album_name.toLowerCase());
    this.cachedIsRedundantCtx = !this.cachedContextName || ctxMatchesAlbum;
    // The link follows that same test. With a context worth showing the state
    // field shows it; without one it shows the artist, and used to link to the
    // playlist anyway.
    if (!d.is_local && !d.web_page && d.media_source !== 'kick' && d.media_source !== 'twitch' && !isFilmSource(d.media_source)) {
      this.cachedStateUrl = this.cachedIsRedundantCtx
        // A browser's name where the artist goes is no one to search for.
        ? (shown.place ? '' : d.artist_url || this.cachedArtistSearch)
        : (d.context_url || d.artist_url || this.cachedArtistSearch);
    }
    // Shuffle / repeat indicator (appended to playlist/album, not track name)
    this.cachedPlayModeSuffix =
      d.is_shuffle ? ' | 🔀' :
      d.repeat_mode === 'track' ? ' | 🔂' : '';
    // A Kick stream's card while its captions show: channel, title, category,
    // without the note, microphone and disc a song's fields are marked with.
    // A Short's, under its captions: its title and its channel, plain, since
    // neither is a song or an artist. A film's, under its subtitles: its title
    // and the episode, the same way.
    this.cachedInfoText = d.media_source === 'kick' || d.media_source === 'twitch' || d.is_short || isFilmSource(d.media_source)
      ? truncate([cardTitle(d), this.cachedDisplayArtist, d.album_name].filter(Boolean).join(' | ') || '  ', 128)
      : buildInfoText(d, '', '', this.cfgShowPlaylist);
    // Insert play mode suffix after context/album in infoText (visible in large_text when lyrics are showing)
    if (this.cachedPlayModeSuffix) {
      this.cachedInfoText = truncate(this.cachedInfoText + this.cachedPlayModeSuffix, 128);
    }
  }

  /** Build RPC buttons — overrides to "Watch on YouTube" when CC lyrics are active. */
  private rebuildButtons(d: TrackData, source: string): void {
    const btn1Label = (this.rpcConfig.rpc_button1_label as string) || '';
    const btn1Url = (this.rpcConfig.rpc_button1_url as string) || '';
    const btn2Label = (this.rpcConfig.rpc_button2_label as string) || '';
    const buttons: { label: string; url: string }[] = [];
    if (btn1Label && btn1Url) {
      buttons.push({ label: truncate(btn1Label, 32), url: btn1Url });
    }
    if (btn2Label && !d.is_local && d.web_page) {
      /*
       * A site the extension has no script for: "Open on <site>", to the
       * page (Sam, 2026-12-17), in place of the button that called every
       * browser tab YouTube and led to a search there.
       */
      buttons.push({ label: truncate(`Open on ${d.web_page.name}`, 32), url: d.web_page.url });
    } else if (btn2Label && !d.is_local && (this.isCC || PLATFORM_SEARCH[source])) {
      // Only a service with a site to open has a button. A desktop player and
      // a tab nobody could name have nowhere to send anyone: the first read
      // "Listen on {platform}" over a web search, the second "Watch on
      // YouTube" over a YouTube search, whatever the tab was on. A tab whose
      // captions were found on YouTube is a YouTube video after all.
      // CC active → override to YouTube
      const effectiveSource = this.isCC ? 'youtube' : source;
      const btn2Resolved = platformButtonLabel(btn2Label, effectiveSource);
      let btn2Url: string;
      // Use direct video URL if available (YouTube, Twitch, Kick, Prime Video, Netflix), otherwise search
      if (d.video_url && (effectiveSource === 'youtube' || effectiveSource === 'youtube_music' || effectiveSource === 'twitch' || effectiveSource === 'kick' || isFilmSource(effectiveSource))) {
        btn2Url = d.video_url;
      } else if (this.isCC) {
        const ytSearch = platformSearchUrl('youtube', `${d.artist_name} ${d.track_name}`);
        btn2Url = ytSearch;
      } else {
        btn2Url = d.spotify_url || this.cachedSpotifySearch;
        if (effectiveSource === 'spotify') btn2Url = spotifyAppLink(btn2Url);
      }
      buttons.push({ label: truncate(btn2Resolved, 32), url: btn2Url });
    }
    this.cachedButtons = buttons;
  }

  // ── RPC payload building ──

  private buildActivity(currentText: string, nextText: string, idx: number = this.currentIdx): DiscordActivity | null {
    const d = this.trackData!;
    const hasLyrics = this.cfgShowLyrics && this.lyrics.length > 0;
    // The card's own setting, for every source. Twitch and Kick used to be
    // pinned to Listening whatever it said, which made a "Watching" card for
    // a stream impossible to set up — the one source the verb fits best.
    //
    // Except for a Short, which has a verb of its own on every card
    // (rpc_shorts_activity_type): Watching unless set to Listening. Following
    // the card's would have Shorts "listened to" on the card left on
    // Listening for the music, which is most of them.
    // A film or an episode on Prime Video or Netflix has one of its own the
    // same way (FILM_ACTIVITY_KEYS): Listening to a film is no default.
    const activityType = d.is_short ? this.cfgShortsActivityType
      : isFilmSource(d.media_source) ? this.cfgFilmActivityType
      : this.cfgActivityType;

    /*
     * When the track started, as one number that does not move.
     *
     * Discord draws the elapsed counter and the progress bar from this, so it
     * has to read the same on every push or the bar advances on its own. It was
     * recomputed per push as floor(now) - floor(elapsed): two floors taken of
     * two clocks that advance together, and their difference flips between k
     * and k+1 once a second. The answer therefore alternated between two
     * values, and the bar jumped a second back and forth as pushes landed on
     * either side of the flip — a stutter that got worse the more often the
     * presence updated, which is the opposite of what pushing more often is for.
     *
     * anchorClock settles it once, from the same reading that sets the lyric
     * clock, and it is recomputed only when that clock is re-anchored: a track
     * starting, a seek, a loop. Between those the bar simply runs.
     *
     * Live streams keep their own start — a stream's bar counts from when it
     * went live, not from when this app noticed it.
     */
    /*
     * A Short gets its own bar, from its start to its end, like any video.
     *
     * It had a timer for the whole run of Shorts instead (2.13.0), with no
     * end, which Discord draws the way it draws a live stream's: a Short read
     * as a broadcast. The bar's catch is the loop: it reaches the end and
     * waits there for the push that brings the player back to the start (the
     * extension sends one when the player seeks, and every 2.5 s anyway),
     * which re-anchors the clock and puts the bar out again from the start
     * (see loopedShort).
     */
    const startTs = d.is_live && d.stream_start_time_ms
      ? Math.floor(d.stream_start_time_ms / 1000)
      : this.trackStartUnix;

    const endTs = d.duration_ms > 0 ? startTs + Math.floor(d.duration_ms / 1000) : 0;

    let details: string;
    let state: string;
    let largeText: string;
    // Which of the two things the state field ends up carrying. A lyric line
    // belongs to the track; the metadata branch carries the context or the
    // artist, and cachedStateUrl already points at whichever of those it chose.
    let stateIsLyric = false;

    // Status message (shown alone when active — no extra text)
    // Use unified statusMessage system if active, fallback to legacy flags
    let status = '';
    if (this.statusMessage && performance.now() < this.statusMessageExpiry) {
      status = this.statusMessage.text;
    }

    if (hasLyrics && currentText && currentText !== '♪♪' && !this.inLyricGap) {
      stateIsLyric = true;
      // Lyrics mode: details = current lyric, state = → next lyric
      //
      // Translation goes first, on the raw line, before anything is added to
      // it. The cache is keyed on the text itself, and what the backend warms
      // when a track loads is the raw lyric — so decorating first (romanising,
      // prefixing the note, appending the repeat count) built a key that warm
      // cache never holds. Every displayed line missed, opened its own request,
      // and handed the note characters to the translator along with the words;
      // the (xN) suffix made the key different again on every repeat. Order
      // also settles romanisation: a line that came back translated is already
      // in the target script and must not be romanised on top of that.
      let cur = currentText;
      let nxt = nextText;
      let curTranslated = false;
      let nxtTranslated = false;

      if (this.cfgRpcTranslate && this.cfgTranslateLang) {
        const lang = this.cfgTranslateLang;
        // A caption line still being said is shown as said until it is
        // finished: translated as it grows, it cost a request at each report,
        // every answer arriving for words the line had already outgrown.
        const tCur = this.lyrics[idx]?.open ? null : this.translateForRpc(currentText, lang);
        if (tCur) { cur = tCur; curTranslated = true; }
        if (nextText && !this.lyrics[idx + 1]?.open) {
          const tNxt = this.translateForRpc(nextText, lang);
          if (tNxt) { nxt = tNxt; nxtTranslated = true; }
        }
      }

      if (this.cfgRomanize) {
        if (!curTranslated) cur = this.cachedRomanize(cur);
        if (!nxtTranslated && nxt) nxt = this.cachedRomanize(nxt);
      }

      // Add music notes for Spotify and SoundCloud (Discord RPC only)
      const source = this.trackData?.media_source || '';
      if (source === 'spotify' || source === 'soundcloud') {
        if (cur && cur !== '♪♪') {
          cur = '♪ ' + cur;
        }
        if (nxt && nxt !== '♪♪') {
          // Add multiplier after music note on next line only
          const nextIdx = idx + 1;
          const nextMultiplier = this.groupMultiplier[nextIdx] || 0;
          nxt = nxt + ' ♪' + (nextMultiplier > 0 ? ` (x${nextMultiplier})` : '');
        }
      }

      details = truncate(cur, 128);
      state = nxt ? truncate(`→${nxt}`, 128) : '  ';
      // When lyrics are showing, details/state contain lyric LINES, not metadata.
      largeText = status
        ? truncate(status, 128)
        : this.cachedInfoText;
    } else {
      // No lyrics / lyrics disabled — use pre-computed display parts
      details = truncate(cardTitle(d), 128);
      const ctx = this.cachedContextName;

      if (ctx && !this.cachedIsRedundantCtx) {
        // Kick/Twitch: don't add context emoji
        state = truncate((d.media_source === 'kick' || d.media_source === 'twitch') ? `${ctx}${this.cachedPlayModeSuffix}` : `🎼 ${ctx}${this.cachedPlayModeSuffix}`, 128);
        if (status) {
          largeText = truncate(status, 128);
        } else {
          const parts: string[] = [];
          // Kick/Twitch: don't add emojis
          if (d.media_source === 'kick' || d.media_source === 'twitch') {
            if (this.cachedDisplayArtist) parts.push(this.cachedDisplayArtist);
            if (this.cachedHasAlbum) parts.push(d.album_name);
          } else {
            if (this.cachedDisplayArtist) parts.push(this.cachedArtistIsPlace ? this.cachedDisplayArtist : `🎤 ${this.cachedDisplayArtist}`);
            if (this.cachedHasAlbum) parts.push(`💽 ${d.album_name}`);
          }
          largeText = truncate(parts.join(' | '), 128);
        }
      } else {
        // Kick/Twitch, a video's channel and a film's episode: not an artist, so no microphone.
        const plain = d.media_source === 'kick' || d.media_source === 'twitch' || isFilmSource(d.media_source) || d.artist_is_channel
          || this.cachedArtistIsPlace;
        state = this.cachedDisplayArtist ? truncate(plain ? this.cachedDisplayArtist : `🎤 ${this.cachedDisplayArtist}`, 128) : '  ';
        if (status) {
          largeText = truncate(status, 128);
        } else if (d.is_short) {
          // The picture's hover text, and the third line on a Listening card.
          largeText = SHORTS_NAME;
        } else {
          // Kick/Twitch: don't add album emoji
          largeText = this.cachedHasAlbum
            ? truncate((d.media_source === 'kick' || d.media_source === 'twitch') ? `${d.album_name}${this.cachedPlayModeSuffix}` : `💽 ${d.album_name}${this.cachedPlayModeSuffix}`, 128)
            : '';
        }
      }
      /*
       * Nothing to say under the artist is better than saying the title again.
       *
       * Discord prints large_text as a third line on a Listening card, under
       * details and state. With no album to put there it used to fall back on
       * the track name, so every YouTube video and SoundCloud upload showed its
       * title twice — bold on top, plain at the bottom. Sent empty, the field is
       * left out of the payload and the card ends on the artist line.
       */
    }

    // RPC dedup: skip if same content AND same lyric index (repeated lines must push)
    // Heartbeat: always push after RPC_HEARTBEAT_MS to keep Discord UI fresh
    const rpcNow = performance.now();
    const heartbeatDue = rpcNow - this.lastRpcPushTime >= RPC_HEARTBEAT_MS;
    /*
     * startTs is part of the payload, so it belongs in the comparison.
     *
     * It used to be excluded because it was recomputed on every push and would
     * have defeated the dedupe entirely. Now that it only moves when the clock
     * is re-anchored, it moving *is* news: seek inside one long line and the
     * text is identical, the index is identical, and the only thing that
     * changed is where the progress bar should be. Without this the bar stayed
     * where the listener left it until the next line came round.
     */
    if (
      !heartbeatDue &&
      idx === this.lastRpcIdx &&
      startTs === this.lastRpcStartTs &&
      details === this.lastRpcDetails &&
      state === this.lastRpcState &&
      largeText === this.lastLargeText &&
      this.cachedLargeImage === this.lastLargeImage
    ) {
      return null;
    }
    this.lastRpcIdx = idx;
    this.lastRpcStartTs = startTs;
    this.lastRpcDetails = details;
    this.lastRpcState = state;
    this.lastLargeText = largeText;
    this.lastLargeImage = this.cachedLargeImage;
    this.lastRpcPushTime = rpcNow;

    // Status line ("Listening to …" in the member list). It can only read from
    // name / state / details, so the metadata presets route through `name` — the
    // one slot the lyrics don't already occupy, leaving details/state intact.
    // An empty render (e.g. {playlist} on a track with no context) omits `name`
    // entirely, which falls back to the application name.
    // A card on a borrowed application still names its own platform in the
    // header; the status line keeps reading from whichever field the setting
    // says.
    const borrowed = this.cfgBorrowedName ? { name: this.cfgBorrowedName } : {};
    const activity: DiscordActivity = {
      type: activityType,
      ...(this.cachedStatusName
        ? { name: this.cachedStatusName, status_display_type: 0 }
        : this.cfgStatusDisplay === 'details' ? { ...borrowed, status_display_type: 2 }
        : this.cfgStatusDisplay === 'state' ? { ...borrowed, status_display_type: 1 }
        : this.cfgBorrowedName ? { ...borrowed, status_display_type: 0 }
        : {}),
      details,
      state,
      // An offline channel has no clock worth showing: it is not playing, and
      // "00:42" under "Offline" reads as a stream that is running.
      timestamps: d.context_type === 'offline' ? undefined
        : endTs > startTs ? { start: startTs, end: endTs } : { start: startTs },
      assets: {
        large_image: this.cachedLargeImage,
        large_text: largeText || undefined,
      },
      buttons: this.cachedButtons.length > 0 ? this.cachedButtons : undefined,
      details_url: this.cachedDetailsUrl,
      // A Short's second line opens its channel whatever it shows, the next
      // caption included: the channel is what a friend would go looking for
      // after the Short itself, which the first line already opens.
      state_url: stateIsLyric && !d.is_short ? this.cachedDetailsUrl : this.cachedStateUrl,
      large_url: this.cachedLargeUrl,
      names_site: d.web_page ? true : undefined,
    };

    // Small icon — resolved from cached icon mode (no per-emit boolean casts)
    this.applySmallIcon(activity, d);

    return activity;
  }


  /** Apply small icon to activity based on cached icon mode. */
  private applySmallIcon(activity: DiscordActivity, d: TrackData): void {
    if (this.cfgHideSmallIcon) return;
    const pt = this.cachedPlatText; // Pre-built per-track (no concat per emit)
    switch (this.cfgIconMode) {
      case 'auto': {
        const icon = this.cachedTone ? TONE_ICONS[this.cachedTone] : this.cachedIcon;
        if (icon) {
          activity.assets!.small_image = icon[0];
          activity.assets!.small_text = pt || icon[1];
        }
        break;
      }
      case 'random':
        if (this.randomIconPick) {
          activity.assets!.small_image = this.randomIconPick[0];
          activity.assets!.small_text = pt || this.randomIconPick[1];
        }
        break;
      case 'radiate':
        activity.assets!.small_image = 'https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/VVjYzmfdMIF5hHA8SUnbi.gif';
        activity.assets!.small_text = pt || '✨ Radiate';
        break;
      case 'purple_rad':
        activity.assets!.small_image = 'https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/I9CeTrPc17wqbDilQPN9K.gif';
        activity.assets!.small_text = pt || '💜 Purple Rad';
        break;
      case 'rouge':
        activity.assets!.small_image = 'https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/HrMk6Gy5NrHDuNewWnUOR.gif';
        activity.assets!.small_text = pt || '🔴 Rouge';
        break;
      case 'bleeding':
        activity.assets!.small_image = 'https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/6sALSWqWzao3chNZzHCXy.gif';
        activity.assets!.small_text = pt || '🩸 Bleeding';
        break;
      case 'blue_rad':
        activity.assets!.small_image = 'https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/BUo3vfJ4QVWlghZJYuyIB.gif';
        activity.assets!.small_text = pt || '💙 Blue Rad';
        break;
      case 'dance':
        if ((d.media_source || '') === 'spotify') {
          activity.assets!.small_image = 'https://images.guns.lol/2d34137430fbdf92ffab3a07ade119c29de30536/CmyJXMf4iahs7L24VfYDQ.gif';
          activity.assets!.small_text = pt || '🎧 Club Mode';
        } else if (this.cachedIcon) {
          activity.assets!.small_image = this.cachedIcon[0];
          activity.assets!.small_text = pt;
        }
        break;
      default:
        if (this.cachedIcon) {
          activity.assets!.small_image = this.cachedIcon[0];
          activity.assets!.small_text = pt;
        }
        break;
    }
  }

  /**
   * The translated form of a lyric line, when it is already to hand.
   *
   * Cache only. This runs on the emit path, and awaiting a round trip here
   * would hold the line itself off Discord — the whole point of the engine is
   * that the line lands on the beat. A miss starts one fetch and asks for a
   * re-push when it arrives, so the translation shows a moment later instead of
   * never: the presence pushes only every other line, so a line whose
   * translation landed after its own push would otherwise stay in the original
   * for as long as it is on screen.
   *
   * Nothing is fetched for a line the providers have already declined, or one
   * somebody else is already asking about — that check is what keeps an English
   * song with the target left at English from opening a request per line.
   */
  private translateForRpc(text: string, lang: string): string | null {
    const trimmed = text.trim();
    const hit = getCachedTranslation(trimmed, lang);
    if (hit) return hit;
    if (!isTranslationWorthFetching(trimmed, lang)) return null;

    translateText(trimmed, lang)
      .then(res => { if (res) this.onTranslationArrived(trimmed); })
      .catch(() => {});
    return null;
  }

  /**
   * A translation landed after the line it belongs to had already been pushed.
   *
   * Only the line on screen earns a second push: a translation for the next
   * line is read straight from the cache when that line's own push comes round.
   * The dedup fields are cleared because from buildActivity's point of view
   * nothing has changed — the index is the same and it has no way to know the
   * text it is about to build differs from the text it built last time.
   *
   * Guarded on the last push so a burst of arrivals cannot turn into a burst of
   * RPC writes; anything that lands inside that window rides the next line's
   * push instead. After the batch warm-up at track load this path is rare — it
   * covers captions that stream in mid-song and lines the warm-up missed.
   */
  private onTranslationArrived(trimmed: string): void {
    if (!this.running || !this.callbacks || !this.trackData) return;
    if (this.pacesLive()) {
      // Paced captions show it at their next change, never in a change of its
      // own: one more change every four seconds is twice Discord's budget.
      if (this.liveCard.some(l => l.text.trim() === trimmed)) {
        this.liveRedraw = true;
        this.paceLive(false);
      }
      return;
    }
    if (performance.now() - this.lastRpcPushTime < TRANSLATION_REPUSH_MIN_MS) return;

    // The line on the card, not the line the clock is on: a translation is
    // only worth a second push for words somebody is currently looking at.
    const idx = this.shownIdx >= 0 ? this.shownIdx : this.currentIdx;
    const [current, next] = this.displayPair(idx);
    if (current.trim() !== trimmed) return;

    this.lastRpcDetails = '';
    this.lastRpcState = '';
    this.lastRpcIdx = -1;
    const activity = this.buildActivity(current, next, idx);
    if (activity) this.callbacks.onRpcUpdate(activity);
  }

  /** Romanize with per-text memoization. Cache cleared on track change. */
  private cachedRomanize(text: string): string {
    let r = this.romanizeCache.get(text);
    if (r === undefined) {
      r = romanize(text);
      this.romanizeCache.set(text, r);
      evictOldest(this.romanizeCache, 500);
    }
    return r;
  }

  /** Reset RPC dedup + rate limiter so the next emitUpdate() always pushes. */
  private resetDedup(): void {
    this.lastRpcDetails = '';
    this.lastRpcState = '';
    this.lastLargeText = '';
    this.lastRpcIdx = -1;
    this.forceRpcPush();
  }

  /**
   * Let the next emit publish, whatever the floor and the heartbeat rule say.
   *
   * The heartbeat is suppressed while lyrics are showing, on the reasoning that
   * a lyric line is its own refresh. That leaves everything which changes the
   * card without changing the line — album art resolving a moment after the
   * track, shuffle being toggled, the offset slider moving, a status flash —
   * with no way through at all on a song that has lyrics. Those updates reached
   * the dashboard and stopped there.
   */
  private forceRpcPush(): void {
    this.forceRpc = true;
    this.lastUpdateTime = 0;
  }

  /**
   * Publish whatever is current, now that the push floor has lifted.
   *
   * Scheduled by emitUpdate when a line change arrived too soon after the last
   * push. It reads the display fresh rather than replaying what was held back:
   * by the time this runs the song may have moved on again, and the line worth
   * showing is the one playing now, not the one that lost the race.
   */
  private flushRpc(): void {
    this.rpcFlushTimer = null;
    if (!this.running || !this.callbacks || !this.trackData) return;
    if (this.pacesLive()) {
      this.paceLive(false);
      return;
    }
    if (this.pushLine()) {
      const floorMs = this.isCC ? CC_RPC_MIN_PUSH_MS : RPC_MIN_PUSH_MS;
      this.rpcFlushTimer = setTimeout(() => this.flushRpc(), floorMs);
    }
  }

  private clearRpcFlush(): void {
    if (this.rpcFlushTimer) {
      clearTimeout(this.rpcFlushTimer);
      this.rpcFlushTimer = null;
    }
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearGapTimer(): void {
    if (this.gapTimer) {
      clearTimeout(this.gapTimer);
      this.gapTimer = null;
    }
  }

  private cancelTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.clearGapTimer();
    this.nextFireTimeMs = -1;
  }
}

// ── Helpers ──

function truncate(text: string, max: number): string {
  // Discord's RPC text fields (details/state/largeText/button labels) render
  // on a single line — raw newlines (e.g. from a multi-line Kick/Twitch
  // stream title) don't display well there. Turn line breaks into the same
  // ' | ' single-line separator used elsewhere in this file, dropping empty
  // lines so blank-line runs don't produce repeated separators, and collapse
  // any other run of whitespace down to a single space.
  const normalized = text
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' | ')
    .replace(/[ \t\f\v]+/g, ' ')
    .trim();
  if (normalized.length <= max) return normalized;
  // For very short limits, just cut and add ellipsis
  if (max <= 10) return normalized.slice(0, max - 3) + '...';
  // For longer limits, try to preserve whole words
  const cut = normalized.slice(0, max - 3);
  const lastSpace = cut.lastIndexOf(' ');
  const lastPunct = Math.max(cut.lastIndexOf('.'), cut.lastIndexOf(','), cut.lastIndexOf(';'), cut.lastIndexOf(':'), cut.lastIndexOf('!'), cut.lastIndexOf('?'));
  const boundary = Math.max(lastSpace, lastPunct);
  const trimmed = boundary > max * 0.7 ? cut.slice(0, boundary) : cut.trim();
  return dropLoneSurrogate(trimmed) + '...';
}

/**
 * Remove a trailing half of an emoji.
 *
 * `slice` counts UTF-16 units, and everything outside the basic plane — every
 * emoji, and a good deal else — is two of them. Cutting a line at unit 125
 * therefore lands inside a pair once in every two positions, leaving a lone
 * high surrogate at the end. That is not a character: JSON.stringify writes it
 * as a bare `\ud83d`, which is not valid UTF-8, and what Discord does with it
 * is its business rather than something to rely on.
 *
 * Emoji in titles are not an edge case here — stream titles are full of them,
 * and the app puts one in front of every Kick and Twitch name itself.
 *
 * Dropping the orphan rather than widening to include its partner keeps the
 * result inside the caller's limit, which is the whole point of truncating.
 */
function dropLoneSurrogate(s: string): string {
  const last = s.charCodeAt(s.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? s.slice(0, -1) : s;
}

/** Returns true if context_name is redundant (same as artist, album, or track name). */
function isRedundantContext(d: TrackData): boolean {
  // Don't skip collection type (Liked Songs) or local files even if context_name is empty
  if (d.context_type === 'collection' || d.is_local) return false;
  // Don't skip if context is explicitly "Local Files" / "Fichiers locaux" playlist
  if (d.context_name?.toLowerCase().includes('local') || d.context_name?.toLowerCase().includes('fichiers')) return false;
  if (!d.context_name) return true;
  const ctx = d.context_name.toLowerCase().trim();
  if (!ctx) return true;
  return ctx === d.artist_name.toLowerCase()
    || ctx === d.album_name?.toLowerCase()
    || ctx === d.track_name.toLowerCase();
}

/**
 * Get display name for context, with fallback for Liked Songs (collection) and Local Files.
 *
 * `show` is the rpc_show_playlist setting, and this is the one place it is
 * applied: every field that names the context — the state line, the cover's
 * tooltip, the status line — asks here first, so returning nothing removes the
 * playlist from all of them at once and lets each field's existing "no context"
 * branch (artist instead of playlist, and its link with it) do the rest.
 *
 * Live sources are exempt. Kick and Twitch put the channel's follower count in
 * this field, which is not a playlist and not what the setting is about.
 */
function getContextDisplayName(d: TrackData, show: boolean): string {
  if (!show && d.context_type !== 'live') return '';
  const ctx = d.context_name?.trim();
  if (ctx) return ctx;
  // Fallback: Local files (no Spotify ID) or Local Files playlist
  if (d.is_local || d.context_type === 'local') return 'Local Files';
  // Fallback: Liked Songs has type 'collection' but often no name
  if (d.context_type === 'collection') return 'Liked Songs';
  return '';
}

/**
 * Remove artists from the display string that already appear in the track title.
 * E.g. title="Song (feat. B)" artist="A, B" → "A"
 * Always keeps the primary (first) artist even if it appears in the title.
 */
function deduplicateArtist(trackName: string, artistName: string): string {
  const parts = artistName.split(/,\s*|\s*&\s+/).map(a => a.trim()).filter(Boolean);
  if (parts.length <= 1) return artistName;
  const titleLow = trackName.toLowerCase();
  // Keep primary artist always + others not found in title
  const kept = parts.filter((a, i) => i === 0 || !titleLow.includes(a.toLowerCase()));
  if (kept.length === parts.length) return artistName; // nothing changed
  return kept.join(', ');
}

// ── Status-line templating ──

/** Preset templates behind the dashboard's status-line choices. */
const STATUS_TEMPLATES: Record<string, string> = {
  title:        '{title}',
  title_artist: '{title} - {artist}',
  artist_title: '{artist} - {title}',
  artist:       '{artist}',
  album:        '{album}',
  playlist:     '{playlist}',
};

const RE_STATUS_TOKEN = /\{(\w+)\}/g;
/** Separators left stranded once a leading placeholder resolves to nothing. */
const RE_LEADING_SEP = /^[\s\-–—|·•,:/]+/;

/** Placeholder values for the status line. Lyrics are deliberately not exposed here. */
function statusVars(d: TrackData, showPlaylist: boolean): Record<string, string> {
  return {
    title:    d.track_name || '',
    // What the card shows there, the site in place of a page's artist included.
    artist:   cardArtist(d).text,
    album:    d.album_name || '',
    playlist: getContextDisplayName(d, showPlaylist),
    platform: whereName(d),
  };
}

/**
 * Render a status template, dropping the literal that *precedes* any placeholder
 * resolving to nothing — so "{title} - {artist}" on a track with no artist gives
 * "Title", not "Title - ", and "{a} - {b} - {c}" with an empty middle gives
 * "A - C". A template with no placeholders at all is taken as a literal.
 */
function renderStatusTemplate(tpl: string, vars: Record<string, string>): string {
  let out = '';
  let seen = 0;
  let kept = 0;
  let last = 0;
  let lastWasEmpty = false;
  for (const m of tpl.matchAll(RE_STATUS_TOKEN)) {
    seen++;
    const idx = m.index ?? 0;
    const value = (vars[m[1].toLowerCase()] ?? '').trim();
    if (value) {
      out += tpl.slice(last, idx) + value;
      kept++;
    }
    lastWasEmpty = !value;
    last = idx + m[0].length;
  }
  if (seen === 0) return tpl.trim();
  // The trailing literal belongs to the final placeholder: keeping it after an
  // empty one strands its closing half — "{title} [{lyric}]" would end in "]".
  if (kept > 0 && !lastWasEmpty) out += tpl.slice(last);
  return out.replace(RE_LEADING_SEP, '').trim();
}

/** Build large_text from metadata parts, excluding values already visible in other fields. */
function buildInfoText(d: TrackData, currentText: string, nextText: string, showPlaylist: boolean): string {
  // Concatenate shown texts once for fast substring check (avoids per-field .some().includes())
  const vis = currentText + '\0' + nextText;
  const { text: displayArtist, place } = cardArtist(d);
  const parts: string[] = [];
  if (d.track_name && !vis.includes(d.track_name))   parts.push(`♫${d.track_name}`);
  if (displayArtist && !vis.includes(displayArtist)) parts.push(place ? displayArtist : `🎤${displayArtist}`);
  if (d.album_name && !vis.includes(d.album_name))   parts.push(`💽${d.album_name}`);
  const ctxName = getContextDisplayName(d, showPlaylist);
  // Skip context if it matches album name exactly (avoid redundancy)
  const ctxMatchesAlbum = ctxName && d.album_name && ctxName.toLowerCase() === d.album_name.toLowerCase();
  if (ctxName && !ctxMatchesAlbum && !isRedundantContext(d) && !vis.includes(ctxName)) parts.push(`🎼${ctxName}`);
  return truncate(parts.join(' | ') || '  ', 128);
}


// ── Platform-aware search URLs ──

const PLATFORM_SEARCH: Record<string, (q: string) => string> = {
  spotify:        q => `https://open.spotify.com/search/${encodeURIComponent(q)}`,
  apple_music:    q => `https://music.apple.com/search?term=${encodeURIComponent(q)}`,
  deezer:         q => `https://www.deezer.com/search/${encodeURIComponent(q)}`,
  tidal:          q => `https://listen.tidal.com/search?q=${encodeURIComponent(q)}`,
  amazon_music:   q => `https://music.amazon.com/search/${encodeURIComponent(q)}`,
  soundcloud:     q => `https://soundcloud.com/search?q=${encodeURIComponent(q)}`,
  bandcamp:       q => `https://bandcamp.com/search?q=${encodeURIComponent(q)}`,
  youtube_music:  q => `https://music.youtube.com/search?q=${encodeURIComponent(q)}`,
  youtube:         q => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
  kick:            q => `https://kick.com/search?q=${encodeURIComponent(q)}`,
  twitch:          q => `https://www.twitch.tv/search?q=${encodeURIComponent(q)}`,
  prime_video:     q => `https://www.primevideo.com/search?phrase=${encodeURIComponent(q)}`,
  netflix:         q => `https://www.netflix.com/search?q=${encodeURIComponent(q)}`,
  apple_tv:        q => `https://tv.apple.com/search?term=${encodeURIComponent(q)}`,
  crunchyroll:     q => `https://www.crunchyroll.com/search?q=${encodeURIComponent(q)}`,
  // No search address of theirs is known to take a query, so a web search
  // within the site: its first answer is the title's page.
  disney_plus:     q => `https://www.google.com/search?q=${encodeURIComponent(`site:disneyplus.com ${q}`)}`,
  paramount_plus:  q => `https://www.google.com/search?q=${encodeURIComponent(`site:paramountplus.com ${q}`)}`,
  crave:           q => `https://www.google.com/search?q=${encodeURIComponent(`site:crave.ca ${q}`)}`,
  // No browser: a tab nobody could name is on no site we know, and a search
  // for its title is a web search (platformSearchUrl), not a YouTube one.
};

/**
 * The site's page that hands a Spotify link to the Spotify app.
 *
 * Discord only takes http(s) links on a button, so `spotify:track:…` cannot go
 * there directly, and an open.spotify.com link opens the web player. This page
 * turns the link back into a `spotify:` URI and opens it, which is what makes
 * the browser offer to open the app; it links the web player for anyone
 * without it. The page lives in website/open/spotify/ on main.
 */
const SPOTIFY_APP_PAGE = 'https://theunknownmurda.github.io/VybecordTS/open/spotify/';

/** What open.spotify.com links the page knows how to turn into a `spotify:` URI. */
const SPOTIFY_WEB_LINK = /^https:\/\/open\.spotify\.com\/((?:track|album|artist|playlist|show|episode)\/[A-Za-z0-9]{22}|search\/[^?#]+)/;

/** A Spotify button link that opens the app, or the link unchanged if it is not one the page handles. */
export function spotifyAppLink(url: string): string {
  const m = SPOTIFY_WEB_LINK.exec(url);
  if (!m) return url;
  const out = `${SPOTIFY_APP_PAGE}?u=${m[1]}`;
  // Discord's limit on a button URL: past it the button is dropped (see
  // discord-ipc.ts), and the plain link is better than no button.
  return out.length <= 512 ? out : url;
}

/**
 * Where clicking the cover goes, per platform.
 *
 * The image is not the same thing everywhere, so neither is the link:
 *
 * - Twitch and Kick: the category's page, which album_url carries for them
 *   (broadcast-track.ts). The picture stays the channel's, but the first line
 *   already opens the channel, and the category, named in the picture's own
 *   tooltip, had no link anywhere on the card. Without one (an offline
 *   channel, a category not resolved yet) the channel or the video, as before.
 * - SoundCloud and YouTube: the song or the video itself. An upload has no
 *   album, and if a source ever names one it is still not what was clicked.
 * - Everything else, Spotify and Apple Music first: the album, whose cover the
 *   image is (Apple Music's is looked up, see apple-music-link.ts).
 * - A local file: nothing. It is on no service, so a link could only be a
 *   search for it, the same reason details and state stay plain for it.
 * - A page on a site the extension has no script for: that page.
 */
function largeImageUrl(d: TrackData, search: string): string {
  if (d.is_local) return '';
  if (d.web_page) return d.web_page.url;
  if (d.media_source === 'soundcloud') return d.spotify_url || search;
  if (d.media_source === 'youtube' || d.is_short || isFilmSource(d.media_source)) return d.video_url || search;
  return d.album_url || d.spotify_url || d.video_url || search;
}

function platformSearchUrl(source: string, query: string): string {
  const builder = PLATFORM_SEARCH[source];
  return builder ? builder(query) : `https://www.google.com/search?q=${encodeURIComponent(query)}`;
}

/** What a Short is called on the card. */
const SHORTS_NAME = 'YouTube Shorts';
/** What a Short's title opens with on the card. */
const SHORTS_TITLE_TAG = '[Shorts]';

/**
 * The title as the card prints it. A Short's opens with [Shorts]: the title
 * is the line every friend reads, and the rest of what says Short on the card
 * is hover text, the small icon's and the picture's (which a Listening card
 * also prints as its third line). Put in the track's own name it would show
 * in this window too, where Now playing says Shorts already.
 */
function cardTitle(d: TrackData): string {
  return d.is_short ? `${SHORTS_TITLE_TAG} ${d.track_name}` : d.track_name;
}

/** The services a button can open: each has a search on its own site (PLATFORM_SEARCH). */
const PLATFORM_NAMES: Record<string, string> = {
  spotify: 'Spotify', apple_music: 'Apple Music', deezer: 'Deezer',
  tidal: 'Tidal', amazon_music: 'Amazon Music', soundcloud: 'SoundCloud',
  bandcamp: 'Bandcamp', youtube_music: 'YouTube Music', youtube: 'YouTube', kick: 'Kick', twitch: 'Twitch',
  prime_video: 'Prime Video', netflix: 'Netflix', disney_plus: 'Disney+', paramount_plus: 'Paramount+',
  apple_tv: 'Apple TV', crave: 'Crave', crunchyroll: 'Crunchyroll',
};

/** Replace platform name in button label dynamically.
 *  Supports: {platform} template, or auto-detect "Listen on X" / "Search on X" / "Play on X" patterns. */
function platformButtonLabel(label: string, source: string): string {
  const name = PLATFORM_NAMES[source];
  if (!name) return label;
  const isVideo = source === 'youtube' || source === 'youtube_music' || isFilmSource(source);
  const verb = isVideo ? 'Watch' : 'Listen';
  // Template: {platform} → resolved name (also swap verb for video platforms)
  if (label.includes('{platform}')) {
    let resolved = label.replace('{platform}', name);
    if (isVideo) resolved = resolved.replace(/\bListen\b/i, 'Watch');
    // Kick: show "📺 Watch on Kick"
    if (source === 'kick') resolved = `📺 Watch on ${name}`;
    // Twitch: show "📺 Watch on Twitch"
    if (source === 'twitch') resolved = `📺 Watch on ${name}`;
    // YouTube: show "📺 Watch on YouTube"
    if (source === 'youtube') resolved = `📺 Watch on ${name}`;
    if (isFilmSource(source)) resolved = `📺 Watch on ${name}`;
    return resolved;
  }
  // Legacy/auto: "Listen on Spotify" → "Watch on YouTube"
  return label.replace(/(?:Listen|Search|Play|Watch)\s+on\s+\S+/i, `${verb} on ${name}`);
}
