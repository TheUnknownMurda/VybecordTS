/**
 * VybecordBackend — main orchestrator (desktop edition).
 *
 * One track source: NativeMediaSource, reading Windows media sessions through a
 * NAPI addon. The Spicetify extension, the browser userscripts and the
 * PowerShell SMTC reader are all gone — everything known about playback now
 * comes from the OS, so there is nothing for the user to install into Spotify or
 * their browser for the app to work.
 *
 * What that costs, and why it is still the right trade: push sources supplied
 * metadata the OS does not expose — playlist context, shuffle/repeat state,
 * artist images, canonical track URLs. Those fields are simply absent now.
 * Everything the *lyrics* pipeline needs (title, artist, album, duration,
 * position) the OS does expose, so the core of the app is unaffected.
 *
 * Flow:
 *   1. Start the native media monitor (Windows only)
 *   2. Connect to Discord IPC
 *   3. Poll the source every N ms for the current track
 *   4. On new track → fetch lyrics (local DB → LRCLib/Netease/Musixmatch race)
 *   5. Feed lyrics to LyricsEngine → precise setTimeout scheduling → RPC updates
 *
 * Several presences
 * -----------------
 * Everything that follows one track lives in a PresenceSlot, and the backend
 * holds five of them. With `presence_count` at 1 only the first is ever
 * filled and the app behaves as it always has. Above that, every poll and
 * every push runs reconcile(): gather everything playing, rank it, give the
 * top of the ranking to presence 1, the next to presence 2 and so on, and tell
 * each slot what it now holds. The slot objects move between positions rather
 * than being restarted, so a video demoted to card 2 by a song starting keeps
 * its lyrics engine, its socket and its place in the song.
 */

import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { performance } from 'node:perf_hooks';
import { createLogger } from './core/logger.js';
import { ConfigManager, sanitizeConfigUpdate, normalizeUserPath, lyricsMode } from './core/config.js';
import { NativeMediaSource, looksLikeSpotifyAd, sourceFromAppId, sourcePriority, type DetectedPlayer } from './core/native-media-source.js';
import { SpicetifySource } from './core/spicetify-source.js';
import { SpotifyAuth, type SpotifyAuthStatus } from './core/spotify-auth.js';
import { SpotifyWebSource, type SpotifyWebStatus } from './core/spotify-web-source.js';
import { YouTubeSource } from './core/youtube-source.js';
import { SoundCloudSource } from './core/soundcloud-source.js';
import { BandcampSource } from './core/bandcamp-source.js';
import { KickSource } from './core/kick-source.js';
import { TwitchSource } from './core/twitch-source.js';
import { AmazonMusicSource } from './core/amazon-music-source.js';
import { FilmSource, isFilmSource, type FilmSite } from './core/film-source.js';
import { FILM_SITES, filmSite } from './core/film-sites.js';
import { ExtensionLink, EXTENSION_ALIVE_MS, normalizeExtensionHello } from './core/extension-link.js';
import { BrowserTabs } from './core/web-pages.js';
import { isBroadcastSource } from './core/broadcast-track.js';
import { DiscordPool } from './core/discord-pool.js';
import { presenceBudget } from './core/presence-budget.js';
import { PresenceSlot, type LyricsState } from './core/presence-slot.js';
import { fetchLyrics, fetchPlainLyrics, findCustomLyrics } from './core/provider.js';
import {
  fetchYouTubeCaptions, clearCCCache, setCcCookiesFile, setBrowserCookies, wantsBrowserCookies,
  type BrowserCookie,
} from './core/youtube-captions.js';
import { initLocalDb, closeLocalDb, insertCustomLyrics, listCustomLyrics, getCustomLyrics, updateCustomLyrics, deleteCustomLyrics, findExistingCustomLyrics, searchLrclibDump as searchLrclibDumpDb, getLrclibTrackLyrics as getLrclibTrackLyricsDb, lrclibDumpStatus, markCustomLyricsPublished, setCustomLyricsFound, customLyricsForSharing, mergeCustomLyrics } from './core/local-lyrics-db.js';
import { planImport, previewImport, writeLyricsFile, type ImportPreview, type SharedLyrics } from './core/lyrics-share.js';
import { previewEntry, publishEntry, publishUserAgent, type PublishEdits, type PublishStore } from './core/lrclib-publish.js';
import { initLastFm, scrobbleTrackStart, checkAndScrobble, scrobblePause, scrobbleTrackEnd } from './core/lastfm.js';
import { lookupCoverArt } from './core/cover-art.js';
import { lookupAppleMusicAlbum } from './core/apple-music-link.js';
import { configureArtUpload, uploadCoverArt, thumbnailSignature } from './core/art-upload.js';
import { extractLocalArt, extractArtFromPath } from './core/local-art.js';
import { initBlacklist, flagLyrics, isLyricsFlagged, clearFlags, listFlaggedTracks, clearFlagsByKey } from './core/lyrics-blacklist.js';
import { initHistory, historyTrackStart, historyTrackPause, historyTrackResume, historyTrackEnd, historyUpdateArt, getHistoryPage, getWrappedStats } from './core/listening-history.js';
import { releaseJapaneseTokenizer } from './core/romanize.js';
import { initLyricsOffsets, getTrackOffset, setTrackOffset } from './core/lyrics-offsets.js';
import { LyricsCache } from './core/lyrics-cache.js';
import { translateBatch, translateText, getCachedTranslation, isTranslationWorthFetching } from './core/translate.js';
import { asNonNegativeInt, asRecord, asText, evictOldest } from './core/utils.js';
import { pickApplication, applicationOrder } from './core/app-choice.js';
import type { TrackData, LyricLine, VybecordConfig, DiscordActivity } from './core/types.js';

const log = createLogger('Backend');

// ── Module-level constants (avoid re-creating on every 400ms poll) ──
const MUSIC_APPS = new Set(['spotify', 'apple_music', 'deezer', 'tidal', 'amazon_music']);

/**
 * What a browser tab can turn out to be once the extension names it.
 *
 * Consulted only when a pin is placed on a media session Windows could not
 * identify beyond "some tab in Edge" — see isPinnedSource. Spotify is absent on
 * purpose: its push comes from Spicetify inside the desktop client, never from
 * a browser tab.
 */
const BROWSER_PUSH_SOURCES = new Set([
  'youtube', 'youtube_music', 'soundcloud', 'bandcamp', 'amazon_music', 'kick', 'twitch',
  ...FILM_SITES.map(s => s.source),
]);
/** Live-stream sources: logged in the history, never counted as music played. */
const STREAM_SOURCES = new Set(['twitch', 'kick']);

const WEB_SOURCES = ['browser_', 'soundcloud', 'bandcamp', 'youtube'];
const VIDEO_SOURCES = ['browser_', 'youtube'];
const ARTIST_SPLIT_RE = /[,]/;  // Precompiled — used in recordPlay + artist key extraction

/**
 * Whether captions are worth trying for this source.
 *
 * Browser tabs count as YouTube: the OS session says only "MSEdge" and
 * publishes the video title as the track and the channel as the artist, with
 * nothing naming the site. One test, because onNewTrack asked it twice in two
 * spellings, and a source added to one would have fetched captions without
 * the other ever saying why none came.
 */
function isYouTubeLike(track: TrackData): boolean {
  const source = track.media_source;
  // A tab the extension saw on another site is not YouTube, and captions
  // found by its title would be some YouTube video's that shares it.
  if (track.web_page) return false;
  return source === 'youtube' || source === 'youtube_music' || source.startsWith('browser_');
}

/**
 * Whether a custom-lyrics entry's names and a track's could be the same song.
 *
 * A substring test in both directions on both fields, because one side holds
 * the player's names and the other the imported ones — a YouTube title like
 * "Artist - Song (Official Video)" against an imported "Song" — and neither is
 * reliably the longer. An empty side would match everything, so it matches
 * nothing.
 */
function namesOverlap(track: string, artist: string, otherTrack: string, otherArtist: string): boolean {
  const t = track.trim().toLowerCase();
  const a = artist.trim().toLowerCase();
  const ot = otherTrack.trim().toLowerCase();
  const oa = otherArtist.trim().toLowerCase();
  if (!t || !a || !ot || !oa) return false;
  return (ot.includes(t) || t.includes(ot)) && (oa.includes(a) || a.includes(oa));
}

/** Settings that change where lyrics come from: a track already playing is looked up again. */
const LYRICS_SOURCE_KEYS = new Set(['cc_enabled', 'cc_lang', 'cc_cookies_file', 'lrclib_dump_path']);
/** Settings that change which translations a card needs warmed. */
const TRANSLATION_KEYS = new Set(['translate_lyrics', 'rpc_translate_lyrics', 'translate_target_lang']);
/** Age-gated tracks remembered for a retry; a session hears a handful at most. */
const AGE_GATED_MAX = 50;

/** The per-card activity type, by position; `rpc_activity_type` is presence 1's. */
const ACTIVITY_TYPE_KEYS = ['rpc_activity_type', 'rpc_activity_type_2', 'rpc_activity_type_3', 'rpc_activity_type_4', 'rpc_activity_type_5'] as const;

/** How many presence cards the app can put on the profile. */
const MAX_SLOTS = 5;

/**
 * Where a push source ranks against everything else.
 *
 * Above every OS session, because an extension reads the page directly and
 * knows things a media session cannot: which site a tab is on, the canonical
 * URL, the position off the page's own audio element. The order among them is
 * the order the old poll walked its source table in, kept so that two pushing
 * at once resolve exactly as before.
 */
const PUSH_PRIORITY: Record<string, number> = {
  spotify: 111,
  youtube: 110,
  youtube_music: 110,
  soundcloud: 109,
  bandcamp: 108,
  amazon_music: 108,
  /*
   * Above the streams: a film playing is being watched, and a stream tab left
   * running beside it is the background (see sourcePriority). Below the music,
   * as video sits under music everywhere else. The film sites tie: two films
   * at once are two cards in the order their tabs first reported.
   */
  ...Object.fromEntries(FILM_SITES.map(s => [s.source, 107])),
  kick: 106,
  twitch: 105,
};

/**
 * How far a newcomer's position may sit from the engine's clock and still be
 * the same playback. See isHandoff().
 *
 * Wide, because the whole point is that the two sides were not reading the
 * player at the same instant, and the one taking over may have been quiet for
 * a minute before it did. Still nowhere near what tells a handoff apart from
 * the case it must not swallow — the same song started again from the top,
 * which is a fresh play tens of seconds away from wherever the last one was.
 */
const HANDOFF_DRIFT_MS = 10_000;

/**
 * How long a song that ran to its end stays on its card as paused while its
 * player still reports it playing. A player moves on to the next song within
 * a second or two, and that song replaces it; without the wait, the card read
 * "Waiting for a player" between the two at the end of a song.
 */
const ENDED_HOLD_MS = 3_000;

/**
 * The second presence button, which is not the user's to change.
 *
 * It is the one that points at whatever is playing, and its wording has to
 * agree with where it leads: {platform} becomes the player's name, and the verb
 * follows suit — "Watch on YouTube" for video, "Listen on" for everything else
 * (see platformButtonLabel in the lyrics engine). A label of one's own choosing
 * had no way to keep that agreement, so the setting behind it was overridden
 * here long before it was taken out of the interface. Button 1 remains free.
 */
const PLATFORM_BUTTON_LABEL = '🎵 Listen on {platform}';

/** Ceiling on lyric lines accepted from one push. Longer than any real song. */
const MAX_PUSHED_LYRIC_LINES = 2000;

/**
 * What the card shows for an age-restricted video without captions.
 *
 * Named so it can be recognised again: it is a status, not lyrics, and must
 * not be cached as though it were the video's lyrics (see onNewTrack).
 */
const AGE_GATED_LINE = '🔞 CC unavailable — age-restricted video';

/**
 * The picture on the "Nothing playing" card: the Vybecord logo drawn edge to
 * edge, the Discord application's icon, since Discord rounds the corners of a
 * card's picture itself.
 *
 * Discord only shows a picture it can download, so this is the URL of
 * assets/logo/vybecord-discord.png. It names the commit that added the file
 * rather than a branch: it worked before that commit reached desktop-app, it
 * keeps working for every copy of the app already installed whatever later
 * happens to the file, and a new picture gets a new URL, which Discord's
 * image cache cannot hold back. The window's preview of the card draws the
 * same URL (IDLE_ART in ui/src/discord-card.js).
 */
const IDLE_ART = 'https://raw.githubusercontent.com/TheUnknownMurda/VybecordTS/976ffbf38eea327e0b09dea13e7eda03f13e2f45/assets/logo/vybecord-discord.png';

/**
 * Bounds on a cookie handover from the extension. A signed-in YouTube jar is
 * a few dozen cookies; these are slack, not targets.
 */
const MAX_BROWSER_COOKIES = 200;
const MAX_COOKIE_FIELD = 4096;

/**
 * Discord App ID used when the user has not configured one.
 * A distributed .exe ships without an `.env`, so without this fallback the app
 * could not start at all on someone else's machine. An application ID is public
 * information (Discord sends it to every client that sees the presence), unlike
 * a client secret — same reasoning as the platform IDs below.
 * Override it with `discord_app_id` in config.json or DISCORD_CLIENT_ID in .env.
 */
const DEFAULT_DISCORD_APP_ID = '1396531182426128394';

/**
 * How long to wait before acting on an App ID change.
 *
 * Switching App IDs means opening a socket under the new one and taking the
 * old card down, and Discord stops accepting connections for tens of seconds if
 * that happens a few times in quick succession — which is exactly what clicking
 * through the player list does now that pinning drives the presence. Waiting a
 * moment turns a burst of changes into one connect. The old socket stays up
 * meanwhile, so the presence keeps flowing under the previous app's name for an
 * instant rather than going blank.
 */
const APP_ID_SWITCH_DEBOUNCE_MS = 1500;

/**
 * How long "nothing playing" lasts before its card moves onto the default
 * application (see scheduleIdleAppMove). Longer than a pause to skip an ad or
 * the gap between two songs, short enough that the icon is right by the time
 * anyone looks.
 */
const IDLE_APP_MOVE_MS = 5000;

/**
 * Platform-specific Discord applications, the first of each list being the one
 * presence 1 uses.
 *
 * A platform can have more than one, all named after it and wearing its logo:
 * Discord shows one card per application, and its "Active Now" list shows the
 * application's own icon next to the card. Two Kick streams on one Kick
 * application are impossible, and the second one on the default application
 * showed no logo there (its icon is blank), a third on Spotify's showed
 * Spotify's. Each extra application listed here is one more card of that
 * platform with the right logo: Kick and Twitch have one per card (MAX_SLOTS),
 * the sites people open several streams of side by side. Platforms with fewer
 * fall back as before (see targetAppIdFor). Default falls back to config
 * discord_app_id or env DISCORD_CLIENT_ID.
 */
const YOUTUBE_APP_IDS = ['1513868157897412759', '1566197944632352878', '1566198108516261971'];
const PLATFORM_DISCORD_APP_IDS: Record<string, readonly string[]> = {
  spotify: ['1513867708851294299'],
  youtube: YOUTUBE_APP_IDS,
  youtube_music: YOUTUBE_APP_IDS,
  soundcloud: ['1513868059948093501'],
  apple_music: ['1530715817334018189'],
  kick: ['1519781115144044636', '1566196626815721658', '1566196816532349059', '1566196981481873408', '1566197088885411950'],
  twitch: ['1489626057588998164', '1566197447913636033', '1566197587495747607', '1566197691481067542', '1566197821034467440'],
  prime_video: ['1572804675755966535'],
  netflix: ['1573130633314570261'],
  // Sam's, made 2026-11-22, each with a "logo" asset the card's badge shows
  // (see the logos in lyrics-engine.ts).
  amazon_music: ['1573933460308107434'],
  disney_plus: ['1573934489686638652'],
  apple_tv: ['1573935003824562286'],
  paramount_plus: ['1573935828713996442'],
  crunchyroll: ['1573936266884423680'],
  crave: ['1573936483268820992'],
};

/**
 * Whether two titles name the same song.
 *
 * Not an equality test: the OS session and Spotify's own metadata disagree
 * routinely on decoration — " - Remastered 2011", a "(feat. …)" one side spells
 * out and the other does not. Containment in either direction covers that
 * without admitting two different songs, which a similarity score would.
 * Both empty is not a match; that is the "nobody told us" case.
 */
function titlesAgree(a: string, b: string): boolean {
  const x = a.trim().toLowerCase();
  const y = b.trim().toLowerCase();
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x);
}

/** Map a media_source string to its per-platform config key. */
function platformConfigKey(src: string): keyof import('./core/types.js').VybecordConfig | null {
  if (src === 'spotify') return 'detect_spotify';
  if (src === 'youtube' || src === 'youtube_music') return 'detect_youtube';
  if (src === 'soundcloud') return 'detect_soundcloud';
  if (src === 'apple_music') return 'detect_apple_music';
  if (src === 'kick') return 'detect_kick';
  if (src === 'twitch') return 'detect_twitch';
  const film = filmSite(src);
  if (film) return film.configKey;
  if (src === 'amazon_music') return 'detect_amazon_music';
  if (src === 'bandcamp' || src === 'deezer' || src === 'tidal') return 'detect_other_apps';
  if (src.startsWith('browser_') || src === 'unknown') return 'detect_browser';
  return null; // unknown — allow by default
}

/** The activity type a card at this position publishes under. */
function activityTypeFor(cfg: import('./core/types.js').VybecordConfig, index: number): number {
  const own = Number(cfg[ACTIVITY_TYPE_KEYS[index] ?? 'rpc_activity_type']);
  return index > 0 && own >= 0 ? own : Number(cfg.rpc_activity_type);
}

/**
 * The family a source belongs to, for deciding whether two readings may be
 * the same playback seen from two transports.
 *
 * A YouTube tab is 'youtube' to the extension and 'browser_edge' to the OS,
 * which cannot see past the browser. Both are one family, so the OS reading
 * that takes over when the extension goes quiet lands on the slot the
 * extension was feeding — and is then judged by isHandoff, not announced as a
 * new track on a fresh card. Everything else is its own family.
 */
function serviceFamily(src: string): string {
  if (src === 'youtube' || src === 'youtube_music' || src === 'unknown' || src.startsWith('browser_')) return 'browser';
  return src;
}

/**
 * Something playing right now, as one source reports it.
 *
 * Built afresh on every reconcile from every source that has anything, then
 * ranked and dealt out to the presence slots. A candidate is not yet a track
 * on air: whether it is the same track the slot already holds, a handoff of
 * it, or a new one is decided when it is applied.
 */
interface Candidate {
  track: TrackData;
  /** What the presence would be announced as — the pin is matched on this. */
  service: string;
  priority: number;
  /** From an extension or Spicetify, rather than from an OS media session. */
  push: boolean;
  live: boolean;
  /** What the [NEW TRACK] line calls this source. */
  label: string;
  /** Counts as web playback — see PresenceSlot.isWebSource. */
  web: boolean;
  /** Anything extra worth putting on the [NEW TRACK] line. */
  detail: string;
}

/**
 * What one pushed source needs beyond the shape all six of them share.
 *
 * The handlers used to be six near-copies of the same twenty-line sequence,
 * and the drift between them is what let a real bug live. So the sequence
 * lives in reconcile() and each source supplies only what genuinely differs.
 * Everything a source can vary is a field here, which also means a new source
 * cannot silently omit a step.
 */
/** A film site and the source fed by its pushes. */
interface Film {
  site: FilmSite;
  source: FilmSource;
}

/** What the log calls a film site's pushes: 'primevideo-userscript' and 'netflix-userscript', as they always were. */
function filmLabel(site: FilmSite): string {
  return `${site.path.replace(/^\/api\//, '')}-userscript`;
}

interface PushSpec {
  source: {
    readonly isActive: boolean;
    getCurrentTrack(): TrackData | null;
    /** Every track the source reports at once — one per tab, for a site that can have several. */
    getCurrentTracks?(): TrackData[];
  };
  /** The per-platform detection setting. Only an explicit `false` disables. */
  configKey: keyof VybecordConfig;
  /** What the [NEW TRACK] line calls this source. */
  label: string;
  /** Counts as web playback — see PresenceSlot.isWebSource. */
  web: boolean;
  /** A broadcast: no length to loop against, so no repeat detection. */
  live?: boolean;
  /** Anything extra worth putting on the [NEW TRACK] line. */
  detail?(track: TrackData): string;
}

export class VybecordBackend extends EventEmitter {
  private config: ConfigManager;
  private media: NativeMediaSource | null = null;
  private mediaWorkerPath: string;
  private lrclibWorkerPath: string;

