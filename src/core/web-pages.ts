/**
 * Which site a browser tab is on, for a tab Windows cannot name.
 *
 * Windows' media session says "MSEdge" and whatever the page chose to publish:
 * a title, sometimes an artist, never the address. So a video on a site the
 * extension has no script for went up as YouTube, the one guess the app could
 * make, with YouTube's badge and a "Watch on YouTube" button to a search. Sam
 * (2026-12-17): such a card goes up under Vybecord, with the site's name where
 * the artist goes and an "Open on <site>" button.
 *
 * The extension can see a tab's address with the `tabs` permission, and it
 * reports the tabs making sound (sendTabs in extension/src/background.js).
 * This matches one of them to the media session by title: a page that
 * publishes no title of its own has its tab's title in the session, and one
 * that does nearly always has it in the tab's title too.
 *
 * Nothing here is written anywhere, the log included. Each report replaces
 * the one before it from the same browser and is dropped after
 * TAB_REPORT_MS; the page a session was matched to stays on that session and
 * goes with it (NativeMediaSource). The privacy policy says exactly that
 * (website/privacy on main), so keeping any of it longer means changing the
 * policy first.
 */

import { performance } from 'node:perf_hooks';
import { asRecord, asText } from './utils.js';

/** A page the card can name, as the extension saw it. */
export interface WebPage {
  /** What the card calls the site: its own spelling where its tab's title has it, else its host. */
  name: string;
  /** The host, without www. */
  host: string;
  /**
   * The page, as the card links it: no query, no fragment. Those are where
   * sign-in tokens, share keys and a web app's own state live, and the card
   * is public; a site that names the video in its query (Facebook's
   * watch/?v=) links its section rather than the video, the lesser harm.
   */
  url: string;
  /** The site's front page, which its name on the card opens. */
  home: string;
}

/**
 * How long a report is kept: two hellos and some slack. The extension sends
 * one with each hello (every 30 s) and at once when a tab starts or stops
 * making sound, so a browser that has closed is forgotten within this.
 */
export const TAB_REPORT_MS = 75_000;

/** Tabs kept from one report: nobody plays more at once. */
const MAX_TABS = 10;

/** Browsers kept at once, one per profile with the extension. */
const MAX_REPORTERS = 8;

/**
 * Shortest title that may match inside a longer one. "Episode 5" in
 * "Episode 5 - My Show | Site" is a match; "Live" in every live page's title
 * is not.
 */
const MIN_CONTAINED = 6;

interface Tab {
  /** Normalised for matching (normTitle). */
  title: string;
  page: WebPage;
}

interface Report {
  tabs: Tab[];
  at: number;
  /** What the tabs were, for telling a change from the same report again. */
  key: string;
}

/** Times are performance.now(), the clock the push sources use. */
export class BrowserTabs {
  /** By the extension's per-profile id: two profiles of one browser report separately. */
  private reports = new Map<string, Report>();
  /** Drops the reports of a browser that stopped sending them: closed, or the extension removed. */
  private sweep: ReturnType<typeof setTimeout> | null = null;

  /**
   * Keep a report. True when it changes what a session could be matched to,
   * which is when the backend looks at its sessions again.
   */
  update(raw: unknown, now: number): boolean {
    const d = asRecord(raw);
    const from = asText(d.instance, 64);
    const list = Array.isArray(d.tabs) ? d.tabs.slice(0, MAX_TABS) : [];
    const tabs: Tab[] = [];
    for (const item of list) {
      const t = asRecord(item);
      const title = asText(t.title, 512);
      const page = pageOf(asText(t.url, 2048), title);
      const norm = normTitle(title);
      if (page && norm) tabs.push({ title: norm, page });
    }
    const key = tabs.map(t => `${t.title}\0${t.page.url}`).join('\n');
    const prev = this.reports.get(from);
    const changed = !prev || prev.key !== key || now - prev.at > TAB_REPORT_MS;
    // Re-inserted, so the oldest reporter is the first to go past the cap.
    this.reports.delete(from);
    this.reports.set(from, { tabs, at: now, key });
    while (this.reports.size > MAX_REPORTERS) {
      const oldest = this.reports.keys().next().value;
      if (oldest === undefined) break;
      this.reports.delete(oldest);
    }
    this.prune(now);
    this.armSweep();
    return changed;
  }

