<p align="center">
  <img src="docs/logo.png" width="128" alt="TuneDeck logo">
</p>

<h1 align="center">TuneDeck</h1>

<p align="center">A fast optimized Spotify styled music player for LG webOS TVs (Homebrew Channel or Developer Mode, no root)</p>

<p align="center">
  <a href="https://github.com/Eraxty/Tunedeck/releases"><img src="https://img.shields.io/github/downloads/Eraxty/Tunedeck/total?style=for-the-badge&color=1DB954" alt="Downloads"></a>
  <a href="https://github.com/Eraxty/Tunedeck/releases/latest"><img src="https://img.shields.io/github/v/release/Eraxty/Tunedeck?style=for-the-badge&color=1DB954&label=release" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/webOS%20TV-4.0%2B-A50034?style=for-the-badge" alt="webOS TV 4.0+">
  <a href="https://github.com/webosbrew/webos-homebrew-channel"><img src="https://img.shields.io/badge/Homebrew%20Channel-no%20root%20needed-6f42c1?style=for-the-badge" alt="Homebrew Channel"></a>
  <img src="https://img.shields.io/badge/Spotify-Premium-1DB954?style=for-the-badge&logo=spotify&logoColor=white" alt="Spotify Premium">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Eraxty/Tunedeck?style=for-the-badge" alt="MIT license"></a>
</p>

I made this because the official Spotify TV was very laggy and extremely unoptimised. This is a better client
for Spotify and includes many features such as a marketplace for themes and extensions.

![Home screen with a song playing](docs/screenshots/home.png)

![Fullscreen player with synced lyrics](docs/screenshots/player.png)

- **Spotify**: plays your Spotify music, playlists and Liked Songs through Spotify's official Web Playback
  SDK (requires Spotify Premium). Your TV will show as TuneDeck TV in Spotify Connect.
