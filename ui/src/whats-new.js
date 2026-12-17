/**
 * What's New — shown once, the first time the window opens on a new version.
 *
 * The highlights are written here, in the app, rather than fetched from the
 * GitHub release: the window has no network of its own (connect-src 'none'),
 * the first launch after an update may well be offline, and the release notes
 * are written in French at a length meant for reading on GitHub. A few lines
 * per release in the window's language, and the full notes one click away.
 *
 * What shows is decided by `whats_new_seen`, the version whose notes were last
 * closed: every entry newer than it and not newer than this build, so someone
 * who skipped a release gets both. It is set when the dialog is closed, not
 * when it opens — a window that starts hidden in the tray would otherwise mark
 * the notes read before anyone saw them. A release with nothing worth a dialog
 * (a fix or two) has no entry, and moves the mark on without one.
 */

import { el, modal } from './util.js';
import { state, saveConfig } from './state.js';

const api = window.vybecord;

const RELEASE_URL = 'https://github.com/TheUnknownMurda/VybecordTS/releases/tag/';

/** Literal markup, as everywhere `html` is used: a 24-unit box, stroked in currentColor. */
const ICONS = {
  mirror: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="7" height="14" rx="1.5"/><rect x="14" y="5" width="7" height="14" rx="1.5"/><path d="M12 3v2M12 9v2M12 15v2M12 21v0"/></svg>',
  pencil: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19.5 8.5a2.1 2.1 0 00-3-3L5 17v3z"/><path d="M14.5 7.5l2 2"/></svg>',
  why: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 014.9.7c0 1.7-2.5 2.2-2.5 4"/><path d="M12 17.2v.1"/></svg>',
  offline: '<svg viewBox="0 0 24 24"><path d="M5 5a10 10 0 000 14M19 5a10 10 0 010 14M8.5 8.5a5 5 0 000 7M15.5 8.5a5 5 0 010 7"/><path d="M3 3l18 18"/></svg>',
  sliders: '<svg viewBox="0 0 24 24"><path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/></svg>',
  wrench: '<svg viewBox="0 0 24 24"><path d="M14.7 6.3a4 4 0 00-5.2 5.2L3.5 17.5a2.1 2.1 0 003 3l6-6a4 4 0 005.2-5.2l-2.5 2.5-2.6-.4-.4-2.6z"/></svg>',
  spark: '<svg viewBox="0 0 24 24"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M18 6l-2.5 2.5M8.5 15.5L6 18"/></svg>',
  key: '<svg viewBox="0 0 24 24"><circle cx="8" cy="15" r="4"/><path d="M11 12l8-8M16 7l2.5 2.5M14 9l2 2"/></svg>',
  shorts: '<svg viewBox="0 0 24 24"><rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M10.5 9.5v5l4-2.5z"/></svg>',
  verb: '<svg viewBox="0 0 24 24"><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.5"/></svg>',
  logo: '<svg viewBox="0 0 24 24"><path d="M4.5 5l7.5 14 7.5-14"/></svg>',
  gamepad: '<svg viewBox="0 0 24 24"><path d="M7 7.5h10a4 4 0 014 4V15a2.5 2.5 0 01-4.6 1.4L15 14.5H9l-1.4 1.9A2.5 2.5 0 013 15v-3.5a4 4 0 014-4z"/><path d="M7.5 10.5v3M6 12h3M15.5 11.5v0M17.5 13v0"/></svg>',
  disc: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>',
  palette: '<svg viewBox="0 0 24 24"><path d="M12 3a9 9 0 000 18c1.2 0 1.9-.9 1.9-1.9 0-.5-.2-.9-.5-1.2-.3-.4-.5-.8-.5-1.3 0-1 .8-1.8 1.8-1.8H17a4 4 0 004-4C21 6.5 17 3 12 3z"/><path d="M7.5 12v0M9.5 7.8v0M14.5 7.8v0M17 11.5v0"/></svg>',
  chart: '<svg viewBox="0 0 24 24"><path d="M4 20h16"/><path d="M7 16.5V11M12 16.5V4.5M17 16.5V8"/></svg>',
  tv: '<svg viewBox="0 0 24 24"><rect x="3" y="4.5" width="18" height="12.5" rx="2"/><path d="M8.5 20.5h7M12 17v3.5"/></svg>',
  captions: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 11.5h10M7 15h6M15 15h2"/></svg>',
  // The same glyph as the Publish to LRCLIB button on a My lyrics row.
  upload: '<svg viewBox="0 0 24 24"><path d="M12 15V4M7.5 8.5L12 4l4.5 4.5M5 14v5a1 1 0 001 1h12a1 1 0 001-1v-5"/></svg>',
  // The same glyph as the Export button beside the My lyrics search box.
  share: '<svg viewBox="0 0 24 24"><path d="M12 21H6a1 1 0 01-1-1V4a1 1 0 011-1h7l5 5v4"/><path d="M13 3v5h5M15 18h6M18.5 15.5L21 18l-2.5 2.5"/></svg>',
  window: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 8.5h18M7 12.5h10M7 16h6"/></svg>',
  plug: '<svg viewBox="0 0 24 24"><path d="M9 3v5M15 3v5"/><path d="M6 8h12v3a6 6 0 01-12 0V8z"/><path d="M12 17v4"/></svg>',
  // A speech bubble: the Discord server, where a question gets an answer.
  chat: '<svg viewBox="0 0 24 24"><path d="M5 4.5h14a1 1 0 011 1v9a1 1 0 01-1 1h-8l-4.5 4v-4H5a1 1 0 01-1-1v-9a1 1 0 011-1z"/><path d="M8.5 10h0M12 10h0M15.5 10h0"/></svg>',
};