  /**
   * The page a session with this title is playing, or null when no tab in a
   * current report has that title.
   *
   * The same title in full first. Then a tab whose title holds the session's,
   * the usual shape when the page publishes a title of its own ("Episode 5"
   * in the tab "Episode 5 - My Show | Site"), then the other way round. The
   * newest report wins a tie.
   */
  find(title: string, now: number): WebPage | null {
    this.prune(now);
    const want = normTitle(title);
    if (!want) return null;
    let best: WebPage | null = null;
    let bestScore = 0;
    for (const report of this.reports.values()) {
      for (const tab of report.tabs) {
        const score = tab.title === want ? 3
          : holds(tab.title, want) ? 2
          : holds(want, tab.title) ? 1
          : 0;
        if (score && score >= bestScore) {
          best = tab.page;
          bestScore = score;
        }
      }
    }
    return best;
  }

  private prune(now: number): void {
    for (const [from, report] of this.reports) {
      if (now - report.at > TAB_REPORT_MS) this.reports.delete(from);
    }
  }

  private armSweep(): void {
    if (this.sweep) clearTimeout(this.sweep);
    this.sweep = setTimeout(() => {
      this.sweep = null;
      this.prune(performance.now());
      if (this.reports.size) this.armSweep();
    }, TAB_REPORT_MS + 1_000);
    this.sweep.unref?.();
  }
}

/**
 * Whether a title holds another as words of its own: "episode 5 - my show"
 * holds "episode 5", "episode 10" does not hold "episode 1", and nothing
 * holds a title shorter than MIN_CONTAINED.
 */
function holds(outer: string, inner: string): boolean {
  if (inner.length < MIN_CONTAINED) return false;
  for (let at = outer.indexOf(inner); at >= 0; at = outer.indexOf(inner, at + 1)) {
    const before = outer[at - 1] ?? ' ';
    const after = outer[at + inner.length] ?? ' ';
    if (!WORD_CHAR.test(before) && !WORD_CHAR.test(after)) return true;
  }
  return false;
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

/**
 * A title without the unread count a site puts in front of it, "(3) " or
 * "(20+) ". It belongs to the user's inbox, not to what is playing, and it
 * changes under the same video.
 */
export function withoutUnreadCount(title: string): string {
  return title.replace(/^\s*\(\d+\+?\)\s*/, '');
}

/**
 * A title as both sides spell it.
 *
 * The session and the tab are two readings of one title, taken moments apart.
 * The unread count moves between them, and Chromium trims the session's copy.
 */
export function normTitle(title: string): string {
  return withoutUnreadCount(title.normalize('NFKC')).toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The page a tab's address names, or null for one the card must not name.
 *
 * A server on the user's own network (an address, a name with no dot, .local,
 * a port) is no site anyone else could open, and naming it would publish the
 * user's network on their profile: a Jellyfin or Plex server is the usual
 * one. Such a tab stays what it was, a tab nobody could name.
 */
export function pageOf(rawUrl: string, title: string): WebPage | null {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password || u.port) return null;
  const hostname = u.hostname.toLowerCase().replace(/\.$/, '');
  if (isPrivateHost(hostname)) return null;
  const host = hostname.replace(/^(?:www\d*|m|mobile)\./, '');
  return {
    name: siteName(host, title),
    host,
    url: `${u.protocol}//${hostname}${u.pathname}`,
    home: `${u.protocol}//${hostname}/`,
  };
}

/** A host that names a machine on the user's own network, or none at all. */
function isPrivateHost(host: string): boolean {
  if (!host.includes('.')) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.startsWith('[')) return true;
  return /\.(?:local|lan|home|internal|intranet|corp|localhost|test|invalid|example|arpa)$/.test(host);
}

