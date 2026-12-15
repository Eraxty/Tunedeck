# Third-party code

Bundled third-party code keeps its own licence:

- qrcode-generator by Kazuhiko Arase: MIT, header of `app/js/vendor/qrcode.js`
- Figtree font: SIL OFL 1.1, `app/fonts/OFL.txt`

Babel standalone 7.26.4 (MIT) is not bundled: the app downloads it from jsDelivr (or unpkg) when it
converts a marketplace extension.

## Features rebuilt from Spicetify extensions

Written for TuneDeck, doing what these MIT-licensed extensions do on Spotify desktop. None of their
code is in here, and thanks to the people who made them:

- Sleep timer, and the time left on the queue page: Sleep Timer and Queue Time by Theblockbuster1,
  https://github.com/Theblockbuster1/spicetify-extensions
- Skipping very short songs: Auto Skip by daksh2k, https://github.com/daksh2k/Spicetify-stuff, and
  Auto Skip Tracks by Duration by Kamiloo13, https://github.com/Kamiloo13/spicetify-extensions
