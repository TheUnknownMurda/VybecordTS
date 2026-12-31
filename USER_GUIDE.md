# Vybecord — Getting started

Vybecord shows what you are listening to on your Discord profile, with the lyrics scrolling in real time.

**Nothing to install into Spotify, nothing to install into your browser.** The app reads Windows' own media player information. Two optional extensions — one for Spotify, one for your browser — add detail, but everything works without them.

---

## What you need

- **Windows 10 version 1809 or newer** (released late 2018 — if your PC is up to date, you are fine)
- **The Discord desktop app**, installed and running — the browser version will not work
- That is all.

---

## Install

1. Download `Vybecord-<version>-setup.exe` from the [releases page](https://github.com/TheUnknownMurda/VybecordTS/releases)
2. Run it, pick a folder, follow the installer
3. Open Vybecord
4. Play some music

Your Discord status updates on its own. The first time, Vybecord opens on **Help & setup**, a short checklist that ticks itself off: the Discord app is open, and something is playing. The optional add-ons are listed under it.

> **Windows shows a SmartScreen warning?** The app is not signed with a paid certificate. Click "More info" then "Run anyway".

---

## Day to day

### Closing the window does not quit

Vybecord keeps running in the notification area, next to the clock. Click the icon to bring the window back, or right-click → **Quit** to actually exit. The same right-click menu works without opening the window: it shows the song playing, opens any page (**Go to**), and has switches for **Show on Discord**, **Lyrics** (in Vybecord and on Discord, in Vybecord only, or off; one submenu per presence when there are several), **Translate lyrics on Discord**, the number of **Presences**, which players are detected (**Detection**, one switch per platform as in Settings), **Hide when paused**, **Hide when I’m away**, **Hide during Spotify ads** and **Launch at sign-in**, plus **Check for updates**. They are the same settings as in the window.

You can change this under **Settings → App & window → Close to tray**. The same page has **Theme** (dark or light) and **Accent colour**, the green of the buttons, switches and links: pick a swatch or any colour, and the background takes its tint too (Emerald, the default, keeps the original neutral background). Your Discord card keeps Discord's own colours.

### After an update

Updates download on their own and install when you quit. The first time you open the window on the new version, **What's new** shows what changed, with a link to the full release notes. It shows once; **Settings → About → What's new** brings it back.

### The pages

| Page | What it does |
| --- | --- |
| **Now playing** | Two sides, like a mirror. **On your screen**, on the left: the current track (cover, title, artist, album, player and progress; paused, it stays on the card with its bar stopped, until you close the player or switch its detection off) and the scrolling lyrics (click them for the whole song, or **Big lyrics** to fill the window with them, Spotify style; **Esc** closes it). Lyrics found without timings show as plain text you can scroll, marked **Words only**. **On Discord**, on the right: your card as your friends see it, with its **Source** menu, which picks the player it follows. **Click any part of the card** (or **Customize**) to change it: what the lines show, the verb, the icon on the cover, your button… In the middle, switches with an arrow toward the side they change: **Visible** takes your status off Discord or puts it back, **Lyrics** moves one step at each click: on both sides (← Lyrics →), in this window only (← Lyrics: your card shows the title and artist instead), then off, **Romanise** and one of the two **Translate** act on Discord, the other **Translate** on the window, and **Hide on Discord when** covers pauses, being away and Spotify ads. **Why?** says what is keeping your card off Discord, with a button to fix it. |
| **Lyrics** | Your own lyrics library: **My lyrics**, **Blocked** (lyrics you marked as wrong) and the offline **LRCLIB dump**. **Add lyrics** imports or writes new ones, each entry of **My lyrics** can be shared on LRCLIB, and **Export** / **Import** share your whole library with a friend as a file (see below). |
| **Activity** | What you listened to over 7 days, 30 days, 12 months or all time, for all your music or one platform (pick it in the row of chips, or click it under **By platform**): time listened and how it compares with the period before, a chart, each platform's share, the hours of the week you listen most, your records and streaks, top artists, tracks and albums, the artists new to you, and your recent plays (**See all** opens the full history). Twitch and Kick, under **Live**, have a view of their own: channels, categories and sittings, kept out of the music totals. It updates by itself as songs finish. |
| **Settings** | Discord presence, Lyrics & translation, Detection, Integrations (browser extension, Spotify through Spicetify or your own Spotify app, Last.fm), App & window, and About. The search box finds any setting. |
| **Help & setup** | The setup checklist, at the bottom of the sidebar. |

The bottom of the sidebar also says whether Discord is connected and what is being detected.

Tip: keys **1–4** jump between Now playing, Lyrics, Activity and Settings. **Ctrl+Q** quits.

### Sharing your lyrics with a friend

In **Lyrics → My lyrics**, **Export** (next to the search box) saves all your lyrics to one file, to send to a friend, over Discord for instance.

To add a friend's lyrics to yours, click **Import** on the same page and pick the file they sent. Before anything is saved, the window says what will happen:

- Songs you don't have are added.
- Songs you already have, with the same lyrics, are left as they are.
- Songs you already have with other lyrics keep yours, unless you tick theirs. **Compare** shows both versions side by side, and **Use theirs for all** ticks every one.

Nothing you already have is deleted. The file also works as a backup: import it into a new install to get your lyrics back. A `custom-lyrics.sqlite3` copied out of another data folder can be imported the same way.

To import your file, your friend needs a version of Vybecord that has **Import**. Copying `custom-lyrics.sqlite3` into a data folder instead replaces the whole library there.

### Sharing your lyrics on LRCLIB

[LRCLIB](https://lrclib.net) is the free lyrics database that LRCGET and many music players download their lyrics from. Lyrics you timed yourself can go there too: in **Lyrics → My lyrics**, click the upload button on an entry (**Publish to LRCLIB**).

- The window shows exactly what will be sent: the title, artist, album, duration and the timed lines. The same lines without their timings go along as plain lyrics.
- LRCLIB needs an album and a duration, and matches lyrics to a song by its length, to within 2 seconds. If the entry has neither, fill them in right there (the duration as `3:31` or `211`); they are saved to your library as well.
- Only timed lyrics can be published. If some lines have no timing, it says so: time them first with **Re-time these lyrics**.
- It also says what LRCLIB already has for the song. If it has exactly your lines, there is nothing to publish.
- Tick **I understand this is public**, then click **Publish to LRCLIB**. Sending takes a few seconds: LRCLIB has every sender solve a small puzzle first, to keep spam out.

To send several at once, click **Publish several** next to the search box. Tick the entries you want (**Select all ready** ticks every one that is ready; those missing something have a **Fix** button that opens their own window), tick **I understand this is public**, and publish. They go one after the other, a few seconds each, and each row says how it went. If LRCLIB stops answering or asks to slow down, the rest stay unsent and ticked, to try again later. **Stop after this one** ends the batch early.

It is public and permanent: anyone can download the lyrics, and LRCLIB has no way to delete them. A later publish for the same song adds a newer version, which then replaces yours for everyone. Entries you published show **On LRCLIB**, and so do entries LRCLIB turns out to have already, line for line (one copied from the LRCLIB dump, say); hover the mark to see which. The same version cannot be sent twice. LRCLIB's search can take up to a day to show new lyrics.

---

## Common problems

### Nothing is detected

On **Now playing**, open the **Source** menu. It lists every player Windows reports; if it is empty, your player does not talk to Windows.

**How to check:** press a media key (play/pause) on your keyboard. If the Windows volume overlay shows the track name, Vybecord can see it too. If it shows nothing, Vybecord cannot see it either — that is a limitation of the player, not the app.

### The status does not show on Discord

- On **Now playing**, click **Why?**, top right: it checks everything between the song and your card and says what is in the way, with a button that fixes it.
- Discord must be the **desktop app**, and must be running
- Look at the bottom of Vybecord's sidebar: if it says **Discord not found**, the connection failed. Restart Discord, then Vybecord. When Discord is connected but nothing shows, the line under it says why (Rich Presence off, hidden while you are away, an ad…).
- In Discord, check **Settings → Activity Privacy → Display current activity** is on

### No lyrics

- Check that **Settings → Lyrics & translation → Show lyrics** is not **Off**. On **In Vybecord only**, they show in the window but not on your card
- Some tracks simply have no synced lyrics published anywhere
- From a browser tab, the published title is often the video name ("Artist - Title (Official Video)") rather than a clean track title, which makes matching less reliable

### No lyrics on a YouTube video

Captions are a fallback, used only when no synced lyrics exist for the track. They need **yt-dlp**, which now ships with Vybecord — there is nothing to install.

**Settings → Lyrics & translation → YouTube captions** shows which copy is in use. To run your own instead, drop `yt-dlp.exe` in the folder that card opens; it takes priority over the bundled one.

Not every video has captions, and the video has to be findable by its title and channel — the browser tells Windows what is playing, but not which page it is on, so Vybecord searches YouTube for it.

What isn't said is left out of the lines: tags like **[Music]**, **[Applause]** or **[Musique]**, and the ♪ around sung lines. YouTube's **[ __ ]** for a bleeped word stays.

An **age-restricted** video shows "🔞 CC unavailable": YouTube gives its captions only to a signed-in, age-verified account. If you watch it in a browser with the extension, turn on **Share my YouTube sign-in for captions** in the extension's options (off by default; your browser asks for permission). The extension then hands your YouTube cookies to Vybecord, only for videos that come back age-restricted, and the captions replace the 🔞 line a few seconds later. Vybecord keeps the cookies in memory only. A browser that isn't signed in to YouTube has nothing to lend.

### Lyrics are out of sync

On **Now playing**, use the **−250 / +250** buttons under the lyrics. The offset is saved for that track only, so it is right again the next time the song comes round without pulling every other song off. Tracks you have never corrected use the default under **Settings → Lyrics & translation → Default timing offset**.

### Wrong lyrics

On **Now playing**, click **Wrong lyrics?** under the lyrics and say what is wrong:

- **The words are wrong** — that result will never be reused for this track, and the next source gets its turn. You can undo it under **Lyrics → Blocked** (**Allow again**).
- **The timing is off** — the lines are carried over to the lyrics editor, where **Sync while playing** lets you re-time them against the song and save your own copy. Your copy wins over anything fetched online.

### My status disappears during Spotify ads

That is on purpose. Without the filter your Discord profile would announce "Monster Energy" as though it were a song.

Spotify does not flag its ad breaks — it just swaps the track metadata for the advertiser's. Vybecord spots them by **duration**: every ad observed ran 30 seconds, while the shortest of 44 real tracks sampled ran 83. So a Spotify track under a minute is treated as an ad.

Album interludes and skits are spared: an interlude belongs to the album already playing, an ad never does.

While an ad plays the window says "Advertisement", so you know it is not a bug. You can turn the filter off under **Settings → Discord presence → Hide during Spotify ads**.

### My status disappears when I step away

Deliberate, and adjustable. After ten minutes without keyboard or mouse input — the same delay after which Discord itself flips you to Idle — Vybecord takes the presence down, exactly as Discord's own Spotify integration does. Touch the machine and it comes straight back on whichever line the song has reached.

The music is never interrupted; only the publishing to Discord is paused. **Now playing** says so while that is the case, so an empty profile is never a mystery.

The delay lives in **Settings → Discord presence → Away after**, and the switch just above it, **Hide when I'm away**, turns the whole thing off.

### With nothing playing, my card says "Nothing playing"

Once no player has anything at all, presence 1 shows **Listening to Vybecord · Nothing playing** with the Vybecord logo. For its first five seconds Discord's Active Now list still shows the last player's icon beside it; then the card moves onto Vybecord's own application and the icon follows. To show nothing at all instead, turn on **Hide when paused**.

### I skip several songs and my card does not show each one

On purpose. Discord passes on at most five changes of your profile every twenty seconds, so sending every song you skip left your friends looking at one you had already left. The first song you skip to shows at once. After that your card goes straight to the song you stop on, about a second after your last skip. The Vybecord window follows every one.

### The cover does not show on Discord (but shows in the window)

The window reads the artwork straight off your disk. Discord cannot — it needs a URL. So Vybecord publishes the cover your player shows (Spotify's, Apple Music's, or the one inside a local file) to its own cover store, and Discord loads it from there: never the audio, and with camera and location tags stripped first. That is **Settings → Integrations → Cover images → Publish the player's cover**, on by default.

Only when there is no such cover — that switch is off, or the player gave none — does Vybecord look the album up on a public music catalogue (Deezer, then Apple's iTunes) instead.

So a placeholder on Discord means one of two things: that switch is off and the track is in no catalogue, or it is a live stream, which is never looked up.

### Getting more detail from browser playback

Windows tells Vybecord what is playing, not which website it is on: a SoundCloud tab and a YouTube tab look identical.

The optional browser extension fixes that. **Settings → Integrations → Browser extension** walks you through it:

- **Chrome, Edge, Brave, Opera, Vivaldi** — click **Open the extension folder**, open your browser's extensions page (the card copies its address for you), turn on **Developer mode**, click **Load unpacked** and pick that folder.
- **Firefox 140 or newer** (also Zen, LibreWolf, Waterfox, Floorp) — download `vybecord-extension-<version>-firefox.zip` from the [releases page](https://github.com/TheUnknownMurda/VybecordTS/releases/latest), open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on** and pick the zip. Firefox removes temporary add-ons when it closes.
- **Safari** isn't supported: there is no Safari for Windows.

Its icon opens a settings page with a switch per site — Spotify, YouTube, SoundCloud, Bandcamp, Amazon Music, Twitch, Kick, Prime Video, Netflix, Disney+, Paramount+, Apple TV, Crave, Crunchyroll, and **Other sites** (see *Any other site* below) — all on by default, and the optional **Share my YouTube sign-in for captions** switch (off by default, see the captions section above).

When you install it, your browser warns that the extension can *Read your browsing history*. That is the `tabs` permission, which lets it see the address of a tab: it sends the app the address and title of the tabs making sound on sites it has no script for, and nothing else, so the card can name the site. See *Any other site* below.

Once it is loaded, the card shows **Connected** within half a minute, even with nothing playing, along with the version running, what it is sending and which sites are switched off in its settings. It says **Checking…** for the first half minute after Vybecord starts. After a Vybecord update that brings a newer extension, it says **Update needed**: click the reload arrow on the extension in your browser's extensions page.

With it, each site is identified properly, the presence links straight to the track, and the progress bar reads the page's own audio element instead of the coarser system position. Without it, everything below still applies.

### Spotify details without Spicetify

Spicetify is the fullest way to read Spotify, but it patches the Spotify app. If you have **Spotify Premium** and would rather not, Vybecord can ask Spotify's own API instead, with a Spotify app of your own. **Settings → Integrations → Spotify → Spotify without Spicetify** walks you through it:

1. On the [Spotify developer dashboard](https://developer.spotify.com/dashboard), create an app (any name and description). Where it asks which APIs you plan to use, tick **Web API**.
2. In the app's settings, add this Redirect URI, exactly: `http://127.0.0.1:8889/callback`. The card has a **Copy** button for it.
3. Paste the app's **Client ID** into the card and click **Save**. There is no secret to copy.
4. Click **Sign in with Spotify** and approve the page that opens in your browser. It only lets the app see what you are playing.

You then get the real cover, every artist, the playlist, shuffle and repeat and the exact position, on whatever device you play (the PC, the web player, your phone). Spotify's own lyrics are the one thing it cannot give: lyrics come from the usual sources. A track change shows within a few seconds rather than instantly. While Spicetify is reporting, this stands by.

Spotify only runs such an app while its owner (you) has Premium. If the card says Spotify refused, add your Spotify e-mail under **User Management** in the app's settings. Spotify ends the sign-in six months after you signed in, so the card warns you two weeks ahead; sign in again then. If Spotify's page says **INVALID_CLIENT: Invalid redirect URI**, the Redirect URI in your app isn't exactly the one above.

### SoundCloud shows as a browser, not as SoundCloud

Without the browser extension, Windows tells Vybecord what is playing but not which website it is on: a SoundCloud tab and a YouTube tab look identical. Install the extension (above) and SoundCloud is announced as SoundCloud, with a link to the track.

Even without it, the track and artist are parsed with SoundCloud's conventions in mind, so an upload titled "Artist - Track (prod. Someone)" resolves to the right artist rather than the uploading account. Lyrics, cover art and the presence itself are unaffected — they key on the track and artist, not the site. Until the site is identified, that tab is governed by the **Other browser tabs** switch under **Settings → Detection** rather than the **SoundCloud** one.

### Twitch and Kick

With the extension, a Twitch or Kick tab gets a card for whatever it is on:

- **A live channel** — the channel, the stream's title, the category, and how long it has been live.
- **An offline channel** — the channel and **Offline**, with its last stream's title on the cover. It only takes a card nothing else wants, so music always comes first. To have such a tab show nothing at all, turn off **Offline channels** under **Settings → Detection**.
- **A past broadcast or a clip** — the channel, the video's title and a progress bar. These used to show up as YouTube.

The channel's name and picture come from Twitch itself (and from Kick's own site on Kick), so a card no longer opens on somebody else's name or on your own avatar while the page loads. The picture stays the channel's, the category shows when you hover it, and clicking it opens the category's page (Just Chatting, the game being played…). On Kick that link needs the extension 2.2.3 or later; before that, the picture opens the channel. After updating Vybecord, click the reload arrow on the extension in your browser's extensions page so it picks up the new version.

**Kick captions as lyrics.** Turn on captions (**CC**) in Kick's player and, on a live channel or a past broadcast, what is said shows on the card the way a song's lyrics do: the line before on top and, under it, the line being said. The **Now playing** window follows the player word by word. The Discord card changes at most once every four seconds, because Discord shows no more than five changes per twenty seconds on a profile; each change picks up where the last one stopped, so no line is left out. When people talk fast, the card can fall a few seconds behind, and it skips ahead if it gets more than 12 seconds behind. With lyrics on another card at the same time, the captions get what that card leaves of Discord's limit, and change less often. The **Now playing** window marks them **Live captions** (just **Captions** on a past broadcast). It works with both kinds Kick offers: captions that come with the stream, and the ones Chrome makes from the stream's sound. The extension reads them off the player, so it only sees them while they are on, and the card goes back to the stream's title when nobody has spoken for 25 seconds. Skip ahead or back in a past broadcast and the lines start over from where you land. With translation on, each line is translated once it is complete. When people talk fast, Kick's own player skips lines it has no room for, and those can't reach the card either. The **Lyrics** switch keeps them in the window only, or turns them off, like any lyrics. Twitch streams and past broadcasts, and clips on either site, have no lyrics.

### YouTube Shorts

With the extension (2.2.2 or later), a Short gets a card of its own instead of passing as a browser tab:

- **[Shorts]** before the Short's title, and its hashtags after it, wherever the title had them (#shorts itself goes: [Shorts] already says it);
- its channel, which opens the channel's page. When the extension cannot read the link off the page, Vybecord asks YouTube for it, so the link can come a few seconds after the Short;
- the Short's own picture, upright, rather than a strip of it between two blurred bands;
- **YouTube Shorts** as the third line, and the Short's own progress bar, from its start to its end, which starts over with every loop;
- **Watching**, or **Listening to** if you prefer: that is **Settings → Discord presence → Activity type for Shorts**, also a click away on the card's verb in **Now playing**. It covers every card, and everything that is not a Short keeps its own verb;
- the button opens the Short.

A Short is never looked up as a song: its title is not a song's name, and a song playing under it is a few seconds from the middle, which a song's timings would not follow. If the Short has captions on YouTube, what is said shows on the card, like a video's. Shorts stay out of the listening history, **Activity** and Last.fm, the way an offline channel does. Without the extension, Windows only sees a browser tab, and a Short shows the way it used to.

### Prime Video

With the extension (2.3.0 or later), a film or an episode playing on primevideo.com, or on Prime Video on an Amazon site (amazon.com, amazon.ca, amazon.co.uk, amazon.fr…), gets a card of its own, under the **Prime Video** application:

- the film's or the show's name, then the episode as **S1 E3 · Name** (nothing for a film);
- the poster, when the page you started from is the title's own; otherwise, when the player moved on to something by itself, Prime Video's logo;
- the progress bar, from the start of the film or the episode to its end;
- **Watching**, or **Listening to** if you prefer: **Settings → Discord presence → Activity type for films and series**, also a click away on the card's verb in **Now playing**. It covers every card and every film site;
- the button, **Watch on Prime Video**, and the title and the cover open the title's page, or a search for it on Prime Video.

**Subtitles as lyrics.** Turn on subtitles in Prime Video's player and they show on the card the way a song's lyrics do, as the player shows them: a subtitle of two rows takes both lines of the card, and a one-row subtitle goes under the row before it. The **Now playing** window marks them **Subtitles**. They are read off the player, so they are in the language you picked there, and with subtitles off nothing is read. Skip ahead or back and the lines start over from where you land; the next episode starts its own; and when nobody has spoken for 25 seconds, the card goes back to the title. With translation on, each line is translated. The **Lyrics** switch keeps them in the window only, or turns them off, like any lyrics.

A paused film takes its card off Discord, as a paused song does. Films and episodes are never looked up as songs and stay out of the listening history, **Activity** and Last.fm. **Settings → Detection → Prime Video** turns the whole thing off. Without the extension, Windows only sees a browser tab.

After updating Vybecord, click the reload arrow on the extension in your browser's extensions page so it picks up Prime Video: a browser that installed the extension from a store asks you to allow the new sites first.

### Netflix

With the extension (2.4.0 or later), a film or an episode playing on netflix.com gets a card of its own too, under the **Netflix** application:

- the film's or the show's name, then the episode as **E3 · Name**, or **S1 E3 · Name** when the player names the season (nothing for a film);
- Netflix's logo, since the page you watch on names no poster;
- the progress bar, from the start of the film or the episode to its end;
- **Watching**, or **Listening to** if you prefer: **Settings → Discord presence → Activity type for films and series**, as for Prime Video;
- the button, **Watch on Netflix**, and the title and the cover open the page you are watching on.

Netflix shows the title only while its controls are on screen. If the card hasn't come up a few seconds after you start something, move the mouse over the video once: until the title has shown, Vybecord has nothing to call it. It then keeps the name for as long as you stay on that film or episode. When the player goes on to the next episode by itself, the card names the show alone until the controls show again.

**Subtitles as lyrics**, as on Prime Video: turn on subtitles in Netflix's player and they show on the card as the player shows them, marked **Subtitles** in **Now playing**, in the language you picked there. With subtitles off, nothing is read. Netflix draws the subtitles of some languages (Japanese, Chinese, Arabic and a few others) as pictures, and those have no text to show.

During an ad the card leaves Discord, as it does for a pause, and comes back with the film. Films and episodes are never looked up as songs and stay out of the listening history, **Activity** and Last.fm. **Settings → Detection → Netflix** turns the whole thing off.

**Not tried on the real Netflix yet.** The extension reads Netflix's player from what others have published about it, and nobody working on Vybecord has had a Netflix account to check it against. If the card doesn't show, or shows the wrong thing, say so with **Settings → About → Report a problem** so it can be fixed.

As with Prime Video, after updating Vybecord click the reload arrow on the extension in your browser's extensions page so it picks up Netflix: a browser that installed the extension from a store asks you to allow the new site first.

### Disney+, Paramount+, Apple TV, Crave and Crunchyroll

With the extension (2.6.0 or later), a film or an episode playing on disneyplus.com, paramountplus.com, tv.apple.com, crave.ca or crunchyroll.com gets a card of its own, built like Netflix's:

- the film's or the show's name, then the episode as **S1 E3 · Name** (nothing for a film);
- the poster or the episode's picture when the page names one, the site's logo otherwise;
- the progress bar, from the start of the film or the episode to its end;
- **Watching**, or **Listening to**: **Settings → Discord presence → Activity type for films and series**, which sets it for every film site at once;
- the button, **Watch on Disney+** (or Paramount+, Apple TV, Crave, Crunchyroll), and the title and the cover open the page you are watching on.

Each of the five has its own Discord application, so your profile reads *Watching Disney+* (or Paramount+, Apple TV…), with the site's logo as the badge on the picture and as its icon in Discord's **Active Now** list.

**Subtitles as lyrics**, as on Netflix, wherever the player writes them as text: turn them on in the player and they show on the card, marked **Subtitles** in **Now playing**. Crunchyroll paints most of its subtitles onto the picture, and those have no text to show.

A paused film, or an ad on Crave, takes the card off Discord. Films and episodes stay out of the listening history, **Activity** and Last.fm. **Settings → Detection** has a switch for each site. Vybecord also recognises the Windows apps of Apple TV (which it used to take for Apple Music), Disney+, Crunchyroll and Paramount+, without their subtitles.

**Not tried on the real sites yet.** The extension reads these players from what others have published about them, and nobody working on Vybecord has had an account to check them against. If a card doesn't show, or shows the wrong thing, say so with **Settings → About → Report a problem** so it can be fixed.

After updating Vybecord, click the reload arrow on the extension in your browser's extensions page so it picks up the new sites: a browser that installed the extension from a store asks you to allow them first.

### Amazon Music

The Amazon Music desktop app was already detected. With the extension (2.6.0 or later), its web player is too, on music.amazon.com and the other countries' sites (music.amazon.ca, .co.uk, .fr…): the song, the artist, the album and its cover, the exact position, and links to the artist and the album. Before, Windows only saw a browser tab, and Vybecord took it for Spotify. Lyrics are looked up as for any song, and the songs go in the listening history and on Last.fm.

**Settings → Detection → Amazon Music** covers the app and the web player; it used to ride on **Other desktop apps**. Amazon Music has its own Discord application too, with its logo as the badge.

### Any other site

A video or a song on a site that has no card of its own (Facebook, Dailymotion, Vimeo, a news site…) goes up under the **Vybecord** application, with Vybecord's V as the badge on the picture. With the extension (2.7.0 or later):

- the title, then **the site's name** where the artist goes;
- **Open on** and the site's name as the button, to the page you are on;
- the title opens that page, and the site's name opens the site's front page.

The extension sends the app the address and the title of the tabs making sound on such sites, never a private window's, and never what follows `?` or `#` in an address, where sign-ins and searches live. Vybecord keeps them in memory only: each report replaces the last, they are dropped after 75 seconds, and the site leaves its card when that video or song ends. Nothing of them is written to your PC, not even the log. A server on your own network (Jellyfin, Plex, an address with a port) is never named. To stop sending addresses, turn off **Other sites** in the extension's settings: a card already naming a site loses it at once.

Without the extension, Windows cannot say which site a tab is on. Such a card shows the page's own artist when it publishes one, or your browser's name (*Edge*, *Chrome*…), with no button: it used to pass for YouTube, with a YouTube search behind its button.

Deezer, Tidal, Bandcamp and the desktop players (VLC, foobar2000, MusicBee, AIMP, Winamp…) have no Discord application of their own either: they go up under Vybecord, with the V as the badge, and keep their artist.

After updating Vybecord, click the reload arrow on the extension in your browser's extensions page so it picks up the new permission.

### Two things playing at once

On **Now playing**, open the **Source** menu and pick the one you want announced. It stays pinned until you pick **Automatic**.

Or show them all. **Settings → Discord presence → Several presences** puts up to five cards on your profile: the song in Spotify on presence 1, the video in the browser on presence 2, a stream in another tab on presence 3, say. The highest-ranked thing playing is presence 1 (a music app beats a video, a video beats an unnamed tab), the next is presence 2, and so on. With more than one:

- Tabs of the same site are separate things: four Twitch streams open side by side take four cards. A Discord application carries one card, so once the platform's own applications are taken the others borrow one — the default Vybecord application, then a platform application nothing is on — and the card names its platform in the header either way. Discord's **Active Now** list shows the borrowed application's logo, though, so a card goes back to its platform's application as soon as one is free.
- **Lyrics on presence N** picks which cards sing along, and which keep their lyrics in Vybecord only — any combination.
- **Activity type on presence N** gives each card its own verb: *Listening* for the song, *Watching* for the stream. Cards 2 to 5 say the same as presence 1 until you change them.
- **Now playing** shows every card on its **On Discord** side; click a small one to see its lyrics and draw it whole. Its **Source** menu pins that presence to a player, so it never swaps with another, and clicking its parts changes them.
- The listening history (and so **Activity**) and Last.fm follow presence 1 only.
- With lyrics on two cards or more, the cards can swap places on your profile at each line: Discord puts the card that changed last on top, and Vybecord cannot hold the order. The window warns you when lyrics go on a second card. Setting the other cards to **In Vybecord only** keeps their lyrics in the window and the order still. A *Playing* card always sits above *Listening* and *Watching* ones.

Each card is a Discord application of its own. Spotify, SoundCloud, Apple Music, Amazon Music, Prime Video, Netflix, Disney+, Paramount+, Apple TV, Crave and Crunchyroll have one each, YouTube three, and Kick and Twitch five each, so up to five Kick or Twitch streams all keep their logo; a card whose platform has no application left borrows a free one. With the default that makes twenty-five applications for five cards at most, so there is nothing to set up.

---

## FAQ

**Does this need Spotify Premium?**
No. Vybecord reads what Windows already knows, and Spicetify works with a free account too. Premium only matters if you choose to read Spotify through its API instead of Spicetify (see *Spotify details without Spicetify*).

**Do I need Spicetify or a browser extension?**
No. Older versions did; this one does not. Both are optional extras: Spicetify adds instant track changes, Spotify's own lyrics and the DJ (the card names it, and the DJ's voice between songs gets no lyrics and no history) (set it up under **Settings → Integrations → Spotify**), and the browser extension tells Vybecord which site a tab is on. With Premium, your own Spotify app gives most of what Spicetify gives without touching Spotify.

**What does it work with?**
Anything that appears in the Windows media overlay: Spotify, browser tabs (YouTube, SoundCloud, Deezer…), VLC, foobar2000, MusicBee, AIMP, Apple Music, Tidal, Amazon Music.

**Does my data leave my PC?**
Track and artist names go to the lyrics services (LRCLib, Netease, Musixmatch, Genius) to look lyrics up, to Deezer and Apple's iTunes to find the album cover (and, for Apple Music, the album page the cover opens on Discord, as Spotify's does), and to Discord for the status. The cover your player shows (Spotify's, Apple Music's, a local file's) is published to Vybecord's cover store, stripped of its metadata, and only when there is none is a catalogue asked — switch that off under **Settings → Integrations → Cover images**. For a Twitch channel, the channel name goes to Twitch to get its title, picture and stream start. For a page on another site, its name and address (without what follows `?` or `#`) go on your card, as any card's links do. If you turn on translation, the lyric lines go to the translation service; if you enable Last.fm, your plays go there; if you sign in with your own Spotify app, Vybecord asks Spotify what you are playing. Your history, settings and imported lyrics stay local, unless you publish an entry to LRCLIB yourself. The full list is in the [privacy policy](https://theunknownmurda.github.io/VybecordTS/privacy/).

**Where are my files?**
In `%APPDATA%\Vybecord` — paste that into Explorer.

**I'm coming from VybecordTS 1.x — do I lose anything?**
Your config, lyrics database and history all carry over. Windows alone does not expose playlist context, shuffle/repeat state or clickable track links; the optional Spicetify and browser extensions bring them back. Uninstall the old 1.x Spicetify extension and the Tampermonkey scripts — the new Spicetify extension is set up from Settings instead.

---

## Support

Something broken? Use **Settings → About → Report a problem** in the app (also on **Help & setup**), or open an issue on [GitHub](https://github.com/TheUnknownMurda/VybecordTS/issues). A report gets no reply in the app: for a question or an idea, join the [Vybecord Discord server](https://discord.gg/Bn7YnY2Dn2), also linked from **Settings → About** and **Help & setup**.