/**
 * Newest first. Written at release time, in English like the rest of the
 * window — the vybecord-release skill says when. A release no one needs
 * telling about gets no entry.
 */
const ENTRIES = [
  {
    version: '2.21.0',
    headline: 'A video on any other site shows the site’s name, Kick captions keep pace with Discord, and YouTube captions lose their [Music] tags.',
    items: [
      ['logo', 'Any other site',
        'A video on a site Vybecord has no card for (Facebook, Dailymotion, Vimeo…) went up as YouTube, with a YouTube search for a button. It shows under Vybecord now: the V badge, the site’s name where the artist goes and an Open on button to the page. It needs the browser extension 2.7.0, which asks to see your tabs: click the reload arrow on Vybecord in your browser’s extensions page. Deezer, Tidal and the desktop players wear the V too.'],
      ['captions', 'Kick captions keep pace',
        'Discord shows no more than five changes every twenty seconds on a profile. Kick captions went out as fast as they came, so the card froze for up to half a minute and lines never reached it. They now change about every four seconds, carry on where the card left off, and let a song on another card keep its timing.'],
      ['wrench', 'No more [Music]',
        'YouTube captions used as lyrics lose “[Music]”, “[Applause]” and the like, in any language, along with the notes inside a line. Captions already saved are cleaned too.'],
      ['chat', 'A place to ask',
        'A report gets no reply in the app. Report a problem, Help & setup and Settings → About now link to the Vybecord Discord server, where a question can get an answer and new versions are announced first.'],
    ],
  },
  {
    version: '2.20.0',
    headline: 'Disney+, Paramount+, Apple TV, Crave and Crunchyroll get cards of their own, and Amazon Music is recognised in your browser.',
    items: [
      ['tv', 'Five more film sites',
        'A film or an episode on Disney+, Paramount+, Apple TV, Crave or Crunchyroll shows on Discord under the site’s own icon: Watching, the title, the episode and a button to the page you watch on, with the subtitles as lyrics where the player writes them as text. It needs the browser extension 2.6.0: click the reload arrow on Vybecord in your browser’s extensions page. None has been tried on the real sites yet: if a card does not show, say so in Settings → About → Report a problem.'],
      ['disc', 'Amazon Music in your browser',
        'Its web player shows as Amazon Music, with the song, the album, the cover and the exact position. It used to show as Spotify. The desktop app gets the Amazon Music icon too.'],
      ['wrench', 'Apple TV is not Apple Music',
        'The Apple TV app for Windows was announced as Apple Music, a song with lyrics looked up for it. It shows as Apple TV now, and the Disney+, Crunchyroll and Paramount+ apps are named too.'],
      ['verb', 'One verb for every film site',
        'Settings → Discord presence → Activity type for films and series picks Watching or Listening to for all seven film sites at once, Prime Video and Netflix included.'],
    ],
  },
  {
    version: '2.19.0',
    headline: 'The browser extension shows as connected, even with nothing playing.',
    items: [
      ['plug', 'Connected, playing or not',
        'Settings → Integrations → Browser extension said Not detected until something played in your browser. The extension 2.5.0 checks in every 30 seconds, so the card says Connected with nothing playing, along with its version, what it is sending and the sites switched off in its options. To get it, click the reload arrow on Vybecord in your browser’s extensions page.'],
    ],
  },
  {
    version: '2.18.0',
    headline: 'Netflix gets a card of its own, lyrics can stay in this window, and your lyrics can go to a friend.',
    items: [
      ['tv', 'Netflix in your browser',
        'A film or an episode on netflix.com shows on Discord under the Netflix icon: Watching, the title, the episode and a button to the page you watch on, with the subtitles as lyrics. It needs the browser extension 2.4.0. It has not been tried on the real Netflix yet: if the card does not show, say so in Settings → About → Report a problem.'],
      ['window', 'Lyrics in Vybecord only',
        'Click Lyrics on Now playing once and the words keep scrolling here while your Discord card shows the title and artist. A second click turns them off, a third puts them back on both sides. Settings and the tray menu offer the same three choices.'],
      ['share', 'Share your lyrics with a friend',
        'Lyrics → My lyrics → Export saves all your lyrics to one file. Import adds a friend’s file to yours and shows what it will change first: nothing of yours is deleted, and songs you both have keep your lyrics unless you tick theirs.'],
    ],
  },
  {
    version: '2.17.0',
    headline: 'Prime Video gets a card of its own, with the subtitles as its lyrics.',
    items: [
      ['tv', 'Prime Video in your browser',
        'A film or an episode on primevideo.com or Amazon shows on Discord under the Prime Video icon: Watching, the title, the episode and a button to the title’s page. It needs the browser extension 2.3.0.'],
      ['captions', 'Subtitles on the card',
        'Turn subtitles on in the player and they show on your card two lines at a time, the way Kick’s captions do. Only what the player shows is read.'],
      ['verb', 'Watching or Listening to',
        'Pick what Prime Video says on Discord: Settings → Discord presence → Activity type for Prime Video, or click the verb on your card.'],
    ],
  },
  {
    version: '2.16.0',
    headline: 'Share the lyrics you timed with everyone who uses LRCLIB.',
    items: [
      ['upload', 'Publish to LRCLIB',
        'Lyrics → My lyrics: the new button on an entry sends it to LRCLIB, where LRCGET and many players find their lyrics. You see exactly what goes first, and fill in an album or a duration if one is missing.'],
      ['upload', 'Several at once',
        'Publish several, next to the search box, lists every entry with what each still needs. Tick the ones to share, confirm once, and they go one after the other.'],
      ['key', 'Registered with LRCLIB',
        'Vybecord now tells LRCLIB which app is asking, so lyrics lookups get about twice the room before LRCLIB slows them down.'],
    ],
  },
  {
    version: '2.15.0',
    headline: 'Pick the window’s colour, and see your listening platform by platform.',
    items: [
      ['palette', 'Your colour',
        'Settings → App & window → Accent colour: eight swatches, or any colour you like. The background takes its tint too.'],
      ['chart', 'Activity, platform by platform',
        'Pick a platform to see its own numbers, how they compare with the period before, the hours you listen, your records, top albums and new artists. Twitch and Kick get a view of their own.'],
      ['shorts', 'Shorts, as they are',
        'A Short’s card shows its own progress bar, [Shorts] before its title and its hashtags at the end, and its second line opens the channel.'],
      ['logo', 'Nothing playing, under Vybecord’s icon',
        'After a few seconds of silence, Discord’s Active Now list shows Vybecord’s logo beside your card instead of the last player’s.'],
    ],
  },
  {
    version: '2.14.0',
    headline: 'Vybecord gets a logo of its own, and the picture on your card leads somewhere.',
    items: [
      ['logo', 'A logo of its own',
        'The window, the taskbar, the tray, the installer and the browser extension now show Vybecord’s own V.'],
      ['gamepad', 'Twitch and Kick: the category, one click away',
        'Clicking the streamer’s picture on a Twitch or Kick card opens the category they are in. Kick needs the browser extension 2.2.3.'],
      ['disc', 'Apple Music albums',
        'Clicking an Apple Music cover on Discord opens the album on Apple Music, the way Spotify’s does.'],
      ['pause', 'Nothing playing, by Vybecord',
        'When nothing plays, your card says Listening to Vybecord, with the new logo.'],
    ],
  },
  {
    version: '2.13.0',
    headline: 'Spotify’s full details without Spicetify, and YouTube Shorts get a card of their own.',
    items: [
      ['key', 'Spotify without Spicetify',
        'With Spotify Premium and a Spotify app of your own, Vybecord gets the playlist, every artist, shuffle and repeat and the exact position without patching Spotify: Settings → Integrations → Spotify.'],
      ['shorts', 'YouTube Shorts, as Shorts',
        'A Short shows its own title, channel and upright picture, with a timer for your Shorts session instead of a bar that restarts at every loop. It needs the browser extension 2.2.2.'],
      ['verb', 'Watching or Listening to',
        'Pick what a Short says on Discord: Settings → Discord presence → Activity type for Shorts, or click the verb on your card.'],
    ],
  },
  {
    version: '2.12.0',
    headline: 'Now playing is a mirror, and your Discord card changes with a click.',
    items: [
      ['mirror', 'Now playing, mirrored',
        'Your window on the left, your Discord cards on the right, and between them the switches that decide what crosses over, each with an arrow toward the side it changes.'],
      ['pencil', 'Click your card to change it',
        'Every part of your Discord card opens its own settings beside it: the verb, the lines, the badge on the cover, your button.'],
      ['why', 'Why?',
        'When your card is not on Discord, Why? says what is in the way, with a button that fixes it.'],
      ['offline', 'Offline channels',
        'A Twitch or Kick tab on a channel that is not live can now show nothing at all: Settings → Detection → Offline channels.'],
      ['sliders', 'Settings leave the lyrics alone',
        'Changing a setting no longer restarts the lyrics on every card.'],
      ['wrench', 'And a run of fixes',
        'Lyrics offsets, YouTube captions, local covers, updates and the browser extension (2.2.1) all behave better.'],
      ['spark', 'What’s new, after every update',
        'This window opens once after an update. Settings → About shows it again.'],
    ],
  },
];

