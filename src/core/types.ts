import type { WebPage } from './web-pages.js';

// ── Normalized track data (source-agnostic) ──
export interface TrackData {
  track_id: string;
  track_name: string;
  artist_name: string;
  album_name: string;
  duration_ms: number;
  progress_ms: number;
  is_playing: boolean;
  album_art_url: string;
  spotify_url: string;
  artist_url: string;
  media_source: string;
  /**
   * Direct link to the album page. On a Twitch or Kick card, the page of the
   * category album_name names. Clicking the cover opens it (see largeImageUrl
   * in lyrics-engine.ts).
   */
  album_url?: string;
  /** Name of the current playback context (playlist, album, artist radio, etc.) */
  context_name?: string;
  /** Direct link to the playback context (playlist/album/artist page) */
  context_url?: string;
  /** Context type: 'playlist' | 'album' | 'artist' | 'collection' | etc. */
  context_type?: string;
  /** Artist profile image URL. The OS media session does not expose one, so
   *  this is only ever set when a lyrics provider supplies it. */
  artist_art_url?: string;
  /** True if this is a live stream (YouTube live, radio, etc.) */
  is_live?: boolean;
  /** Stream start time in Unix timestamp (seconds) for live streams - used to show total stream time instead of resetting to 0 */
  stream_start_time_ms?: number;
  /** True if playback is in shuffle mode */
  is_shuffle?: boolean;
  /** Repeat mode: 'off' | 'context' (playlist/album repeat) | 'track' (single track repeat) */
  repeat_mode?: 'off' | 'context' | 'track';
  /** True if this is a local file (not on Spotify streaming service) */
  is_local?: boolean;
  /** Playing from Spotify's DJ (Spicetify only). */
  is_dj?: boolean;
  /** Spotify's DJ talking between songs: no lyrics, no history, no scrobble. */
  is_dj_narration?: boolean;
  /** High-res timestamp (performance.now()) when this data was received */
  _received_at: number;
  /**
   * True when the position on this track was read from the player itself
   * rather than extrapolated from an OS media session.
   *
   * Set by every browser-extension and Spicetify source, because those read
   * `currentTime` off the page's own audio element — exact, and republished
   * every couple of seconds. The lyrics engine trusts such a position
   * immediately (see isPushSource in lyrics-engine.ts) instead of holding it
   * behind the recalibration cooldown that stops an OS session's coarse,
   * infrequent readings from cascading.
   */
  _from_push?: boolean;
  /** Direct URL to the video (YouTube, etc.) */
  video_url?: string;
  /**
   * True when artist_name is the channel that uploaded a video rather than
   * the artist of a song: a YouTube video whose title did not read as
   * "Artist - Title". The card then shows it as a plain name, the way it
   * shows a Twitch or Kick channel, instead of behind the microphone.
   */
  artist_is_channel?: boolean;
  /**
   * A YouTube Short (youtube.com/shorts/…), reported by the extension. The
   * card shows it as a Short: [Shorts] before the title, a bar that starts
   * over with each loop, the second line leading to the channel, no lyrics
   * lookup, nothing in the history or on Last.fm.
   */
  is_short?: boolean;
  /**
   * The site a browser tab is on, for a tab Windows could not name and the
   * extension could (web-pages.ts): a site with no script of its own in the
   * extension. The card then goes up as Vybecord's, with the site's name
   * where the artist goes and an "Open on <site>" button to the page.
   */
  web_page?: WebPage;
  /**
   * The OS media session this reading came from, when it came from one.
   *
   * Lets the backend ask whose artwork is on disk before publishing it: the
   * thumbnail file is shared by every session, and with two presences on air
   * the cover it holds is not necessarily this track's.
   */
  _session_id?: string;
}

// ── Parsed lyric line ──
export interface LyricLine {
  /** Timestamp in milliseconds */
  time: number;
  /** Lyric text */
  text: string;
  /** Source hint: 'cc' = auto-generated CC, 'sub' = manual subtitles, undefined = LRC */
  source?: 'cc' | 'sub';
  /**
   * A caption line still being said (see live-captions.ts): its words can
   * change and more can join it, so it is not worth translating yet.
   */
  open?: boolean;
  /**
   * Came on at the same moment as the line before it, as the second row of
   * one subtitle (see subtitle-lines.ts): the two go on the card together,
   * even as the first thing said after the card went back to the title.
   */
  withPrevious?: boolean;
}

// ── LRCLib API response ──
export interface LrcLibResult {
  id: number;
  trackName: string;
  artistName: string;
  albumName?: string;
  duration?: number;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
}

