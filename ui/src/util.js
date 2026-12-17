/** Small DOM / formatting helpers shared by every page. */

/**
 * Build an element.
 *
 * `html` is deliberately the only way to inject markup, and pages only ever
 * pass literals to it. Anything coming from a track title, a lyric line or the
 * lyrics DB goes through `text` or `esc()` — those strings are attacker-adjacent
 * (a track title is whatever a filename or a web page says it is).
 */
export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

/**
 * 1x1 transparent GIF, used wherever a cover is missing.
 *
 * A sized <img> with no src attribute is not blank in Chromium — it draws the
 * broken-image glyph. Pointing it at a transparent pixel leaves the styled empty
 * box the layout expects.
 */
export const BLANK_ART = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

/**
 * The Vybecord Discord server. A report goes one way, into a channel only the
 * maintainer reads; the server is where a question can get an answer, so
 * Report, Help & setup and Settings → About all point at it.
 *
 * The invite never expires, and it has to stay that way: every installed copy
 * keeps this address until it updates, so revoking the invite in Discord would
 * leave a dead button in all of them.
 */
export const DISCORD_INVITE = 'https://discord.gg/Bn7YnY2Dn2';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** Electron wraps a handler's error in its own sentence; the handler's is the useful part. */
export const plainError = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');

/** Escape text for the rare places that must build an HTML string. */
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

/** ms → m:ss (or h:mm:ss past an hour). */
export function fmtTime(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
}