  /**
   * Push sources, fed by the browser extension.
   *
   * These supply what a media session cannot: which site a tab is on, the
   * canonical track URL, the position straight from the page's own audio
   * element, and live-stream start times. They stay dormant until the extension
   * pushes for the first time, so an install without it behaves exactly as if
   * they were absent.
   */
  private spicetify: SpicetifySource;
  /**
   * Spotify through the Web API, with the user's own Client ID — for people
   * who will not install Spicetify. Polled rather than pushed, and standing by
   * whenever Spicetify reports; see spotify-web-source.ts.
   */
  private spotifyAuth: SpotifyAuth;
  private spotifyWeb: SpotifyWebSource;
  /** Windows' Spotify session as of the last poll, so a change can nudge the Web API. */
  private lastSpotifySession = '';
  private youtubeSource: YouTubeSource;
  private soundcloudSource: SoundCloudSource;
  private bandcampSource: BandcampSource;
  private kickSource: KickSource;
  private twitchSource: TwitchSource;
  private amazonMusicSource: AmazonMusicSource;
  /** One source per film site (film-sites.ts), by media_source. */
  private readonly films = new Map<string, Film>();
  /** Whether the browser extension is there at all, whatever it is sending; see extension-link.ts. */
  private extensionLink = new ExtensionLink();
  /** Tells the window when the extension's last contact stops counting; see watchExtensionQuiet(). */
  private extensionQuietTimer: ReturnType<typeof setTimeout> | null = null;
  /** The tabs making sound, as the extension last reported them: what names a site Windows cannot (web-pages.ts). */
  private browserTabs = new BrowserTabs();
  /** track_id → synced lyrics pushed from the Spotify web player. */
  private spotifyLyricsStore = new Map<string, LyricLine[]>();
  /** Discord sockets, one per application, shared by the slots. */
  private pool: DiscordPool;
  /**
   * The presence cards, by position, MAX_SLOTS of them whatever the count in
   * play. `slots[0]` is presence 1 — the card that counts for stats — and the
   * objects change position on swap, so never keep a reference across a
   * reconcile by index alone.
   */
  private slots: PresenceSlot[];

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  /** The period pollTimer runs at, so a config change can tell whether it moved. */
  private pollIntervalMs = 0;
  private polling = false;  // re-entrance guard for poll()
  private lyricsCache = new LyricsCache();
  private shuttingDown = false;
  /** True while the OS has seen no input for longer than away_after_minutes —
   *  the same window in which Discord flips the account to Idle. Driven from
   *  the main process; see setUserAway(). */
  private userAway = false;
  /** Pending move of the idle card onto the default application; see scheduleIdleAppMove(). */
  private idleAppTimer: ReturnType<typeof setTimeout> | null = null;
  private lastAdState = false;  // so the ad status is pushed on change, not every poll
  private configDir: string;

  private _lastCcLang: string | undefined;
  /** The config as of the last configUpdate, to tell which keys a change moved. */
  private lastConfig: Record<string, unknown>;
  /**
   * Tracks whose captions came back age-restricted, by track key, so the
   * playing one can be retried when the extension hands over a session.
   * Capped at AGE_GATED_MAX, oldest first out.
   */
  private ageGatedTracks = new Set<string>();
  /** Album of the last play accepted as real — lets recordPlay() tell an
   *  interlude from an advertisement, the same way the media source does. */
  private lastRecordedAlbum = '';

  /**
   * @param configDir  where config.json, the lyrics DB and logs live
   * @param mediaWorkerPath  absolute path to the built media-worker.cjs. The
   *   backend cannot derive it: it is bundled by the Electron build, not by the
   *   backend's own module layout.
   * @param lrclibWorkerPath  absolute path to the built lrclib-worker.cjs, for
   *   the same reason. Empty disables the LRCLIB dump; the app still runs on the
   *   custom store and the online providers.
   */
  constructor(configDir: string, mediaWorkerPath: string, lrclibWorkerPath = '') {
    super();
    this.configDir = configDir;
    this.mediaWorkerPath = mediaWorkerPath;
    this.lrclibWorkerPath = lrclibWorkerPath;
    this.config = new ConfigManager(configDir, (cfg) => {
      log.info('Config changed — will apply on next poll');
      // Reached only when config.json is edited by hand: the app's own writes
      // set skipNextReload, so updateConfig() has to call this too.
      this.syncCcLanguage(cfg.cc_lang);
      this.emit('configUpdate', cfg);
    });
    // Seed before anything can change, so the first change is seen as one.
    this._lastCcLang = this.config.get('cc_lang') as string | undefined;
    this.lastConfig = { ...(this.config.getAll() as unknown as Record<string, unknown>) };

    this.pool = new DiscordPool(
      (appId) => this.onDiscordReady(appId),
      () => this.emitStatus(),
    );
    this.slots = [];
    for (let i = 0; i < MAX_SLOTS; i++) {
      const slot = new PresenceSlot(i);
      this.wireEngineCallbacks(slot);
      this.slots.push(slot);
    }
    this.spicetify = new SpicetifySource();
    this.spotifyAuth = new SpotifyAuth(configDir, () => {
      // Signed in or out: start or stop asking, and let the window repaint.
      this.spotifyWeb.sync();
      this.emitStatus();
    });
    this.spotifyWeb = new SpotifyWebSource(this.spotifyAuth, {
      standby: () => this.spotifyWebStandsBy(),
      onChange: () => this.reconcile(false),
    });
    this.youtubeSource = new YouTubeSource();
    this.soundcloudSource = new SoundCloudSource();
    this.bandcampSource = new BandcampSource();
    this.kickSource = new KickSource();
    // A held tab is shown as soon as Twitch answers, not at its next push.
    this.twitchSource = new TwitchSource(() => this.reconcile(false));
    this.amazonMusicSource = new AmazonMusicSource();
    for (const site of FILM_SITES) this.films.set(site.source, { site, source: new FilmSource(site) });

    // React to config toggles in real-time
    this.on('configUpdate', (cfg) => {
      this.media?.setAdFilter(cfg.filter_spotify_ads !== false);
      // Emit status update for dashboard (showLyrics badge, etc.)
      this.emitStatus();
      // Only once start() has the poll running; before that it sets it up.
      if (this.pollTimer) this.applyPollInterval();

      // Answered first, and without looking at what is playing: turning "hide
      // when away" on while already idle has to take the presence down, and
      // turning it off has to bring it straight back.
      if (this.presenceHidden || !cfg.rpc_enabled) {
        this.clearAllPresences();
      } else if (!this.slots.some(s => s.track)) {
        // No music playing → apply idle preference immediately
        this.setIdlePresence();
      }

      // A detection switch or the card count itself may have just changed
      // the answer to "what goes on the profile" — decide now rather than at
      // the next tick, so the card appears or goes as the switch is flipped.
      // Before the restarts below, so a card that just went is not restarted
      // first for nothing.
      this.reconcile(false);

      /*
       * Whatever is playing takes up the new config (show_lyrics toggles,
       * template changes, button changes, …) — for the window as much as for
       * Discord, so this is not gated on the socket being up.
       *
       * In place, not by restarting the track. Every change used to restart
       * each engine with startTrack(), the theme and a detection switch
       * included: that re-anchors the clock on the slot's last reading, which
       * for a Spicetify push held back by a minimised Spotify is seconds old,
       * so the lyrics jumped back and the card blanked for a beat on every
       * click. And a track with nothing cached — a stream, a video without
       * captions — went back to every provider and yt-dlp each time. Only a
       * setting that changes where lyrics come from asks again.
       */
      const prev = this.lastConfig;
      this.lastConfig = { ...(cfg as unknown as Record<string, unknown>) };
      const changed = Object.keys(this.lastConfig).filter(k => this.lastConfig[k] !== prev[k]);
      const refetch = changed.some(k => LYRICS_SOURCE_KEYS.has(k));
      const rewarm = changed.some(k => TRANSLATION_KEYS.has(k));
      for (const slot of this.slots) {
        if (!slot.track) continue;
        if (refetch) {
          this.onNewTrack(slot, slot.track).catch(e => log.error(`[CONFIG] Lyrics lookup failed: ${e}`));
          continue;
        }
        slot.engine.applyConfig(this.rpcConfigForTrack(slot, slot.track));
        // Re-warm for the language that was just picked, or for the toggle
        // that was just switched on.
        if (rewarm) this.warmTranslations(slot.engine.getLyrics());
      }
    });
  }

  async start(): Promise<void> {
    log.info('VybecordTS starting...');


    // 0. Init optional enhancements
    let localDbInitialized = false;
    // Cleared once the race is decided: left armed, it fired thirty seconds
    // into every session and rejected a promise nothing was listening to.
    let dbTimeout: ReturnType<typeof setTimeout> | undefined;
    try {
      localDbInitialized = await Promise.race([
        initLocalDb(this.configDir, this.config.get('lrclib_dump_path'), this.lrclibWorkerPath),
        new Promise<boolean>((_, reject) => {
          dbTimeout = setTimeout(() => reject(new Error('Database initialization timeout (30s)')), 30000);
        }),
      ]);
    } catch (e) {
      log.error(`Local database initialization failed: ${e}`);
      log.error('Imported lyrics will not be available. Run: npm rebuild better-sqlite3');
    } finally {
      clearTimeout(dbTimeout);
    }

    if (localDbInitialized) {
      log.info('Local lyrics database initialized successfully');
    }

    this.applyLastFmConfig();

    this.applySpotifyWebConfig();

    this.applyArtUploadConfig();

    this.applyCaptionsConfig();

    const blacklistInitialized = initBlacklist(this.configDir);
    if (blacklistInitialized) {
      log.info('Lyrics blacklist initialized successfully');
    } else {
      log.warn('Lyrics blacklist initialization failed - flagged lyrics will not work');
    }

    initHistory(this.configDir);
    initLyricsOffsets(this.configDir);
    this.lyricsCache.init(this.configDir);

    // 1. Start the native media monitor. It is now the only track source, so
    //    its failure leaves nothing to detect — but it must still not abort
    //    startup: the window has to open so it can explain what went wrong.
    try {
      await this.startMediaSource();
    } catch (e) {
      log.error(`Native media source unavailable: ${e}`);
      log.error('No playback can be detected. Windows 10 1809 or later is required.');
    }

    // 2. Discord RPC connect (with retry, in the background — never blocks
    //    startup). Presence 1 opens under the default application so the idle
    //    card can show before anything plays; the platform switch comes with
    //    the first track. Unless a push landed while the media monitor was
    //    starting and presence 1 is already on its platform — sending it back
    //    to the default here only to switch again a second later is two
    //    reconnects for nothing.
    if (!this.slots[0].appId) this.applyDiscordAppId(this.slots[0], this.defaultAppId(), 'startup');

    // 3. Start polling
    this.applyPollInterval();

    // Immediate first poll
    this.poll();
  }

  /**
   * Run the poll at the configured period, restarting the timer if it changed.
   *
   * The period used to be read once, in start(), so the Settings control wrote
   * config.json and changed nothing until the next launch — while every other
   * control on that page applies as it is moved. Called from start() and from
   * every config change; a change that leaves the period alone costs nothing.
   */
  private applyPollInterval(): void {
    if (this.shuttingDown) return;
    // The `||` is for a config that predates the key, not a second default —
    // DEFAULTS in config.ts is the one that decides, and the two have to agree.
    const interval = Number(this.config.get('poll_interval_ms')) || 1000;
    if (this.pollTimer && interval === this.pollIntervalMs) return;
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollIntervalMs = interval;
    this.pollTimer = setInterval(() => this.poll(), interval);
    log.info(`Polling every ${interval}ms`);
  }

  // ── Track source ──

  private async startMediaSource(): Promise<void> {
    if (process.platform !== 'win32') {
      throw new Error('Windows media sessions require Windows');
    }
    this.media = new NativeMediaSource(this.mediaWorkerPath);
    this.media.setAdFilter(this.config.get('filter_spotify_ads') !== false);
    this.media.setPageLookup(title => this.browserTabs.find(title, performance.now()));
    await this.media.start();
    if (!this.media.isReady) throw new Error('the media session monitor failed to initialise');
    log.info('Native media source started ✓');
  }

  // ── Player picker (surfaced in the window) ──

  /** Every media session Windows currently reports, playing or not. */
  listPlayers(): DetectedPlayer[] {
    return this.media?.listPlayers() ?? [];
  }

  /** Pin one presence to one player; null restores automatic priority. */
  setPreferredPlayer(appId: string | null, slot = 0): void {
    this.media?.setPreferredSource(appId, slot);
    this.emitStatus();
    // Re-decide now rather than at the next tick. Whoever holds the presence
    // may be exactly the player just excluded, and a second of the old one
    // still showing reads as the click not having worked.
    this.reconcile(true);
  }

  getPreferredPlayer(slot = 0): string | null {
    return this.media?.getPreferredSource(slot) ?? null;
  }

  /** Each presence's pin, automatic ones as null. */
  getPreferredPlayers(): (string | null)[] {
    return this.media?.getPreferredSources() ?? new Array(MAX_SLOTS).fill(null);
  }

  /** How many presence cards are in play right now. */
  private get activeSlotCount(): number {
    const n = Math.round(Number(this.config.get('presence_count')) || 1);
    return Math.max(1, Math.min(MAX_SLOTS, n));
  }

  /**
   * Whether a pin names this service — somebody asking for this player by hand.
   *
   * True only when a pin exists and points here, which is what makes it a
   * reason to override a setting rather than merely permission to proceed.
   *
   * A pin outranks the detection switches. Picking a player off the Players
   * page is the most explicit statement of intent the app has, and it used to
   * lose in silence to a toggle set weeks earlier and long forgotten: the
   * switch was read first, so pinning a player whose platform was off announced
   * nothing, gave no reason, and looked like pinning was broken. Nothing else
   * moves — the pin still cannot conjure a player that is not running, and an
   * unpinned platform that is switched off stays off.
   *
   * @param upTo  how many presences' pins to consult. A pin on the second card
   *   means nothing while only one card is shown.
   */
  private isPinnedSource(service: string, upTo = this.activeSlotCount): boolean {
    for (let i = 0; i < upTo; i++) {
      const pinned = this.pinnedService(i);
      if (pinned !== null && this.pinAccepts(pinned, service)) return true;
    }
    return false;
  }

  /** What presence `slot` is pinned to is announced as, or null. */
  private pinnedService(slot: number): string | null {
    if (!this.media?.getPreferredSource(slot)) return null;
    return this.media.pinnedSourceName(slot);
  }

  /**
   * Whether a pin on `pinned` accepts a candidate announced as `service`.
   *
   * A pin is on a player, not on a transport. The extension pushing for the
   * same service the pinned session is announced as counts as that player
   * rather than as a rival — pinning the YouTube tab must not then reject the
   * extension's much better data about that very tab.
   *
   * A pin on a browser session Windows could not name accepts any web push:
   * `browser_edge` is not a service, it is an admission that a tab is playing
   * and nothing more, and the extension saying that tab is YouTube is better
   * information about the same playback, not a rival. Spotify is not in that
   * set: its push comes from Spicetify, inside the desktop client, so it is
   * never what an unnamed browser tab turned out to be.
   */
  private pinAccepts(pinned: string, service: string): boolean {
    if (pinned === service) return true;
    return pinned.startsWith('browser_') && BROWSER_PUSH_SOURCES.has(service);
  }

  // ── Browser-extension push handlers ──────────────────────────────────────

  /**
   * Take one push from a browser-extension or Spicetify source.
   *
   * The source coerces the push and keeps it; deciding what it means for the
   * presence — same track, handoff, new track, paused — is reconcile()'s job,
   * the same one it does on every poll, so a push and a poll can never reach
   * different answers about the same playback.
   */
  private ingestPush(raw: unknown, source: { update(raw: unknown): unknown }, label: string, debug?: (data: any) => string): void {
    const data = source.update(raw);
    if (debug) log.debug(`[${label}] ${debug(data)}`);
    this.reconcile(false);
  }

  handleSpicetifyPush(raw: unknown): void {
    this.ingestPush(raw, this.spicetify, 'spicetify',
      d => `track="${d.track_name}" album="${d.album_name}" context="${d.context_name}"`
        + ` ctx_type="${d.context_type}" shuffle=${d.is_shuffle} repeat=${d.repeat_mode}`);
  }

  handleYouTubePush(raw: unknown): void {
    this.ingestPush(raw, this.youtubeSource, 'youtube-userscript');
  }

  /** Whether the reply to the YouTube tab's push should ask for its session. */
  wantsYouTubeCookies(): boolean {
    return wantsBrowserCookies();
  }

  /**
   * The browser's YouTube cookies, sent because a video came back
   * age-restricted.
   *
   * Every field is coerced, and only cookies set for youtube.com are kept:
   * the session is used for YouTube's captions and nothing else, so anything
   * else in the body is somebody else's and has no business reaching yt-dlp.
   * A tab or newline in a field would break the cookies.txt line it lands on,
   * so such a cookie is dropped rather than repaired.
   */
  handleYouTubeCookies(raw: unknown): void {
    const list = (raw as { cookies?: unknown }).cookies;
    if (!Array.isArray(list)) return;
    const cookies: BrowserCookie[] = [];
    const clean = (v: unknown): string | null =>
      typeof v === 'string' && v.length <= MAX_COOKIE_FIELD && !/[\t\r\n]/.test(v) ? v : null;
    for (const item of list.slice(0, MAX_BROWSER_COOKIES)) {
      if (!item || typeof item !== 'object') continue;
      const c = item as Record<string, unknown>;
      const domain = clean(c.domain);
      const name = clean(c.name);
      const value = clean(c.value);
      if (!domain || !name || value === null) continue;
      if (!/^\.?([\w-]+\.)*youtube\.com$/i.test(domain)) continue;
      cookies.push({
        domain,
        name,
        value,
        path: clean(c.path) || '/',
        secure: c.secure === true,
        expires: typeof c.expires === 'number' && Number.isFinite(c.expires) ? c.expires : 0,
      });
    }
    setBrowserCookies(cookies);
    if (!cookies.length) return;

    for (const slot of this.slots) {
      const t = slot.track;
      if (!t || !this.ageGatedTracks.has(this.buildTrackKey(t))) continue;
      void this.retryAgeGatedCaptions(slot, t);
    }
  }

  isYouTubeSourceActive(): boolean { return this.youtubeSource.isActive; }

  handleSoundCloudPush(raw: unknown): void {
    this.ingestPush(raw, this.soundcloudSource, 'soundcloud-userscript');
  }

  isSoundCloudSourceActive(): boolean { return this.soundcloudSource.isActive; }

  handleBandcampPush(raw: unknown): void {
    this.ingestPush(raw, this.bandcampSource, 'bandcamp-userscript');
  }

  isBandcampSourceActive(): boolean { return this.bandcampSource.isActive; }

  handleKickPush(raw: unknown): void {
    // Which tab said what: the one question a "two streams, one card" report
    // needs answered, and nothing else in the log says it.
    this.ingestPush(raw, this.kickSource, 'kick-userscript',
      d => `tab=${d.tab_id || '(none)'} user=${d.username} live=${d.is_live}`);
    this.showKickCaptions();
  }

  /**
   * Kick's captions onto the presence showing that stream or past broadcast,
   * as its lyrics.
   *
   * Run after every Kick push rather than on a timer: the lines only change
   * when a tab reports, and setLiveLines does nothing when they have not. After
   * the reconcile, so a card that has just started takes the lines at once.
   */
  private showKickCaptions(): void {
    for (const slot of this.slots) {
      const t = slot.track;
      if (t?.media_source !== 'kick') continue;
      const lines = this.kickSource.captionLines(t.track_id);
      if (lines.length && !slot.engine.getLyrics().length) {
        log.info(`[CAPTIONS] Kick captions on "${t.track_name}" [${slot.name}]`);
      }
      slot.engine.setLiveLines(lines);
    }
  }

  isKickSourceActive(): boolean { return this.kickSource.isActive; }

  handleTwitchPush(raw: unknown): void {
    this.ingestPush(raw, this.twitchSource, 'twitch-userscript',
      d => `tab=${d.tab_id || '(none)'} user=${d.username} live=${d.is_live}`);
  }

  isTwitchSourceActive(): boolean { return this.twitchSource.isActive; }

  handleAmazonMusicPush(raw: unknown): void {
    this.ingestPush(raw, this.amazonMusicSource, 'amazonmusic-userscript');
  }

  isAmazonMusicSourceActive(): boolean { return this.amazonMusicSource.isActive; }

  /** The film site whose push path this is (film-sites.ts), or undefined. */
  private filmAt(path: string): Film | undefined {
    for (const film of this.films.values()) if (film.site.path === path) return film;
    return undefined;
  }

  /**
   * A push from a film site, by the path it came to. The page's id goes in
   * the log line too: a Netflix tab reports before its title line has shown,
   * and "title=''" alone would not say which film it is on.
   */
  handleFilmPush(path: string, raw: unknown): void {
    const film = this.filmAt(path);
    if (!film) return;
    this.ingestPush(raw, film.source, filmLabel(film.site),
      d => `tab=${d.tab_id || '(none)'} id=${d.video_id || '(none)'} title="${d.title}" episode="${d.episode}" paused=${d.paused}`);
    this.showFilmSubtitles(film);
  }

  /**
   * The subtitles on screen onto the presence showing that film or episode,
   * as its lyrics, the way Kick's captions go on a stream's (showKickCaptions).
   * Run after every push from a film site, after the reconcile, for the same
   * reasons.
   */
  private showFilmSubtitles({ site, source }: Film): void {
    for (const slot of this.slots) {
      const t = slot.track;
      if (t?.media_source !== site.source) continue;
      const lines = source.subtitleLines(t.track_id);
      if (lines.length && !slot.engine.getLyrics().length) {
        log.info(`[CAPTIONS] ${site.name} subtitles on "${t.track_name}" [${slot.name}]`);
      }
      slot.engine.setLiveLines(lines);
    }
  }

  // ── Spotify Web lyrics handler (event-driven, called by web server) ──

  /**
   * The title Spotify is playing under this track id, as the extension reports
   * it — or '' when the extension is not reporting, or has moved on.
   *
   * A Spotify track id means nothing to the rest of the app: the OS media
   * session names a track by its title, never by an id. This is the only place
   * the two can be reconciled, because the extension is the one side that holds
   * both.
   */
  private spotifyPushedTitle(trackId: string): string {
    const latest = this.spicetify.latest;
    return latest && latest.track_id === trackId ? latest.track_name : '';
  }