- **Without Spotify**: free music from [Audius](https://audius.co), plus importing your Spotify or YouTube
  library from a data export but I wouldn't recommend the free music
- Synced lyrics from [LRCLIB](https://lrclib.net); themes and extensions from the Spicetify community.

TuneDeck is free and non-commercial as Spotify's terms prohibit the use of the player for commercial purposes
and I love OSS

## Features

### Look like Spotify desktop

- Home with your quick picks like spotify desktop app which shows your top songs, your playlists, favourite
  artists and new releases
- Now Playing panel on the right showing the cover, live lyrics, next in queue and information
- Album art background that blurs and changes with every track sounds awesome

### Fullscreen player

- You can disable/enable cover, lyrics, and info in fullscreen player plus a dark mode
- Lyrics sync
- If the lyrics are a little bit early or late (unsynchronized), you can adjust that

### Playbacks

- Your TV will appear as TuneDeck TV in Spotify Connect, so you can control it even from your phone
- Queue page where you can jump to any track, move songs up or take them out
- Add a song, or a whole playlist or album, to the queue or to one of your playlists
- Shuffle and repeat as it works in Spotify
- Autoplay: similar songs keep playing when the queue runs out. You can turn it off in Settings
- Turn off the TV and come back later, your last song is still there paused at the same spot, just press play
- Like songs and add them to your playlist from the player
- Sleep timer: stop the music after 15, 30, 45 or 60 minutes, or at the end of the song you are on
- Skip very short songs, so skits and interludes do not interrupt an album
- Leave out songs marked explicit, and show or hide the little E next to the title
- Queue page shows how much time is left in the queue
- Party queue: friends scan a code on the TV and add songs from their phones, no app or Spotify account
  needed. The song with the most votes plays next

### Designed for the remote

- Easy navigation
- Magic Remote pointer and scroll wheel support
- Media keys support: yellow - lyrics, blue - player, red/green - lyrics synchronization
- Designed for the TV's weak hardware. Minimalistic but beautiful

### Marketplace

- Color themes from Spicetify community, saved for the current profile
- Three Spicetify extensions rebuilt for the TV: a sleep timer, skipping very short songs, and time
  left on the queue. None of them are on until you add them in the Marketplace

## Installation

Any LG TV that can install apps through the [Homebrew Channel](https://github.com/webosbrew/webos-homebrew-channel)
or Developer Mode works, root is not needed. Spotify sign-in, the phone imports and the party queue use a small service
that comes inside the app package. It only runs while the sign-in screen or the import card is open or a party is on,
and it stops after that, so nothing is left running in the background.

### From the Homebrew Channel

Go to the Homebrew Channel, choose TuneDeck and click Install. (It is not available just yet,
awaiting approval. In the meantime, you may use one of the methods below.)

### Manual ipk installation

Download `com.ice.tunedeck_<version>_all.ipk` from the
[latest release](https://github.com/Eraxty/Tunedeck/releases/latest), and select one of the options below.

- **webOS Dev Manager** (Windows, macOS, Linux): download it from
  [webosbrew/dev-manager-desktop](https://github.com/webosbrew/dev-manager-desktop), add your TV, and install
  the ipk using the Apps tab.
- **ares-cli** on your computer: configure your TV one-time using `ares-setup-device`, and then run
  `ares-install com.ice.tunedeck_<version>_all.ipk`.
- **Rooted TV SSH access**:

  ```bash
  scp com.ice.tunedeck_*_all.ipk root@<tv-ip>:/tmp/tunedeck.ipk
  ssh root@<tv-ip> "luna-send -i luna://com.webos.appInstallService/dev/install '{\"id\":\"com.ice.tunedeck\",\"ipkUrl\":\"/tmp/tunedeck.ipk\",\"subscribe\":true}'"
  ```

Updating from 0.5 or older: those versions set up a helper that ran as root and started with the TV. On the
first launch of 0.6 TuneDeck removes it through the Homebrew Channel (the boot link,
`/var/lib/webosbrew/tunedeck` and its processes). If you never had it, nothing happens.

### Development

Rooted SSH and `ares-cli` on your computer:

```bash
TV_HOST=root@<tv-ip> ./scripts/deploy.sh
./scripts/release.sh
```

Tests for the service run on normal Node and on Node 0.12 too, because that's what webOS 4 runs services
on. The app test opens the app in Chromium with the real service behind it (Spotify's servers are mocked)
and needs `playwright-core`.

```bash
NODE_PATH=test/stub node test/service-test.js
docker run --rm -v "$PWD":/w -w /w -e NODE_PATH=test/stub node:0.12 node test/service-test.js
CHROME=/path/to/chrome node test/app-test.js
```

## Spotify sign-in

To let the app sign in to Spotify, it has to have a unique key ("Client ID"), that was generated individually
by the listener who uses it. Thus, every listener has to set up their own key once. It takes about 2 minutes
and requires Spotify Premium.

1. On the TV screen: First launch Sign in with Spotify (later: Settings → Sign in with Spotify or
   Add profile → Sign in with Spotify).

2. Make sure your phone is connected to the same Wi-Fi as your TV and scan the QR code.

3. On the phone:
   1. Sign in to the Spotify developer dashboard with *your* Spotify account.
   2. Create an application called TuneDeck.
   3. Add the Redirect URI, as shown on the phone screen (copy button), e.g.,
      `https://192.168.1.3:8900/callback`.
   4. Select Web API and Web Playback SDK, agree, and Save.
   5. Copy your application's Client ID into the phone screen and click on Send to TV.

4. Click Log in with Spotify. Your phone will warn you that the connection isn't secure; click on
   Advanced, then Proceed. Your TV makes this certificate fresh for every sign-in and it is only used to
   complete the login process.

5. Log in to Spotify and click on Agree. Then the TV will log in by itself.

The TV will remember your key for your profile and will skip the login process during the following launches.
Only the Client ID gets sent to the TV. Never disclose Client ID of your TV to anyone and never share your
Client secret. Reserve your TV IP address within your router to make sure the redirect address works.

## Usage instructions

It is built keeping in mind the concept of desktop client of spotify and comes with same UI. You can browse
the app using your lg remote just like you do with other apps on the TV.

## Troubleshooting

- **“Site can't be reached” on the phone**: the phone isn’t on the same WiFi network as the TV (mobile data
  or guest network) or the router segregates devices, Instead use a computer connected to the same WiFi.

- **“INVALID_CLIENT: Invalid redirect URI” / “redirect_uri not matching configuration”**: the Redirect URI is
  not configured in the Spotify app you are using. Add the redirect URI exactly as described and press Save.

- **“This Spotify account isn't on the app's allowed users list”**: you are trying to login using another
  Spotify account than the one used to create the key. Either use the same account or add another Spotify
  account as an additional user in the “Users and access” section of the dashboard.

- **Marketplace Extensions**: the Extensions tab lists three, and they are TuneDeck's own: sleep timer,
  skipping very short songs, time left on the queue. Add or remove them there; they start removed. You can no longer download
  the Spicetify ones. They poke at Spotify's desktop app and did nothing here. See THIRD_PARTY_NOTICES.md
  for who wrote the originals.

- **“Not found. Scan the code on the TV again.”**: the address on your phone is from an older session. You get
  a new address every time the sign-in screen or import card opens, so scan the code that the TV shows now.

- **Logs**: `ares-inspect com.ice.tunedeck` shows them. With a sign-in or import screen open
  they are also written into `/tmp/tunedeck-app.log` on the TV.

## Restrictions by Spotify (developer apps, 2026)

- No music videos or Canvas loops
- No automix playlists
- No crossfade overlap or 8D for Spotify songs: Spotify's player for other apps plays one stream at a time
  and its audio can't be processed by the app

