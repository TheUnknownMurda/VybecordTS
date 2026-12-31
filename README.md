<div align="center">

# Vybecord

**Discord Rich Presence for whatever is playing on your Windows PC, with synced lyrics updating line by line.**

[![Latest release](https://img.shields.io/github/v/release/TheUnknownMurda/VybecordTS?label=release)](https://github.com/TheUnknownMurda/VybecordTS/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/TheUnknownMurda/VybecordTS/total)](https://github.com/TheUnknownMurda/VybecordTS/releases)
[![License: MIT](https://img.shields.io/github/license/TheUnknownMurda/VybecordTS)](LICENSE)
![Platform: Windows 10 1809+ x64](https://img.shields.io/badge/platform-Windows%2010%201809%2B%20x64-0078D6)
![Electron 41](https://img.shields.io/badge/Electron-41-47848F)

[Website](https://theunknownmurda.github.io/VybecordTS/) ·
[Download](https://github.com/TheUnknownMurda/VybecordTS/releases/latest) ·
[User guide](USER_GUIDE.md) ·
[Guide utilisateur (FR)](GUIDE_UTILISATEUR.md) ·
[Release notes](RELEASE_NOTES.md) ·
[Discord server](https://discord.gg/Bn7YnY2Dn2) ·
[Report a bug](https://github.com/TheUnknownMurda/VybecordTS/issues)

</div>

---

Vybecord is a Windows desktop app (Electron + TypeScript). It reads the Windows media session (the same source the volume-key overlay uses), finds synced lyrics for the track, and publishes the track and the current lyric line to your Discord profile. It works with Spotify, browser tabs, VLC, foobar2000 and any other player that appears in that overlay, with nothing to configure. An optional Spicetify extension and an optional browser extension add details that Windows does not report.

## Table of contents

- [Features](#features)
- [How it works](#how-it-works)
- [Requirements](#requirements)
- [Installation](#installation)
- [Usage](#usage)
- [Configuration](#configuration)
- [Privacy and network access](#privacy-and-network-access)
- [Interfaces](#interfaces)
- [Development](#development)
- [Testing](#testing)
- [Contributing](#contributing)
- [Troubleshooting](#troubleshooting)
- [Migrating from VybecordTS 1.x](#migrating-from-vybecordts-1x)
- [Roadmap](#roadmap)
- [License](#license)
- [Credits](#credits)
- [Support](#support)

## Features

**Detection**

- **No setup.** Native detection through the Windows media session API. Anything that publishes to it is picked up: Spotify, Apple Music, Deezer, Tidal, Amazon Music, VLC, foobar2000, MusicBee, AIMP, Winamp, MediaMonkey, and media playing in Chrome, Edge, Firefox, Brave, Opera, Vivaldi or Zen.
- **Event-driven.** Track changes come in as events. Between the player's infrequent position updates, the playback position is extrapolated, and it is resynchronised every 3 seconds.
- **Player picker.** When several things are playing, a ranking decides which one wins. You can also pin a specific player, and each platform has its own on/off switch.
- **Spotify ad filter.** Your status clears during ad breaks so the advertiser isn't shown on your profile.
- **Optional Spicetify extension.** Track changes arrive the moment they happen, with exact progress, every artist, playlist context, CDN artwork, and Spotify's own timed lyrics. The app installs it for you from Settings.
- **Or Spotify's API, without Spicetify.** With Spotify Premium, sign in with a Spotify app of your own and get the same details (every artist, playlist, real cover, shuffle and repeat, exact position) on any device you play on. Only Spotify's own lyrics stay Spicetify-only.
- **Optional browser extension** for Chrome, Edge, Brave, Opera, Vivaldi and Firefox. It identifies the site (Spotify Web, YouTube, YouTube Music, SoundCloud, Bandcamp, Amazon Music, Twitch, Kick, Prime Video, Netflix, Disney+, Paramount+, Apple TV, Crave, Crunchyroll) and adds the canonical link, the exact position and live-stream uptime. On any other site, it tells the app which site a tab making sound is on, so the card can name it.

**Discord presence**

- The current lyric line goes on the card, with the next line under it. The cover tooltip shows the title, artist, album and playlist.
- **Up to five presence cards at once.** For example: Spotify on card 1, a YouTube video on card 2, a Twitch stream on card 3. Each card has its own lyrics switch and can be pinned to its own player.
- **A Discord application per platform**, so the card header reads *Spotify*, *YouTube*, *SoundCloud*, *Apple Music*, *Amazon Music*, *Twitch*, *Kick*, *Prime Video*, *Netflix*, *Disney+*, *Paramount+*, *Apple TV*, *Crave* or *Crunchyroll*. Kick and Twitch have five each and YouTube three, so several streams of one site each keep its logo. Twenty-five applications are built in, far more than the five cards the app can show.
- **Customisable card, edited where it stands.** You choose the activity type (Listening / Playing / Watching / Competing, per presence when there are several), what the one-line status shows (including a custom template), the small-icon style (including one that matches the cover's colour), and one custom button. Click a part of the card on **Now playing** to change it there, or use **Settings**. The title, artist and cover are clickable. The cover opens the album on Spotify and Apple Music, the song on SoundCloud, the video on YouTube, the film's or the show's page on Prime Video, the page you watch on for the other film sites, and the category of the stream on Twitch and Kick (Just Chatting, the game…), while the picture itself stays the channel's.
- **Cover art.** The player's own cover (Spotify, Apple Music, or a local file's) is published to Vybecord's cover store so Discord shows exactly that one (a switch in Settings). Only when there is none, the cover is looked up on Deezer, with the iTunes Search API as fallback.
- **YouTube Shorts** (with the browser extension) get a card of their own: *[Shorts]* before the title and the title's hashtags at its end, the channel, which opens the channel's page, the upright picture, *YouTube Shorts* as the third line and the Short's own progress bar, from its start to its end, starting over with every loop. A Short says *Watching*, or *Listening to* if **Activity type for Shorts** is set so. Shorts stay out of the history, **Activity** and Last.fm.
- **Prime Video** (with the browser extension, on primevideo.com or an Amazon site) gets its own card under the *Prime Video* application: the film or the show, the episode as *S1 E3 · Name*, the poster when the page names it (Prime Video's logo otherwise), the progress bar, and a **Watch on Prime Video** button to the title's page. It says *Watching*, or *Listening to* if **Activity type for films and series** is set so. Films and episodes stay out of the history, **Activity** and Last.fm, and nothing is looked up for them.
- **Netflix** (with the browser extension, on netflix.com) gets the same kind of card under the *Netflix* application: the film or the show, the episode as *E3 · Name* (*S1 E3 · Name* when the player names the season), Netflix's logo (the watch page names no poster), the progress bar, and a **Watch on Netflix** button to the watch page. It says *Watching*, or *Listening to* if **Activity type for films and series** is set so. Nobody on the project has a Netflix account: the extension's script is written from what others have published about the player, and has not yet been tried on the real one (see *Netflix subtitles* under [Lyrics](#lyrics)).
- **Disney+, Paramount+, Apple TV, Crave and Crunchyroll** (with the browser extension, on disneyplus.com, paramountplus.com, tv.apple.com, crave.ca and crunchyroll.com) get the same kind of card: the film or the show, the episode as *S1 E3 · Name*, the poster when the page names one (the site's logo otherwise), the progress bar, and a **Watch on …** button to the page you watch on. Each has its Discord application, and its logo as the badge on the picture. The Windows apps of Apple TV, Disney+, Crunchyroll and Paramount+ are named too, where the app was taken for Apple Music or for nothing at all. None of the five scripts has been tried on the real site yet (see *Subtitles on the other film sites* under [Lyrics](#lyrics)).
- **Amazon Music's web player** (with the browser extension, on music.amazon.com and the other countries' Amazon Music sites) is read like SoundCloud's: the song, the artist, the album and its cover, the exact position, and links to the artist and the album. Without the extension, the tab was taken for Spotify. The desktop app is detected as before, and both now have their own switch, **Settings → Detection → Amazon Music**.
- **Any other site, and players with no Discord application of their own,** go up under the *Vybecord* application, with Vybecord's V as the badge on the picture. With the browser extension, a tab on a site it has no script for (Facebook, Dailymotion, Vimeo…) shows the site's name where the artist goes, and an **Open on …** button to the page; the title opens the page and the site's name its front page. Without it, Windows can't say which site a tab is on, and the card shows the browser's name there (*Edge*, *Chrome*…) when the page names no artist: such a tab used to be shown as YouTube, with a YouTube search behind its button. Deezer, Tidal, Bandcamp and the desktop players (VLC, foobar2000, MusicBee…) keep their artist, and wear the V too. A site on your own network (an address, a name without a dot, `.local`, a port: a Jellyfin or Plex server, say) is never named.
- **Away-aware.** The presence goes down when your machine has been idle long enough for Discord to mark you Idle (10 minutes by default), and comes back on the first key press.

**Lyrics**

- **Several sources, tried in order:** your own library, then Spotify's lyrics (with Spicetify), then an offline LRCLIB dump, then LRCLIB, Netease and Musixmatch in parallel, then an LRCLIB fuzzy search, then YouTube captions. When there are no synced lyrics, a plain-text version (from LRCLIB or Genius) is shown in the window.
- **On Discord, or in the window only.** Each card's lyrics show in Vybecord and on Discord, in Vybecord only (the card keeps the title and artist), or nowhere. One click on **Lyrics** on **Now playing** goes from one to the next.
- **Lyrics library.** Paste timed `.lrc` lyrics or untimed text, then time it with the built-in *Sync while playing* tool. You can edit and delete entries and search an offline LRCLIB dump.
- **Share with a friend.** Export your library to one file, and import a friend's into yours: songs you have keep your lyrics unless you pick theirs, and nothing of yours is deleted.
- **Share on LRCLIB.** Publish entries of your library to [LRCLIB](https://lrclib.net), the public lyrics database LRCGET and many players read from, one at a time or several at once, after seeing exactly what goes and what LRCLIB already has.
- **Corrections.** Mark a wrong match so it is never used for that track again. Timing offsets are saved per track.
- **Kick captions.** On a live Kick channel or a past broadcast, with captions on in Kick's player, what is said shows on the card as lyrics (needs the browser extension).
- **Film subtitles.** With subtitles on in the player of Prime Video, Netflix, Disney+, Paramount+, Apple TV, Crave or Crunchyroll, they show on the card as lyrics, as the player shows them, wherever the player writes them as text (needs the browser extension).
- **YouTube Shorts** are never looked up as songs, only given their own captions (needs the browser extension).
- **Translation** into 16 languages, in the window and optionally on Discord. **Romanisation** of Japanese (kanji included), Korean, Chinese, Cyrillic, Greek, Thai, Arabic, Devanagari, Georgian and Armenian.

**App**

- Frameless window with dark and light themes, in the accent colour of your choice (**Settings → App & window → Accent colour**: eight swatches or any colour), which also tints the background and its glow. Emerald, the default, keeps the original neutral background. The app runs in the system tray, so closing the window doesn't stop the presence.
- Listening history (up to 10,000 plays) shown on the **Activity** page over 7 days, 30 days, 12 months or all time: time listened per day, top artists and tracks, and the full log.
  It counts all your music or one platform at a time, with each platform's share, the change against the period before, the hours of the week you listen, records and streaks, top albums and the artists new to you. Twitch and Kick have a view of their own: channels, categories and sittings.
- Optional Last.fm scrobbling, with a queue for scrobbles made while offline.
- Automatic updates from GitHub Releases. They install when you quit the app.

## How it works

```
Windows media session (WinRT) ──► media worker thread ──► NativeMediaSource ──┐
Spicetify extension (inside Spotify) ──┐                                       │
Browser extension (content scripts) ───┴──► 127.0.0.1:8888 push server ───────┤
Spotify Web API (your own app, optional) ──► polled with your sign-in ────────┤
                                                                               ▼
                                                                    VybecordBackend
                                                     ranks every source, assigns up to five
                                                     presence slots, fetches lyrics and covers
                                                                               │
                              ┌────────────────────────────────────────────────┤
                              ▼                                                ▼
                 LyricsEngine (one per slot)                         Electron window (IPC)
                 schedules each lyric line
                              │
                              ▼
               Discord IPC pipe (one socket per Discord application)
```

- The WinRT addon runs on a **worker thread**. Electron's main thread is a single-threaded COM apartment, and in that apartment the media-session calls never return.
- **Position is extrapolated, not polled.** Players publish their position only every few seconds (Spotify about every 4.5 s). Each update becomes an *anchor* (a position plus a monotonic timestamp). The position is projected forward from the anchor and resynchronised every 3 s. The anchor only moves when the player reports a value it hasn't reported before. The same reading corrects the song, should the app have missed a change of it.
- **The extensions talk to the app over loopback** (`127.0.0.1:8888`), and only extension origins are accepted. See [Extension push endpoint](#extension-push-endpoint).
- **Spotify's API is read into the same shape as the Spicetify extension's push**, through the same code, so a song keeps its identity when one hands over to the other. It stands by while Spicetify reports.
- **Lyrics are scheduled, not polled.** The engine sets a timer for the exact moment the next line starts, compensates for measured Discord IPC latency, and recalibrates when the player reports a seek.

## Requirements

| Requirement | Why |
| --- | --- |
| **Windows 10 version 1809 (build 17763) or later, x64** | The media session API does not exist before 1809. The installer is x64 only. |
| **Discord desktop app, running** | Rich Presence goes through Discord's local IPC pipe, which the web version of Discord doesn't have. |
| **Activity sharing enabled in Discord** | Discord only shows the activity if it is allowed under *User Settings → Activity Privacy*. |

Nothing else is needed. [yt-dlp](https://github.com/yt-dlp/yt-dlp) (used for YouTube captions) and the Japanese dictionary for romanisation come with the installer.

The following are optional:

- [Spicetify](https://spicetify.app/), for the Spotify integration.
- A Chromium-based browser (Chrome, Edge, Brave, Opera, Vivaldi, Arc) or Firefox 140+ (or a fork such as Zen or LibreWolf), for the browser extension.
- About 40 GB to download an LRCLIB dump, and well over 100 GB of disk space once it is unpacked.
- A Last.fm API account, for scrobbling.

## Installation

### 1. Install the app

1. Download `Vybecord-<version>-setup.exe` from the [latest release](https://github.com/TheUnknownMurda/VybecordTS/releases/latest).
2. Run it. The installer asks whether to install for you only (the default, in `%LOCALAPPDATA%\Programs\Vybecord`) or for all users, lets you change the folder, and creates Start menu and desktop shortcuts.
3. Start Vybecord and play some music. The presence shows up on its own.

> **SmartScreen warning?** The installer is not code-signed. Click **More info → Run anyway**.

Your settings and data are stored in `%APPDATA%\Vybecord`. See [Data folder](#data-folder).

### 2. Optional: Spotify via Spicetify

Windows reports little about Spotify beyond the title and artist. [Spicetify](https://spicetify.app/) runs code inside the Spotify client. Vybecord's Spicetify extension ([`spicetify-extension/vybecord.js`](spicetify-extension/vybecord.js)) uses that access to report track changes the moment they happen, along with exact progress, every artist, playlist context, the album-art CDN URL, and **Spotify's own line-synced lyrics**.

1. Install the Spicetify CLI yourself, using its official PowerShell installer. Vybecord won't run a script downloaded from the internet for you, so read it before you run it:

   ```powershell
   iwr -useb https://raw.githubusercontent.com/spicetify/cli/main/install.ps1 | iex
   ```

2. In Vybecord, open **Settings → Integrations → Spotify** and click **Set up automatically**. It copies `vybecord.js` into `%APPDATA%\spicetify\Extensions`, runs `spicetify config extensions vybecord.js`, then runs `spicetify apply`. **Spotify closes and reopens.**
3. Once Spotify is running, the card shows **Connected**.

After an app update, the card may show **Update needed**. Spotify keeps running the old copy of the extension until you click **Run setup again**.

The equivalent manual commands, after copying the file into the Extensions folder:

```powershell
spicetify config extensions vybecord.js
spicetify apply
```

The extension also adds a Vybecord entry to the Spicetify Marketplace's *Installed* tab.

### 3. Optional: Spotify through Spotify's API (no Spicetify)

If you would rather not patch Spotify with Spicetify, Vybecord can read Spotify through the [Spotify Web API](https://developer.spotify.com/documentation/web-api) instead, signed in with a Spotify app of your own. You get the same details as with Spicetify: every artist, the playlist you are in, the real cover, shuffle and repeat, and the exact position, on whatever device the account is playing (the desktop app, the web player, a phone or a speaker). What you don't get is Spotify's own lyrics: the Web API has none, so lyrics come from the other sources, and a track change is noticed within a few seconds rather than instantly.

**You need Spotify Premium.** Since March 2026, Spotify only runs an app in development mode while its owner has Premium, and for up to five accounts. You are the owner and the only account it needs.

1. On the [Spotify developer dashboard](https://developer.spotify.com/dashboard), create an app. Any name and description will do. Where it asks which APIs you plan to use, tick **Web API**.
2. In the app's settings, add this **Redirect URI**, exactly: `http://127.0.0.1:8889/callback` (Spotify refuses `localhost`, and port 8888 is the extensions' endpoint).
3. Copy the app's **Client ID** (there is no secret to copy: the sign-in uses PKCE) and paste it in **Settings → Integrations → Spotify → Spotify without Spicetify**.
4. Click **Sign in with Spotify** and approve the page that opens in your browser. It only asks to see what you are playing.

The card then shows the account and the device it is playing on. While the Spicetify extension is reporting, the API stands by: Spicetify says the same things sooner, along with Spotify's lyrics. Spotify ends the sign-in six months after you signed in (refreshing does not extend it), so the card warns you two weeks before; sign in again then. **Sign out** forgets the sign-in on this PC. To revoke the app's access on Spotify's side too, use **Manage access on Spotify** ([spotify.com/account/apps](https://www.spotify.com/account/apps/)).

The sign-in listens on `127.0.0.1:8889` only while it waits for Spotify's answer, five minutes at most. The playback is read every 3 seconds while a song plays (and right at its expected end), every 5 seconds while paused and every 10 seconds when nothing is playing. When Windows has a Spotify media session, a change there triggers an immediate read.

### 4. Optional: browser extension

Windows reports *what* is playing in a browser, but not *which site* it's on: a SoundCloud tab and a YouTube tab both show up as just "the browser". The extension in [`extension/`](extension/) reads the page instead. It supports Spotify Web, YouTube (Shorts included) and YouTube Music, SoundCloud, Bandcamp, Amazon Music, Twitch, Kick, Prime Video, Netflix, Disney+, Paramount+, Apple TV (tv.apple.com), Crave and Crunchyroll, and adds the site, the canonical link, the exact position (read from the page's own media element), the live-stream start time and, on Kick and the film sites, the player's captions and subtitles. On any other site, it sends the app the address (without what follows `?` or `#`) and title of each tab making sound, never a private window's, so the card can name the site and link the page. That needs the `tabs` permission, which the browser describes as *Read your browsing history* when you install the extension. A site with a script of its own is left to that script and its switch. The app keeps nothing of it (see [Privacy and network access](#privacy-and-network-access)). The extension isn't published on any browser store, so you load it manually.

**Chrome, Edge, Brave, Opera, Vivaldi**

1. Get the extension folder in one of these ways:
   - in Vybecord: **Settings → Integrations → Browser extension → Open the extension folder** (this is the copy that ships with the app), or
   - download `vybecord-extension-<version>.zip` from the [latest release](https://github.com/TheUnknownMurda/VybecordTS/releases/latest) and unzip it.
2. Open your browser's extensions page (`chrome://extensions`, `edge://extensions`, `brave://extensions`, `opera://extensions` or `vivaldi://extensions`). Browsers don't let other apps open these pages, so Settings gives you a button that copies the address.
3. Turn on **Developer mode**, click **Load unpacked**, and select the folder.

**Firefox 140+** (and forks such as Zen, LibreWolf, Waterfox, Floorp)

1. Download `vybecord-extension-<version>-firefox.zip` from the [latest release](https://github.com/TheUnknownMurda/VybecordTS/releases/latest).
2. Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on** and select the zip.

Firefox removes temporary add-ons when it closes. Use the `-firefox.zip` package, not the unpacked folder: the folder's manifest declares a Manifest V3 service worker, and Firefox doesn't run those.

**Safari** isn't supported: there is no Safari for Windows, and Vybecord runs only on Windows.

The extension's toolbar icon opens its options, where each site has its own switch (all are on by default). **Other sites** stops the addresses of other tabs from being sent, and takes the site off a card already showing it. The app listens for the extension only while **Settings → Integrations → Browser extension → Accept data from the extension** is on (the default).

Once it is loaded, that card shows **Connected** within half a minute, with nothing playing: the extension checks in with the app every 30 seconds. It also says which version is running, what it is sending right now and which sites are switched off in its options. Right after Vybecord starts, it says **Checking…** until the first check-in. When an update of Vybecord brings a newer extension, it says **Update needed** until you click the reload arrow on Vybecord in your browser's extensions page. An extension older than 2.5.0 doesn't check in, and shows as connected only while something plays on a supported site.

### 5. Optional: offline LRCLIB lyrics dump

[LRCLIB](https://lrclib.net) publishes its full database. With a local copy, lyrics lookups take about a millisecond and work offline, and the database can be searched under **Lyrics → LRCLIB dump**.

1. Download the newest `.sqlite3.gz` from <https://lrclib.net/db-dumps> (about 40 GB).
2. Unpack it with 7-Zip or any gzip tool. You get a single `.sqlite3` file, well over 100 GB.
3. Then either:
   - move it to `%APPDATA%\Vybecord\LRCLIB Dump\`. Any file name works, because the largest SQLite file in that folder is used (`lrclib-dump.sqlite3` is the expected name). **Lyrics → LRCLIB dump → Open the dump folder** opens the folder for you. Or:
   - leave it where it is and paste its full path into **Settings → Lyrics & translation → LRCLIB dump path**. Paths copied from Explorer with surrounding quotes are accepted.
4. **Restart Vybecord.** The dump is only opened at startup.

Queries against the dump run on their own worker thread, so even a 100 GB+ file never freezes the window or the presence.

### Updates

Packaged builds check GitHub Releases 5 seconds after launch and then every 6 hours. When an update is available, it is downloaded in the background and installed the next time you quit. A banner in the window, and **Settings → App & window → Updates**, let you restart into it right away. Updates are turned off when running from source.

The first time the window opens on a new version, **What's new** lists its highlights, with a link to the full release notes. It shows once (closing it records the version in `whats_new_seen`), every version you skipped included, and **Settings → About → What's new** shows it again. A fresh install, with no listening history yet, skips it. The highlights are written into the app (`ui/src/whats-new.js`), so they show offline; a release with nothing worth announcing has no entry and no dialog.

### Uninstall

Uninstall *Vybecord* from **Windows Settings → Apps**. Your data in `%APPDATA%\Vybecord` is not removed. Delete that folder yourself to remove it. If you installed the Spicetify extension, remove it with:

```powershell
spicetify config extensions vybecord.js-
spicetify apply
```

## Usage

### First launch and the tray

The first time, Vybecord opens on **Help & setup**: a checklist that ticks itself off once the Discord app is open and something is playing, followed by the optional add-ons. After that it opens on **Now playing**. People upgrading with listening history already recorded skip the checklist; it stays at the bottom of the sidebar.

Vybecord connects to Discord in the background. The bottom of the sidebar shows two status lines: whether **Discord** is connected (and, when it is, whether your status is live or why it is hidden), and whether media is being **detected** (and from which source).

Closing the window hides it to the notification area, and the presence keeps running. Click the tray icon to bring the window back. Right-click it and choose **Quit**, or press **Ctrl+Q** in the window, to exit for good. The same menu shows presence 1's song while it plays, opens any page of the sidebar (**Go to**), and switches `rpc_enabled` (**Show on Discord**), `show_lyrics` and `rpc_show_lyrics` (**Lyrics**: **In Vybecord and on Discord**, **In Vybecord only** or **Off**, one submenu per presence in play when there are several), `rpc_translate_lyrics`, `presence_count` (**Presences**), the `detect_*` switches of Settings → Detection (**Detection**), `rpc_only_when_playing`, `rpc_hide_when_away`, `filter_spotify_ads` and `launch_on_startup`; the item above **Quit** checks for an update, or restarts to install one that is ready.

### The window

| Key | Page | What it does |
| --- | --- | --- |
| `1` | **Now playing** | A mirror: **On your screen** on the left, **On Discord** on the right, and between them the switches that decide what crosses over. **On your screen** is the track: its cover, title, artist and album, the player it comes from, whether it is paused (a paused song stays on the card, its bar stopped where it paused, for as long as its player holds it paused and that presence would show it again on Play: closing the player takes it off, and so does switching its platform's detection off or pinning the presence to another player, until that is undone) or live, chips for shuffle, repeat, a local file or being away, and the progress bar. Under it, the scrolling lyrics, or, for lyrics found without timings, the words as plain text to scroll, marked **Words only** (the timing row and **Copy .lrc** step aside for them). Above the lyrics, **Big lyrics** fills the window with them, Spotify style (large lines on the cover's colour, following the song; **Esc** closes it), **Full lyrics** lists every line with its timestamp, and **Copy .lrc** copies them. Under them you can adjust the timing offset and report wrong lyrics. In the middle, each switch has an arrow toward the side it changes: **Visible** (`rpc_enabled`), **Lyrics** (the shown card's `show_lyrics` and `rpc_show_lyrics` keys: each click moves it from both sides, to this window only, where it reads ← Lyrics and the card shows the title and artist, to off), **Romanise** (Discord only), **Translate** toward the window and **Translate** toward Discord, with the language, then **Hide on Discord when** **Paused**, **Away** or a **Spotify ad** plays. **On Discord** draws every card in play as Discord does: the shown one whole, the others small (click one to show it on the left), **+ Add a card**, and × on the last one to use one fewer. The shown card carries the **Source** menu, which lists every media session Windows reports and pins the card to one, or puts it back on **Automatic**. Click any part of that card, or **Customize**, and a bubble beside it holds the settings behind that part: the activity type and the status line, lyrics or the title on the two lines (the title keeps the lyrics in the window), romanisation and translation on Discord, naming the playlist, the small icon, publishing the cover, and your button. **Why?** lists what stands between the song and the card (Discord closed, the presence off, an ad, a pause, a pin, being away, lyrics switched off, kept in the window, or not found), each with a button that fixes it. |
| `2` | **Lyrics** | Your lyrics library, with three tabs: **My lyrics**, **Blocked** (lyrics you marked as wrong) and **LRCLIB dump**. **Add lyrics** opens the import form. In **My lyrics**, **Export** and **Import**, next to the search box, share the library with a friend as a file, and entries can be published to LRCLIB. |
| `3` | **Activity** | Your listening over **7 days**, **30 days** (both counting today), **12 months** (counting this one) or **All time**. A row of chips picks what is counted: **All music**, every music platform together, or one platform alone; under **Live**, Twitch or Kick, which never count in the music totals. Four tiles give time listened, tracks played (and how many different), artists (and how many are new, or the top one) and the daily average (and on how many days you listened), with the change against the period before as soon as the history goes back that far. The chart shows listening time per day, or per month over 12 months and all time; hovering a bar splits it by platform. **By platform** gives each platform's share of the music time and its change, and a click on a row filters the page on it. **When you listen** folds the range onto one week, hour by hour. **Highlights** has the busiest day, the longest session (no gap over 10 minutes between plays), the longest and current streaks, the peak hour, the time of day and the average play. Then top artists, tracks and albums (**See all** lists up to 50), **New to you**, the artists first heard in the range (shown once the history starts at least a week before it), and recently played. On Twitch or Kick the tiles count time watched, channels and sittings, and top channels and categories replace artists and tracks. **See all** under recently played opens the full log of what is picked, with the time actually listened for each play. One play counts for 4 hours at most, so an entry an older version left running overnight cannot top the charts. The page refreshes itself when a track changes. Dates are in English, on the 12- or 24-hour clock of the system's language. |
| `4` | **Settings** | Six categories: **Discord presence**, **Lyrics & translation**, **Detection**, **Integrations** (browser extension, Spotify through Spicetify or through your own Spotify app, Last.fm, cover images), **App & window**, and **About**. A search box filters every setting. Changes apply immediately. |
| | **Help & setup** | The setup checklist, at the bottom of the sidebar. |

The number keys don't change pages while a text field has focus. **Report a problem**, the **Discord server** and **Quit** are under **Settings → About**.

### Choosing what is announced

When several players are active, the highest-ranked one wins:

| Rank | Source |
| --- | --- |
| Highest | Anything reported by the Spicetify or browser extension (or by Spotify's API, when you signed in with your own app), in this order: Spotify, YouTube / YouTube Music, SoundCloud, Bandcamp and Amazon Music (tied), the film sites (tied), Kick, Twitch |
| 10 | Spotify |
| 9 | Apple Music, Deezer, Tidal |
| 8 | Amazon Music |
| 7 | SoundCloud, Bandcamp, YouTube Music (identified browser tab) |
| 6 | YouTube, Twitch, Kick, Prime Video, Netflix, Disney+, Paramount+, Apple TV, Crave, Crunchyroll (identified browser tab or Windows app) |
| 5 | VLC, foobar2000, MusicBee, AIMP, Winamp, MediaMonkey |
| 1 | Any other app, or a browser tab whose site could not be identified |
| Lowest | A Twitch or Kick channel that is offline: it only takes a card nothing else wants, and none at all with **Offline channels** off in Settings → Detection |

Windows Media Player (both the classic and the new app), Groove Music, Movies & TV and the Microsoft Store SoundCloud app are never announced. That SoundCloud app reports no position or duration, so use SoundCloud in a browser with the extension instead.

- **Pinning.** On **Now playing**, pick a player in the **Source** menu to pin it. While a pin is active, only that player is announced, even over the extensions. Pick **Automatic** to go back to ranking. A pinned player is announced even if its platform's switch is off.
- **Detection switches** are under **Settings → Detection → Players**. If you turn off **Detect everything**, only dedicated music apps are announced: Spotify, Apple Music, Deezer, Tidal and Amazon Music.

### Several presences

**Settings → Discord presence → Several presences → Presences at once** goes from 1 to 5. The highest-ranked source goes on presence 1, the next one on presence 2, and so on. Two tabs on the same site count separately, so four Twitch streams take four cards.

- **Lyrics on presence N** chooses which cards show lyrics, and which keep them in Vybecord only (in the window when that card is on screen, not on Discord).
- **Activity type on presence N** gives each card its own verb: Listening for the song, Watching for the stream. Presences 2 to 5 follow presence 1 until you change them.
- **Now playing** shows every card on its **On Discord** side. Click a small one to show its lyrics on the left and draw it whole; its **Source** menu then pins that presence to a player, and its parts open its settings.
- The listening history (and so **Activity**) and Last.fm only follow **presence 1**.
- **The cards can swap places on the profile.** Discord sorts a user's cards by type first (Competing, then Playing, then Listening and Watching together), then puts the card that changed last on top, so two cards with lyrics can trade places at each line. Vybecord cannot hold the order, and the window warns when lyrics go on a second card. Tried and dropped on 2026-11-13, each watched from another account: a fixed `created_at` per card (Discord stamps its own), and re-sending the upper card after each change of the lower one, unchanged, with its start moved by 1 ms, or with its hover text changed.

Discord shows one card per application. Each card publishes under its platform's own application (a platform can have several, see `PLATFORM_DISCORD_APP_IDS` in `src/backend.ts`). When they are all in use by higher cards, the card borrows another one: first the default Vybecord application, then any built-in platform application nobody is using. The card header still names the real platform, but Discord's **Active Now** list shows the borrowed application's own icon next to the card, so a Kick card on Spotify's application wears the Spotify logo there. That is why a card moves back up as soon as a better application is free: its platform's own, or else the default one. It never moves between two applications of the same rank, since each move takes it off Discord for a moment. Kick and Twitch have five applications each (one per card) and YouTube three, so five Kick streams all show the Kick logo. Twenty-five applications for at most five cards means one is always free, so there is nothing to set up. If no application is free anyway, the card stays off Discord (it still shows in the window) and the log says why.

### Lyrics

**Sources, first match wins:**

1. **Your library**: lyrics you added under **Lyrics → Add lyrics** or fixed. These always win.
2. **Spotify's own lyrics**, only with the Spicetify extension and only when Spotify has line-synced lyrics for the track. Many tracks have none and go on to the next source.
3. **Local LRCLIB dump**, if one is loaded.
4. **Online race**: LRCLIB, Netease Cloud Music and Musixmatch are queried in parallel, and the first valid answer wins.
5. **LRCLIB fuzzy search**, with scoring.
6. **YouTube captions**, only for YouTube and browser tabs whose site is unknown (not a tab the browser extension saw on another site), and only when everything above found nothing.

If none of these finds synced lyrics, plain lyrics (LRCLIB, then Genius) are shown in the window only, marked **Words only**, never on Discord. Live streams are never looked up, and neither are films and episodes on the film sites. A YouTube Short (with the browser extension) only gets steps 1 and 6: its title is not a song's name, and a song under it is a few seconds from the middle, which a song's timings would not follow.

**Kick captions.** A Kick stream has no lyrics to look up, but with captions (**CC**) on in Kick's player the extension reports what the caption overlay says, live or on a past broadcast, and the app turns that into lines (`src/core/live-captions.ts`) and shows them as the lyrics, marked **Live captions** (**Captions** on a past broadcast): the line before on top and, under it, the line being said, which grows as the player shows each word and is put right in place when Kick corrects a word. In the **Now playing** window that happens as the player shows them (usually within a second); the Discord card changes at most once every four seconds, because Discord shows no more than five changes per twenty seconds on a profile (see *Discord's refresh limit* below), and each change picks up where the last one left off, so a line said between two changes still gets its turn on the card. The card falls behind for a moment when people talk fast, and skips ahead if it gets more than 12 seconds behind. The overlay is a window of the last words heard, rewritten as the recognition changes its mind, so the reports are stitched back into one transcript and the last few words stay open to correction until a later report confirms them. A line ends when it is full, at a pause, or when the captions clear; with translation on, a line is translated once it has ended. Both of Kick's kinds work, captions carried by the stream and Chrome's on-device recognition. After 25 seconds with nothing said, the card goes back to the stream's title, and the next line comes back on its own rather than under one said before the quiet. A past broadcast's captions are read off the player too, not looked up by position: skipping through the video starts the lines over from where it lands, and playing on after a pause does not put back lines said more than 25 seconds before. When people talk fast, Kick's own two-line display skips lines it has no room for (about a tenth of the words, on a real broadcast's captions), and those never reach the app either.

**Prime Video subtitles.** A film or an episode has no lyrics to look up either, but with subtitles on in Prime Video's player the extension reports the rows on screen each time they change (it looks four times a second), and the app shows them as the lyrics, marked **Subtitles** (`src/core/subtitle-lines.ts`). Each row is a line: a subtitle of two rows fills the card, as it fills the bottom of the screen, and one of a single row goes under the row before it. The rows are read off the player, so they are the language picked there, in step with the picture, and nothing is fetched from Amazon; with subtitles off, nothing is read. Skipping through starts the lines over, the next episode starts its own, and after 25 seconds with nothing said the card goes back to the title. The player's markup is not documented: the class names the extension reads (`atvwebplayersdk-…`) are the ones other extensions read, and a redesign of the player would stop the card until they are updated.

**Netflix subtitles.** The same on Netflix, read off its player the same way (`extension/src/sites/netflix.js`), four times a second, with nothing fetched from Netflix. The card is kept by the id in the watch page's address (`/watch/<id>`, one per film or episode), so a title line that shows late, or the episode's name arriving after the series', does not start the lines over. The title line only shows with the player's controls, so it is remembered for as long as the tab stays on that film or episode; when the player moves on to the next episode by itself, the card names the series alone until the controls next show. During an ad the card goes, as for a pause, and nothing the ad shows is read. Subtitles Netflix draws as pictures (Japanese, Chinese, Arabic and others) have no text to read. **Not yet tried on the real player:** nobody on the project has a Netflix account. The names the script reads (`.watch-video`, `.player-timedtext`, `[data-uia="video-title"]`, `[data-uia="ads-info-container"]`) come from others' published code and notes (Firefox's own picture-in-picture support for Netflix among them), and every lookup has a fallback; if the card does not show, the script needs updating against the real page.

**Subtitles on the other film sites.** Disney+, Paramount+, Apple TV, Crave and Crunchyroll are read by one script (`extension/src/film-page.js`), with a file per site saying how its player is drawn (`extension/src/sites/disneyplus.js` and the others): the same look four times a second, the same subtitles as rows, ads as pauses where the player marks them, and the next episode handled as on Netflix. Disney+, Paramount+, Apple TV and Crunchyroll name the film or episode by an id in the address, which the card is kept by; Crave's addresses are undocumented, so its card is kept by the title. Where each looks: Disney+'s title line in the player's closed shadow root, which the browser opens to an extension (`[data-qa="title-bug.title"]`), and its subtitles in `<timed-text-override-region>`; Paramount+'s and Crunchyroll's episode in the page's own JSON-LD; Apple TV's in `.video-metadata`; Crave's in JW Player's title line (`.jw-title-primary`), with JW Player's own ad flag. Where nobody describes a player's subtitles (Paramount+, Apple TV), the browser's own text tracks and the subtitle layers of the common web players (Bitmovin, JW Player, Shaka, video.js) are read. Crunchyroll's styled subtitles are painted on the picture rather than written, and have no text to read. **Not yet tried on the real players:** nobody on the project has an account on any of the five; the names come from others' published code (Firefox's picture-in-picture wrapper for Disney+, subtitle, theater-mode and presence extensions), and if a card does not show, that site's script needs updating against the real page.

**Fixing lyrics**

- **Wrong words.** On **Now playing**, click **Wrong lyrics?** under the lyrics and choose **The words are wrong**. That version is never used for this track again, and the next source gets a chance. You can undo it under **Lyrics → Blocked** with **Allow again**.
- **Wrong timing.** Choose **The timing is off** in the same place. The lines are copied into the lyrics editor, where you can re-time them and save your own copy.
- **Offsets.** The **−250 / +250 / Reset** buttons on **Now playing** set an offset for the track that is playing, and it is remembered for that track (up to 1,000 tracks). **Settings → Lyrics & translation → Default timing offset** is the default for tracks you haven't corrected. Negative values show lines earlier.

**Importing.** Under **Lyrics → Add lyrics**, **Fill from current track** copies the playing track's details and its lyrics, if any. Paste lyrics that already have `[mm:ss.xx]` timestamps and save. Or paste plain text, start the song, and use **Sync while playing** to time each line as it's sung, with undo, skip and adjustable tap compensation.

**Publishing to LRCLIB.** In **Lyrics → My lyrics**, the upload button on an entry opens **Publish to LRCLIB**, which sends the entry to [LRCLIB](https://lrclib.net), the public database LRCGET and many players fetch lyrics from. The dialog shows what will be sent (title, artist, album, duration, the timed lines, and the same lines without timings as plain lyrics) and what LRCLIB already has for the song. LRCLIB needs an album and a duration, and matches lyrics to a song by its length, to within 2 seconds; when the entry lacks them they can be filled in right there, and they are saved to the entry too. Only fully timed lyrics are accepted, and a version you already published, or one LRCLIB already has line for line, is refused. Nothing is sent until **I understand this is public** is ticked, for each send. Sending takes a few seconds, because LRCLIB has every client solve a proof-of-work challenge first. A publish is public and cannot be undone: LRCLIB has no delete, and the newest version of a song is the one it serves. Entries you published are marked **On LRCLIB**, and so are entries LRCLIB turns out to have already, line for line (one copied from the LRCLIB dump, say); the tooltip says which. That second mark is what the last check found: the next check takes it away if LRCLIB now serves another version.

**Publishing several at once.** **Publish several**, next to the search box in **My lyrics**, lists every entry: those ready to go, those that need something first (with what, and a **Fix** button that opens their own dialog to complete them), and those already on LRCLIB. Nothing is ticked to begin with; **Select all ready** ticks the ready ones. One confirmation covers the batch, and the entries then go one after the other, half a second apart, each with the checks of a single publish: one LRCLIB already has line for line is skipped, and each row says how its own send went. A failure that belongs to one entry (LRCLIB rejecting it) moves on to the next; one that would repeat (LRCLIB out of reach, rate-limiting, an answer that never came) stops the batch and leaves the rest unsent, still ticked for later. **Stop after this one** ends a batch between two entries.

**Sharing your lyrics as a file.** **Export**, next to the search box in **My lyrics**, saves every entry to one `.json` file you pick (title, artist, album, duration, the lyrics, and when each was saved), to send to a friend or keep as a backup. It leaves out when an entry went to LRCLIB: that says what you did, and would be false on someone else's side. **Import** reads such a file, or a `custom-lyrics.sqlite3` copied out of another data folder, and shows what it would do before writing anything. Songs you don't have are added, with their own dates. Songs you have with the same lyrics (line endings and trailing spaces aside) are left alone. For songs you have with other lyrics, yours stay unless you tick theirs, song by song: **Compare** shows both, and **Use theirs for all** ticks them all. Taking their version keeps your entry and its spelling, and takes their lyrics, with their album and duration when they have them. Two entries are the same song when their title and artist match, case aside, because that is what the lookup goes by; album and duration don't count. Nothing in **My lyrics** is deleted, the import is written in one transaction, and lyrics you blocked under **Blocked** stay blocked even when they arrive in a file. The code is in [`src/core/lyrics-share.ts`](src/core/lyrics-share.ts).

**Translation and romanisation** are under **Settings → Lyrics & translation**:

- *Translate in this window* and *Translate on Discord too*. Target languages: English, French, Spanish, German, Portuguese, Italian, Russian, Japanese, Korean, Chinese, Arabic, Hindi, Turkish, Polish, Dutch, Swedish.
- *Romanise lyrics* covers every script listed under [Features](#features). Japanese text containing kanji uses the bundled kuromoji dictionary, which is only loaded when it is needed.

**YouTube captions** are under **Settings → Lyrics & translation → YouTube captions**. They need yt-dlp, which ships with the app. The card shows which copy is in use. To use your own copy, put `yt-dlp.exe` in `%APPDATA%\Vybecord\bin`, which is checked first. After that come the bundled copy, then `PATH`. Captions in *Automatic* follow your system language, then English. Age-restricted videos need a signed-in, age-verified YouTube account. The simplest way is the browser extension's **Share my YouTube sign-in for captions** switch (off by default): when a video comes back age-restricted, the extension hands the app your youtube.com cookies, which it keeps in memory and uses only to retry that video. The other way is a **Cookies file** (a `cookies.txt` exported from your browser), which is used for every video and wins when both are set. Without the browser extension, the video is found by searching for its title. With it, the exact video is used. Sound tags are taken out of the lines (`src/core/sound-tags.ts`): any bracketed run with a letter in it, in whatever language the captions are (**[Music]**, **[Musique]**, **[Applause]**), and the ♪ around sung lines; a line that held nothing else is dropped. YouTube's **[ __ ]** for a bleeped word has no letter and stays. Captions an earlier version cached are cleaned the same way when the cache loads.

### Cover art on Discord

Discord needs a URL for the cover, but Windows hands Vybecord a file on disk. So:

1. The cover the player itself shows (Spotify's, Apple Music's, or the one embedded in a local file) is **published to Vybecord's cover store** so Discord shows that exact image. Only the image is sent. EXIF, XMP and comment metadata are removed first, and the image is stored under the SHA-256 of its bytes, so a cover already there costs one HEAD request. This is on by default, under **Settings → Integrations → Cover images**.
2. Only when there is no such cover to publish (the switch is off, or the player gave none), the track is looked up on **Deezer** first, then on the **iTunes Search API**. Only the track and artist name are sent, and the artist of the result is checked so that a wrong cover is never used. Version markers such as "- Remastered 2011" are removed before searching.

Until 2.8 the order was the other way round. A catalogue answers with *a* cover of the song, not always the one the player shows (another edition, the single instead of the album), so the player's own cover now always wins.

The window always shows the cover straight from the player.

### Spotify advertisements

Spotify doesn't mark its ads in any way: it simply replaces the track details with the advertiser's. The filter (**Settings → Discord presence → Hide during Spotify ads**, on by default) works mostly from duration:

- Any Spotify "track" of 60 seconds or less counts as an ad, **unless** it belongs to the album that was already playing. That exception protects interludes and skits.
- A track whose title equals its artist (for example "Monster Energy" / "Monster Energy") and that is 55 seconds or shorter also counts as an ad.
- So do titles or artists that Spotify itself labels as an advertisement.

These thresholds come from observation: every ad seen ran 30 s, and the shortest of 44 real tracks sampled ran 83 s. The filter prefers to hide a very short track rather than show an advertiser. While an ad plays, the window says so, and ads are never counted in the history or on Last.fm.

### Away and paused

- **Hide when I'm away** (on by default) takes the presence down after **Away after** minutes without keyboard or mouse input (10 by default, which matches Discord's own idle delay), and puts it back on the first input. The music isn't affected.
- **Hide when paused** (off by default) clears the presence as soon as playback stops. With it off and nothing playing at all, presence 1 shows a **Nothing playing** card headed Vybecord. After five seconds of silence that card moves onto the default Vybecord application, so Discord's Active Now list and profile popout show Vybecord's icon beside it rather than the last player's.

Both are under **Settings → Discord presence → Visibility**.

### Last.fm scrobbling

1. Create an API account at <https://www.last.fm/api/account/create>.
2. Under **Settings → Integrations → Last.fm**, paste the **API key** and **Shared secret**, then click **Save credentials**.
3. Click **1. Authorise in browser**, approve the request on Last.fm, then click **I approved it — finish**.

A track is scrobbled when it is longer than 30 seconds and has played for half its length or 4 minutes, whichever comes first. Paused time doesn't count. Scrobbles that fail to send are queued in `lastfm-queue.json` (up to 500) and sent again later. Only presence 1 is scrobbled, and live streams, YouTube Shorts and films and episodes from the film sites never are.

### Reporting a problem

**Settings → About → Report a problem** (also linked from **Help & setup**) sends a summary, a category, optional details and, if you allow it, the current track to the maintainer through a Discord webhook built into official builds. When that webhook sits in a forum channel, each report opens a post of its own, titled with the summary; in a text channel it is a plain message. Reports are limited to one every 30 seconds and 20 a day, and duplicates are blocked. Builds made without a webhook show a link to [GitHub issues](https://github.com/TheUnknownMurda/VybecordTS/issues) instead. A report gets no reply in the app, so the page also links to the [Vybecord Discord server](https://discord.gg/Bn7YnY2Dn2), where a question can get one; **Help & setup** and **Settings → About** link to it too.

## Configuration

Everything has a control in **Settings**, except the few keys marked *config only* below.

### Data folder

| Mode | Location |
| --- | --- |
| Installed | `%APPDATA%\Vybecord` |
| From source (`npm run dev`) | the repository root (the current working directory) |

| File / folder | Contents |
| --- | --- |
| `config.json` | All settings (see below). |
| `custom-lyrics.sqlite3` | Your imported lyrics, and when each was published to LRCLIB or found there already. Created on first run. To share it, use **Export** and **Import** in **Lyrics → My lyrics** rather than copying the file: a copy replaces the other side's whole library. |
| `LRCLIB Dump\` | Drop folder for an LRCLIB dump. |
| `listening-history.json` | Listening log, up to 10,000 entries. |
| `flagged-lyrics.json` | Lyrics you marked as wrong. |
| `lyrics-offsets.json` | Timing offsets per track, up to 1,000 tracks. |
| `lyrics-cache.json` | Lyrics already found, up to 500 tracks for 30 days, so a song heard again shows its lyrics at once. The **Clear lyrics cache** button in **Settings** empties it. |
| `translate-cache.json` | Translation cache, up to 5,000 lines. |
| `lastfm-session.txt`, `lastfm-queue.json` | Last.fm session and scrobbles waiting to be sent. |
| `spotify-session.json` | The Spotify sign-in (a refresh token, the account name and when you signed in), when you use Spotify without Spicetify. |
| `window-state.json` | Last window position and size. Delete it to reset. |
| `logs\vybecord.log` | Log file. It is renamed to `vybecord.old.log` when it reaches 5 MB. |
| `bin\` | Put your own `yt-dlp.exe` here to override the bundled one. |
| `envs\.env` | Optional environment variables (see [Environment variables](#environment-variables)). |

The current track's artwork is also written to `%TEMP%\vybecord_thumb.jpg`.

### config.json reference

`config.json` is created with the defaults on first run and saved atomically whenever a setting changes. The app watches it and reloads it, so you can edit it by hand while the app is running. Unknown keys are dropped. An invalid value (wrong type, out of range) is ignored and the default is kept, with a warning in the log.

**Discord presence** (Settings → Discord presence)

| Key | Default | Accepted values | Setting |
| --- | --- | --- | --- |
| `rpc_enabled` | `true` | boolean | Show my activity on Discord (master switch) |
| `rpc_only_when_playing` | `false` | boolean | Hide when paused |
| `rpc_hide_when_away` | `true` | boolean | Hide when I'm away |
| `away_after_minutes` | `10` | 1–120 (the UI offers 5, 10, 15, 30, 60) | Away after |
| `filter_spotify_ads` | `true` | boolean | Hide during Spotify ads |
| `rpc_show_playlist` | `true` | boolean | Name the playlist |
| `rpc_activity_type` | `2` | `0` Playing, `2` Listening, `3` Watching, `5` Competing | Activity type (presence 1's, when there are several) |
| `rpc_activity_type_2` … `rpc_activity_type_5` | `-1` | `-1` same as presence 1, or a type as above | Several presences → Activity type on presence 2–5 |
| `rpc_shorts_activity_type` | `3` | `3` Watching, `2` Listening | Activity type for Shorts (every card) |
| `rpc_prime_video_activity_type`, `rpc_netflix_activity_type`, `rpc_disney_plus_activity_type`, `rpc_paramount_plus_activity_type`, `rpc_apple_tv_activity_type`, `rpc_crave_activity_type`, `rpc_crunchyroll_activity_type` | `3` | `3` Watching, `2` Listening | The verb of a film or an episode on each film site (every card). **Activity type for films and series** sets them all at once |
| `rpc_status_display` | `"app"` | `app`, `title`, `title_artist`, `artist_title`, `artist`, `album`, `details`, `state`, `custom`, `playlist` (config only) | Status line |
| `rpc_status_template` | `"{title} - {artist}"` | up to 128 characters; placeholders `{title}` `{artist}` `{album}` `{playlist}` `{platform}` | Status template (used when `rpc_status_display` is `custom`) |
| `presence_count` | `1` | 1–5 | Several presences → Presences at once |
| `show_lyrics_2` … `show_lyrics_5` | `true` | boolean | Lyrics on presence 2–5 (`false` is **Off**) |
| `rpc_show_lyrics_2` … `rpc_show_lyrics_5` | `true` | boolean | Lyrics on presence 2–5: `false` is **In Vybecord only** (read only while that card's `show_lyrics_N` is `true`) |
| `auto_icon_mode`, `dance_mode`, `radiate_mode`, `purple_rad_mode`, `blue_rad_mode`, `rouge_mode`, `bleeding_mode`, `random_icon_mode`, `lrc_off_mode`, `hide_small_icon` | `false` | boolean, at most one `true` | Small icon (`auto_icon_mode` is **Match the cover**) |
| `rpc_button1_label` | `""` | up to 128 characters (cut to 32 on the card) | Buttons → Your button's label (empty hides the button) |
| `rpc_button1_url` | `""` | up to 512 characters | Buttons → Your button's link |
| `discord_app_id` | `""` | up to 32 characters | *config only*: replaces the built-in default Discord application |

The second presence button is fixed. It links to what is playing and is labelled with the platform ("Listen on Spotify", "Watch on YouTube", …). A page on a site with no card of its own gets **Open on …** with the site's name, to the page; a desktop player and a browser tab whose site is unknown get none, since there is nothing to open. Discord only accepts web links on a button, so for Spotify the link goes through a page on the Vybecord website (`/open/spotify/`) that opens the Spotify app, with the web player as a fallback.

**Lyrics & translation** (Settings → Lyrics & translation)

| Key | Default | Accepted values | Setting |
| --- | --- | --- | --- |
| `show_lyrics` | `true` | boolean | Show lyrics (presence 1; with one presence it is also **Lyrics** under Discord presence). `false` is **Off**: no lyrics in the window or on Discord |
| `rpc_show_lyrics` | `true` | boolean | Show lyrics, presence 1: `false` is **In Vybecord only**, the lyrics in the window and the title and artist on the card. Read only while `show_lyrics` is `true` |
| `romanize_lyrics` | `false` | boolean | Romanise lyrics |
| `lyrics_offset_ms` | `0` | −60000 to 60000 | Default timing offset: for tracks without their own offset |
| `lrclib_dump_path` | `""` | up to 1024 characters | LRCLIB dump path (**restart required**) |
| `cc_enabled` | `true` | boolean | Use captions as lyrics |
| `cc_lang` | `"auto"` | `auto` or a language code | Caption language |
| `cc_cookies_file` | `""` | up to 512 characters | Cookies file |
| `translate_lyrics` | `false` | boolean | Translate in this window |
| `rpc_translate_lyrics` | `false` | boolean | Translate on Discord too |
| `translate_target_lang` | `"en"` | `en` `fr` `es` `de` `pt` `it` `ru` `ja` `ko` `zh` `ar` `hi` `tr` `pl` `nl` `sv` | Translate to |

**Detection** (Settings → Detection)

| Key | Default | Accepted values | Setting |
| --- | --- | --- | --- |
| `detect_all_media` | `true` | boolean | Detect everything (off = dedicated music apps only) |
| `detect_spotify`, `detect_apple_music`, `detect_youtube`, `detect_soundcloud`, `detect_amazon_music`, `detect_browser`, `detect_twitch`, `detect_kick`, `detect_prime_video`, `detect_netflix`, `detect_disney_plus`, `detect_paramount_plus`, `detect_apple_tv`, `detect_crave`, `detect_crunchyroll`, `detect_other_apps` | `true` | boolean | Per-platform switches |
| `show_offline_channels` | `true` | boolean | Offline channels (off = a Twitch or Kick tab on an offline channel shows nothing) |

**Integrations** (Settings → Integrations)

| Key | Default | Accepted values | Setting |
| --- | --- | --- | --- |
| `extension_enabled` | `true` | boolean | Browser extension → Accept data from the extension (opens `127.0.0.1:8888`) |
| `lastfm_api_key`, `lastfm_api_secret` | not set | strings | Last.fm. The secret is never sent back to the window in clear text. |
| `spotify_client_id` | `""` | up to 64 characters (a Client ID is 32 hex digits) | Spotify → Spotify without Spicetify: your own Spotify app's Client ID. The sign-in itself is kept in `spotify-session.json`. |
| `art_upload_enabled` | `true` | boolean | Cover images → Publish the player's cover |
| `art_upload_url` | `"https://vybecord-art.vybecord.workers.dev"` | up to 256 characters | *config only*: the cover store to publish to (see [`worker/`](worker/)) |

**App & window** (Settings → App & window)

| Key | Default | Accepted values | Setting |
| --- | --- | --- | --- |
| `theme` | `"dark"` | `dark`, `light` | Theme |
| `accent_color` | `"#10b981"` | `#rrggbb` | Accent colour (anything else falls back to the default) |
| `minimize_to_tray` | `true` | boolean | Close to tray |
| `tray_enabled` | `true` | boolean | Show tray icon |
| `start_minimized` | `false` | boolean | Start hidden |
| `launch_on_startup` | `false` | boolean | Launch at sign-in. The app starts at Windows sign-in without opening its window. |
| `poll_interval_ms` | `1000` | 400–60000 | Update interval. Only affects progress updates, not track changes. |

**Other**

| Key | Default | Notes |
| --- | --- | --- |
| `bug_report_webhook` | not set | *config only*: overrides the built-in report webhook. It must be a `https://discord.com/api/webhooks/…` URL. |
| `first_run_completed` | `false` | Internal. |
| `whats_new_seen` | `""` | Internal: the version whose **What's new** was last closed. Clear it to see that dialog again on the next launch. |

### Environment variables

At startup the app loads `envs\.env` from the [data folder](#data-folder), if the file exists. The process environment works too.

| Variable | Read | Effect |
| --- | --- | --- |
| `DISCORD_CLIENT_ID` | at runtime | Default Discord application, used when `discord_app_id` is empty. |
| `LASTFM_API_KEY`, `LASTFM_API_SECRET` | at runtime | Last.fm credentials, used when the config keys are empty. |
| `VYBECORD_LOG_LEVEL` | at runtime | `debug`, `info` (default), `warn` or `error`. |
| `BUG_REPORT_WEBHOOK` | **at build time** | Discord webhook built into the main bundle for the Report page. It is read from the environment or from `envs/.env` at the repository root (in a `git worktree`, the main checkout's `envs/.env` is used too). If it isn't set, in-app reporting is turned off in that build. Anyone can read it from the packaged app, so it is not a secret. It may point at a text channel or a forum (see `src/core/bug-report.ts`); a forum must not require tags, since reports carry none. Moving the webhook to another channel keeps its URL, but copies built before forum support cannot post into a forum. |

Example `envs\.env`:

```dotenv
VYBECORD_LOG_LEVEL=debug
```

## Privacy and network access

Your history, imported lyrics (unless you publish one to LRCLIB yourself), settings and Last.fm session stay on your machine. Network requests are made only for the following:

| Destination | When | What is sent |
| --- | --- | --- |
| Discord (local IPC pipe) | Always | The presence. |
| `lrclib.net`, `music.163.com` (Netease), `apic-desktop.musixmatch.com` | Lyrics lookup | Track, artist, album, duration. LRCLIB also gets Vybecord's public application ID, which names the app, not you. |
| `lrclib.net` | **Publish to LRCLIB**: opening the dialog, then confirming a publish | Opening: the entry's title, artist, album and duration, to see what LRCLIB has. Publishing: those, its timed and plain lyrics, and an anonymous proof-of-work token. Both with the application ID. |
| `genius.com` | Plain-lyrics fallback | Track and artist. |
| `api.deezer.com`, `itunes.apple.com` | Cover lookup; for Apple Music (iTunes only), the album page the cover links to | Track and artist. |
| `vybecord-art.vybecord.workers.dev` | Cover publishing (`art_upload_enabled`) | The cover image only, with its metadata removed. |
| YouTube (through yt-dlp) | YouTube captions | Video title and channel, or the video ID. |
| `www.youtube.com/oembed` | A YouTube Short through the extension, when the extension could not read the channel's link off the page | The Short's video ID, to get its channel's page. |
| `gql.twitch.tv` | Twitch tab through the extension | The channel name, or the past broadcast's id or the clip's slug, to get the channel's name, picture, live status and stream start time, or the video's title and length, and the page of its category. With an extension older than 2.2.3, which does not send the category's slug, the category's name, to find its page. |
| Google Translate, Lingva mirrors, MyMemory | Translation turned on | The lyric lines. |
| `ws.audioscrobbler.com` (Last.fm) | Scrobbling turned on | Plays. |
| GitHub Releases | Update checks (installed builds) | Nothing beyond the request itself. |
| The maintainer's Discord webhook | Only when you send a report | The report's contents. |

The browser extension sends data to `127.0.0.1:8888` and nowhere else. The one exception: on kick.com it asks Kick's own API about the channel, past broadcast or clip open in the tab (its name, picture, title, category and whether it is live). The full policy is on the [website](https://theunknownmurda.github.io/VybecordTS/privacy/).

The addresses and titles of the tabs making sound, which the extension sends so a card can name a site it has no script for, stay in the app's memory: each report replaces the one before it and stops counting after 75 seconds, and the site a card was matched to goes when that playback ends. They are never written to disk, the history or the log included. What reaches Discord is what the card shows: the site's name, the page's address without what follows `?` or `#`, and the site's front page. Private windows are never read.

## Interfaces

### Extension push endpoint

The app runs a small HTTP server ([`src/web/push-server.ts`](src/web/push-server.ts)) for the Spicetify and browser extensions. It runs only while `extension_enabled` is `true`.

- **Bind:** `127.0.0.1:8888`, loopback only. If the port is busy, the server retries 5 times, 4 seconds apart. After that, Settings shows **Port 8888 unavailable**.
- **Paths (POST only):** `/api/spicetify`, `/api/youtube`, `/api/soundcloud`, `/api/bandcamp`, `/api/twitch`, `/api/kick`, `/api/amazonmusic`, `/api/primevideo`, `/api/netflix`, `/api/disneyplus`, `/api/paramountplus`, `/api/appletv`, `/api/crave`, `/api/crunchyroll`, `/api/spotify-lyrics`, `/api/youtube-cookies`, `/api/hello` and `/api/tabs`.
- **Hello:** the extension's background posts `{"version": "2.5.0", "sites": {"spotify": true, …}}` to `/api/hello` whenever it wakes and every 30 seconds (an alarm), whatever is playing. Anything from an extension origin, push or hello, counts the extension as connected for 90 seconds ([`src/core/extension-link.ts`](src/core/extension-link.ts)); what the Spotify client sends does not.
- **Tabs:** with each hello, and when a tab starts or stops making sound or changes page, the background posts `{"instance": "<random id of this browser profile>", "tabs": [{"url": "https://www.dailymotion.com/video/x8abc", "title": "…"}]}` to `/api/tabs`: the tabs making sound (at most 10), with no query or fragment, never a private window's. With **Other sites** switched off, the list is empty and `"off": true` is added, and the app drops the sites already on cards ([`src/core/web-pages.ts`](src/core/web-pages.ts)).
- **Allowed origins:** `chrome-extension://…`, `moz-extension://…` and `safari-web-extension://…`. The Spotify client (`https://xpui.app.spotify.com`) is accepted only on `/api/spicetify` and `/api/spotify-lyrics`. A web page can't fake its origin, so no web page can push.
- **Body:** a JSON object of at most 32 KB, received within 5 seconds.
- **Responses:** `200 {"ok":true}`, `204` for CORS preflight, `400` for bad JSON, `403` for a disallowed origin, `404` for anything else. Nothing can be read through it, and it exposes no settings.

You can check that it is running and rejects requests without an extension origin:

```powershell
curl.exe -i -X POST http://127.0.0.1:8888/api/youtube -H "Content-Type: application/json" -d "{}"
# HTTP/1.1 403 Forbidden
# {"error":"origin not allowed"}
```

### Renderer bridge

The window has no Node access and no network access (its CSP sets `connect-src 'none'`). Its whole API is the `window.vybecord` object exposed by [`electron/preload.ts`](electron/preload.ts). Every method maps to one `ipcMain.handle` channel in [`electron/ipc.ts`](electron/ipc.ts). Backend events (`trackUpdate`, `pausedUpdate`, `progressUpdate`, `lyricsUpdate`, `plainLyricsUpdate`, `activityUpdate`, `statusUpdate`, `configUpdate`, `updateStatus`, `fatal`) arrive through `vybecord.on(event, cb)`, which returns an unsubscribe function. So does `navigate`, which the tray menu's **Go to** sends to open a page; like `updateStatus`, it comes from `main.ts` rather than the backend, so it is not in `FORWARDED_EVENTS`. Track, paused song, progress, lyrics and activity events include the index of the presence they belong to; `pausedUpdate` carries the song a presence holds paused (or null). The backend sends it just before the `trackUpdate` that takes a track down, and on its own whenever that changes with no track change: the player closed or played on, or a detection switch, a pin or the number of presences keeps the song off that card or lets it back.

### Cover store

[`worker/`](worker/) is the Cloudflare Worker and R2 bucket behind `art_upload_url`. It accepts `GET`, `HEAD` and `PUT` on `/c/<sha256>.jpg` and `/c/<sha256>.png`. The server recomputes the hash, determines the type from the file's magic bytes (JPEG and PNG only), limits files to 512 KB, and rate-limits writes per IP. Deployment and running instructions are in [`worker/README.md`](worker/README.md).

## Development

### Prerequisites

- Windows 10 1809+ x64. The media source is Windows-only, so you can't run the app meaningfully anywhere else.
- [Node.js](https://nodejs.org/) 20 or newer (`engines.node` is `>=20.0.0`) and npm.
- Git.
- The Discord desktop app, to see the presence.

You **don't need** Visual Studio Build Tools: `npm install` downloads a prebuilt `better-sqlite3` binary for the pinned Electron version.

### Getting started

```powershell
git clone https://github.com/TheUnknownMurda/VybecordTS.git
cd VybecordTS
git checkout desktop-app
npm install
npm run dev
```

Releases are built from the `desktop-app` branch. `main` is the default branch and is what the website deploys from.

`npm install` runs `postinstall` → [`scripts/fetch-native.mjs`](scripts/fetch-native.mjs), which runs `prebuild-install` for the Electron version in `package.json`. If no prebuild exists for that version, the script tells you to either choose an Electron version that has one or install the Build Tools and run `npx @electron/rebuild -f -w better-sqlite3`. If `prebuild-install` could not run at all, it prints why instead.

For YouTube captions in development, download yt-dlp once into `vendor/`:

```powershell
npm run fetch:ytdlp
```

### npm scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Builds once, then runs `electron .`. |
| `npm run build` | Builds into `dist-electron/` without launching. |
| `npm run watch` | Rebuilds on every change. Run `npx electron .` alongside it, and restart Electron to pick up main-process changes. |
| `npm run typecheck` | `tsc --noEmit` over `src/` and `electron/`. |
| `npm run rebuild` | Downloads the native `better-sqlite3` binary again (same as `postinstall`). |
| `npm run fetch:ytdlp` | Downloads the latest `yt-dlp.exe` into `vendor/`, checks it against the release's `SHA2-256SUMS`, and skips the download if that version is already there. |
| `npm run dist` | `fetch:ytdlp` + build + `electron-builder --win`, producing the NSIS installer in `release/`. |
| `npm run dist:dir` | Same, but produces an unpacked app only (`release/win-unpacked/`). Faster, for testing. |

[`run.bat`](run.bat) is a shortcut for `npm run dev`.

### Development caveats

- **Close the installed Vybecord first.** Both copies use the same single-instance lock (the app name is `Vybecord`), so if the installed app is running, `npm run dev` exits silently and the installed window comes to the front instead. The installed app also holds port 8888.
- **Data lives at the repository root** in development: `config.json`, `custom-lyrics.sqlite3`, `logs/`, and so on. These are separate from the installed app's `%APPDATA%\Vybecord`. The user-data files are in `.gitignore`.
- **`better-sqlite3` is built for Electron's ABI**, so plain `node` can't load it. To run a one-off script against a database, put the script in the repository and run it through Electron. Clear the variable afterwards, or `npm run dev` in the same shell will start Electron as plain Node:

  ```powershell
  $env:ELECTRON_RUN_AS_NODE = "1"
  npx electron .\my-script.cjs
  Remove-Item Env:ELECTRON_RUN_AS_NODE
  ```

- Renderer warnings and errors go to `logs/vybecord.log` in development. Automatic updates are turned off.

### Project structure

```
electron/                    Electron main process
  main.ts                    window, tray, single instance, login item, startup wiring
  preload.ts                 contextBridge: the renderer's entire API (window.vybecord)
  ipc.ts                     every ipcMain channel, bug-report rate limiting
  media-worker.ts            hosts the WinRT media-session addon off the main thread
  lrclib-worker.ts           runs LRCLIB dump queries off the main thread
  updater.ts                 electron-updater against GitHub Releases
  away-watch.ts              idle detection (powerMonitor) for "Hide when away"
  window-state.ts            remembers window bounds
  spicetify-install.ts       Spicetify detection and one-click setup
  extension-install.ts       browser detection and "Load unpacked" helpers
src/
  backend.ts                 orchestrator: sources → ranking → presence slots → lyrics → Discord
  core/                      media source, push sources (Spicetify, YouTube, SoundCloud, Bandcamp,
                             Amazon Music, Twitch, Kick, and the film sites in film-sites.ts), the
                             Spotify Web API sign-in and poll, Discord IPC, its
                             socket pool and refresh budget, the wait on skipped songs, lyrics
                             providers, LRCLIB publishing, local DBs, cover art, art upload,
                             Last.fm, history and its statistics
                             (listening-stats.ts, everything Activity shows), translation,
                             romanisation, captions, config, logger
  sync/lyrics-engine.ts      timed line scheduling and Discord activity building
  web/push-server.ts         loopback endpoint for the extensions
ui/                          renderer (vanilla JS, bundled into one classic script)
  index.html, styles.css     window shell and theme tokens (dark and light)
  src/                       state, router, one module per page
spicetify-extension/         vybecord.js, the Spicetify extension
extension/                   browser extension (Manifest V3), see extension/README.md
worker/                      Cloudflare Worker + R2 cover store, see worker/README.md
website/                     static website (GitHub Pages)
scripts/                     build, native fetch, yt-dlp fetch, icons, extension packaging, latest.yml
assets/                      logo (SVG), app icon, Spicetify Marketplace preview
manifest.json                Spicetify Marketplace manifest for the extension
```

### Architecture notes

- **Build** ([`scripts/build-electron.mjs`](scripts/build-electron.mjs), esbuild): the main process is bundled as ESM (`main.mjs`). The preload and the two workers are bundled as CommonJS (`.cjs`), because `package.json` declares `"type": "module"`. The renderer is bundled into a single IIFE (`ui/app.js`), because the window loads over `file://`, where Chromium blocks ES module imports. Native and path-sensitive packages (`better-sqlite3`, `@coooookies/windows-smtc-monitor`, `music-metadata`, `electron-updater`, `kuromoji`) are not bundled.
- **Discord's refresh limit** ([`src/core/presence-budget.ts`](src/core/presence-budget.ts)): the Discord client sends a user's presence to Discord at most five times per sliding twenty seconds, every card on the profile together (and the custom status, a detected game, Spotify), and past that holds the newest change back until a slot frees. Pushing faster therefore makes a card change five times in a row and then freeze for the rest of the twenty seconds. A payload identical to the one before costs nothing (the client compares them), which is why the 5-second heartbeat is free. Every change that goes down the pipe is recorded here, and Kick's captions ask it when they may change next: one change every 4.1 seconds, and one slot left free while another card is changing, so that card's lyrics are never held back by the captions. Field limits from the same client: `details`, `state`, `large_text` and `small_text` 2–128 characters, each shown on one line; button labels 32; links 256.
- **One card at a time** ([`src/core/discord-ipc.ts`](src/core/discord-ipc.ts)): the Discord client works on every update at once, and looks a new cover up on its servers before it shows the card, so two cards sent back to back can land in the wrong order. Each connection therefore waits for Discord's answer before it sends the next card, 1.5 seconds at most, and what was replaced in the meantime is never sent. If an older card lands late all the same, the current one is put back over it. A card Discord could not show (its request for the cover failed) is sent again after 2 seconds, then 4, up to 30.
- **Songs skipped through** ([`src/core/skip-hold.ts`](src/core/skip-hold.ts)): when a song did not last a second, the next one is only sent once it has lasted a second itself. The first song skipped to still goes up at once, since it looks like any change of song. Without this, a few quick skips would spend the five changes above and leave friends on a song already skipped. A player read through Windows is only looked at once a second, which already leaves out most of what is skipped, so nothing more is held back there. The app's own window follows every skip.
- **LRCLIB requests** ([`src/core/lrclib-api.ts`](src/core/lrclib-api.ts)): every request to lrclib.net, lookups and publishing alike, carries Vybecord's registered `Lrclib-App-Id`, which roughly doubles the per-IP rate limit. The ID is public by design and goes to no other host. If LRCLIB ever answers 401 to it (registration deleted or rotated), the request is sent again without it and the ID is dropped until the app restarts, so lookups never depend on the registration.
- **LRCLIB publishing** ([`src/core/lrclib-publish.ts`](src/core/lrclib-publish.ts)): every publish needs a SHA-256 proof of work, about 16.8 million tries on average at LRCLIB's base difficulty. It runs on up to four worker threads started with `eval` from the solver's own source, so it needs no bundle entry or `asarUnpack` line and the main process stays free; with four threads, a solve took about 2 s where it was measured. The solver is a hand-written, allocation-free SHA-256, about 3.6 times faster than calling `crypto.hash()` once per try, where the call into native code is the cost. Every answer is checked again with `node:crypto` before it is sent.
- **Packaging** (`build` in `package.json`): the workers and native addons are unpacked from the asar, because a worker can't be started from inside an archive. yt-dlp, the kuromoji dictionary, the browser extension and the Spicetify extension ship as `extraResources`.
- **Presence slots.** The backend holds five `PresenceSlot`s. On every poll and every push, `reconcile()` collects all candidates, ranks them, applies pins, and assigns them to slots. Slots move between positions rather than restarting, so a demoted track keeps its lyrics engine, its Discord socket and its place in the song.
- **Discord applications.** Switching application is debounced by 1.5 seconds, because Discord refuses connections for a while after rapid reconnects. A socket is kept per application in `DiscordPool` and shared between slots.

### Building the installer

```powershell
npm run dist
```

This produces:

- `release/Vybecord-<version>-setup.exe`: an NSIS installer for x64. It installs per user by default and lets the user choose the folder.
- `release/Vybecord-<version>-setup.exe.blockmap`.
- `release/latest.yml`: what installed copies read to detect an update.
- `release/win-unpacked/`: the unpacked app.

The `BUG_REPORT_WEBHOOK` variable is built in at this point (see [Environment variables](#environment-variables)), and the build log says whether it was found: check for `[env] bug-report webhook compiled in` before publishing. If `latest.yml` and the installer ever disagree, regenerate it from the installer on disk:

```powershell
node scripts/make-latest-yml.mjs
```

### Browser extension packages

```powershell
node scripts/pack-extension.mjs
```

This writes `release/vybecord-extension-<version>.zip` (Chromium) and `release/vybecord-extension-<version>-firefox.zip`. The Firefox package is the same code with `background.scripts` instead of a service worker. The extension has its own version number in [`extension/manifest.json`](extension/manifest.json). Its icons come from the logo, see [Logo and icons](#logo-and-icons).

### Logo and icons

The logo has two cuts in [`assets/logo/`](assets/logo/): `vybecord.svg`, with its glow, for 72 px and up, and `vybecord-small.svg`, with heavier strokes, a bigger glyph and no glow, for 64 px and down, where the full cut blurs. Every raster copy is drawn from them:

```powershell
npx electron scripts/make-icons.mjs
```

This rewrites `assets/icon.ico` (window, taskbar, tray and installer: 16 frames from 16 to 256 px, so Windows has a frame at every size it asks for at the common display scales) and `extension/icons/icon{16,32,48,128}.png`. It uses Electron's own Chromium, so there is nothing to install. The title bar and the Welcome page show `vybecord-small.svg` itself, which the build copies next to `index.html` as `logo.svg`. After a change to the logo, bump the extension's version so the store packages carry the new icons.

### Website

[`website/`](website/) is a static site. [`.github/workflows/pages.yml`](.github/workflows/pages.yml) deploys it to GitHub Pages on every push to `main` that touches `website/`. The download page reads the latest release from the GitHub API, so a new version only needs a release, not a deploy.

### Why Electron is pinned

`package.json` pins an exact Electron version (`41.10.5`). `better-sqlite3` publishes prebuilt binaries per Electron ABI, but only up to a certain version. Moving past it would quietly send every contributor down the build-from-source path, which needs a C++ toolchain. Before upgrading Electron, check that a matching `better-sqlite3` prebuild exists.

## Testing

There is **no automated test suite** in the repository, and no CI for the app. The only workflow deploys the website. Before submitting a change:

1. **Type-check:** `npm run typecheck` must finish without errors.
2. **Build:** `npm run build` must succeed.
3. **Run it:** `npm run dev`, play something, and check the presence, the window and `logs/vybecord.log`. For detail, set `VYBECORD_LOG_LEVEL=debug` in `envs/.env`. The log records every presence change (`[NEW TRACK]`, `[LYRICS]`, `[DISCORD]`, …).
4. **Installer changes:** `npm run dist:dir`, then run `release/win-unpacked/Vybecord.exe`.

## Contributing

Bug reports and pull requests are welcome.

- **Issues:** include your Vybecord version (**Settings → About**), the player and site involved, and the relevant part of `%APPDATA%\Vybecord\logs\vybecord.log`.
- **Branches:** work from `desktop-app` and open pull requests against it.
- **Before opening a PR:** run `npm run typecheck` and `npm run build`, and test the change in the running app (see [Testing](#testing)).
- **Commit messages** are in English, and describe in one sentence what was wrong from the user's point of view (for example *"Two Twitch tabs were one card flipping between two streams"*). Release commits read `Release <x.y.z>: <summary>`.
- **Code style:** TypeScript `strict`, ES2022, ESM. Comments explain *why*, including rejected alternatives and measurements, rather than restating the code. Match the surrounding style.
- **Dependencies:** keep them to a minimum. Native modules must ship prebuilt binaries for the pinned Electron, and nothing should require a compiler.
- **Never commit user data:** `config.json`, the SQLite stores, history, logs and `envs/` are ignored for a reason.

<details>
<summary><b>Release checklist (maintainers)</b></summary>

Releases are made by hand from `desktop-app`. There is no release CI.

1. Bump the version: `npm version <x.y.z> --no-git-tag-version`. For a release worth announcing, add its entry at the top of `ENTRIES` in `ui/src/whats-new.js` (a headline and a few items, in English); a fix or two needs none.
2. Commit: `Release <x.y.z>: <summary>`.
3. Build: `npm run dist`.
4. If `extension/` changed, bump `extension/manifest.json` and run `node scripts/pack-extension.mjs`. Otherwise, reuse the previous extension zips.
5. Tag with the bare version (no `v` prefix), then push the branch and the tag:

   ```powershell
   git tag <x.y.z>
   git push origin desktop-app
   git push origin <x.y.z>
   ```

6. Publish the release with **all five assets**:

   ```powershell
   gh release create <x.y.z> --title "Vybecord <x.y.z>" --notes-file <notes.md> `
     release/latest.yml `
     release/Vybecord-<x.y.z>-setup.exe `
     release/Vybecord-<x.y.z>-setup.exe.blockmap `
     release/vybecord-extension-<ext>.zip `
     release/vybecord-extension-<ext>-firefox.zip
   ```

   Without `latest.yml`, installed copies never see the update. Without the extension zips, the download links break.

</details>

## Troubleshooting

**Nothing is detected.** Open the **Source** menu on **Now playing**. If it lists no player, your player doesn't publish to the Windows media session. To check, press a media key: if the Windows volume overlay doesn't show the track, Vybecord can't see it either. If the bottom of the sidebar says detection is unavailable, check that you are on Windows 10 1809 or later.

**The presence doesn't show on Discord.** Discord must be the desktop app and already running. At the bottom of Vybecord's sidebar, Discord must show as connected; the line under it says why the status is hidden, if it is. In Discord, check that activity sharing is allowed under *Activity Privacy*. Also check that **Show my activity on Discord** is on, and that the presence isn't hidden on purpose (away, paused, or a Spotify ad).

**A second (or third…) card never appears.** Check **Presences at once** under **Settings → Discord presence → Several presences**. If the log has a `[DISCORD] Presence N has no application of its own` line, every application was taken, which should not happen with five cards or fewer; please report it.

**Lyrics are out of sync.** Use **−250 / +250** on **Now playing**. The offset is saved for that track. Some players report their position infrequently. The 3-second resync limits the error but can't remove it completely.

**Wrong lyrics.** Use **Wrong lyrics?** on **Now playing**, or add the correct lyrics under **Lyrics → Add lyrics**.

**Publishing to LRCLIB fails.** The dialog says why, and says whether anything was sent. *Rate-limiting* or *overloaded*: wait the time it gives, then try again. *May or may not have been published*: LRCLIB did not answer in time, so look the song up on lrclib.net before trying again, or the same lyrics may go out twice (new lyrics can take up to a day to show in LRCLIB's search). *Already published exactly this version*: Vybecord remembers what it sent from each entry, and only a changed entry can go out again.

**No lyrics.** Check that **Show lyrics** is not **Off** (on **In Vybecord only**, they show in the window but not on the card). Live streams are never looked up. Browser tabs often publish a video title ("Artist - Title (Official Video)") rather than a clean track name, which makes matching less reliable. The browser extension improves this.

**No YouTube captions.** **Settings → Lyrics & translation → YouTube captions** shows whether yt-dlp was found. Age-restricted videos need your YouTube sign-in: turn on **Share my YouTube sign-in for captions** in the extension's options, or set a cookies file. If the 🔞 line stays with either, the account is probably not age-verified. Many videos simply have no captions.

**The browser extension shows "Not detected".** Check that **Accept data from the extension** is on, and that Vybecord is turned on in your browser's extensions page. The extension checks in every 30 seconds whether or not anything plays, so the card says **Checking…** for the first half minute after Vybecord starts. An extension older than 2.5.0 doesn't check in and only shows while something plays on a supported site: click its reload arrow in your browser's extensions page to pick up the current one. If it shows **Port 8888 unavailable**, another program (usually a second copy of Vybecord) holds the port. Close it and reopen Vybecord.

**The browser extension card shows "Update needed".** Vybecord was updated with a newer extension, but your browser still runs the old one. Click the reload arrow on Vybecord in your browser's extensions page, or load the extension folder again if you installed it from a downloaded zip.

**The Spicetify card shows "Update needed".** The app was updated but Spotify still runs the old extension. Run the setup again.

**Spotify's page says "INVALID_CLIENT: Invalid redirect URI".** The Redirect URI in your Spotify app's settings isn't exactly `http://127.0.0.1:8889/callback`. Fix it there, save, and sign in again.

**The Spotify card says Spotify refused (403).** Spotify only runs an app in development mode while its owner has Premium. If the owner does, add your Spotify e-mail under **User Management** in the app's settings on the developer dashboard.

**The Spotify card asks to sign in again.** Spotify ends the sign-in six months after you signed in, or when the app's access is removed on spotify.com. Click **Sign in with Spotify**.

**The cover shows on the window but not on Discord.** Cover publishing is off and the album isn't in the Deezer or iTunes catalogues, or the track is a live stream (streams are never looked up).

**The presence disappears when I step away.** That's **Hide when I'm away**. Change the delay or turn it off under **Settings → Discord presence**.

**`npm run dev` exits immediately with no output.** The installed Vybecord is running. Quit it from the tray first.

**`better_sqlite3.node … was compiled against a different Node.js version`.** Run `npm run rebuild`.

**Collecting logs.** The log is `%APPDATA%\Vybecord\logs\vybecord.log` (installed) or `logs\vybecord.log` (from source). Add `VYBECORD_LOG_LEVEL=debug` to `envs\.env` in the same folder for more detail.

## Migrating from VybecordTS 1.x

The 1.x console edition detected playback through a required Spicetify extension, Tampermonkey userscripts and a PowerShell reader, and was configured through a dashboard on `localhost:8888`. All of that is gone. Detection is native, and the interface is the app window. Both extensions came back later as optional add-ons, installed differently: the Spicetify one from **Settings**, and the browser one in place of the userscripts.

Your `config.json`, lyrics database, listening history and flagged list carry over. Obsolete config keys are dropped automatically, and a `lrclib-custom.sqlite3` store is renamed to `custom-lyrics.sqlite3` on first run. You can uninstall the Tampermonkey userscripts and the 1.x Spicetify extension. The 1.x releases are still on the [releases page](https://github.com/TheUnknownMurda/VybecordTS/releases).

## Roadmap

There is no published roadmap. The repository prepares the following, but none of it is done yet:

- **Browser store listings.** The store submission material is ready in [`extension/STORE_SUBMISSION.md`](extension/STORE_SUBMISSION.md). Once the extension is listed, installing it will take one click instead of *Load unpacked*.
- **A custom domain for the cover store.** [`worker/wrangler.toml`](worker/wrangler.toml) has a commented-out route for it. Covers are addressed by their hash, so changing `art_upload_url` breaks no links.

## License

[MIT](LICENSE) © 2025 TheUnknownMurda

## Credits

Created and maintained by [TheUnknownMurda](https://github.com/TheUnknownMurda).

Vybecord builds on:

- **Lyrics:** [LRCLIB](https://lrclib.net), Netease Cloud Music, Musixmatch, Genius, YouTube captions through [yt-dlp](https://github.com/yt-dlp/yt-dlp).
- **Covers:** the Deezer and iTunes Search APIs.
- **Libraries:** [Electron](https://www.electronjs.org/), [electron-builder / electron-updater](https://www.electron.build/), [@coooookies/windows-smtc-monitor](https://www.npmjs.com/package/@coooookies/windows-smtc-monitor), [better-sqlite3](https://github.com/WiseLibs/better-sqlite3), [kuromoji](https://github.com/takuyaa/kuromoji.js), [pinyin-pro](https://github.com/zh-lx/pinyin-pro), [music-metadata](https://github.com/borewit/music-metadata), [dotenv](https://github.com/motdotla/dotenv), [esbuild](https://esbuild.github.io/).
- **Integrations:** [Spicetify](https://spicetify.app/), [Last.fm](https://www.last.fm/api), [Discord Rich Presence](https://discord.com/developers/docs/rich-presence/overview).

Vybecord is not affiliated with Discord, Spotify, or any of the services above.

## Support

- **In the app:** **Settings → About → Report a problem**.
- **Discord:** <https://discord.gg/Bn7YnY2Dn2>, for questions, ideas and new versions.
- **Issues:** <https://github.com/TheUnknownMurda/VybecordTS/issues>
- **Website:** <https://theunknownmurda.github.io/VybecordTS/>
- **User guides:** [English](USER_GUIDE.md) · [Français](GUIDE_UTILISATEUR.md)