  /**
   * Spotify's own lyrics for this track, if the extension has pushed them.
   *
   * The store is keyed by Spotify track id, and most of the time the track is
   * too. The second lookup is for when it is not: the presence sits on the OS
   * media session, which names the track `desktop:<title>:<artist>` and knows
   * no id at all — the state a handoff leaves behind for the rest of a song
   * (see isHandoff). The extension is the one side holding both, so its current
   * track is what reconciles them, exactly as the hot-inject path does.
   */
  private pushedSpotifyLyrics(t: TrackData): LyricLine[] | null {
    const direct = this.spotifyLyricsStore.get(t.track_id);
    if (direct?.length) return direct;
    if (!t.track_id.startsWith('desktop:')) return null;
    const latest = this.spicetify.latest;
    if (!latest || !titlesAgree(latest.track_name, t.track_name)) return null;
    return this.spotifyLyricsStore.get(latest.track_id) || null;
  }

  handleSpotifyLyrics(raw: unknown): void {
    /*
     * Coerced the same way the six track sources are, and for the same reason:
     * this array comes off the socket, and a line whose `text` is a number
     * reaches `.trim()` one step later. Lines are also capped — a push claiming
     * a hundred thousand of them would otherwise be kept in memory whole, and
     * no song has more lines than a long audiobook chapter.
     */
    const d = asRecord(raw);
    const trackId = asText(d.track_id, 200);
    if (!trackId || !Array.isArray(d.lines)) return;

    const lines: LyricLine[] = [];
    for (const entry of d.lines.slice(0, MAX_PUSHED_LYRIC_LINES)) {
      const l = asRecord(entry);
      const text = asText(l.text, 400);
      if (!text) continue;
      lines.push({ time: asNonNegativeInt(l.time), text });
    }
    // Timestamps are what the engine binary-searches; an out-of-order push
    // would make findLyricIndex return nonsense for the whole song.
    lines.sort((a, b) => a.time - b.time);

    // Store for later lookup (onNewTrack will check this)
    this.spotifyLyricsStore.set(trackId, lines);
    evictOldest(this.spotifyLyricsStore, 10);

    log.info(`[SPOTIFY-LYRICS] Received ${lines.length} lines for track ${trackId}`);

    // Hot-inject into whichever presence is playing this track
    if (lines.length === 0) return;
    for (const slot of this.slots) {
      const cur = slot.track;
      if (!cur) continue;
      const currentId = cur.track_id;
      const spotifyId = trackId;
      // Direct match (track_id identical) or Spicetify key starts with the Spotify ID
      const directMatch = currentId === spotifyId || slot.trackKey.startsWith(spotifyId + '|');
      /*
       * Fallback: the presence is on the OS media session (`desktop:` prefix)
       * while Spicetify is the one that can read the lyrics. The two describe
       * the same playback, so the push still applies — but only if they really
       * are the same song, and only the extension can say which song this id
       * belongs to.
       *
       * This used to test `currentId.includes(currentTrack.track_name)`, which
       * is true by construction: the id *is* `desktop:<title>:<artist>`. So the
       * test always passed, and any lyrics Spotify pushed were injected over
       * whatever happened to be playing — a YouTube tab included.
       */
      const nameMatch = !directMatch
        && currentId.startsWith('desktop:')
        && titlesAgree(this.spotifyPushedTitle(spotifyId), cur.track_name);
      if (!directMatch && !nameMatch) continue;

      // Not over the user's own copy. This push arrives for every track
      // Spotify has lyrics for, including the ones that were imported
      // precisely because Spotify's version is the wrong one.
      if (this.findImportedLyrics(cur)) {
        log.info('[SPOTIFY-LYRICS] Imported lyrics in use for this track — push ignored');
        return;
      }
      // Nor over a flag. The extension pushes the same lines on every play,
      // and a push landing after the track already had its lyrics put flagged
      // official lines straight back on screen and into the cache. Since the
      // cache outlives the session, that is how most replays begin.
      if (isLyricsFlagged(cur.track_name, cur.artist_name, lines)) {
        log.info('[SPOTIFY-LYRICS] These lines were flagged for this track — push ignored');
        return;
      }
      this.lyricsCache.set(slot.cacheKey, lines);
      slot.engine.injectLyrics(lines, cur);
      // These arrive after the track's own warm-up has already run over
      // whatever lyrics were found first, so they need one of their own.
      this.warmTranslations(lines);
      log.info(`[SPOTIFY-LYRICS] Hot-injected ${lines.length} official lyrics for ${slot.name} (${directMatch ? 'id' : 'name'} match)`);
      return;
    }
  }

  // ── Reconciling what plays with what is announced ──

  /**
   * The push sources, in the order they used to be polled. The order is what
   * PUSH_PRIORITY encodes; this table only supplies what each needs beyond it.
   */
  private readonly pushSpecs: PushSpec[] = [];

  /** Initialised lazily because the sources are set in the constructor body. */
  private ensurePushSpecs(): void {
    if (this.pushSpecs.length) return;
    this.pushSpecs.push(
      {
        source: this.spicetify, configKey: 'detect_spotify', label: 'spicetify',
        web: false,   // Spicetify runs inside the Spotify client, not a browser tab
        detail: t => `${t.is_local ? ' [local]' : ''}${t.context_name ? ` [${t.context_name}]` : ''}`,
      },
      // Inactive whenever Spicetify reports, so the two never both put up the
      // same song. Not `web` either: the account may be playing on the desktop
      // client, a phone or a speaker, and nothing here says it is a tab.
      {
        source: this.spotifyWeb, configKey: 'detect_spotify', label: 'spotify-web-api',
        web: false,
        detail: t => `${t.is_local ? ' [local]' : ''}${t.context_name ? ` [${t.context_name}]` : ''}`
          + `${this.spotifyWeb.deviceLabel ? ` [on ${this.spotifyWeb.deviceLabel}]` : ''}`,
      },
      { source: this.youtubeSource,    configKey: 'detect_youtube',    label: 'youtube-userscript',    web: true },
      { source: this.soundcloudSource, configKey: 'detect_soundcloud', label: 'soundcloud-userscript', web: true },
      // Bandcamp has no switch of its own; it rides the "other apps" one.
      { source: this.bandcampSource,   configKey: 'detect_other_apps', label: 'bandcamp-userscript',   web: true },
      // Not `live` as a source: a tab can be on a past broadcast or a clip,
      // which has a length and a position like any video. Each track says.
      { source: this.kickSource,       configKey: 'detect_kick',       label: 'kick-userscript',       web: true },
      { source: this.twitchSource,     configKey: 'detect_twitch',     label: 'twitch-userscript',     web: true },
      { source: this.amazonMusicSource, configKey: 'detect_amazon_music', label: 'amazonmusic-userscript', web: true },
      ...[...this.films.values()].map(({ site, source }) => ({
        source, configKey: site.configKey, label: filmLabel(site), web: true,
      })),
    );
  }

  /** Whether any presence holds a track whose key starts like this. */
  private anySlotKey(prefix: string): boolean {
    return this.slots.some(s => s.trackKey.startsWith(prefix));
  }

  /**
   * Whether to leave this platform's OS media session to the browser extension
   * instead of announcing it ourselves.
   *
   * Standing aside is right while the extension is reporting the same playback:
   * it reads the page directly, so its position, artist and URLs beat anything
   * the OS session can offer, and without this the two fight over the presence
   * on every poll — or, with two cards, put the same video on both.
   *
   * It is wrong whenever the extension is not going to report anything, because
   * then nobody announces and the presence sits on whatever it happened to hold.
   * That is the case of a push sitting paused while Windows says the pinned
   * player is playing, which means the two are describing different playback.
   *
   * Browser tabs are included with YouTube: a media session cannot say which
   * site a tab is on, so any browser playback might be what the YouTube script
   * is reporting. wasRecentlyActive covers the gap after a tab closes, before
   * it ages out.
   */
  private coveredByPush(src: string, appId = ''): boolean {
    const anyPin = this.media?.anyPinned ?? false;
    const defer = (reporting: boolean, paused: boolean) => reporting && !(paused && anyPin);
    if (src === 'spotify') {
      const spotify = this.spotifyPush();
      if (defer(spotify.isActive && !spotify.isPaused, spotify.isPaused)) return true;
      /*
       * A browser tab Windows cannot name is taken for Spotify when its page
       * publishes an album beside a clean title (detectWebService's last
       * guess), which Amazon Music's web player does, and a film site's may.
       * While the extension reports one of those, such a tab is most likely
       * that very player: with two cards, the same song went up twice, once
       * under Spotify's name.
       */
      return sourceFromAppId(appId).startsWith('browser_')
        && (this.amazonMusicSource.isActive || [...this.films.values()].some(f => f.source.isActive));
    }
    const unnamedTab = src.startsWith('browser_') || src === 'unknown';
    if (src === 'youtube' || src === 'youtube_music' || unnamedTab) {
      if (defer(this.youtubeSource.isActive || this.youtubeSource.wasRecentlyActive || this.anySlotKey('yt:'),
        this.youtubeSource.isPaused)) return true;
      if (!unnamedTab) return false;
      /*
       * A tab Windows could not name may be the very tab any of the other
       * extensions is reporting. With one presence this never showed: the
       * push outranked the tab and took the only card. With two, the tab
       * took the second — the same stream announced twice, once by the Kick
       * script and once as "Watch Live on Kick" from the browser session.
       */
      return this.soundcloudSource.isActive || this.anySlotKey('sc:')
        || this.bandcampSource.isActive || this.anySlotKey('bc:')
        || this.kickSource.isActive || this.anySlotKey('kick:')
        || this.twitchSource.isActive || this.anySlotKey('twitch:')
        || this.amazonMusicSource.isActive || this.anySlotKey('amz:')
        || [...this.films.values()].some(f => f.source.isActive || this.anySlotKey(`${f.site.idPrefix}:`));
    }
    if (src === 'soundcloud') {
      return defer(this.soundcloudSource.isActive || this.anySlotKey('sc:'), this.soundcloudSource.isPaused);
    }
    if (src === 'bandcamp') {
      return defer(this.bandcampSource.isActive || this.anySlotKey('bc:'), this.bandcampSource.isPaused);
    }
    // Named by their metadata rather than by the extension — the same rule.
    if (src === 'kick') {
      return defer(this.kickSource.isActive || this.anySlotKey('kick:'), this.kickSource.isPaused);
    }
    if (src === 'twitch') {
      return defer(this.twitchSource.isActive || this.anySlotKey('twitch:'), this.twitchSource.isPaused);
    }
    if (src === 'amazon_music') {
      return defer(this.amazonMusicSource.isActive || this.anySlotKey('amz:'), this.amazonMusicSource.isPaused);
    }
    const film = this.films.get(src);
    if (film) {
      return defer(film.source.isActive || this.anySlotKey(`${film.site.idPrefix}:`), film.source.isPaused);
    }
    return false;
  }

  /**
   * Everything playing right now that the settings allow to be announced.
   *
   * The detection gate is `=== false` everywhere: a key that is simply absent
   * — a config written before that platform existed — defaults the platform
   * on rather than off. A pin waives the gate; see isPinnedSource.
   */
  private gatherCandidates(): Candidate[] {
    this.ensurePushSpecs();
    const out: Candidate[] = [];

    for (const spec of this.pushSpecs) {
      if (!spec.source.isActive) continue;
      // Empty when paused, stale or blank — the source's own word on it. A
      // site with several tabs open reports several tracks, each a candidate
      // in its own right.
      const tracks = spec.source.getCurrentTracks
        ? spec.source.getCurrentTracks()
        : [spec.source.getCurrentTrack()].filter((t): t is TrackData => !!t);
      for (const track of tracks) {
        const service = track.media_source;
        if (!this.isPinnedSource(service) && this.config.get(spec.configKey) === false) continue;
        // Switched off, a tab on an offline channel shows nothing at all rather
        // than an Offline card. A pin does not waive it: there is nothing
        // playing there to pin.
        if (track.context_type === 'offline' && this.config.get('show_offline_channels') === false) continue;
        out.push({
          track,
          service,
          // An offline channel is a tab left open, not something playing: it
          // takes a card only when nothing else wants it, a song from an OS
          // session included. Push sources otherwise outrank every OS session.
          priority: track.context_type === 'offline' ? 0 : PUSH_PRIORITY[service] ?? 100,
          push: true,
          // Per track, not per source: a YouTube premiere sits in the same tab
          // as ordinary videos, and a Twitch or Kick tab can be on a past
          // broadcast as easily as a live channel, so it is read off the track.
          live: !!spec.live || track.is_live === true,
          label: spec.label,
          web: spec.web,
          detail: spec.detail?.(track) ?? '',
        });
      }
    }

    if (this.media) {
      for (const track of this.media.listPlayingTracks()) {
        const src = track.media_source || '';
        // Per-platform detection gate — waived for the player the user pinned.
        if (!this.detects(src, false)) continue;
        // A pin outranks the stand-aside too: somebody pinned this very
        // session, and a candidate a pin accepts is that pin's alone (see
        // assignCandidates), so it cannot double up with the push elsewhere.
        // A tab on a site the extension has no script for is no push's
        // playback, whatever is pushing: its address says so (web-pages.ts).
        if (!this.isPinnedSource(src) && !track.web_page && this.coveredByPush(src, track._session_id)) continue;
        out.push({
          track,
          service: src,
          priority: sourcePriority(src),
          push: false,
          live: track.is_live === true,
          label: src || 'the media session',
          web: WEB_SOURCES.some(s => src.startsWith(s)),
          detail: '',
        });
      }
    }

    return out;
  }

  /**
   * Whether the detection switches let a track from `src` through: its
   * platform's switch, and for a desktop app outside MUSIC_APPS, "detect all
   * media" as well. A pin waives both. Pushes have no "all media" gate; the
   * extensions only ever report their own site.
   */
  private detects(src: string, fromPush: boolean): boolean {
    if (this.isPinnedSource(src)) return true;
    if (!fromPush && !this.config.get('detect_all_media') && !MUSIC_APPS.has(src)) return false;
    const key = platformConfigKey(src);
    return !key || this.config.get(key) !== false;
  }

  /**
   * Deal the candidates out to the presence positions.
   *
   * Pins first: a pinned presence takes the candidate its pin names and
   * nothing else, and a pinned player is nobody else's to show. A pin whose
   * player is not running blocks its position outright, which is what makes it
   * a pin rather than a preference: the window says "waiting for it to play"
   * instead of quietly handing the card to whatever else is open.
   *
   * Then the rest, best first. With one position that is exactly the priority
   * contest the app has always run; with two, the runner-up gets the second
   * card.
   */
  private assignCandidates(cands: Candidate[], n: number): (Candidate | null)[] {
    const assigned: (Candidate | null)[] = new Array(n).fill(null);
    const taken = new Set<Candidate>();
    // Stable, so two sources of equal rank keep the order they were gathered in.
    const ranked = [...cands].sort((a, b) => b.priority - a.priority);

    const pins: (string | null)[] = [];
    for (let i = 0; i < n; i++) pins.push(this.media?.getPreferredSource(i) ? this.pinnedService(i) : null);
    const pinnedHere = (i: number) => !!this.media?.getPreferredSource(i);
    const pinnedElsewhere = (service: string, i: number) =>
      pins.some((p, j) => j !== i && p !== null && this.pinAccepts(p, service));

    for (let i = 0; i < n; i++) {
      const pin = pins[i];
      if (pin === null) continue;
      const c = ranked.find(c => !taken.has(c) && this.pinAccepts(pin, c.service));
      if (c) { assigned[i] = c; taken.add(c); }
    }
    for (let i = 0; i < n; i++) {
      if (pinnedHere(i)) continue;
      const c = ranked.find(c => !taken.has(c) && !pinnedElsewhere(c.service, i));
      if (c) { assigned[i] = c; taken.add(c); }
    }
    return assigned;
  }

  /**
   * Put each source on the position it is assigned to without restarting it.
   *
   * A song starting under a video sends the video from card 1 to card 2. The
   * slot objects are swapped rather than the video announced afresh on the
   * second card: its engine keeps its place in the lyrics, its socket keeps
   * the card, and the profile shows the same video a position lower.
   *
   * Each candidate first claims the slot already holding its exact track,
   * then — for what is left — the slot holding the same song from the other
   * transport, then any slot holding the same service, which is what a track
   * change within one player looks like. Exact track first is what lets two
   * tabs of one site keep two slots: matched by service alone, the second
   * stream would claim the first stream's slot and both would restart.
   */
  private alignSlots(assigned: (Candidate | null)[]): void {
    const n = assigned.length;
    const claimed = new Set<PresenceSlot>();
    const home: (PresenceSlot | null)[] = new Array(n).fill(null);
    const claim = (i: number, fits: (s: PresenceSlot, c: Candidate) => boolean) => {
      const c = assigned[i];
      if (!c || home[i]) return;
      // The slot already at this position first: a track change within one
      // player then stays where it is rather than trading places with another
      // slot of the same service and dragging a third along.
      const here = this.slots[i];
      const s = (!claimed.has(here) && !!here.track && fits(here, c))
        ? here
        : this.slots.find(s => !claimed.has(s) && !!s.track && fits(s, c));
      if (s) { home[i] = s; claimed.add(s); }
    };
    for (let i = 0; i < n; i++) claim(i, (s, c) => s.trackKey === this.buildTrackKey(c.track));
    // The same stream or video under a new title — a Twitch channel whose
    // title the script read late is still that channel's card.
    for (let i = 0; i < n; i++) claim(i, (s, c) => s.track!.track_id === c.track.track_id);
    for (let i = 0; i < n; i++) claim(i, (s, c) => this.isHandoff(s, c.track));
    for (let i = 0; i < n; i++) claim(i, (s, c) => serviceFamily(s.track!.media_source) === serviceFamily(c.service));

    // Bring each claimed slot to its position; whatever nobody claimed fills
    // the rest, and is replaced or stopped when its position is applied.
    for (let i = 0; i < n; i++) {
      const s = home[i];
      if (!s || this.slots[i] === s) continue;
      this.swapSlots(i, this.slots.indexOf(s));
    }
  }

  private swapSlots(i: number, j: number): void {
    const wasPrimary = this.slots[0];
    const a = this.slots[i];
    const b = this.slots[j];
    this.slots[i] = b;
    this.slots[j] = a;
    a.index = j;
    b.index = i;
    log.info(`[SLOTS] ${a.track ? `"${a.track.track_name}"` : '(empty)'} → P${j + 1}, ${b.track ? `"${b.track.track_name}"` : '(empty)'} → P${i + 1}`);

    // The history and Last.fm follow presence 1. The card leaving it stops
    // counting; the one arriving is a listen continued rather than a new play.
    const nowPrimary = this.slots[0];
    if (wasPrimary !== nowPrimary) {
      if (wasPrimary.track) {
        scrobblePause();
        historyTrackPause();
      }
      if (nowPrimary.track) this.recordPlay(nowPrimary.track);
    }

    for (const s of [a, b]) {
      // The two positions may run under different lyric settings.
      if (s.track) s.engine.updateConfig(this.rpcConfigForTrack(s, s.track));
      // The window keys everything by position: tell it what each now holds.
      // A paused song goes out on the side of the trackUpdate that keeps the
      // card full: before an empty one, as in onTrackStopped, and after a
      // track, which the window is then already painting.
      if (!s.track) this.emit('pausedUpdate', s.paused, s.index);
      this.emit('trackUpdate', s.track, s.index);
      if (s.track) this.emit('pausedUpdate', s.paused, s.index);
      if (s.track) {
        this.emit('progressUpdate', {
          progress_ms: Math.round(s.engine.getElapsed()),
          duration_ms: s.track.duration_ms,
        }, s.index);
      }
      this.emit('lyricsUpdate', s.lastLyricsState ?? { current: '', next: '', prev: '' }, s.index);
    }
  }

  /**
   * Decide what every presence shows, from everything that is playing.
   *
   * Run on every poll and on every push, so a push and a poll can never reach
   * different answers about the same playback. Cheap: a handful of object
   * builds and comparisons, no I/O.
   *
   * @param fromPoll  an OS session's progress is re-read on the poll only.
   *   Pushes arrive every couple of seconds per source, and syncing an
   *   unrelated OS track's clock on each would triple its progress traffic
   *   to the window for nothing.
   */
  private reconcile(fromPoll: boolean): void {
    if (this.shuttingDown) return;
    const n = this.activeSlotCount;
    const assigned = this.assignCandidates(this.gatherCandidates(), n);
    this.alignSlots(assigned);
    for (let i = 0; i < n; i++) this.applyCandidate(this.slots[i], assigned[i], fromPoll);
    // Positions no longer shown — the cards beyond the count once it is
    // lowered — come down at once, and give their socket back.
    for (let i = n; i < this.slots.length; i++) {
      const slot = this.slots[i];
      if (slot.track) {
        slot.idleSince = 0;
        this.onTrackStopped(slot);
      }
      this.releaseSlotApp(slot);
    }
    // A paused song follows the player and the settings on every pass: it
    // leaves the card when the player closes or plays on, and when a switch
    // or a pin would keep it off this presence — and comes back if that is
    // undone while the player still sits on it.
    for (let i = 0; i < this.slots.length; i++) this.refreshPaused(this.slots[i], i);
    // Last, once every position knows its track: which application each
    // publishes under depends on the other's, so it is settled in position
    // order rather than as each track arrives.
    for (let i = 0; i < n; i++) {
      const slot = this.slots[i];
      if (slot.track) this.reconnectDiscordForSource(slot, slot.track.media_source || '');
    }
  }