// ── Discord RPC activity ──
export interface DiscordActivity {
  type?: number;
  /** Overrides the Discord application name in the presence header + status line. */
  name?: string;
  /** Which field feeds the "Listening to …" status line: 0 = name, 1 = state, 2 = details. */
  status_display_type?: number;
  details?: string;
  state?: string;
  timestamps?: { start?: number; end?: number };
  assets?: {
    large_image?: string;
    large_text?: string;
    small_image?: string;
    small_text?: string;
  };
  buttons?: { label: string; url: string }[];
  details_url?: string;
  state_url?: string;
  large_url?: string;
  /**
   * The card names a site the browser extension saw (TrackData.web_page):
   * its header and second line stay out of the log, which is a file, because
   * the privacy policy says Vybecord keeps nothing of what the extension
   * reports about tabs. Never sent to Discord.
   */
  names_site?: boolean;
}

// ── Config schema ──
export interface VybecordConfig {
  rpc_enabled: boolean;
  show_lyrics: boolean;
  /** When true, Discord status disappears as soon as music stops */
  rpc_only_when_playing: boolean;
  /**
   * Take the presence down once the machine has been idle long enough for
   * Discord to mark the account away, and put it back on the first keypress —
   * the behaviour Discord's own Spotify integration has.
   */
  rpc_hide_when_away: boolean;
  /** Minutes without keyboard or mouse input before the presence is hidden.
   *  10 is Discord's own auto-idle delay. */
  away_after_minutes: number;
  /** Master toggle: detect non-Spotify media sources (YouTube, SoundCloud, etc.) */
  detect_all_media: boolean;
  /** Per-platform detection toggles (only apply when detect_all_media is true) */
  detect_spotify: boolean;
  detect_youtube: boolean;
  detect_soundcloud: boolean;
  detect_apple_music: boolean;
  detect_kick: boolean;
  detect_twitch: boolean;
  detect_prime_video: boolean;
  detect_netflix: boolean;
  detect_disney_plus: boolean;
  detect_paramount_plus: boolean;
  detect_apple_tv: boolean;
  detect_crave: boolean;
  detect_crunchyroll: boolean;
  /** Amazon Music, its web player through the extension and its desktop app alike. */
  detect_amazon_music: boolean;
  detect_browser: boolean;
  detect_other_apps: boolean;
  /** A Twitch or Kick tab on a channel that is not streaming gets an Offline
   *  card, ranked below everything; false, the tab shows nothing. */
  show_offline_channels: boolean;
  /** Hide the presence while Spotify plays an advertisement. Heuristic — see
   *  looksLikeSpotifyAd() in native-media-source.ts. */
  filter_spotify_ads: boolean;
  /** Accept playback pushes from the browser extension. When false no port is
   *  opened at all. */
  extension_enabled: boolean;
  discord_app_id: string;
  /**
   * The Client ID of the user's own Spotify app, for reading Spotify through
   * the Web API instead of Spicetify. Empty means not set up. The sign-in it
   * leads to is kept in spotify-session.json, not here — see spotify-auth.ts.
   */
  spotify_client_id: string;
  /**
   * How many things to announce at once — the song in Spotify, the video in
   * the browser and the stream in another tab, say — as separate presence
   * cards on the profile. 1 to 5.
   *
   * At 1 the app behaves as it always has: one presence, following whichever
   * source wins the priority contest. Above that, that source is presence 1,
   * the next-best thing playing is presence 2, and so on, each under its own
   * Discord application and with its own lyrics engine. See the reconcile()
   * notes in backend.ts for how they are assigned. Replaces the 2.1.0
   * `dual_presence` switch, which is read as 2 once.
   */
  presence_count: number;
  /** Lyrics on the second to fifth presence cards; `show_lyrics` governs the first. */
  show_lyrics_2: boolean;
  show_lyrics_3: boolean;
  show_lyrics_4: boolean;
  show_lyrics_5: boolean;
  /**
   * Whether a card's lyrics also go to Discord, by position (`rpc_show_lyrics`
   * is presence 1's). Only read while that card's `show_lyrics` is on: false
   * keeps the lyrics in the window and puts the title and artist on the card.
   * `show_lyrics` off still means no lyrics anywhere, as it always has.
   */
  rpc_show_lyrics: boolean;
  rpc_show_lyrics_2: boolean;
  rpc_show_lyrics_3: boolean;
  rpc_show_lyrics_4: boolean;
  rpc_show_lyrics_5: boolean;
  // RPC customization
  /** Which URL each clickable RPC field links to: 'track' | 'artist' | 'album' | 'context' | 'auto' */
  rpc_button1_label: string;
  rpc_button1_url: string;
  rpc_activity_type: number;
  /** The activity type of presences 2 to 5; -1 uses rpc_activity_type. */
  rpc_activity_type_2: number;
  rpc_activity_type_3: number;
  rpc_activity_type_4: number;
  rpc_activity_type_5: number;
  /** The activity type of a YouTube Short on any card: 3 Watching (default) or 2 Listening. */
  rpc_shorts_activity_type: number;
  /** The activity type of a Prime Video film or episode on any card: 3 Watching (default) or 2 Listening. */
  rpc_prime_video_activity_type: number;
  /** The same for a film or an episode on Netflix. */
  rpc_netflix_activity_type: number;
  /** And on each of the other film sites (see film-sites.ts). */
  rpc_disney_plus_activity_type: number;
  rpc_paramount_plus_activity_type: number;
  rpc_apple_tv_activity_type: number;
  rpc_crave_activity_type: number;
  rpc_crunchyroll_activity_type: number;
  /**
   * What the "Listening to …" status line shows (member list / profile), independent
   * of the presence card: 'app' = application name, 'title' = current track title,
   * 'details' = the details field, 'state' = the state field.
   */
  rpc_status_display: string;
  /** Free-form status-line template used when rpc_status_display is 'custom'. */
  rpc_status_template: string;
  /**
   * Show the playback context — the playlist, the Liked Songs collection, the
   * artist radio — anywhere on the presence.
   *
   * On by default, which is how the presence has always behaved. Off drops it
   * from the state field, from the cover's tooltip and from the status line,
   * and the state field falls back to the artist (link included). A stream's
   * context is its follower count rather than a playlist, so live sources
   * ignore this.
   */
  rpc_show_playlist: boolean;
  /** Dance mode: animated small icon for Spotify */
  dance_mode: boolean;
  /** Radiate mode: custom animated GIF as small icon (all platforms) */
  radiate_mode: boolean;
  /** Purple Rad mode: purple animated GIF as small icon (all platforms) */
  purple_rad_mode: boolean;
  /** Rouge mode: red animated GIF as small icon (all platforms) */
  rouge_mode: boolean;
  /** Bleeding mode: bleeding animated GIF as small icon (all platforms) */
  bleeding_mode: boolean;
  /** Blue Rad mode: blue animated GIF as small icon (all platforms) */
  blue_rad_mode: boolean;
  /** LRC-off mode: dedicated small icon used when lyrics are turned off */
  lrc_off_mode: boolean;
  /** Random icon mode: pick a random small icon each track */
  random_icon_mode: boolean;
  /** Small icon picked from the cover's dominant colour (see cover-tone.ts). */
  auto_icon_mode: boolean;
  /** Hide small icon: remove the small image entirely */
  hide_small_icon: boolean;
  /** Enable/disable YouTube CC (closed captions) as lyrics source */
  cc_enabled: boolean;
  /** Preferred YouTube CC/subtitle language: 'auto', 'fr', 'en', etc. */
  cc_lang: string;
  /** Manual lyrics timing offset in ms (negative = earlier, positive = later) */
  lyrics_offset_ms: number;
  /** Auto-romanize Japanese/Korean lyrics (Kana→romaji, Hangul→romanization) */
  romanize_lyrics: boolean;
  /** Enable real-time lyric translation in the window */
  translate_lyrics: boolean;
  /** Enable translated lyrics on Discord RPC */
  rpc_translate_lyrics: boolean;
  /** Target language for lyric translation (ISO 639-1 code) */
  translate_target_lang: string;
  // Polling
  poll_interval_ms: number;
  /** Absolute path to a local LRCLIB dump .sqlite3 file (too large to bundle
   *  with the app). If set and the file exists, it's used instead of the
   *  default "<app dir>/LRCLIB Dump/lrclib-dump.sqlite3" auto-detection. */
  lrclib_dump_path: string;
  /** Discord webhook URL for bug reports (optional) */
  bug_report_webhook?: string;
  /**
   * Publish cover art that exists only on this machine, so Discord can show it.
   *
   * On by default. Music that was ever released is found on a public catalogue
   * without anything leaving the machine (see cover-art.ts), so this only ever
   * applies to local rips and recordings, whose artwork Discord could otherwise
   * never show. Identifying metadata is stripped first. See art-upload.ts.
   */
  art_upload_enabled: boolean;
  /** Base URL of the cover store to publish to. Empty means no store. */
  art_upload_url: string;
  /** False until the user has been through the /setup onboarding page once.
   *  Drives whether startup opens /setup or the dashboard. */
  first_run_completed: boolean;
  /** Show a Windows notification-area icon (show / quit).
   *  Windows-only; ignored elsewhere. */
  tray_enabled: boolean;
  /** Closing the window hides it to the tray instead of quitting. */
  minimize_to_tray: boolean;
  /** Start hidden in the tray rather than showing the window. */
  start_minimized: boolean;
  /** Register the app to launch when the user signs in. */
  launch_on_startup: boolean;
  /** Window colour scheme: 'dark' | 'light'. */
  theme: string;
  /** The app version whose What's New was last closed; '' when none was. */
  whats_new_seen: string;
  [key: string]: unknown;
}