/** ms → "3h 24m" for totals, where seconds are noise. */
export function fmtDuration(ms) {
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min}m`;
  return `${Math.floor(min / 60)}h ${min % 60}m`;
}

/** "1 play", "2 plays" — `many` for the words that do not just take an s. */
export function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/*
 * Dates in English, like every word around them, on the clock the system's
 * language reads time with. Formatted for that language outright, a French
 * Windows wrote "jeu. ven. sam." under the chart and "7 oct., 11:14" in the
 * history, in the middle of an English window. Plain US English instead would
 * have turned its 24-hour clock into "11:14 AM"; the hour cycle is the one
 * thing worth keeping from it.
 */
const HOUR_CYCLE = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hourCycle;
const TWELVE_HOUR = HOUR_CYCLE === 'h12' || HOUR_CYCLE === 'h11';

/** A date's day, month or weekday in English: `opts` as for toLocaleDateString. */
export function fmtDay(d, opts) {
  return d.toLocaleDateString('en-US', opts);
}

/**
 * A clock hour (0–23) on the system's clock: "9 PM" or "21:00". `short` is
 * for an axis: "9p" or "21".
 */
export function fmtHour(h, short = false) {
  if (!TWELVE_HOUR) return short ? String(h).padStart(2, '0') : `${String(h).padStart(2, '0')}:00`;
  const n = h % 12 || 12;
  return short ? `${n}${h < 12 ? 'a' : 'p'}` : `${n} ${h < 12 ? 'AM' : 'PM'}`;
}

export function fmtDate(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-US', {
    month: 'short', day: 'numeric', hour: TWELVE_HOUR ? 'numeric' : '2-digit', minute: '2-digit',
    ...(HOUR_CYCLE ? { hourCycle: HOUR_CYCLE } : {}),
  });
}

/**
 * Turn a backend art URL into something an <img> can use directly.
 *
 * '/api/thumbnail' is the sentinel the backend still uses for art the OS handed
 * us; it used to be a route on the local HTTP server and has no URL now. Those
 * bytes come over IPC instead — see setArt(), which is the only caller that can
 * resolve them. Everywhere else the sentinel means "no usable URL".
 */
export function artUrl(url) {
  if (!url || url === '/api/thumbnail') return '';
  return /^https?:\/\//.test(url) ? url : '';
}

/**
 * Point an <img> at a track's cover, resolving local art over IPC.
 *
 * The blob URL is cached per track and the previous one revoked, so a long
 * session does not leak one object URL per track played.
 *
 * Concurrent calls for the same track share one fetch. Without that, two
 * overlapping repaints — which happen routinely, since cover art can arrive
 * after the track does — would each mint a blob URL and each revoke the other's,
 * leaving the <img> pointed at a URL that had just been invalidated.
 */
let thumbCache = { key: '', url: '' };
let thumbPending = { key: '', promise: null };

export async function setArt(img, url, key) {
  if (!url) {
    img.src = BLANK_ART;
    return '';
  }
  const direct = artUrl(url);
  if (direct) {
    img.src = direct;
    return direct;
  }
  if (url !== '/api/thumbnail') {
    img.src = BLANK_ART;
    return '';
  }

  if (thumbCache.key === key && thumbCache.url) {
    img.src = thumbCache.url;
    return thumbCache.url;
  }

  if (thumbPending.key !== key || !thumbPending.promise) {
    thumbPending = { key, promise: resolveThumb(key) };
  }
  const resolved = await thumbPending.promise;

  // The track may have moved on while this was in flight; a stale answer must
  // not paint over the cover that belongs to whatever is playing now.
  if (thumbCache.key !== key || !resolved) {
    img.src = BLANK_ART;
    return '';
  }
  img.src = resolved;
  return resolved;
}

/** Fetch the local cover bytes and publish them as a blob URL. */
async function resolveThumb(key) {
  let res = null;
  try {
    res = await window.vybecord.getThumbnail();
  } catch {
    return '';
  }
  if (!res?.bytes?.length) return '';
  if (thumbCache.url) URL.revokeObjectURL(thumbCache.url);
  thumbCache = { key, url: URL.createObjectURL(new Blob([res.bytes], { type: res.mime })) };
  return thumbCache.url;
}

/**
 * A film or an episode, on a site that plays them: watched, never looked up
 * as a song, its subtitles read off the player (isFilmSource in the backend,
 * FILM_SITES in src/core/film-sites.ts).
 */
const FILM_SOURCES = new Set(['prime_video', 'netflix', 'disney_plus', 'paramount_plus', 'apple_tv', 'crave', 'crunchyroll']);
export const isFilm = (source) => FILM_SOURCES.has(source);

/**
 * The platforms with a Discord application of their own (PLATFORM_DISCORD_APP_IDS
 * in src/backend.ts). Everything else, a site the extension has no script for,
 * a tab nobody could name, Deezer, a desktop player, goes up under Vybecord's.
 */
const OWN_APP_SOURCES = new Set(['spotify', 'apple_music', 'youtube', 'youtube_music', 'soundcloud',
  'amazon_music', 'kick', 'twitch', ...FILM_SOURCES]);

/**
 * The name heading a track's Discord card when the card sets none of its own:
 * the application's name, which for Vybecord's default one is "Vybecord ♪".
 * A card borrowing another platform's application names itself (`name`).
 */
export const cardAppName = (source) => (OWN_APP_SOURCES.has(source) ? platformInfo(source)[0] : 'Vybecord ♪');

/** Where a track plays, in a word: the site a tab is on when the extension named it, else the player. */
export const whereLabel = (track) => track?.web_page?.name || platformInfo(track?.media_source)[0];

/** Platform label + glyph for a media_source string. */
export function platformInfo(source) {
  const map = {
    spotify: ['Spotify', '🟢'],
    apple_music: ['Apple Music', '🍎'],
    youtube: ['YouTube', '▶️'],
    youtube_music: ['YouTube Music', '▶️'],
    soundcloud: ['SoundCloud', '🟠'],
    bandcamp: ['Bandcamp', '🔵'],
    deezer: ['Deezer', '🎵'],
    tidal: ['Tidal', '🌊'],
    amazon_music: ['Amazon Music', '📦'],
    // Live streams. The history logs them and a pin can name them, so they
    // need entries here as much as the music services do -- without one, a
    // Twitch stream showed as a lowercase "twitch" under a generic note.
    twitch: ['Twitch', '🟣'],
    kick: ['Kick', '🥊'],
    // Films and episodes, from the browser extension; a pin can name them too.
    prime_video: ['Prime Video', '🎬'],
    netflix: ['Netflix', '🍿'],
    disney_plus: ['Disney+', '🏰'],
    paramount_plus: ['Paramount+', '⛰️'],
    apple_tv: ['Apple TV', '📺'],
    crave: ['Crave', '🍁'],
    crunchyroll: ['Crunchyroll', '🍥'],
    vlc: ['VLC', '🔶'],
    foobar2000: ['foobar2000', '🎛️'],
    musicbee: ['MusicBee', '🐝'],
    aimp: ['AIMP', '🎧'],
    winamp: ['Winamp', '🦙'],
    mediamonkey: ['MediaMonkey', '🐵'],
    browser_chrome: ['Chrome', '🌐'],
    browser_firefox: ['Firefox', '🦊'],
    browser_edge: ['Edge', '🌐'],
    browser_brave: ['Brave', '🦁'],
    browser_opera: ['Opera', '🔴'],
    browser_vivaldi: ['Vivaldi', '🌐'],
    browser_zen: ['Zen', '🌐'],
  };
  return map[source] || [source || 'Unknown', '🎵'];
}

/**
 * Transient message in the corner. `kind` is 'ok' | 'err' | ''.
 *
 * Every toast owns its own removal timer, so several can stack and each leaves
 * when its time is up. There used to be a module-level `toastTimer` cleared on
 * each call, but the new timer was never assigned to it — so the clear was
 * always a no-op against 0. Wiring it up would have been the wrong repair: it
 * would cancel the *previous* toast's removal and pin that one on screen
 * forever. The behaviour the dead line never had is not the behaviour wanted.
 */
export function toast(message, kind = '') {
  const host = $('#toasts');
  if (!host) return;
  const node = el('div', { class: `toast ${kind}`.trim(), text: message });
  host.append(node);
  // A warning is a sentence or two to read, not a word of feedback.
  setTimeout(() => node.remove(), kind === 'warn' ? 10000 : kind === 'err' ? 6000 : 3200);
}

/**
 * Show a modal; resolves when it closes. `render(close)` builds the body.
 *
 * `opts.dismissable` is what a click on the backdrop and the Escape key do, and
 * it defaults to true: most dialogs here ask a question whose "never mind" costs
 * nothing. A form holding edits the user typed is not one of those — a stray
 * click beside the box threw the whole lot away — so those pass false and close
 * only through their own buttons.
 */
export function modal(render, opts = {}) {
  const dismissable = opts.dismissable !== false;
  return new Promise((resolve) => {
    const close = (value) => {
      backdrop.remove();
      document.removeEventListener('keydown', onKey);
      resolve(value);
    };
    const onKey = (e) => { if (e.key === 'Escape') close(undefined); };

    const box = el('div', { class: 'modal' });
    const backdrop = el('div', {
      class: 'modal-backdrop',
      onclick: dismissable ? (e) => { if (e.target === backdrop) close(undefined); } : null,
    }, [box]);

    box.append(render(close));
    document.body.append(backdrop);
    if (dismissable) document.addEventListener('keydown', onKey);
    box.querySelector('input, textarea, button')?.focus();
  });
}

/** A labelled on/off switch row. */
export function toggleRow(label, desc, checked, onChange) {
  const input = el('input', { type: 'checkbox', checked, onchange: (e) => onChange(e.target.checked) });
  return el('div', { class: 'row' }, [
    el('div', {}, [
      el('div', { class: 'row-label', text: label }),
      desc ? el('div', { class: 'row-desc', text: desc }) : null,
    ]),
    el('label', { class: 'switch' }, [input, el('span', { class: 'track' }), el('span', { class: 'thumb' })]),
  ]);
}

/** A labelled <select> row. `options` is [[value, label], …]. */
export function selectRow(label, desc, value, options, onChange) {
  const select = el('select', { onchange: (e) => onChange(e.target.value) });
  for (const [val, text] of options) {
    select.append(el('option', { value: val, selected: String(val) === String(value), text }));
  }
  return el('div', { class: 'row' }, [
    el('div', {}, [
      el('div', { class: 'row-label', text: label }),
      desc ? el('div', { class: 'row-desc', text: desc }) : null,
    ]),
    el('div', { class: 'row-control' }, [select]),
  ]);
}

/** A labelled text/number input row. */
export function inputRow(label, desc, value, onChange, opts = {}) {
  const input = el('input', {
    type: opts.type || 'text',
    value: value ?? '',
    placeholder: opts.placeholder || '',
    min: opts.min,
    max: opts.max,
    onchange: (e) => onChange(opts.type === 'number' ? Number(e.target.value) : e.target.value),
  });
  return el('div', { class: 'row' }, [
    el('div', {}, [
      el('div', { class: 'row-label', text: label }),
      desc ? el('div', { class: 'row-desc', text: desc }) : null,
    ]),
    el('div', { class: 'row-control' }, [input]),
  ]);
}