  /**
   * Tell one presence what it now holds — or that it holds nothing.
   *
   * Nothing is the case with a grace period, and only for an OS session: SMTC
   * flickers between tracks, so a missing session is treated as truly gone
   * after 1.5s rather than at once. A push is authoritative — the extension
   * said paused — and an advertisement is a positive identification, not a gap
   * in detection, so neither waits; waiting the grace out would leave the
   * previous song on the profile for the first seconds of every ad break.
   */
  private applyCandidate(slot: PresenceSlot, cand: Candidate | null, fromPoll: boolean): void {
    if (!cand) {
      if (!slot.track) return;
      const fromOs = !slot.track._from_push;
      if (fromOs && !(this.media?.isAdPlaying() ?? false)) {
        const now = Date.now();
        if (slot.idleSince === 0) slot.idleSince = now;
        if (now - slot.idleSince < 1500) return;  // Still in grace period — don't clear yet
      }
      slot.idleSince = 0;
      this.onTrackStopped(slot);
      return;
    }

    slot.idleSince = 0;  // Reset grace period when track is detected
    const track = cand.track;
    const trackKey = this.buildTrackKey(track);

    if (trackKey === slot.trackKey) {
      if (cand.push) {
        log.debug(`[${cand.label}] Same track: ${track.track_name} — ${track.artist_name} (${trackKey})`);
        this.resumeSameTrack(slot, track, cand.live);
      } else if (fromPoll) {
        this.syncOsSameTrack(slot, track);
      }
      return;
    }

    // The song already playing, back from the source that knows it best — the
    // extension answering again after being counted out, or the OS session
    // covering for it while it is quiet. See isHandoff().
    if (this.isHandoff(slot, track)) {
      this.adoptHandoff(slot, track, trackKey, cand.web, cand.label);
      return;
    }

    slot.trackKey = trackKey;
    slot.track = track;
    slot.isWebSource = cand.web;
    log.info(`[NEW TRACK] ${track.track_name} — ${track.artist_name} (${cand.label})${cand.detail} [${slot.name}]`);
    // The idle card gives way to a real one — presence 1 keeps a socket while
    // nothing plays only so that card has somewhere to be. Reached only with
    // presence 1 pinned to a silent player: anything else playing would have
    // been promoted to it.
    if (!slot.primary) {
      const first = this.slots[0];
      if (!first.track) this.releaseSlotApp(first);
    }
    // Before the engine starts, which publishes the new card at once.
    slot.skips.started(track.track_id, cand.push ? 0 : this.pollIntervalMs);
    if (slot.primary) this.recordPlay(track);
    this.emit('trackUpdate', track, slot.index);
    this.onNewTrack(slot, track).catch(e => log.error(`[NEW TRACK] Error: ${e}`));
  }

  /**
   * The same track pushed again — keep the engine's clock on the player's.
   *
   * A live stream takes the short path: it has no length, so there is no repeat
   * to detect, and what the engine needs from the fresh object is
   * stream_start_time_ms rather than a position to compare against.
   *
   * The restart branch used to exist for Spotify alone, and its absence
   * elsewhere was a real gap. When a track reaches its end the engine stops; if
   * the player then loops the same song, checkRepeatLoop cannot see it — a
   * stopped engine reports zero elapsed, so nothing exceeds the duration — and
   * syncTrackProgress's end-detection does not fire either. The lyrics simply
   * stayed dead for the whole of the repeat. It now applies to every source
   * that reports a duration.
   */
  private resumeSameTrack(slot: PresenceSlot, track: TrackData, live: boolean): void {
    slot.track = track;

    if (live) {
      slot.engine.syncProgress(track.progress_ms, track);
      return;
    }

    if (this.checkRepeatLoop(slot, track)) return;

    if (!slot.engine.isRunning() && track.duration_ms > 0 && track.progress_ms < 5000) {
      log.info(`[REPEAT] Engine stopped but track restarted (progress=${track.progress_ms}ms) — re-starting`);
      if (slot.primary) this.recordPlay(track);
      this.emit('trackUpdate', track, slot.index);
      this.onNewTrack(slot, track).catch(e => log.error(`[REPEAT] Error: ${e}`));
      return;
    }

    this.syncTrackProgress(slot, track);
  }

  /**
   * The same OS-session track, one poll later — keep the clock and the cover
   * in step with the player.
   *
   * NOTE: Do NOT use checkRepeatLoop here — browser sessions report progress_ms
   * clamped to duration_ms, which reads as a repeat and drives an endless
   * REPEAT→DRIFT→REPEAT cycle. syncProgress's own isRepeatJump handles genuine
   * repeats.
   */
  private syncOsSameTrack(slot: PresenceSlot, track: TrackData): void {
    // Cover art can appear a beat after the track does: SMTC publishes the
    // metadata and the artwork as separate events, and the catalogue lookup
    // lands later still. The window only repaints its art on trackUpdate, so
    // without this it would keep the empty cover it was given at track start
    // for the whole song.
    const prevArt = slot.track?.album_art_url ?? '';
    // What the OS itself reported, before the preservation below rewrites it.
    const osArt = track.album_art_url;
    // Never let a bare OS snapshot overwrite art the backend already resolved
    // to a real URL — snapshot() only ever reports the local placeholder, or
    // nothing at all once another session has taken the thumbnail file over.
    if (/^https?:\/\//.test(prevArt) && !/^https?:\/\//.test(osArt)) {
      track.album_art_url = prevArt;
    }
    // Nor does a snapshot carry the album page looked up for the track
    // (resolveAlbumLink), and the engine would read its absence as the link
    // moving back to a search.
    if (!track.album_url && slot.track?.album_url) track.album_url = slot.track.album_url;
    slot.track = track;
    if (track.album_art_url !== prevArt) {
      this.emit('trackUpdate', track, slot.index);
    }

    /*
     * The artwork on disk is not final when the track starts.
     *
     * Windows publishes metadata and artwork as separate events, and a player
     * that has not loaded the cover yet fills the gap with its own logo —
     * Spotify does this for local files. Resolving once at track start
     * therefore published that logo, and the preservation above then pinned it
     * for the rest of the song while the real cover sat unused on disk.
     *
     * So resolution follows the file rather than the track. A changed
     * thumbnail is a different content hash, which is a different URL, and the
     * catalogue lookup behind it is cached per track — so this costs a stat
     * per poll and nothing else until the bytes actually change.
     *
     * Gated on what the OS reported rather than on what we resolved: a track
     * whose art already came from a provider as a real URL does not depend on
     * this file, and must not be re-pointed at a catalogue guess because some
     * other player rewrote the thumbnail.
     */
    if (osArt === '/api/thumbnail') {
      const sig = thumbnailSignature();
      if (sig && sig !== slot.artThumbSig) {
        this.resolveDiscordArt(slot, track, slot.fetchAbort?.signal, this.thumbBelongsTo(track));
      }
    }

    /*
     * Whose clock to trust.
     *
     * The extension reads currentTime off the page's own audio element, which
     * is exact; a browser's media session publishes a position only every few
     * seconds. So when a push source is live for this playback, hand the
     * engine metadata only (-1) and let its own interpolation carry the time.
     */
    const pushOwnsProgress = slot.isWebSource
      && (this.youtubeSource.isActive || this.soundcloudSource.isActive || this.bandcampSource.isActive);
    slot.engine.syncProgress(pushOwnsProgress ? -1 : track.progress_ms, track);

    // Browser sessions publish a position only every few seconds; the engine
    // interpolates between those, so its elapsed is the smoother of the two.
    const progressMs = slot.isWebSource
      ? Math.round(slot.engine.getElapsed())
      : track.progress_ms;
    this.emit('progressUpdate', {
      progress_ms: progressMs,
      duration_ms: track.duration_ms,
    }, slot.index);
  }

  /**
   * Whether the thumbnail file on disk is this track's to publish.
   *
   * The file is shared by every media session, so with two presences on air
   * the cover it holds is not necessarily this track's — and local-art.ts
   * writes it too, for the track it extracted, which claims it in turn. A
   * track from a push source has no session and never reads the file unless
   * local extraction put its own cover there, in which case it is its own.
   */
  private thumbBelongsTo(track: TrackData): boolean {
    if (!track._session_id) return true;
    return this.media?.thumbOwnedBy(track._session_id) ?? true;
  }

  /**
   * Poll tick: re-decide what every presence shows, and notice the transition
   * to nothing-playing, which produces no event of its own.
   *
   * For the native source this is not what discovers a track — media-changed
   * events beat it there; it keeps the lyrics engine's clock tied to the
   * player's. The push sources are re-read here as well, so a source that
   * went quiet is noticed without waiting for a push that will not come.
   */
  private poll(): void {
    if (this.polling) return;
    this.polling = true;
    try {
      if (this.media) {
        // An ad break produces no track, so without this the window would just say
        // "nothing playing" for 30 seconds and look broken. Only pushed on change.
        const ad = this.media.isAdPlaying();
        if (ad !== this.lastAdState) {
          this.lastAdState = ad;
          log.info(ad ? '[AD] Spotify advertisement — presence hidden' : '[AD] Advertisement over');
          this.emitStatus();
        }
        this.nudgeSpotifyWeb();
      }
      this.reconcile(true);
    } catch (e) {
      log.error(`Poll error: ${e}`);
    } finally {
      this.polling = false;
    }
  }

  /**
   * The song already on air, arriving from the other transport.
   *
   * The two sides trade the presence mid-song, and neither trade is a change of
   * song. The Spicetify extension lives inside Spotify's own renderer, so
   * Chromium throttles its timer the moment that window is minimised: a push
   * written to arrive every two seconds goes quiet for ten or sixty, the source
   * is judged stale, and the OS media session picks up the same playback. It
   * hands straight back as soon as one push lands.
   *
   * Nothing about the song changed across that — but the key did, because the
   * OS calls the track `desktop:<title>:<artist>` and Spotify calls it by its
   * id, so each leg read as a brand new track. The engine restarted from zero
   * lyrics, the providers and the cover catalogue were asked all over again for
   * a song already resolved, and until they answered the presence sat on the
   * "no cover" placeholder with the playlist and the featured artists gone.
   * Twice per glitch, once in each direction. That is what a listener saw as
   * the artwork, the lyrics and the track details dropping out mid-song.
   *
   * So identity here is the song, not the source that named it: same title,
   * same lead artist, and a position continuing the one the engine is already
   * keeping.
   *
   * The transports must actually differ, which `_from_push` states exactly —
   * every extension sets it and the OS session never does. Without that test
   * this would also catch two consecutive tracks off the same source, and a
   * pair of titles one of which contains the other ("Intro" into "Intro
   * (Reprise)") would inherit the wrong song's lyrics.
   *
   * Live sources are left out. A stream has no length and no position to
   * compare, and its title is a channel banner that changes under it.
   */
  private isHandoff(slot: PresenceSlot, track: TrackData): boolean {
    const cur = slot.track;
    if (!cur || !slot.engine.isRunning()) return false;
    if (track.is_live || cur.is_live) return false;
    if (!!track._from_push === !!cur._from_push) return false;
    if (!titlesAgree(track.track_name, cur.track_name)) return false;
    const lead = (a: string) => a.split(ARTIST_SPLIT_RE)[0].trim();
    if (!titlesAgree(lead(track.artist_name), lead(cur.artist_name))) return false;
    return Math.abs(track.progress_ms - slot.engine.getElapsed()) <= HANDOFF_DRIFT_MS;
  }