/** Second-level suffixes under a country's: the name is the label before them (bbc.co.uk). */
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'or', 'ne', 'go', 'gob']);

/** The label a site is named by: "dailymotion" for dailymotion.com, "bbc" for bbc.co.uk. */
function siteLabel(host: string): string {
  const parts = host.split('.');
  if (parts.length < 2) return '';
  const tld = parts[parts.length - 1];
  const sld = parts[parts.length - 2];
  if (parts.length >= 3 && tld.length === 2 && SECOND_LEVEL.has(sld)) return parts[parts.length - 3];
  return sld;
}

/** Letters and digits only, for comparing a word with a label. */
const bare = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * The site's name as the card prints it.
 *
 * Its own spelling when its tab's title has it, which most do, at the end:
 * "(20+) Facebook", "… | Dailymotion", "… on Vimeo", "…_bilibili". A word
 * counts only when it is the host's own name, so a video called "Kick it"
 * on another site never comes out as Kick. Otherwise the host, which says
 * the same thing less prettily.
 */
export function siteName(host: string, title: string): string {
  const label = bare(siteLabel(host));
  const whole = bare(host);
  if (label) {
    // Spaced dashes split; a dash inside a word ("my-site") does not.
    const words = title.split(/\s+[-–—]\s+|[\s|·•–—:_/\\]+/);
    for (let i = words.length - 1; i >= 0; i--) {
      const word = words[i].replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}+!]+$/gu, '');
      const b = bare(word);
      if (b && (b === label || b === whole)) return word;
    }
  }
  return host;
}

/**
 * The service a page belongs to, for a page on a site the app knows.
 *
 * A tab on one of these is that service, whatever its media session says: the
 * address is better evidence than the metadata detectWebService reads. The
 * extension leaves the pages its own scripts read out of its reports (their
 * switches cover them), so what reaches this is mostly Deezer and Tidal, which
 * have no script, and the addresses those scripts do not cover (m.youtube.com).
 * Matched on the host without www.
 */
const SERVICE_HOSTS: [RegExp, string][] = [
  [/^music\.youtube\.com$/, 'youtube_music'],
  [/(?:^|\.)youtube\.com$|^youtu\.be$/, 'youtube'],
  [/^open\.spotify\.com$/, 'spotify'],
  [/(?:^|\.)soundcloud\.com$/, 'soundcloud'],
  [/(?:^|\.)bandcamp\.com$/, 'bandcamp'],
  [/^music\.apple\.com$/, 'apple_music'],
  [/^music\.amazon\.[a-z.]{2,6}$/, 'amazon_music'],
  [/(?:^|\.)deezer\.com$/, 'deezer'],
  [/(?:^|\.)tidal\.com$/, 'tidal'],
  [/(?:^|\.)twitch\.tv$/, 'twitch'],
  [/(?:^|\.)kick\.com$/, 'kick'],
  [/(?:^|\.)primevideo\.com$/, 'prime_video'],
  [/(?:^|\.)netflix\.com$/, 'netflix'],
  [/(?:^|\.)disneyplus\.com$/, 'disney_plus'],
  [/(?:^|\.)paramountplus\.com$/, 'paramount_plus'],
  [/^tv\.apple\.com$/, 'apple_tv'],
  [/(?:^|\.)crave\.ca$/, 'crave'],
  [/(?:^|\.)crunchyroll\.com$/, 'crunchyroll'],
];

/** Amazon's own sites play Prime Video under /gp/video/; the rest of a store is no film site. */
const RE_AMAZON_VIDEO = /^https?:\/\/(?:www\.)?amazon\.[a-z.]{2,6}\/(?:[^/]+\/){0,2}gp\/video\//;

export function serviceOfPage(page: WebPage): string | null {
  for (const [re, service] of SERVICE_HOSTS) {
    if (re.test(page.host)) return service;
  }
  return RE_AMAZON_VIDEO.test(page.url) ? 'prime_video' : null;
}