/** -1, 0 or 1. Dotted numbers; a suffix after a hyphen does not count. */
function cmp(a, b) {
  const pa = String(a).split('-')[0].split('.').map((n) => Number(n) || 0);
  const pb = String(b).split('-')[0].split('.').map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

/**
 * The entries a build owes someone who last closed `seen`, newest first.
 * With no mark at all, nothing says which version they came from: the newest
 * entry this build has is the one to show.
 */
function due(current, seen) {
  const upTo = ENTRIES.filter((e) => cmp(e.version, current) <= 0);
  return seen ? upTo.filter((e) => cmp(e.version, seen) > 0) : upTo.slice(0, 1);
}

const markSeen = (version) => {
  if (state.config.whats_new_seen !== version) void saveConfig({ whats_new_seen: version });
};

/**
 * On startup, after the first page is up: the dialog, when this build has news
 * that has not been closed yet.
 */
export async function maybeShowWhatsNew() {
  const current = state.version;
  if (!current) return;
  const seen = String(state.config.whats_new_seen || '');
  if (seen === current) return;
  // Going back to an older build owes nothing; the mark follows it down.
  if (seen && cmp(seen, current) > 0) return markSeen(current);
  if (!seen) {
    /*
     * No mark: a fresh install, or an update from a version that did not have
     * this dialog. The listening history tells them apart, as it does for
     * Help & setup in main.js — nothing is "new" to someone who never had the
     * old version.
     */
    let total = 0;
    try { total = (await api.getHistory(1, 0))?.total || 0; } catch { /* no history to go by */ }
    if (!total) return markSeen(current);
  }
  const entries = due(current, seen);
  if (!entries.length) return markSeen(current);
  await showWhatsNew(entries);
  markSeen(current);
}

/**
 * The dialog itself; resolves when it is closed. With no entries given, the
 * newest this build has — Settings → About opens it that way.
 */
export function showWhatsNew(entries = due(state.version, '')) {
  if (!entries.length) return Promise.resolve();
  const newest = entries[0];
  const oldest = entries[entries.length - 1];
  let gotIt = null;

  const shown = modal((close) => {
    gotIt = el('button', { type: 'button', class: 'btn btn-primary', text: 'Got it', onclick: () => close() });
    return el('div', { class: 'wn' }, [
      el('div', { class: 'wn-head' }, [
        el('span', { class: 'badge accent', text: entries.length > 1 ? `Versions ${oldest.version} to ${newest.version}` : `Version ${newest.version}` }),
        el('h2', { class: 'wn-title', id: 'wnTitle', text: 'What’s new' }),
        el('p', { class: 'wn-headline', text: newest.headline }),
      ]),
      ...entries.map((e) => el('section', { class: 'wn-release', 'aria-label': `Version ${e.version}` }, [
        entries.length > 1 ? el('div', { class: 'eyebrow', text: `Version ${e.version}` }) : null,
        el('ul', { class: 'wn-list' }, e.items.map(([icon, title, text]) => el('li', { class: 'wn-item' }, [
          el('span', { class: 'wn-ico', html: ICONS[icon] || ICONS.spark }),
          el('div', {}, [
            el('div', { class: 'wn-item-title', text: title }),
            el('div', { class: 'wn-item-text', text }),
          ]),
        ]))),
      ])),
      el('div', { class: 'wn-foot' }, [
        el('button', {
          type: 'button', class: 'btn btn-ghost', text: 'Full release notes',
          title: 'Every change in this version, on GitHub',
          onclick: () => api.openExternal(RELEASE_URL + newest.version),
        }),
        gotIt,
      ]),
    ]);
  });

  // modal() hands the focus to the first button, which here is the link out.
  // Enter should close the dialog, not open a browser. Without preventScroll,
  // a window too short for the list scrolled to the buttons and opened on
  // the last changes, the title out of sight.
  const box = gotIt?.closest('.modal');
  box?.setAttribute('role', 'dialog');
  box?.setAttribute('aria-labelledby', 'wnTitle');
  gotIt?.focus({ preventScroll: true });
  if (box) box.scrollTop = 0;
  return shown;
}