  /**
   * Take the song over from whichever source was reporting it.
   *
   * The arriving reading supplies the clock, and supplies the metadata only
   * when it is the better-informed of the two. An extension reads the player's
   * own model — every artist, the playlist being played from, the links, the
   * cover off the service's CDN — so when it is the one arriving its account
   * replaces what the OS session could offer. When it is the one leaving, the
   * OS session's thinner account is not allowed to overwrite what the extension
   * already told us, and the song keeps its credits and its playlist for the
   * rest of the play.
   *
   * No recordPlay and no onNewTrack: this play is already in the history and
   * already resolved. Not asking again is the point of the whole branch.
   */
  private adoptHandoff(slot: PresenceSlot, track: TrackData, trackKey: string, web: boolean, label: string): void {
    const cur = slot.track!;
    const rich = track._from_push ? track : cur;
    const merged: TrackData = {
      ...rich,
      progress_ms: track.progress_ms,
      duration_ms: track.duration_ms || rich.duration_ms,
      is_playing: true,
      _received_at: track._received_at,
      _from_push: track._from_push,
      _session_id: track._session_id,
    };

    // A cover Discord can already fetch outlives a reading that arrived without
    // one: the local thumbnail placeholder is not an upgrade on a resolved URL.
    if (!/^https?:\/\//.test(merged.album_art_url)) {
      const resolved = [cur.album_art_url, track.album_art_url].find(u => /^https?:\/\//.test(u || ''));
      if (resolved) merged.album_art_url = resolved;
    }

    log.info(`[HANDOFF] ${merged.track_name} — ${merged.artist_name}: ${label} took over mid-song`
      + ` (${Math.round(merged.progress_ms / 1000)}s in) — keeping the lyrics and cover already resolved [${slot.name}]`);

    slot.trackKey = trackKey;
    slot.track = merged;
    slot.isWebSource = web;
    // Metadata first, so the engine is told which clock it is now reading
    // before it is handed a position from it.
    slot.engine.updateTrackData(merged);
    slot.engine.syncProgress(merged.progress_ms);
    this.emit('trackUpdate', merged, slot.index);
  }

  /** @param ended  the song ran to its end rather than being paused or lost. */
  private onTrackStopped(slot: PresenceSlot, ended = false): void {
    if (slot.track) {
      log.info(`Music paused [${slot.name}]`);
      if (slot.primary) {
        // Parked, not ended: the play stays open so resuming this same song keeps
        // the listening time it already earned instead of starting the Last.fm
        // clock over — a song paused past halfway would otherwise never scrobble.
        scrobblePause();
        // Stop the history clock rather than letting it run until the next track
        // starts — otherwise a pause banks its whole length as listening. The
        // entry stays open so resuming this same track continues it.
        historyTrackPause();
      }
      const track = slot.track;
      const session = track._session_id && !track._from_push
        ? this.media?.listPlayers().find(p => p.appId === track._session_id)
        : undefined;
      // Never a live stream: one that stops has ended. Nor an offline channel,
      // which was never playing anything to pause.
      slot.stopped = track.is_live || track.context_type === 'offline'
        ? null : { ...track, is_playing: false, progress_ms: this.stoppedAt(slot, session) };
      // An ad cuts a song off: its title is not the song's.
      slot.stoppedTitle = session && !session.isAd ? session.title : '';
      slot.endedAt = ended ? Date.now() : 0;
      slot.pauseSeen = false;
      slot.track = null;
      slot.trackKey = '';
      slot.cacheKey = '';
      this.dropHeldCard(slot);
      slot.engine.stop();
      // Before the track comes down, so the window goes straight from the
      // song playing to the song paused, never through "Waiting for a player".
      this.refreshPaused(slot, slot.index);
      this.emit('trackUpdate', null, slot.index);
      slot.lastLyricsState = null;
      this.emit('lyricsUpdate', { current: '', next: '', prev: '' }, slot.index);
    }
    /*
     * The card comes down with its socket — or, with nothing left on any
     * card, gives way to the idle presence.
     *
     * A position that stopped never keeps its application: two positions
     * on one application would be one card showing two things in turn, and
     * an idle presence 1 holding, say, YouTube's is exactly what the second
     * card would then be refused. Presence 1 keeps its socket only while
     * nothing at all plays, because the idle card needs one to be on. Also
     * reached with no track at all, so a pause noticed after the track was
     * already dropped still clears Discord.
     */
    if (this.slots.some(s => s.track)) {
      this.releaseSlotApp(slot);
      return;
    }
    if (!slot.primary) this.releaseSlotApp(slot);
    this.setIdlePresence();
  }

  /**
   * Tell the window what presence `i` shows paused, when that changes.
   *
   * A presence loses its track whenever nothing it may show is playing, and a
   * pause is only one way to get there: the platform's detection switched off,
   * the presence pinned to another player, the player closed. The window took
   * every one of them for a pause, so Spotify, still playing or not running at
   * all, sat on the card as "Paused on Spotify" with a clock that never moved.
   * The song a presence stopped on is now kept only while its player holds it
   * paused (stillPaused), and shown only while this presence would show it
   * again on Play (wouldShow).
   */
  private refreshPaused(slot: PresenceSlot, i: number): void {
    const held = () => Date.now() - slot.endedAt < ENDED_HOLD_MS || this.stillPaused(slot);
    if (slot.track || (slot.stopped && !held())) slot.stopped = null;
    const paused = slot.stopped && this.wouldShow(slot.stopped, i) ? slot.stopped : null;
    if (paused === slot.paused) return;
    slot.paused = paused;
    this.emit('pausedUpdate', paused, slot.index);
  }

  /**
   * Whether the player `slot.stopped` came from still holds it, paused.
   *
   * A desktop app is asked through its own media session: gone means closed,
   * playing means the song plays on where this presence does not show it, and
   * another title means the player moved on. Through an advertisement the song
   * is kept: it is what comes back after.
   *
   * A push source answers itself while it is still reporting. Spicetify keeps
   * reporting through a pause; the YouTube script goes quiet a few seconds
   * after one, and a tab's session often shows another tab's title, or the
   * title before the script cleaned it. So once a push that said "paused" goes
   * quiet, the song stays unless Windows contradicts it: the song playing in
   * a session, or nothing left that could be its player. A push that went
   * quiet without ever saying "paused" (the extension switched off mid-song)
   * needs Windows to show the song paused.
   */
  private stillPaused(slot: PresenceSlot): boolean {
    const track = slot.stopped!;
    if (track.track_id && this.slots.some(s => s.track?.track_id === track.track_id)) return false;
    const src = track.media_source || '';
    if (track._from_push) {
      const push = this.pushSourceFor(src);
      if (push?.isActive) {
        if (push.isPaused) slot.pauseSeen = true;
        return push.isPaused;
      }
    }
    // Nobody to ask: keep the song, as the window always did.
    if (!this.media?.isReady) return true;
    const players = this.media.listPlayers();
    if (!track._from_push) {
      const own = players.find(p => p.appId === track._session_id);
      if (!own) return false;
      if (own.isAd) return true;
      return !own.playing && (!slot.stoppedTitle || own.title === slot.stoppedTitle);
    }
    const showing = players.filter(p => titlesAgree(p.title, track.track_name));
    if (showing.some(p => p.playing && !p.isAd)) return false;
    if (showing.length) return true;
    // Spotify's push comes from the desktop client or from the web player in
    // a tab; any other push, from a tab.
    const hosts = players.filter(p => {
      const app = sourceFromAppId(p.appId);
      return src === 'spotify' ? app === 'spotify' : app.startsWith('browser_') || app === 'unknown';
    });
    return slot.pauseSeen && hosts.length > 0;
  }

  /** The push source reporting `src`, for the services that can pause. */
  private pushSourceFor(src: string): { readonly isActive: boolean; readonly isPaused: boolean } | null {
    if (src === 'spotify') return this.spotifyPush();
    if (src === 'youtube' || src === 'youtube_music') return this.youtubeSource;
    if (src === 'soundcloud') return this.soundcloudSource;
    if (src === 'bandcamp') return this.bandcampSource;
    if (src === 'twitch') return this.twitchSource;
    if (src === 'kick') return this.kickSource;
    if (src === 'amazon_music') return this.amazonMusicSource;
    return this.films.get(src)?.source ?? null;
  }

  /**
   * Whether presence `i` would show `track` if it played again: the detection
   * switches and the pins as gatherCandidates and assignCandidates apply them.
   */
  private wouldShow(track: TrackData, i: number): boolean {
    if (i >= this.activeSlotCount) return false;
    const src = track.media_source || '';
    if (!this.detects(src, !!track._from_push)) return false;
    // A pinned presence shows its player and nothing else, even while that
    // player is not running; a pinned player is nobody else's to show.
    for (let j = 0; j < this.activeSlotCount; j++) {
      const pinnedHere = j === i && !!this.media?.getPreferredSource(i);
      const pin = this.pinnedService(j);
      if (pinnedHere && (pin === null || !this.pinAccepts(pin, src))) return false;
      if (j !== i && pin !== null && this.pinAccepts(pin, src)) return false;
    }
    return true;
  }

  /**
   * Where the song stood when it stopped. A paused desktop app's session holds
   * the exact spot, where the engine's clock ran on through the grace given to
   * a player that went quiet. A push stops the moment it says paused, so the
   * engine is right there; at the end of a song it has stopped itself, and the
   * player's last report is what is left.
   */
  private stoppedAt(slot: PresenceSlot, session: DetectedPlayer | undefined): number {
    const track = slot.track!;
    const at = session && !session.playing
      ? session.positionMs
      : slot.engine.isRunning() ? Math.round(slot.engine.getElapsed()) : track.progress_ms;
    return track.duration_ms > 0 ? Math.min(at, track.duration_ms) : at;
  }

  /**
   * Detect track repeat/loop: engine elapsed exceeds track duration.
   * Push sources clamp compensated progress to duration, masking the backward jump.
   * When detected, resets lyrics engine to position 0 and re-records the play.
   * Returns true if a repeat was detected and handled.
   */
  private checkRepeatLoop(slot: PresenceSlot, track: TrackData): boolean {
    const dur = track.duration_ms;
    if (dur <= 0 || track.is_live) return false;
    const elapsed = slot.engine.getElapsed();
    if (elapsed <= dur + 2000) return false;
    // Engine elapsed significantly exceeds track duration — song looped
    log.info(`[REPEAT] ${track.track_name} looped (elapsed ${Math.round(elapsed)}ms > duration ${dur}ms)`);
    slot.track = track;
    slot.engine.syncProgress(0, track);
    this.emit('progressUpdate', { progress_ms: 0, duration_ms: dur }, slot.index);
    if (slot.primary) this.recordPlay(track);
    return true;
  }

  /** Common fast-path: sync progress + emit update. */
  private syncTrackProgress(slot: PresenceSlot, track: TrackData): void {
    slot.track = track;
    slot.engine.syncProgress(track.progress_ms, track);
    // Every source, not a chosen few: the position reported here is how the
    // scrobbler tells listening apart from a player sitting on a paused song,
    // and a source that never reaches it can only ever scrobble at track end.
    // Except Twitch and Kick, which never start a scrobble (see recordPlay):
    // the one still open is the song paused before the video, and a video's
    // position would count towards it.
    // A Short neither, nor a film: they never start one either.
    if (slot.primary && !STREAM_SOURCES.has(track.media_source) && !track.is_short
      && !isFilmSource(track.media_source)) checkAndScrobble(track.progress_ms);
    this.emit('progressUpdate', { progress_ms: track.progress_ms, duration_ms: track.duration_ms }, slot.index);

    // Detect track end: engine stopped but progress is at the end (not a repeat loop)
    // Only call onTrackStopped if track key matches (to avoid interfering with new song detection)
    if (!slot.engine.isRunning() && track.duration_ms > 0) {
      const trackKey = this.buildTrackKey(track);
      if (trackKey === slot.trackKey) {
        const elapsed = slot.engine.getElapsed();
        const isAtEnd = track.progress_ms >= track.duration_ms - 2000 || elapsed >= track.duration_ms - 2000;
        if (isAtEnd && track.progress_ms > 5000) {
          log.info(`[END] Track ended naturally (progress=${track.progress_ms}ms, duration=${track.duration_ms}ms)`);
          this.onTrackStopped(slot, true);
        }
      }
    }
  }

  /**
   * Lyrics the user imported for this track, including under the song title a
   * YouTube-style "Artist - Song (Official Video)" buries.
   *
   * The stripped form is tried here, and not only in the captions branch, for
   * the same reason the import is consulted before the Spotify push: by the
   * time that branch runs, fetchLyrics has already returned whatever an online
   * provider had for the full title, and that would outrank an import filed
   * under the song's real name.
   */
  private findImportedLyrics(t: TrackData): LyricLine[] | null {
    const direct = findCustomLyrics(t.track_name, t.artist_name);
    if (direct) return direct;
    const dashIdx = t.track_name.indexOf(' - ');
    if (dashIdx <= 0) return null;
    return findCustomLyrics(t.track_name.slice(dashIdx + 3).trim(), t.track_name.slice(0, dashIdx).trim());
  }

  // ── New track handler ──

  private async onNewTrack(slot: PresenceSlot, trackData: TrackData): Promise<void> {
    const rpcConfig = this.rpcConfigForTrack(slot, trackData);

    log.info(`[NEW TRACK] media_source: ${trackData.media_source}, track: ${trackData.track_name} [${slot.name}]`);

    // The Discord application this publishes under is settled by reconcile(),
    // in position order, once every position knows its track.

    // Abort any in-flight fetches from a previous track
    if (slot.fetchAbort) slot.fetchAbort.abort();
    slot.fetchAbort = new AbortController();
    const { signal } = slot.fetchAbort;

    /*
     * The slot is this track's before anything is awaited.
     *
     * The engine start and the cache key used to come after the local-art
     * search below, which can walk the Music folder. A song skipped during that
     * walk then started its engine over the next one's when the walk returned,
     * leaving the card on the old song for good; and Spotify's lyrics for the
     * new song, pushed meanwhile, were cached under the old song's key — on
     * disk, so the old song showed them the next time it played.
     */
    const cacheKey = `${trackData.track_id}|${trackData.track_name}|${trackData.artist_name}|${trackData.duration_ms}`;
    slot.cacheKey = cacheKey;

    // SMTC browser sources often report progress clamped to 0 or duration.
    // Sanitize before starting the engine to avoid initializing at a bogus position.
    const src = trackData.media_source || '';
    if (slot.isWebSource && trackData.duration_ms > 0) {
      if (trackData.progress_ms >= trackData.duration_ms - 1000 || trackData.progress_ms <= 0) {
        trackData.progress_ms = 0;
      }
    }

    // Phase 1: INSTANT — show track info with no lyrics (< 1ms)
    slot.engine.startTrack([], trackData, rpcConfig);

    // Phase 0: Extract embedded album art from local files (Apple Music, Spotify local files, etc.)
    // SMTC often doesn't provide thumbnails for local music files, or provides incorrect ones.
    // Spotify local files have spotify:localfileimage: URIs that Discord can't access.
    const isLocalMusicApp = trackData.media_source === 'apple_music' || trackData.media_source === 'groove_music';
    const isSpotifyLocalUrl = trackData.album_art_url?.startsWith('spotify:localfileimage:');
    // For Apple Music, always try local art extraction even if SMTC provides a thumbnail
    // (SMTC thumbnails are often incorrect for local files)
    const needsLocalArtExtraction = isLocalMusicApp || isSpotifyLocalUrl;
    /** Whether the thumbnail on disk was written for this very track. */
    let localArtExtracted = false;

    if (needsLocalArtExtraction) {
      let artFound = false;

      // For spotify:localfileimage: URLs, try direct file path extraction first
      if (isSpotifyLocalUrl && trackData.album_art_url) {
        try {
          const encodedPath = trackData.album_art_url.replace('spotify:localfileimage:', '');
          const filePath = decodeURIComponent(encodedPath);
          log.info(`[ART] Trying direct path extraction from: ${filePath}`);
          artFound = await extractArtFromPath(filePath, signal);
        } catch (e) {
          log.debug(`[ART] Direct path extraction failed: ${e}`);
        }
      }

      // Fallback: search in Music directories (for Apple Music local files)
      if (!artFound && !signal.aborted) {
        artFound = await extractLocalArt(
          trackData.track_name, trackData.artist_name,
          trackData.album_name, slot.trackKey, signal,
        );
      }

      // Skipped during the search: the next track's own onNewTrack owns the
      // slot, the engine and the thumbnail now.
      if (signal.aborted || slot.trackKey !== this.buildTrackKey(trackData)) return;

      if (artFound) {
        trackData.album_art_url = '/api/thumbnail';
        localArtExtracted = true;
        // The file is this track's now, whoever wrote it last.
        if (trackData._session_id) this.media?.claimThumb(trackData._session_id);
        log.info(`[ART] Extracted local art for: ${trackData.track_name} (replacing SMTC thumbnail)`);
      } else if (isSpotifyLocalUrl) {
        log.debug(`[ART] No local art found for Spotify local file: ${trackData.track_name}`);
      } else {
        log.debug(`[ART] No local art found, will use SMTC thumbnail if available`);
      }
    }

    /*
     * Resolve a cover whenever what we hold is not something Discord can fetch.
     *
     * That is the local SMTC thumbnail, and it is also nothing at all. A source
     * reporting no artwork — an empty field, or a spotify: URI local extraction
     * could not open — used to skip this branch outright and go straight to the
     * "no album cover" placeholder, even though the catalogue lookup behind it
     * answers for everything ever released and costs one small request.
     *
     * The upload fallback stays reserved for the thumbnail case, and for a
     * thumbnail that is this track's. It publishes whatever is on disk at
     * THUMB_PATH; a track that reported no artwork of its own has no claim on
     * that file, and neither has one whose file another session wrote — the
     * last player to write it does.
     *
     * A live stream is excluded outright. There is no album behind a stream
     * title to look up, and the catalogue would be free to answer anyway — the
     * artist check only rejects a wrong *artist*, so a channel name that
     * happens to read like a band would come back with that band's record.
     * Twitch and Kick are excluded whatever the page shows, for the same
     * reason: a past broadcast's title is no more an album than a stream's.
     */
    const declaredArt = trackData.album_art_url || '';
    const broadcast = trackData.is_live || isBroadcastSource(trackData.media_source);
    /*
     * A film or an episode on Prime Video or Netflix: no album behind it to
     * find a cover for, and no lyrics to look up anywhere. Its subtitles come
     * from the player (see film-source.ts), and its picture is the poster the
     * page names, else the site's logo. The catalogue and the lyrics
     * providers would answer with whatever song shares a word with the title.
     */
    const film = isFilmSource(trackData.media_source);
    if (!broadcast && !film && !trackData.is_dj_narration && !/^https?:\/\//.test(declaredArt)) {
      const allowUpload = declaredArt === '/api/thumbnail' && (localArtExtracted || this.thumbBelongsTo(trackData));
      this.resolveDiscordArt(slot, trackData, signal, allowUpload);
    }
    if (trackData.media_source === 'apple_music' && !trackData.is_local && !trackData.album_url) {
      this.resolveAlbumLink(slot, trackData);
    }

    // Phase 2: ASYNC — fetch lyrics in background (cacheKey was set before Phase 0)

    // Preserve original album_art_url to prevent losing local art during lyrics search
    const originalAlbumArtUrl = trackData.album_art_url;

    /*
     * Lyrics the user imported for this track, ahead of everything else.
     *
     * They used to be reachable only through fetchLyrics, which the two paths
     * below skip entirely whenever they have something: a Spotify track with an
     * official synced version never reached the custom store at all, so an
     * import made specifically to replace those lyrics did nothing. Asked here,
     * the import wins the same way for every source.
     */
    // Not for a film: a title like "Mission: Impossible - Dead Reckoning" splits
    // into a song and an artist the way a video's title does.
    const imported = film ? null : this.findImportedLyrics(trackData);
    if (imported) {
      this.lyricsCache.set(cacheKey, imported);
      log.info(`[LYRICS] Using ${imported.length} imported lines for this track`);
    }

    /*
     * Spotify's own lyrics outrank every provider — the version the player
     * itself sings along to, timed against the recording actually streamed.
     *
     * The extension fetches them on songchange, so they routinely land before
     * the track is set up here; the hot-inject path in handleSpotifyLyrics only
     * covers the opposite order. Folding an early push into the cache is what
     * makes it count instead of being stored and forgotten.
     *
     * The test used to be "nothing cached yet", which handed the track to
     * whichever provider had answered on an *earlier* play: the cache survives
     * the song, so once LRCLib had filled it the official lines could never get
     * in again, however many times the extension pushed them.
     *
     * An import still wins. It is the one thing a listener sets deliberately,
     * and it is usually set precisely because the official version is the one
     * that reads wrong.
     *
     * So does a flag. Folding flagged lines in would overwrite what the cache
     * holds for the track (the replacement found after the flag) only for the
     * flag check below to throw both away and send the track back to the
     * providers.
     */
    const pushed = this.pushedSpotifyLyrics(trackData);
    if (pushed?.length && !imported && !isLyricsFlagged(trackData.track_name, trackData.artist_name, pushed)) {
      this.lyricsCache.set(cacheKey, pushed);
      log.info(`[SPOTIFY-LYRICS] Using ${pushed.length} lines pushed for this track`);
    }

    let lyrics: LyricLine[];
    /** Whether what we end up with is Spotify's push rather than a provider's answer. */
    let official = false;
    let cached = this.lyricsCache.get(cacheKey);
    // The cache now outlives the process, and a flag made just before a crash
    // can beat the debounced write that drops its entry. The providers skip
    // a flagged set on their own; a cache hit has to as well.
    if (cached?.length && isLyricsFlagged(trackData.track_name, trackData.artist_name, cached)) {
      log.info(`[LYRICS] Cached lyrics for "${trackData.track_name}" were flagged — asking the providers instead`);
      this.lyricsCache.delete(cacheKey);
      cached = undefined;
    }
    // The age-restricted notice is a status, not lyrics, and earlier versions
    // cached it like lyrics: the cache would hand it back for weeks, long
    // after a session could have unlocked the captions.
    if (cached?.length === 1 && cached[0].text === AGE_GATED_LINE) {
      this.lyricsCache.delete(cacheKey);
      cached = undefined;
    }
    if (cached && cached.length > 0) {
      lyrics = cached;
      log.info(`[LYRICS] Cache hit (${lyrics.length} lines)`);
    } else {
      const isVideoSource = VIDEO_SOURCES.some(s => src.startsWith(s));

      // Video sources: duration ≠ song duration (music videos have intros/outros)
      // Skip duration matching only for video-based sources
      // SoundCloud & Bandcamp report accurate audio duration — keep it for better matching
      const lyricsDuration = isVideoSource ? 0 : trackData.duration_ms;

      /** Set when the answer is the age-restricted notice rather than lyrics. */
      let ageGated = false;
      // Spotify's DJ talking is not a song either; see spicetify-source.ts.
      const lyricsPromise = (!broadcast && !film && !trackData.is_dj_narration)
        ? (async (): Promise<LyricLine[]> => {
            // Spotify's own lyrics do not come through here: the Spicetify
            // extension pushes them, and they are picked up from the cache above.
            // This chain is what runs when it has nothing — which is most of the
            // catalogue, and everything not playing through Spotify.
            //
            // Browser tabs count as YouTube here. The userscripts used to declare
            // `media_source: 'youtube'`; the OS session says only "MSEdge" and
            // publishes the video title as the track and the channel as the
            // artist, with nothing naming the site. Requiring a literal 'youtube'
            // meant captions never ran for browser playback at all — which is
            // where nearly all of it happens. Guessing wrong is cheap: captions
            // are only reached after the local database and every lyrics
            // provider have missed, and a search that finds nothing just returns
            // empty.
            if (isYouTubeLike(trackData)) {
              // Priority 0.5: Local DB FIRST for YouTube — user-imported lyrics beat auto-CC
              // YouTube titles like "Artist - Song (Official Video)" need extra matching:
              // try the full title, then strip "Artist - " prefix for better local DB hits
              //
              // Not for a Short. Its title is a caption for the feed, not a
              // song's name, so a match would be somebody else's song; and when
              // a song does play under it, it is a few seconds cut from the
              // middle, which a song's timings would not follow. What the
              // Short itself says, its captions, is the one thing that fits.
              // An import made for it was already taken (findImportedLyrics).
              const localLyrics = trackData.is_short ? [] : await (async () => {
                const local = await fetchLyrics(trackData.track_name, trackData.artist_name, trackData.album_name, lyricsDuration, signal);
                if (local.length > 0) return local;
                // Try stripping "Artist - " prefix from YouTube title (very common format)
                const dashIdx = trackData.track_name.indexOf(' - ');
                if (dashIdx > 0) {
                  const stripped = trackData.track_name.slice(dashIdx + 3).trim();
                  const prefixArtist = trackData.track_name.slice(0, dashIdx).trim();
                  const result = await fetchLyrics(stripped, prefixArtist, trackData.album_name, lyricsDuration, signal);
                  if (result.length > 0) return result;
                }
                return [];
              })();
              if (localLyrics.length > 0) {
                log.info(`[LYRICS] Local/provider match for YouTube track — skipping CC`);
                return localLyrics;
              }

              // Stale guard: skip CC if track changed during lyrics fetch
              if (slot.trackKey !== this.buildTrackKey(trackData)) return [];

              // CC disabled by user → skip entirely
              if (this.config.get('cc_enabled') === false) {
                log.info('[CC] YouTube CC disabled by config — skipping');
                return [];
              }

              /*
               * Use the exact video when we have it.
               *
               * The extension reports the id and the source keys its track_id as
               * `yt:<id>`, which lets the captions be fetched from that video
               * rather than searched for. Without the extension the OS session
               * exposes only the tab's media metadata — no URL — so the fetcher
               * falls back to a title/artist search, which is right far more
               * often than not but can land on a different upload.
               */
              const ytVideoId = trackData.track_id.startsWith('yt:')
                ? trackData.track_id.slice(3)
                : undefined;
              log.info(`[CC] Trying captions for a ${trackData.media_source} session`);
              const ccLang = this.config.get('cc_lang') || 'auto';

              log.info(`[CC] Fetching captions for "${trackData.track_name}" (videoId: ${ytVideoId || 'search'}, lang: ${ccLang})`);

              const ccResult = await fetchYouTubeCaptions(trackData.track_name, trackData.artist_name, signal, ytVideoId, ccLang);

              log.info(`[CC] Result: ${ccResult.lines.length} lines, thumbnail: ${ccResult.thumbnailUrl ? 'yes' : 'no'}`);

              // The search resolved the actual video, which the OS session could
              // not name. Turning that into a direct link restores the "watch
              // this exact video" button the userscript used to provide; without
              // it the button falls back to a YouTube search.
              // A Short already has both: its /shorts/ link, and its vertical
              // frame, which yt-dlp's landscape thumbnail would replace.
              if (ccResult.videoId && !trackData.is_short) {
                trackData.video_url = `https://www.youtube.com/watch?v=${ccResult.videoId}`;
              }

              // YouTube thumbnail takes priority — more relevant than generic album art
              // But preserve local album art if it was already extracted
              if (ccResult.thumbnailUrl && trackData.album_art_url !== '/api/thumbnail' && !trackData.is_short) {
                trackData.album_art_url = ccResult.thumbnailUrl;
                log.info(`[CC] Using YouTube thumbnail as album art`);
              }

              // Handle age-restricted videos
              if (ccResult.ageRestricted) {
                log.info('[CC] Age-restricted video — showing message');
                ageGated = true;
                this.ageGatedTracks.add(this.buildTrackKey(trackData));
                if (this.ageGatedTracks.size > AGE_GATED_MAX) {
                  this.ageGatedTracks.delete(this.ageGatedTracks.values().next().value!);
                }
                return [{ time: 0, text: AGE_GATED_LINE, source: 'cc' }];
              }

              // Captions the user has already rejected fall through to the
              // providers below rather than being returned and discarded by the
              // caller. Discarding them is what left a flagged video with no
              // lyrics at all, every time it was played again -- the same dead
              // end the provider phases now avoid for everything else.
              if (ccResult.lines.length > 0
                && isLyricsFlagged(trackData.track_name, trackData.artist_name, ccResult.lines)) {
                log.info(`[CC] Captions for "${trackData.track_name}" were flagged — asking the providers instead`);
              } else if (ccResult.lines.length > 0) {
                log.info(`[CC] Using ${ccResult.lines.length} caption lines`);
                return ccResult.lines;
              }

              // Nothing behind the captions for a Short (see above).
              if (trackData.is_short) {
                log.info('[CC] No captions for this Short — it shows its title');
                return [];
              }

              // Stale guard: skip fallback if track changed during CC fetch
              if (slot.trackKey !== this.buildTrackKey(trackData)) {
                log.info('[CC] Track changed during fetch, aborting');
                return [];
              }

              log.info(`[CC] No captions found — falling back to LRCLib/Netease...`);
              // Fall through to LRCLib/Netease fetch
            }
            const found = await fetchLyrics(trackData.track_name, trackData.artist_name, trackData.album_name, lyricsDuration, signal);
            // A page on a site with no script of its own keeps its title whole
            // for the card (buildTrack in native-media-source.ts), so the
            // "Artist - Song" split every tab used to get is tried here.
            const dash = trackData.web_page && !found.length ? trackData.track_name.indexOf(' - ') : -1;
            if (dash <= 0) return found;
            return fetchLyrics(trackData.track_name.slice(dash + 3).trim(), trackData.track_name.slice(0, dash).trim(), trackData.album_name, lyricsDuration, signal);
          })()
        : Promise.resolve([]);

      lyrics = await lyricsPromise;

      /*
       * Spotify answered while the providers were being asked.
       *
       * The extension fetches the official lyrics on songchange and pushes them
       * a few hundred milliseconds later, which lands squarely inside this
       * await — and handleSpotifyLyrics hot-injects them the moment they do.
       * Then this line returned, and everything below went on to cache and
       * inject the provider's answer straight over them. Measured on a real
       * log: 220 of 288 pushed sets were overwritten that way, most within a
       * second of arriving. Whenever the two disagreed the listener saw the
       * lyrics change under them and keep the wrong version.
       *
       * The cache is what says it happened, and unambiguously: reaching this
       * branch at all means the cache held nothing for this track, so anything
       * in it now was put there while the fetch was in flight, and the push
       * handler is what puts it there.
       */
      const arrived = this.lyricsCache.get(cacheKey);
      // Flagged is the one thing that outranks them: somebody looked at these
      // very lines and said they were the wrong ones.
      if (arrived?.length && !isLyricsFlagged(trackData.track_name, trackData.artist_name, arrived)) {
        official = true;
        log.info(`[SPOTIFY-LYRICS] ${arrived.length} official lines arrived mid-fetch`
          + ` — keeping them over the provider's ${lyrics.length}`);
        lyrics = arrived;
      }

      // Check blacklist: discard if this exact match was flagged as wrong
      if (!official && lyrics.length > 0 && isLyricsFlagged(trackData.track_name, trackData.artist_name, lyrics)) {
        log.info(`[LYRICS] Discarded flagged match for "${trackData.track_name}"`);
        lyrics = [];
      }

      // Cache lyrics (only if found, to allow retry on empty results). The
      // age-restricted notice is not lyrics, and caching it would hand it
      // back even after a browser session could have unlocked the captions.
      if (!official && !ageGated && lyrics.length > 0) {
        this.lyricsCache.set(cacheKey, lyrics);
      }
    }

    /*
     * Has the song moved on while the providers were being asked?
     *
     * Answered *before* anything is published, not after. The staleness check
     * used to sit below the two lines that follow it, so a skip mid-fetch had
     * the losing track assign itself back over the slot and emit a trackUpdate
     * for itself — the window snapped back to the previous song, and everything
     * reading the slot's track (the art resolver among them) saw the wrong
     * track until the next poll corrected it.
     */
    const expectedKey = this.buildTrackKey(trackData);
    if (slot.trackKey !== expectedKey) {
      log.debug(`[LYRICS] Track changed while fetching — abort (expected=${expectedKey}, current=${slot.trackKey})`);
      return;
    }

    // Persist enriched track + re-emit to dashboard
    // Restore original album_art_url to prevent losing local art during lyrics search
    // But preserve the public URL if resolveDiscordArt completed during lyrics search
    // Also preserve /api/thumbnail (local art extracted by local-art.ts)
    const uploadedUrl = slot.track?.album_art_url?.startsWith('https://') ? slot.track.album_art_url : null;
    const localArtUrl = slot.track?.album_art_url === '/api/thumbnail' ? '/api/thumbnail' : null;
    trackData.album_art_url = uploadedUrl || localArtUrl || originalAlbumArtUrl;
    slot.track = trackData;
    this.emit('trackUpdate', trackData, slot.index);

    // Phase 3: Inject lyrics into the running engine (no restart = no gap)
    if (lyrics.length > 0) {
      // Still handed to the engine when they are Spotify's, because the object
      // carries the cover this function has just restored — but they are the
      // same lines it already holds, so they need no second warm-up.
      slot.engine.injectLyrics(lyrics, trackData);
      if (!official) {
        log.info(`[LYRICS] Injected ${lyrics.length} lines into running engine [${slot.name}]`);
        this.warmTranslations(lyrics, signal);
      }
    } else {
      // No lyrics found
      const isYt = isYouTubeLike(trackData);
      // A live stream never reached a provider -- the fetch above is gated on
      // it -- so reporting that the lookup failed puts a fault in the log
      // that never happened, 41 times in one real session.
      const noLyricsSource = broadcast
        ? 'stream or stream video, not looked up'
        : film ? `${filmSite(trackData.media_source)?.name ?? 'A film site'}, its subtitles come from the player`
        : trackData.is_dj_narration ? 'Spotify DJ talking, not looked up'
        : isYt ? 'CC fetch failed or empty' : 'LRCLib/Netease fetch failed';
      log.info(`[LYRICS] No lyrics found for "${trackData.track_name}" — ${noLyricsSource}`);
      slot.engine.updateTrackData(trackData);

      /*
       * Async: plain (unsynced) lyrics for the dashboard only, never the RPC.
       *
       * Gated on the same test as the synced fetch above, for the same reason: a
       * stream's title is a channel banner and its artist a streamer, so the
       * lookup is an LRCLib round-trip followed by a Genius search and a page
       * scrape that cannot match anything. The synced path already knew that;
       * this one was still asking, once per stream event.
       */
      if (!signal.aborted && !broadcast && !film && !trackData.is_dj_narration) {
        fetchPlainLyrics(trackData.track_name, trackData.artist_name, trackData.album_name, trackData.duration_ms, signal)
          .then(lines => {
            if (lines && lines.length > 0 && slot.trackKey === expectedKey) {
              this.emit('plainLyricsUpdate', { lines }, slot.index);
              log.info(`[PLAIN] Emitted ${lines.length} unsynced lines for dashboard`);
            }
          })
          .catch(() => {}); // Non-critical — dashboard-only fallback
      }
    }
  }

  /**
   * Build a consistent track key from TrackData.
   *
   * Every track now originates from the OS session, whose track_id is already
   * `desktop:<title>:<artist>` — unique enough to key on directly. The fallback
   * covers anything that reaches here without that shape.
   */
  private buildTrackKey(t: TrackData): string {
    if (t.track_id.startsWith('desktop:')) return t.track_id;
    const artist = t.artist_name;
    const commaIdx = artist.indexOf(', ');
    return `${t.track_id}|${t.track_name}|${commaIdx >= 0 ? artist.slice(0, commaIdx) : artist}`;
  }

  /** The presence at a position, or presence 1 for anything out of range. */
  private slotAt(index: number): PresenceSlot {
    return this.slots[index] ?? this.slots[0];
  }

  // ── Public getters (for the window) ──

  getConfig() { return this.config.getAll(); }
  clearLyricsCache(): number {
    const count = this.lyricsCache.size;
    this.lyricsCache.clear();
    log.info(`Lyrics cache cleared (${count} entries)`);
    return count;
  }
  /** Import custom lyrics into the local SQLite database. */
  /** Check whether importing this track would overwrite an existing custom-lyrics entry. */
  checkExistingCustomLyrics(track: string, artist: string, album: string, duration?: number) {
    return findExistingCustomLyrics(track, artist, album, duration);
  }

  /** Whether an LRCLIB dump is loaded, and the folder one can be dropped into. */
  getLrclibDumpStatus() {
    // Normalised on the way out as well as in: a config written before paths
    // were cleaned up can still hold the quoted form Explorer hands out, and
    // echoing that back would show the user a path they cannot match.
    const configured = normalizeUserPath(String(this.config.get('lrclib_dump_path') || ''));
    return { ...lrclibDumpStatus(this.configDir), configured };
  }

  /** Free-text search across the local LRCLIB dump, for the dashboard's search UI. */
  searchLrclibDump(query: string, limit?: number) {
    return searchLrclibDumpDb(query, limit);  // resolves on the dump worker
  }

  /** Fetch full lyrics for one LRCLIB search result, to preview or load into the import form. */
  getLrclibTrackLyrics(trackId: number) {
    return getLrclibTrackLyricsDb(trackId);
  }

  /**
   * Drop cached lyrics that a change to this custom entry could affect.
   *
   * Matching is a substring test in both directions on both fields, because a
   * cache key holds the *player's* names while the argument holds the imported
   * ones — a YouTube title like "Artist - Song (Official Video)" against an
   * imported "Song" — and neither side is reliably the longer one.
   *
   * Import, edit and delete all want exactly this, and used to carry three
   * near-copies that had drifted apart: the import copy matched in only one
   * direction on the title, so importing an entry invalidated less than editing
   * the very same entry did.
   */
  private evictCacheFor(track: string, artist: string): number {
    let dropped = 0;
    for (const key of this.lyricsCache.keys()) {
      // Cache key format: "id|track_name|artist_name|duration_ms"
      const parts = key.split('|');
      if (parts.length < 3 || !namesOverlap(track, artist, parts[1], parts[2])) continue;
      this.lyricsCache.delete(key);
      dropped++;
    }
    return dropped;
  }

  /**
   * Look the playing track up again on every presence an imported entry names.
   *
   * After import, edit and delete alike. Import used to re-fetch every presence
   * with nothing cached — every stream and every song without lyrics, whether
   * or not the entry was theirs — while an edit or a delete re-fetched nothing,
   * so re-timing the song playing in My lyrics changed nothing on the card
   * until it was played again.
   */
  private refetchPlayingFor(names: { track: string; artist: string }[], why: string): void {
    for (const slot of this.slots) {
      const t = slot.track;
      if (!t || !names.some(n => namesOverlap(n.track, n.artist, t.track_name, t.artist_name))) continue;
      log.info(`[${why}] The playing track's lyrics changed — looking it up again [${slot.name}]`);
      this.onNewTrack(slot, t).catch(e => log.error(`[${why}] Lyrics lookup failed: ${e}`));
    }
  }

  importCustomLyrics(data: { track: string; artist: string; album: string; duration?: number; lrc: string }): number {
    const trackId = insertCustomLyrics(data.track, data.artist, data.album, data.duration, data.lrc);
    // Clear any flags for this track (user is providing correct lyrics)
    clearFlags(data.track, data.artist);
    // Evict cached results so the new lyrics are picked up immediately
    const dropped = this.evictCacheFor(data.track, data.artist);
    if (dropped > 0) log.info(`[IMPORT] Evicted ${dropped} stale cache entries`);
    this.refetchPlayingFor([{ track: data.track, artist: data.artist }], 'IMPORT');
    return trackId;
  }

  // ── Custom lyrics DB management ──

  listCustomLyrics(limit: number, offset: number, search?: string) {
    return listCustomLyrics(limit, offset, search);
  }

  getCustomLyricsEntry(trackId: number) {
    return getCustomLyrics(trackId);
  }

  updateCustomLyricsEntry(trackId: number, data: { track_name?: string; artist_name?: string; album_name?: string; duration?: number | null; synced_lyrics?: string }): boolean {
    // The names before the edit too: a rename moves the entry off the track
    // it used to answer for, and that track's cache is just as stale.
    const before = getCustomLyrics(trackId);
    const ok = updateCustomLyrics(trackId, data);
    if (!ok) return false;
    // Read the saved names once. This lookup used to sit inside the cache loop,
    // so a full cache meant fifty identical SQL round-trips to answer one
    // question that could not change between iterations.
    const entry = getCustomLyrics(trackId);
    const names = [before, entry]
      .filter((e): e is NonNullable<typeof e> => !!e)
      .map(e => ({ track: e.track_name, artist: e.artist_name }));
    for (const n of names) this.evictCacheFor(n.track, n.artist);
    this.refetchPlayingFor(names, 'EDIT');
    return true;
  }

  deleteCustomLyricsEntry(trackId: number): boolean {
    // Read before deleting — afterwards there is nothing left to name.
    const entry = getCustomLyrics(trackId);
    const ok = deleteCustomLyrics(trackId);
    if (ok && entry) {
      this.evictCacheFor(entry.track_name, entry.artist_name);
      this.refetchPlayingFor([{ track: entry.track_name, artist: entry.artist_name }], 'DELETE');
    }
    return ok;
  }

  // ── Sharing My lyrics as a file ── (src/core/lyrics-share.ts)

  /** How many entries an export would write. */
  countCustomLyrics(): number {
    return listCustomLyrics(1, 0).total;
  }

  /** Write every imported entry to an export file. Returns how many went. */
  async exportCustomLyricsFile(filePath: string, appVersion: string): Promise<number> {
    const entries = customLyricsForSharing();
    await writeLyricsFile(filePath, entries, appVersion);
    log.info(`[EXPORT] Wrote ${entries.length} imported entries to ${path.basename(filePath)}`);
    return entries.length;
  }

  /** What importing these entries would do, without doing any of it. */
  previewCustomLyricsImport(entries: readonly SharedLyrics[]): ImportPreview {
    return previewImport(planImport(entries, customLyricsForSharing()));
  }

  /**
   * Import entries read from a file: add every song the store lacks, and for
   * a song it has with other lyrics, take the file's version only when its key
   * is in `replaceKeys` — the songs the user ticked in the import window.
   *
   * Planned again here rather than trusting the preview: the window may have
   * stayed open while a song was added or edited, and a song that turned up in
   * the meantime must count as one the user has, not be added a second time.
   *
   * Flags are left alone, unlike a single import's. Typing or pasting lyrics
   * for a song says these are right; a friend's file says nothing of the kind
   * about songs nobody here looked at, and a flag is what keeps lyrics this
   * user already rejected off their card, whoever sends them again.
   */
  applyCustomLyricsImport(entries: readonly SharedLyrics[], replaceKeys: ReadonlySet<string>) {
    const plan = planImport(entries, customLyricsForSharing());
    const replace = plan.conflicts.filter(c => replaceKeys.has(c.key));
    const { added, replaced } = mergeCustomLyrics(
      plan.added,
      replace.map(c => ({ trackId: c.mine.trackId, entry: c.theirs })),
    );
    const names = [
      ...plan.added.map(e => ({ track: e.track, artist: e.artist })),
      ...replace.map(c => ({ track: c.mine.track, artist: c.mine.artist })),
    ];
    let dropped = 0;
    for (const n of names) dropped += this.evictCacheFor(n.track, n.artist);
    if (dropped > 0) log.info(`[IMPORT] Evicted ${dropped} stale cache entries`);
    if (names.length) this.refetchPlayingFor(names, 'IMPORT');
    return { added, replaced, kept: plan.conflicts.length - replace.length, same: plan.same };
  }

  // ── Publishing to LRCLIB ── (src/core/lrclib-publish.ts)

  /**
   * The store as publishing sees it. Saves go through updateCustomLyricsEntry
   * like any other edit, so an album or duration filled in from the publish
   * dialog drops the stale cache entries an edit from My lyrics would.
   */
  private lrclibPublishStore(): PublishStore {
    return {
      get: (id) => getCustomLyrics(id),
      save: (id, data) => this.updateCustomLyricsEntry(id, data),
      markPublished: (id, hash, at) => markCustomLyricsPublished(id, hash, at),
      setFound: (id, hash, at) => setCustomLyricsFound(id, hash, at),
    };
  }

  /**
   * What publishing an imported entry would send, and what stands in its way.
   * `remote` adds a look at what LRCLIB serves for the song now — a network
   * round trip, which the dialog asks for after showing the local answer.
   */
  previewLrclibPublish(trackId: number, edits: PublishEdits, remote: boolean, appVersion: string) {
    return previewEntry(this.lrclibPublishStore(), trackId, edits, { remote, userAgent: publishUserAgent(appVersion) });
  }

  /** Publish an imported entry to LRCLIB. Public and permanent — the window confirms first. */
  publishCustomToLrclib(trackId: number, edits: PublishEdits, appVersion: string) {
    return publishEntry(this.lrclibPublishStore(), trackId, edits, { userAgent: publishUserAgent(appVersion) });
  }

  // ── Flagged lyrics management ──

  listFlaggedTracks() {
    return listFlaggedTracks();
  }

  clearFlaggedTrack(key: string): boolean {
    return clearFlagsByKey(key);
  }

  /**
   * Flag the playing track's lyrics as wrong — on the presence asked for.
   * Persists the hash so the same bad match is never reused.
   * Returns true if lyrics were flagged, false if nothing to flag.
   */
  flagCurrentLyrics(slotIndex = 0): boolean {
    const slot = this.slotAt(slotIndex);
    if (!slot.track || !slot.cacheKey) return false;
    const cached = this.lyricsCache.get(slot.cacheKey);
    if (!cached || cached.length === 0) return false;

    const t = slot.track;
    flagLyrics(t.track_name, t.artist_name, cached);

    // Remove from cache so next fetch tries again
    this.lyricsCache.delete(slot.cacheKey);

    // Set flagged status first (clears lyrics internally and sets message)
    slot.engine.setLyricsFlagged();

    // Restart lyrics engine with no lyrics (preserves the status message)
    const rpcConfig = this.rpcConfigForTrack(slot, t);
    slot.engine.startTrack([], t, rpcConfig);
    slot.lastLyricsState = null;
    this.emit('lyricsUpdate', { current: '', next: '', prev: '' }, slot.index);

    log.info(`Flagged lyrics for "${t.track_name}" — ${t.artist_name} [${slot.name}]`);

    // Look again straight away. The providers now skip what was just rejected,
    // so what comes back is the next best rather than the same match discarded
    // a second time -- which is what used to leave the song with nothing for
    // the rest of its length.
    void this.findReplacementLyrics(slot, t);
    return true;
  }

  /**
   * Fetch an age-restricted video's captions again, now that the extension
   * has lent a YouTube session.
   *
   * Modelled on findReplacementLyrics(): the card is already showing the
   * notice, so this only has to swap real lines in when they come, and leaves
   * the notice where it is when they do not (the account may not be
   * age-verified). The fetcher drops its own age-restricted results when the
   * cookies arrive, so this reaches yt-dlp rather than the cache.
   */
  private async retryAgeGatedCaptions(slot: PresenceSlot, t: TrackData): Promise<void> {
    const key = this.buildTrackKey(t);
    const videoId = t.track_id.startsWith('yt:') ? t.track_id.slice(3) : undefined;
    try {
      const cc = await fetchYouTubeCaptions(
        t.track_name, t.artist_name, slot.fetchAbort?.signal, videoId, this.config.get('cc_lang') || 'auto');
      if (slot.trackKey !== key) return;   // the song moved on
      if (!cc.lines.length) return;
      this.ageGatedTracks.delete(key);
      if (slot.cacheKey) this.lyricsCache.set(slot.cacheKey, cc.lines);
      slot.engine.injectLyrics(cc.lines, t);
      this.warmTranslations(cc.lines, slot.fetchAbort?.signal);
      log.info(`[CC] Signed-in retry found ${cc.lines.length} caption lines for "${t.track_name}"`);
    } catch (e) {
      log.warn(`[CC] Signed-in retry failed: ${e}`);
    }
  }

  /**
   * Fetch whatever the providers offer once a match has been rejected.
   *
   * Deliberately not awaited by the caller: flagging should feel instant, and
   * the empty state is published before this starts. What this adds is the
   * replacement arriving a few hundred milliseconds later, in place of a song
   * that stayed silent until it was played again.
   *
   * Everything is re-checked after the await. A lookup takes long enough for
   * the song to change underneath it, and injecting the previous track's
   * replacement into the current one is worse than injecting nothing.
   */
  private async findReplacementLyrics(slot: PresenceSlot, t: TrackData): Promise<void> {
    const key = this.buildTrackKey(t);
    const cacheKey = slot.cacheKey;
    try {
      const lines = await fetchLyrics(
        t.track_name, t.artist_name, t.album_name, t.duration_ms, slot.fetchAbort?.signal);

      if (slot.trackKey !== key) return;   // the song moved on

      if (!lines.length) {
        log.info(`[LYRICS] Nothing else on offer for "${t.track_name}" after the flag`);
        return;
      }

      if (cacheKey) {
        this.lyricsCache.set(cacheKey, lines);
      }
      slot.engine.injectLyrics(lines, t);
      this.warmTranslations(lines, slot.fetchAbort?.signal);
      log.info(`[LYRICS] Replaced the flagged match with ${lines.length} lines`);
    } catch (e) {
      // A failed replacement leaves the song where the flag already put it,
      // which is the old behaviour rather than a regression.
      log.warn(`[LYRICS] Could not find a replacement after the flag: ${e}`);
    }
  }

  /**
   * Adjust the lyric offset for whatever is playing on a presence, without
   * restarting the engine.
   *
   * The correction is stored against the track rather than globally: the drift
   * belongs to the recording, so a live take and a studio single want different
   * numbers and one setting cannot hold both. What was a single global value is
   * now the default for every track nobody has corrected -- which is nearly all
   * of them.
   *
   * With nothing playing there is no track to attribute a correction to, so it
   * moves that default instead, which is what the Settings control does.
   */
  setLyricsOffset(ms: number, slotIndex = 0): { offsetMs: number; perTrack: boolean } {
    // A minute either way, matching the window and the config schema. This used
    // to clamp to two seconds while both of those allowed sixty, so a nudge past
    // two was written to config, shown back to the user, and never reached the
    // engine.
    const clamped = Math.max(-60_000, Math.min(60_000, Math.round(ms)));
    const slot = this.slotAt(slotIndex);
    const t = slot.track;
    const perTrack = !!t?.track_name;
    if (perTrack) setTrackOffset(t!.track_name, t!.artist_name, clamped);
    else this.config.set('lyrics_offset_ms', clamped);
    slot.engine.updateOffset(clamped);
    return { offsetMs: clamped, perTrack };
  }

  /** The offset in force right now: the playing track's own, or the default. */
  effectiveLyricsOffset(slotIndex = 0): { offsetMs: number; perTrack: boolean } {
    const t = this.slotAt(slotIndex).track;
    const own = t?.track_name ? getTrackOffset(t.track_name, t.artist_name) : null;
    if (own !== null) return { offsetMs: own, perTrack: true };
    return { offsetMs: Number(this.config.get('lyrics_offset_ms')) || 0, perTrack: false };
  }

  /**
   * Drop cached captions when the caption language changes.
   *
   * Two caches hold them, not one: the fetcher's own — which does key on
   * language, so it would eventually be right — and this class's lyricsCache,
   * which is keyed by track and knows nothing about language. The second is why
   * switching language did nothing for anything already playing or already
   * seen: the old lines were handed straight back.
   *
   * Clearing all of lyricsCache rather than just the current track is
   * deliberate. Any track cached this session holds captions in the old
   * language too and would replay them on the way back, everything else in
   * there is cheap to fetch again, and changing language is a rare, deliberate
   * act. The configUpdate listener then re-fetches the playing track precisely
   * because it finds nothing cached.
   *
   * Must be called from every path that can change the config. It used to live
   * only in the ConfigManager's change callback, which fires from the file
   * watcher — and the app suppresses that for its own writes, so a language
   * picked in the window never reached it at all.
   */
  private syncCcLanguage(lang: string | undefined): void {
    if (this._lastCcLang === lang) return;
    const previous = this._lastCcLang;
    this._lastCcLang = lang;
    clearCCCache();
    this.lyricsCache.clear();
    log.info(`[CC] Language changed: ${previous ?? '(unset)'} → ${lang ?? '(unset)'} — cleared both lyric caches`);
  }

  /** Batch-update config keys and emit configUpdate so toggles react immediately. */
  updateConfig(updates: Record<string, unknown>): void {
    // Anything reaching this method comes from an HTTP client — only known keys
    // holding a valid value are written to disk.
    const { accepted, rejected } = sanitizeConfigUpdate(updates);
    if (rejected.length) {
      log.warn(`Ignored ${rejected.length} invalid config key(s): ${rejected.join(', ')}`);
    }
    if (!Object.keys(accepted).length) return;
    this.config.setMany(accepted as Partial<VybecordConfig>);
    if ('art_upload_enabled' in accepted || 'art_upload_url' in accepted) {
      this.applyArtUploadConfig();
    }
    // Picked up live, so pasting the credentials in and connecting Last.fm is
    // one visit to the page rather than a save, a restart, and a second visit.
    if ('lastfm_api_key' in accepted || 'lastfm_api_secret' in accepted) {
      this.applyLastFmConfig();
    }
    // Likewise: pasting the Client ID in makes the sign-in button work at once.
    if ('spotify_client_id' in accepted) this.applySpotifyWebConfig();
    // Same reasoning: a cookies file pasted in should work on the next track,
    // not after a restart.
    if ('cc_cookies_file' in accepted) {
      this.applyCaptionsConfig();
      // The cached results were fetched signed-out; an age-gated video that
      // failed before can succeed now, and the cache would hand back the
      // failure. Same argument as syncCcLanguage().
      clearCCCache();
      this.lyricsCache.clear();
    }
    // Before the emit: the listener re-fetches the playing track only when it
    // finds nothing cached, which is what this clears.
    // Turning romanisation off is the clearest statement anyone can make that
    // the Japanese dictionary will not be needed. It is 150 MB; waiting out
    // the idle timer after that would just be holding it for nothing.
    if ('romanize_lyrics' in accepted && accepted.romanize_lyrics === false) {
      releaseJapaneseTokenizer();
    }
    if ('cc_lang' in accepted) this.syncCcLanguage(accepted.cc_lang as string | undefined);
    this.emit('configUpdate', this.config.getAll());
  }

  /**
   * Point the captions fetcher at the cookies file, or at nothing.
   *
   * yt-dlp cannot sign in to YouTube on its own, so an age-gated video has no
   * captions to give a signed-out client. This is the one setting that changes
   * that, and it went unread until 2.0.21.
   */
  private applyCaptionsConfig(): void {
    setCcCookiesFile(String(this.config.get('cc_cookies_file') || ''));
  }

  /**
   * Point the cover uploader at the configured store, or at nothing.
   *
   * Both settings have to agree: a store with the toggle off publishes nothing,
   * and the toggle on with no store has nowhere to publish. Turning it off mid
   * session takes effect immediately — the uploader stops reading the local
   * thumbnail at all.
   */
  private applyArtUploadConfig(): void {
    const cfg = this.config.getAll();
    configureArtUpload(cfg.art_upload_enabled ? String(cfg.art_upload_url || '') : '');
  }

  /** Point Last.fm at the configured credentials, falling back to the env vars. */
  private applyLastFmConfig(): void {
    const cfg = this.config.getAll();
    initLastFm(
      (cfg.lastfm_api_key as string | undefined) || process.env.LASTFM_API_KEY,
      (cfg.lastfm_api_secret as string | undefined) || process.env.LASTFM_API_SECRET,
      this.configDir,
    );
  }

  /** Hand the Spotify sign-in the configured Client ID; a different one ends the old session. */
  private applySpotifyWebConfig(): void {
    this.spotifyAuth.configure(String(this.config.get('spotify_client_id') || ''));
    this.spotifyWeb.sync();
  }

  // ── Spotify Web API (the settings card's calls) ──

  /**
   * Spotify's reporter of the moment: Spicetify while it reports, the Web API
   * otherwise. The two are never active together — the Web API stands by
   * while Spicetify reports — so this only says which one to ask.
   */
  private spotifyPush(): SpicetifySource | SpotifyWebSource {
    return this.spotifyWeb.isActive ? this.spotifyWeb : this.spicetify;
  }

  /**
   * Whether the Web API has nothing to add right now: Spicetify is reporting
   * the same playback, sooner and with Spotify's lyrics, or Spotify is not to
   * be announced at all — the detection switch off, with no pin overriding it.
   */
  private spotifyWebStandsBy(): boolean {
    if (this.spicetify.isActive) return true;
    return this.config.get('detect_spotify') === false && !this.isPinnedSource('spotify');
  }

  /**
   * Ask the Web API at once when Windows sees Spotify change track or pause.
   *
   * Most PCs have a Spotify media session, and it hears a change the moment it
   * happens, where the Web API only hears it at its next poll. The session
   * cannot supply the details, but it can say when to ask for them.
   */
  private nudgeSpotifyWeb(): void {
    if (!this.media || !this.spotifyWeb.isRunning) return;
    const p = this.media.listPlayers().find(pl => sourceFromAppId(pl.appId) === 'spotify');
    const seen = p ? `${p.title}\0${p.playing}` : '';
    if (seen === this.lastSpotifySession) return;
    this.lastSpotifySession = seen;
    if (seen) this.spotifyWeb.pollSoon();
  }

  spotifyWebStatus(): SpotifyAuthStatus & {
    playback: SpotifyWebStatus;
    /** Why the Web API stands by, when it does. */
    standbyReason: '' | 'spicetify' | 'detection_off';
  } {
    const playback = this.spotifyWeb.status();
    return {
      ...this.spotifyAuth.status(),
      playback,
      standbyReason: playback.state !== 'standby' ? ''
        : this.spicetify.isActive ? 'spicetify' : 'detection_off',
    };
  }

  /** Open the sign-in: the URL for the browser, and a promise of Spotify's answer. */
  spotifyWebBeginSignIn(): Promise<{ url: string; done: Promise<void> }> {
    return this.spotifyAuth.beginSignIn();
  }

  spotifyWebCancelSignIn(): void {
    this.spotifyAuth.cancelSignIn();
  }

  spotifyWebSignOut(): void {
    this.spotifyAuth.signOut();
  }

  getCurrentTrack(slotIndex = 0) { return this.slotAt(slotIndex).track; }
  getCurrentLyricsState(slotIndex = 0) { return this.slotAt(slotIndex).lastLyricsState; }

  /** What every presence holds, by position — the window's snapshot. */
  getSlotStates(): { track: TrackData | null; paused: TrackData | null; lyrics: LyricsState | null; activity: DiscordActivity | null; progress: { progress_ms: number; duration_ms: number } }[] {
    return this.slots.map(s => ({
      track: s.track,
      paused: s.track ? null : s.paused,
      lyrics: s.lastLyricsState,
      activity: s.track ? s.lastActivity : null,
      progress: {
        progress_ms: s.track ? Math.round(s.engine.getElapsed()) : 0,
        duration_ms: s.track?.duration_ms ?? 0,
      },
    }));
  }

  /** Return a presence's cached lyrics as LRC text, or null. */
  getCurrentLyricsLrc(slotIndex = 0): string | null {
    const lyrics = this.lyricsCache.get(this.slotAt(slotIndex).cacheKey);
    if (!lyrics || lyrics.length === 0) return null;
    // Through whole centiseconds, as the Library's lrcStamp does: rounding the
    // seconds instead wrote 59.996s as `[00:60.00]`, a stamp other players
    // refuse and that the Library then re-imported as it was.
    return lyrics.map(l => {
      const cs = Math.max(0, Math.round(l.time / 10));
      const mins = Math.floor(cs / 6000);
      const secs = Math.floor((cs % 6000) / 100);
      return `[${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}] ${l.text}`;
    }).join('\n');
  }

  /** Get a page of the persistent listening history (most recent first). */
  getListeningHistory(limit = 50, offset = 0, anchor?: number, source?: string) { return getHistoryPage(limit, offset, anchor, source); }
  getListeningWrapped(days?: number, source?: string) { return getWrappedStats(days, source); }

  isDiscordConnected() { return this.pool.anyConnected; }
  isMediaSourceReady() { return this.media?.isReady ?? false; }

  /** Whether the Spicetify extension is reporting right now. */
  isSpicetifyActive(): boolean { return this.spicetify.isActive; }

  /**
   * Where the browser extension stands, for its card in Settings.
   *
   * Connected means it is there, sending or not (see extension-link.ts); the
   * version and the sites switched off come from its hello; `sending` names
   * the sites it is reporting right now. A source counts there only if the
   * extension itself posted to its path lately, because the Spotify source is
   * fed by the Spicetify client as well, and Spicetify playing is not the
   * browser extension sending anything.
   */
  getExtensionStatus(): { connected: boolean; version: string | null; sending: string[]; sitesOff: string[] } {
    const now = performance.now();
    if (!this.extensionLink.isConnected(now)) return { connected: false, version: null, sending: [], sitesOff: [] };
    const hello = this.extensionLink.helloAt(now);
    const sources: [path: string, name: string, source: { readonly isActive: boolean }][] = [
      ['/api/spicetify', 'Spotify', this.spicetify],
      ['/api/youtube', this.youtubeSource.latest?.source === 'youtube_music' ? 'YouTube Music' : 'YouTube', this.youtubeSource],
      ['/api/soundcloud', 'SoundCloud', this.soundcloudSource],
      ['/api/bandcamp', 'Bandcamp', this.bandcampSource],
      ['/api/twitch', 'Twitch', this.twitchSource],
      ['/api/kick', 'Kick', this.kickSource],
      ['/api/amazonmusic', 'Amazon Music', this.amazonMusicSource],
      ...[...this.films.values()].map(({ site, source }): [string, string, { readonly isActive: boolean }] => [site.path, site.name, source]),
    ];
    return {
      connected: true,
      version: hello?.version || null,
      sending: sources
        .filter(([path, , source]) => source.isActive && this.extensionLink.pushedTo(path, now))
        .map(([, name]) => name),
      sitesOff: hello?.sitesOff ?? [],
    };
  }

  /**
   * Something arrived from the browser extension, a push or a hello.
   *
   * The window hears of it only when the answer changes: here on the first
   * contact, and from watchExtensionQuiet() once the last one stops counting.
   */
  noteExtensionContact(path: string): void {
    const now = performance.now();
    const was = this.extensionLink.isConnected(now);
    this.extensionLink.contact(path, now);
    if (was) return;
    log.info('Browser extension connected ✓');
    this.emitStatus();
    this.watchExtensionQuiet();
  }

  /**
   * The tabs making sound in one browser, from the extension's background.
   *
   * Looked at again only when the report changes what a session could be
   * matched to: one comes with every hello, and most say what the last one
   * did. Nothing of it is logged: the privacy policy promises the addresses
   * are not kept, and the log is a file.
   */
  handleBrowserTabs(raw: unknown): void {
    let changed = this.browserTabs.update(raw, performance.now());
    // "Other sites" switched off in the extension: the pages already on cards
    // go too, not only the next ones.
    if (asRecord(raw).off === true && this.media?.forgetPages()) changed = true;
    if (changed) this.reconcile(false);
  }

  /** The extension's hello: its version, and which of its sites are switched off. */
  handleExtensionHello(raw: unknown): void {
    const hello = normalizeExtensionHello(raw);
    if (!this.extensionLink.greet(hello, performance.now())) return;
    log.info(`Browser extension ${hello.version || '(version unreadable)'}`
      + (hello.sitesOff.length ? `, switched off in its options: ${hello.sitesOff.join(', ')}` : ''));
  }

  /**
   * Repaint the window once the extension has been quiet for EXTENSION_ALIVE_MS.
   *
   * One timer, moved on to the latest contact each time it comes due early,
   * rather than cleared and set again on every push: pushes come every couple
   * of seconds per tab.
   */
  private watchExtensionQuiet(): void {
    if (this.extensionQuietTimer) return;
    const check = () => {
      const left = this.extensionLink.msLeft(performance.now());
      if (left > 0 && !this.shuttingDown) {
        this.extensionQuietTimer = setTimeout(check, left + 250);
        this.extensionQuietTimer.unref?.();
        return;
      }
      this.extensionQuietTimer = null;
      if (this.shuttingDown) return;
      log.info(`Browser extension quiet for ${EXTENSION_ALIVE_MS / 1000}s: no longer counted as connected`);
      this.emitStatus();
    };
    this.extensionQuietTimer = setTimeout(check, this.extensionLink.msLeft(performance.now()) + 250);
    this.extensionQuietTimer.unref?.();
  }
  isAdPlaying() { return this.media?.isAdPlaying() ?? false; }

  /**
   * The translation to show under a lyric line, when the window asks for one.
   *
   * Reads the cache only: this runs on the lyric tick, and awaiting a network
   * round trip here would hold the line itself back. A miss starts one fetch and
   * re-emits when it lands, so the translation appears a beat later rather than
   * never — which is what happened before, since nothing read `translate_lyrics`
   * at all and the window's translation line was always empty.
   */
  private translationFor(slot: PresenceSlot, line: string): string {
    if (this.config.get('translate_lyrics') !== true) return '';
    const trimmed = (line || '').trim();
    if (trimmed.length < 2) return '';

    const lang = this.config.get('translate_target_lang') || 'en';
    const hit = getCachedTranslation(trimmed, lang);
    if (hit) return hit;

    // Nothing to gain from asking: already on the wire, already declined, or
    // not something a translator can work with. The de-duplication that used to
    // live here as a single "pending line" slot now sits in the translate
    // module, where the presence path shares it — the two were opening separate
    // requests for the same line, every line.
    if (!isTranslationWorthFetching(trimmed, lang)) return '';

    translateText(trimmed, lang)
      .then(res => {
        // The song moves on while this is in flight; a late answer must not be
        // pinned under whatever line is showing by then.
        if (!res || slot.lastLyricsState?.current?.trim() !== trimmed) return;
        const merged = { ...slot.lastLyricsState!, translation: res.translation };
        slot.lastLyricsState = merged;
        this.emit('lyricsUpdate', merged, slot.index);
      })
      .catch(() => {});
    return '';
  }

  /**
   * Warm the whole song's translations in one go.
   *
   * Called wherever lyrics reach the engine, so the window and the presence
   * both read a cache hit on the tick instead of waiting on a request per line.
   * Either destination being switched on is reason enough — the cache is shared.
   */
  private warmTranslations(lyrics: LyricLine[], signal?: AbortSignal): void {
    if (lyrics.length === 0 || signal?.aborted) return;
    if (!this.config.get('rpc_translate_lyrics') && !this.config.get('translate_lyrics')) return;
    const tgtLang = this.config.get('translate_target_lang') || 'en';
    translateBatch(lyrics.map(l => l.text), tgtLang, signal).catch(() => {});
  }

  /** Push connection status to the window. */
  private emitStatus(): void {
    this.emit('statusUpdate', this.getStatus());
  }

  /** The status block the window paints from — the same on push and snapshot. */
  getStatus() {
    return {
      discordConnected: this.pool.anyConnected,
      mediaSourceReady: this.media?.isReady ?? false,
      preferredPlayer: this.media?.getPreferredSource(0) ?? null,
      preferredPlayers: this.getPreferredPlayers(),
      presenceCount: this.activeSlotCount,
      adPlaying: this.media?.isAdPlaying() ?? false,
      showLyrics: this.config.get('show_lyrics') !== false,
      userAway: this.userAway,
      hideWhenAway: this.config.get('rpc_hide_when_away') !== false,
      // So a page showing the extension's state can ask again when it changes,
      // rather than on a timer: see noteExtensionContact().
      extensionConnected: this.extensionLink.isConnected(performance.now()),
    };
  }

  /**
   * Wire a slot's lyrics engine callbacks (window lyric state + Discord push).
   *
   * Bound once per slot object. The slot's position is read at emit time, so
   * a swap needs no re-wiring; and the socket is looked up per push rather
   * than captured, so a change of application needs none either.
   */
  private wireEngineCallbacks(slot: PresenceSlot): void {
    slot.engine.setCallbacks({
      onLyricChange: (current, next, prev) => {
        log.debug(`[LYRIC] ${current} → ${next}`);
        const t = slot.track;
        const lyrics = slot.engine.getLyrics();
        const currentIndex = slot.engine.getCurrentIndex();
        const lyricsState: LyricsState = {
          current,
          next,
          prev,
          progress_ms: Math.round(slot.engine.getElapsed()),
          duration_ms: t ? t.duration_ms : 0,
          lyrics,
          currentIndex,
          // A caption line still being said is translated once it is finished.
          translation: lyrics[currentIndex]?.open ? '' : this.translationFor(slot, current),
        };
        slot.lastLyricsState = lyricsState;
        this.emit('lyricsUpdate', lyricsState, slot.index);
        // Return measured IPC pipe write latency for EMA compensation
        return slot.appId ? (this.pool.get(slot.appId)?.lastWriteLatencyMs ?? 0) : 0;
      },
      onRpcUpdate: (activity) => {
        // The window previews the card itself, so it is told before anything
        // decides whether Discord is. Whether the card is actually up is the
        // window's to read off the status and the config.
        slot.lastActivity = activity;
        this.emit('activityUpdate', activity, slot.index);
        // The engine keeps running while the user is away — it owns the lyric
        // clock, and stopping it would mean re-seeking on every return. Only
        // the publish is dropped.
        if (!this.config.get('rpc_enabled') || this.presenceHidden || !slot.appId) return;
        if (this.holdsCard(slot)) return;
        this.pool.get(slot.appId)?.setActivity(activity);
      },
      // The application is read per call, like the socket: a card that moved
      // to another one paces itself against that one's changes.
      presenceWait: () => slot.appId ? presenceBudget.wait(slot.appId) : 0,
    });
  }

  /**
   * Whether this presence's card has to wait, because songs are being skipped
   * (see skip-hold.ts).
   *
   * A card held back is not kept. When the wait is over the engine is asked for
   * the one that is right by then, with the lyrics if they came in meanwhile.
   */
  private holdsCard(slot: PresenceSlot): boolean {
    const wait = slot.skips.wait();
    if (wait > 0 && !slot.holdTimer) {
      slot.holdTimer = setTimeout(() => {
        slot.holdTimer = null;
        if (slot.track) this.refreshPresence(slot);
      }, wait);
      slot.holdTimer.unref?.();
    }
    return wait > 0;
  }

  /** The song stopped: a card still held back must not go up after it. */
  private dropHeldCard(slot: PresenceSlot): void {
    if (slot.holdTimer) clearTimeout(slot.holdTimer);
    slot.holdTimer = null;
    slot.skips.stopped();
  }

  /**
   * A Discord socket reached READY: republish whatever belongs on it.
   *
   * Most connects are an App ID switch, and the app only switches App IDs
   * because the announced player changed — so there is virtually always a
   * track already playing that the fresh socket knows nothing about. Sending
   * the idle presence here instead left the profile empty until the next
   * heartbeat, which is exactly long enough for pinning a player to look
   * like it did nothing at all.
   */
  private onDiscordReady(appId: string): void {
    for (const slot of this.slots) {
      if (slot.appId === appId) this.refreshPresence(slot);
    }
  }

  /** The application presence 1 publishes under when no platform names one. */
  private defaultAppId(): string {
    return this.config.get('discord_app_id')
      || process.env.DISCORD_CLIENT_ID
      || DEFAULT_DISCORD_APP_ID;
  }

  /** The applications a source's card is at home on: its platform's, else the default. */
  private ownAppIds(source: string): readonly string[] {
    return PLATFORM_DISCORD_APP_IDS[source] ?? [this.defaultAppId()];
  }

  /**
   * Which application a presence should publish this source under.
   *
   * The platform's own when there is one, else the default — and never the
   * same as a higher card's: Discord keys a card by application, so two cards
   * under one application are one card showing two things in turn. That case
   * falls back to whichever application is free, and with none free the card
   * stays off the profile for that source (the engine still runs, so the
   * window shows it).
   *
   * There used to be four "spare application ID" fields in Settings for that
   * fallback. The built-in applications far outnumber the MAX_SLOTS cards, so
   * a free one always exists and the fields were asking users for something
   * they never needed.
   */
  private targetAppIdFor(slot: PresenceSlot, source: string): string {
    const def = this.defaultAppId();
    // In order of preference: the platform's own applications; the default
    // one — which is what makes a second stream of the same site work when
    // the platform has no application left; and last, any other platform's
    // application that nothing is on. The card names its own platform
    // in the header whichever it lands on (see borrowed_app in getRpcConfig),
    // but not in Discord's "Active Now" list, which shows the application's
    // icon: hence the tiers, see pickApplication.
    const tiers = [
      this.ownAppIds(source),
      [def],
      Object.values(PLATFORM_DISCORD_APP_IDS).flat(),
    ];
    const options = applicationOrder(tiers);
    if (slot.index === 0) return options[0];
    // Both the application a higher card is on and the one it is moving to
    // are its: joining the one it is leaving would put both cards on one
    // socket for the length of the debounce, each overwriting the other.
    const higher = this.slots.slice(0, slot.index);
    const taken = (id: string) => !!id && higher.some(s => id === s.appId || id === s.pendingAppId);
    const picked = pickApplication(tiers, slot.appId, taken);
    if (picked) return picked;
    // A higher card is on its way off one of these: the re-pick its switch
    // triggers lands this card there a moment later. Nothing to warn about.
    if (options.some(id => higher.some(s => s.pendingAppId && id === s.appId && id !== s.pendingAppId))) return '';
    if (!slot.noAppIdLogged.has(source)) {
      slot.noAppIdLogged.add(source);
      log.warn(`[DISCORD] Presence ${slot.index + 1} has no application of its own for ${source || 'this player'}`
        + ' — it shares a higher card\'s, so it stays off Discord.');
    }
    return '';
  }

  /**
   * Move a presence to the application its source belongs under.
   *
   * Only the last change in a burst is acted on — see APP_ID_SWITCH_DEBOUNCE_MS.
   */
  private reconnectDiscordForSource(slot: PresenceSlot, source: string): void {
    const targetAppId = this.targetAppIdFor(slot, source);
    slot.appIdSource = source;

    // Already there: drop any switch still queued towards somewhere else.
    if (targetAppId === slot.appId) {
      if (slot.appIdSwitchTimer) {
        clearTimeout(slot.appIdSwitchTimer);
        slot.appIdSwitchTimer = null;
      }
      slot.pendingAppId = '';
      return;
    }
    // Already on its way. Called on every reconcile, so re-arming here would
    // push the switch back a second and a half each tick and it would never
    // land.
    if (slot.appIdSwitchTimer && slot.pendingAppId === targetAppId) return;

    log.debug(`[DISCORD] ${slot.name}: source ${source}, target AppID: ${targetAppId || '(none)'}, current AppID: ${slot.appId || '(none)'}`);
    if (slot.appIdSwitchTimer) clearTimeout(slot.appIdSwitchTimer);
    // A position with no socket at all has nothing to keep flowing while it
    // waits, and nothing to tear down — a card promoted to presence 1 after
    // the one above it stopped would otherwise be off the profile for the
    // length of the debounce. Go now.
    if (!slot.appId) {
      slot.appIdSwitchTimer = null;
      slot.pendingAppId = '';
      this.applyDiscordAppId(slot, targetAppId, source);
      return;
    }
    slot.pendingAppId = targetAppId;
    slot.appIdSwitchTimer = setTimeout(() => {
      slot.appIdSwitchTimer = null;
      slot.pendingAppId = '';
      if (targetAppId === slot.appId || this.shuttingDown) return;
      this.applyDiscordAppId(slot, targetAppId, source);
    }, APP_ID_SWITCH_DEBOUNCE_MS);
    slot.appIdSwitchTimer.unref?.();
  }

  /** Give a presence's socket back — its card comes down with it. */
  private releaseSlotApp(slot: PresenceSlot): void {
    if (slot.appIdSwitchTimer) {
      clearTimeout(slot.appIdSwitchTimer);
      slot.appIdSwitchTimer = null;
    }
    slot.pendingAppId = '';
    if (!slot.appId) return;
    this.pool.release(slot.appId, slot.id);
    slot.appId = '';
    slot.appIdSource = '';
  }

  /** Put a presence on a different application, and take its old card down. */
  private applyDiscordAppId(slot: PresenceSlot, targetAppId: string, source: string): void {
    const previous = slot.appId;
    if (previous === targetAppId) return;
    log.info(`[DISCORD] ${slot.name}: switching App ID for ${source}: ${previous || 'default'} → ${targetAppId || '(none)'}`);

    slot.appId = targetAppId;
    slot.pendingAppId = '';
    slot.appIdSource = source;

    // New before old: a socket already open under the target — a platform
    // just left within the grace — republishes at once, and the old card
    // only comes down once the new one can go up.
    if (targetAppId && !this.shuttingDown) {
      this.pool.acquire(targetAppId, slot.id);
      // Whether the card is on its own platform's application just changed
      // with it, and that decides the header — see borrowed_app. The engine
      // republishes as part of taking the new config, on the new socket if
      // it is up; the ready callback covers it otherwise.
      if (slot.track) slot.engine.updateConfig(this.rpcConfigForTrack(slot, slot.track));
      else if (this.pool.isConnected(targetAppId)) this.refreshPresence(slot);
    }
    if (previous) this.pool.release(previous, slot.id);

    // A card taking the application a lower card was on evicts it: the lower
    // card re-picks, which lands it on a free application or off Discord. A card leaving
    // one is re-picked for too — a lower card may have been waiting for
    // exactly that application to come free.
    for (let i = slot.index + 1; i < this.slots.length; i++) {
      const lower = this.slots[i];
      if (!lower.track) continue;
      if (lower.appId === targetAppId || lower.pendingAppId === targetAppId || !lower.appId) {
        this.reconnectDiscordForSource(lower, lower.appIdSource || lower.track.media_source || '');
      }
    }
  }

  /**
   * Record a track play in the listening history and on Last.fm.
   *
   * Also called for a track returning to presence 1 after being demoted: the
   * history module sees the open entry and continues that listen.
   */
  private recordPlay(t: TrackData): void {
    // An offline channel is a tab left open, not something watched: no row in
    // the history. The clock of whatever played before it stops, as it would
    // for a pause. The DJ talking between songs is held the same way, like an
    // ad break below, without the guesswork.
    //
    // A Short is held off the same way. A sitting is dozens of them, a few
    // seconds each, and none is a song: in the history they would bury the
    // music in Recently played and own the top channels, and on Last.fm every
    // one would be a public scrobble of a clip's caption.
    //
    // A film or an episode too: two hours of it are no song, and they would
    // own the listening time in the history; on Last.fm they would be a public
    // scrobble of a show's title.
    if (t.context_type === 'offline' || t.is_dj_narration || t.is_short || isFilmSource(t.media_source)) {
      historyTrackPause();
      return;
    }
    // An advertisement is not a play. The presence filter is a user preference,
    // so it cannot be relied on here: with it off, every ad break used to land
    // in the history as a track by a brand. The heuristic is the same one —
    // but only a guess, and it guesses wrong on a fifty-second album intro.
    // A push carrying a real Spotify track id is not guessing: an ad has no
    // such id (Spicetify sees `spotify:ad:` and reports none), so that one is
    // trusted outright.
    const trustedTrack = !!t._from_push && t.media_source === 'spotify' && /^[0-9A-Za-z]{22}$/.test(t.track_id);
    if (!trustedTrack && looksLikeSpotifyAd(
      t.media_source,
      { title: t.track_name, artist: t.artist_name, albumTitle: t.album_name },
      t.duration_ms,
      this.lastRecordedAlbum,
    )) {
      log.info(`[STATS] Ignoring advertisement: ${t.track_name}`);
      // Hold the interrupted song's clock for the length of the break; leaving
      // it running would bank the whole ad against it.
      historyTrackPause();
      return;
    }
    this.lastRecordedAlbum = t.album_name;

    // Pausing clears the slot's key, so resuming arrives here looking exactly
    // like a new track. It is not: it is the same listen continued, and counting
    // it again is what put 122 consecutive duplicate rows in the log. The
    // history module owns the decision — it is the side holding the open entry.
    const resumed = historyTrackResume(t.track_name, t.artist_name, t.media_source);
    if (!resumed) {
      historyTrackStart({
        track: t.track_name,
        artist: t.artist_name,
        album: t.album_name,
        art: t.album_art_url,
        source: t.media_source,
        durationMs: t.duration_ms,
      });
    }

    // A stream is kept in the log but never counted: its title is a banner and
    // its "artist" is a streamer, so one afternoon would own every top list.
    // The same reasoning keeps it off Last.fm, where the damage is permanent —
    // a scrobbled stream title is a play on the user's public profile.
    const isStream = STREAM_SOURCES.has(t.media_source);

    // Last.fm is told either way: scrobblePause() stopped its clock when
    // playback stopped, so a resumed track needs the now-playing set again.
    if (!isStream) {
      scrobbleTrackStart(t.track_name, t.artist_name, t.album_name, t.duration_ms);
    }
  }

  // ── Away (Discord auto-idle parity) ──

  /**
   * Report whether the machine has been idle long enough for Discord to show
   * the account as away.
   *
   * Discord's own Spotify integration drops the "Listening to" card when that
   * happens, and this is what gives our presence the same manners. The signal
   * has to be pushed in: it comes from Electron's powerMonitor, and this class
   * is plain Node on purpose. Note the presence is hidden on the *machine's*
   * idle clock, which is what Discord reads too — the account's actual status
   * is not something a third-party app can ask the IPC socket for.
   */
  setUserAway(away: boolean): void {
    if (away === this.userAway) return;
    this.userAway = away;
    this.emitStatus();
    if (this.config.get('rpc_hide_when_away') === false) return;
    log.info(away ? '[AWAY] Idle — presence hidden' : '[AWAY] Back — presence restored');
    for (const slot of this.slots) this.refreshPresence(slot);
  }

  isUserAway(): boolean { return this.userAway; }

  /** Whether the presence must stay off the profile whatever is playing. */
  private get presenceHidden(): boolean {
    return this.userAway && this.config.get('rpc_hide_when_away') !== false;
  }

  /**
   * Publish whatever one presence should be right now.
   *
   * For when something other than playback changed the answer — coming back
   * from idle, a socket coming up. Republishing a live track goes through the
   * engine rather than being rebuilt here: the engine owns which lyric line is
   * on screen, and anything built from the track alone would snap the presence
   * back to the first line of the song.
   */
  private refreshPresence(slot: PresenceSlot): void {
    const ipc = slot.appId ? this.pool.get(slot.appId) : undefined;
    if (!ipc?.isConnected) return;
    if (this.presenceHidden || !this.config.get('rpc_enabled')) {
      ipc.clearActivity().catch(() => {});
      return;
    }
    if (slot.track && slot.engine.pushRpcNow()) return;
    if (this.slots.some(s => s.track)) ipc.clearActivity().catch(() => {});
    else this.setIdlePresence();
  }

  /** Take one presence's card down, leaving its socket for the next track. */
  private clearPresence(slot: PresenceSlot): void {
    const ipc = slot.appId ? this.pool.get(slot.appId) : undefined;
    if (ipc?.isConnected) ipc.clearActivity().catch(() => {});
  }

  private clearAllPresences(): void {
    for (const slot of this.slots) this.clearPresence(slot);
  }

  // ── RPC helpers ──

  /**
   * The RPC config a particular track should run under.
   *
   * Identical to getRpcConfig() except for the lyric offset, which belongs to
   * the recording rather than to the app: a live take, a remaster and a
   * YouTube upload with a long intro do not drift by the same amount, so one
   * global number cannot be right for two of them at once. A track that has
   * been corrected runs under its own; everything else runs under the setting,
   * which is what that setting now is -- the default, not the only answer.
   */
  private rpcConfigForTrack(slot: PresenceSlot, track: TrackData): Record<string, unknown> {
    const cfg = this.getRpcConfig(slot);
    const own = getTrackOffset(track.track_name, track.artist_name);
    if (own !== null) cfg.lyrics_offset_ms = own;
    return cfg;
  }
  private getRpcConfig(slot: PresenceSlot): Record<string, unknown> {
    const cfg = this.config.getAll();
    const source = slot.track?.media_source || '';
    const ownApps = this.ownAppIds(source);
    return {
      // Each card has its own lyrics switch — the one setting that is per
      // position rather than per app, because "lyrics on the song, not on the
      // video" is the whole point of having more than one.
      //
      // The engine reads this for the card alone: the window gets every line
      // whatever it says, and hides them itself when the switch is off. So
      // lyrics kept in the window only are simply lyrics off for the engine.
      show_lyrics: lyricsMode(cfg as unknown as Record<string, unknown>, slot.index) === 'both',
      // On another application than its platform's — the default one or a
      // free platform's — the card would be headed by that
      // application's name. Told so, the engine puts the platform's name in
      // the header itself.
      borrowed_app: !!slot.appId && !ownApps.includes(slot.appId),
      rpc_button1_label: cfg.rpc_button1_label,
      rpc_button1_url: cfg.rpc_button1_url,
      rpc_button2_label: PLATFORM_BUTTON_LABEL,
      // Per position too: the song can say Listening while the stream on the
      // next card says Watching. A card left on -1 follows presence 1.
      rpc_activity_type: activityTypeFor(cfg, slot.index),
      rpc_shorts_activity_type: cfg.rpc_shorts_activity_type,
      // Each film site's verb, under its own key (FILM_ACTIVITY_KEYS in the engine).
      ...Object.fromEntries(FILM_SITES.map(s => [s.activityKey, cfg[s.activityKey]])),
      rpc_status_display: cfg.rpc_status_display,
      rpc_status_template: cfg.rpc_status_template,
      rpc_show_playlist: cfg.rpc_show_playlist,
      dance_mode: cfg.dance_mode,
      radiate_mode: cfg.radiate_mode,
      purple_rad_mode: cfg.purple_rad_mode,
      rouge_mode: cfg.rouge_mode,
      bleeding_mode: cfg.bleeding_mode,
      blue_rad_mode: cfg.blue_rad_mode,
      lrc_off_mode: cfg.lrc_off_mode,
      random_icon_mode: cfg.random_icon_mode,
      auto_icon_mode: cfg.auto_icon_mode,
      hide_small_icon: cfg.hide_small_icon,
      lyrics_offset_ms: cfg.lyrics_offset_ms,
      romanize_lyrics: cfg.romanize_lyrics,
      rpc_translate_lyrics: cfg.rpc_translate_lyrics,
      translate_target_lang: cfg.translate_target_lang,
    };
  }

  /**
   * The "nothing playing" card — one, on presence 1, and only while no
   * presence has a track. A second idle card beside a live one would be noise.
   */
  private setIdlePresence(): void {
    if (this.slots.some(s => s.track)) return;
    const slot = this.slots[0];
    // Presence 1 gave its socket up while the other card played; the idle
    // card goes on the default application, and is published from the ready
    // callback once that socket is up (or at once, if it already is).
    if (!slot.appId) {
      this.applyDiscordAppId(slot, this.defaultAppId(), 'idle');
      return;
    }
    const ipc = this.pool.get(slot.appId);
    if (!ipc?.isConnected) return;
    if (this.presenceHidden) {
      ipc.clearActivity().catch(() => {});
      return;
    }
    if (!this.config.get('rpc_enabled')) {
      ipc.clearActivity().catch(() => {});
      return;
    }

    // rpc_only_when_playing: clear presence when no music
    if (this.config.get('rpc_only_when_playing')) {
      ipc.clearActivity().catch(() => {});
      return;
    }
    this.scheduleIdleAppMove(slot);

    const btn1 = this.config.get('rpc_button1_label');
    const btn1Url = this.config.get('rpc_button1_url');

    const buttons: { label: string; url: string }[] = [];
    if (btn1 && btn1Url) buttons.push({ label: btn1, url: btn1Url });

    // No track to name here, so 'title' falls back to the app name like 'app'.
    const statusDisplay = this.config.get('rpc_status_display');
    const sdt = statusDisplay === 'details' ? 2 : statusDisplay === 'state' ? 1 : undefined;

    ipc.setActivity({
      type: this.config.get('rpc_activity_type'),
      // For its first seconds the card is still on the application of
      // whatever played last (see scheduleIdleAppMove), and Discord heads a
      // card with the application's name unless the activity names itself:
      // after Spotify, the card read "Listening to Spotify" over "Nothing
      // playing". The window's preview already headed it Vybecord.
      name: 'Vybecord',
      status_display_type: sdt,
      details: '⏸ Nothing playing',
      state: '  ',
      assets: {
        large_image: IDLE_ART,
        large_text: '  ',
      },
      buttons: buttons.length > 0 ? buttons : undefined,
    });
  }

  /**
   * Move the "nothing playing" card onto the default application once the
   * silence has lasted.
   *
   * Discord's Active Now list and profile popout draw the application's own
   * icon (set in the Developer Portal) beside the card, whatever the card's
   * picture is. Presence 1 used to keep the application of whatever played
   * last, so 2.14.0's idle card, named Vybecord and wearing the new logo,
   * still sat under SoundCloud's or Spotify's icon. The default application
   * wears Vybecord's.
   *
   * Not at once: a pause and its resume, or the gap between two songs, would
   * flip the card between two applications each time, and each flip takes it
   * off Discord for a moment. The pool keeps a released socket open for a
   * minute, so the music coming back after the move costs a republish, not a
   * reconnect.
   */
  private scheduleIdleAppMove(slot: PresenceSlot): void {
    const target = this.defaultAppId();
    if (slot.appId === target || this.idleAppTimer) return;
    this.idleAppTimer = setTimeout(() => {
      this.idleAppTimer = null;
      if (this.shuttingDown || this.slots.some(s => s.track) || slot.appId === target) return;
      // Nothing would show on the new application either: no socket to open.
      if (this.presenceHidden || !this.config.get('rpc_enabled') || this.config.get('rpc_only_when_playing')) return;
      this.applyDiscordAppId(slot, target, 'idle');
    }, IDLE_APP_MOVE_MS);
    this.idleAppTimer.unref?.();
  }

  /**
   * Point an Apple Music track's cover at its album, as Spotify's points at
   * its album on Spotify.
   *
   * Windows names no album page for Apple Music, so it is looked up
   * (apple-music-link.ts); until it is found, and when it is not, the cover
   * opens a search for the song on Apple Music, as it always has.
   */
  private resolveAlbumLink(slot: PresenceSlot, trackData: TrackData): void {
    const trackKey = slot.trackKey;
    void lookupAppleMusicAlbum(trackKey, trackData.artist_name, trackData.track_name, trackData.album_name)
      .then((album) => {
        if (!album || slot.trackKey !== trackKey) return;
        // Onto the object this play started with as well: the lyrics fetch
        // publishes that one again when it returns.
        trackData.album_url = album.url;
        if (slot.track) slot.track.album_url = album.url;
        slot.engine.updateTrackData({ ...(slot.track || trackData), album_url: album.url });
        log.info(`[RPC] Album page: ${album.url} [${slot.name}]`);
      });
  }

  /**
   * Give Discord a URL for the cover art.
   *
   * Discord needs a URL and Windows gives us a file, so something has to bridge
   * the two, and it is tried in this order:
   *
   * 1. The player's own cover — Spotify's, Apple Music's, or the one embedded
   *    in a local file — published as it is (art-upload.ts), when the file on
   *    disk is this track's and the user has not turned publishing off.
   * 2. Only when there is no such file to publish, look the album up on a
   *    music CDN (cover-art.ts).
   *
   * This was the other way round until 2.8: the catalogue first, because it
   * costs one small request and sends nothing. But a catalogue answers with
   * *a* cover of the song, not the one the player shows — another edition,
   * the single instead of the album, a clean version's artwork — and the user
   * asked for the player's cover whenever there is one. The upload is keyed
   * on the cover's own hash, so an album already published costs one HEAD.
   *
   * Uploading to a free anonymous host is what this used to do and it failed
   * twice over: Discord's proxy would not fetch from those hosts, and
   * antivirus vendors blocklist them. Our own endpoint has neither problem.
   *
   * Anything still unresolved gets the default placeholder, which at least
   * renders. None of this affects the window, which reads the artwork straight
   * from the player and is therefore always right.
   *
   * @param allowUpload whether step 1 is on the table. Off for a track that
   *   reported no artwork at all, and for one whose file on disk belongs to
   *   another session: the file step 1 publishes belongs to whoever last wrote
   *   it, which for such a track is some other player.
   */
  private resolveDiscordArt(slot: PresenceSlot, trackData: TrackData, signal?: AbortSignal, allowUpload = true): void {
    const trackKey = slot.trackKey;
    // Claimed before the await, so a poll landing mid-resolve does not start a
    // second one for the same bytes.
    const sig = thumbnailSignature();
    slot.artThumbSig = sig;

    void (async () => {
      const own = allowUpload ? await uploadCoverArt(signal) : null;
      // An Apple Music track without its own file to publish takes Apple's
      // cover of the album its link opens (resolveAlbumLink, the same lookup
      // and the same request) before asking Deezer.
      const apple = !own && trackData.media_source === 'apple_music'
        ? (await lookupAppleMusicAlbum(trackKey, trackData.artist_name, trackData.track_name, trackData.album_name))?.artUrl || null
        : null;
      const url = own ?? apple ?? await lookupCoverArt(trackKey, trackData.artist_name, trackData.track_name, signal);
      if (!url) {
        log.debug(`[RPC] No cover for "${trackData.artist_name} - ${trackData.track_name}"`);
        return;
      }
      // The track may have moved on while the lookup was in flight.
      if (slot.trackKey !== trackKey) return;
      // Or the file changed and a newer resolve is under way. With the
      // player's file published first, the one this started from may be the
      // logo a player shows before its cover loads; landing after the real
      // cover's answer, it would put the logo back.
      if (slot.artThumbSig !== sig) return;
      if (slot.track) slot.track.album_art_url = url;
      const rpcTrack = { ...(slot.track || trackData), album_art_url: url };
      slot.engine.updateTrackData(rpcTrack);
      // Stats and history captured this track's art when it started, which for
      // OS-detected covers is the local '/api/thumbnail' placeholder — a path
      // that means nothing outside the running app, so those lists rendered
      // with no cover at all. Backfill them now that a URL exists.
      this.backfillArt(slot, slot.track || trackData, url);
      log.info(`[RPC] Cover: ${url} [${slot.name}]`);
    })().catch(e => log.debug(`[RPC] Cover resolution failed: ${e}`));
  }

  /**
   * Point the track's history row at a real cover URL, and tell the window so
   * it repaints without waiting for the next track.
   */
  private backfillArt(slot: PresenceSlot, t: TrackData, url: string): void {
    if (slot.primary) historyUpdateArt(url);
    if (slot.track) this.emit('trackUpdate', slot.track, slot.index);
  }

  // ── Shutdown ──

  async shutdown(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    log.info('Shutting down...');

    for (const slot of this.slots) {
      // 0. Drop any queued App ID switch — reconnecting on the way out would
      // only race the graceful close.
      if (slot.appIdSwitchTimer) {
        clearTimeout(slot.appIdSwitchTimer);
        slot.appIdSwitchTimer = null;
      }
      this.dropHeldCard(slot);
      // 1. Abort in-flight fetches (lyrics, album art)
      if (slot.fetchAbort) {
        slot.fetchAbort.abort();
        slot.fetchAbort = null;
      }
    }

    // 2. Stop polling
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.extensionQuietTimer) {
      clearTimeout(this.extensionQuietTimer);
      this.extensionQuietTimer = null;
    }
    this.spotifyWeb.stop();
    this.spotifyAuth.cancelSignIn();

    // 3. Stop lyrics engines
    for (const slot of this.slots) slot.engine.stop();

    // 4. Save listening history, finalize the scrobble and keep the lyrics
    // found this session — before anything that waits on Discord. They used
    // to come after the clear below, which waits up to two seconds for Discord
    // to answer, and a Windows shutdown or a forced quit inside that window
    // lost the song that was playing from the history and Last.fm.
    scrobbleTrackEnd();
    historyTrackEnd();
    this.lyricsCache.flush();

    // 5. Clear Discord presence and disconnect (waits for Discord ACK before closing pipes)
    await this.pool.closeAll();

    // 6. Stop the media source
    this.media?.stop();

    // 7. Stop config watcher
    this.config.close();

    // 8. Close local lyrics database
    closeLocalDb();

    log.info('All services stopped cleanly.');
  }
}
