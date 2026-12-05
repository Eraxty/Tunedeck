Add TuneDeck

#### Application description

TuneDeck is a remote-first music player for LG webOS TVs, laid out like Spotify desktop. It plays the
viewer's own Spotify Premium account through Spotify's official Web Playback SDK (each user signs in with
their own Spotify developer key; nothing is bypassed), plus free music from Audius without an account.
Synced lyrics, queue, profiles, and colour themes / extensions from the Spicetify community.

Root isn't needed now. After the review I deleted the old helper and moved the phone sign-in and imports to
a JS service in the package, `com.ice.tunedeck.service`. It runs only while the sign-in dialog or the import
card is open on the TV. When you close them it stops listening on 8899 and 8900 and exits.

To open the phone page you need the random code from the QR. There's no CORS header anymore. Uploads are
limited to 32 MB and kept in memory, and the callback certificate is made again every time. Nothing runs
when the TV boots and nothing gets written outside the app.

People updating from 0.5 had the root helper, so on the first launch the app asks the Homebrew Channel
(`org.webosbrew.hbchannel.service/exec`) to remove it once: the init.d link, `/var/lib/webosbrew/tunedeck`
and the processes. Fresh installs never do this.

Source: https://github.com/Eraxty/Tunedeck (MIT)
Tested on: LG 43UM7300PTA, webOS TV 4.10.2

#### Submission checklist

- [ ] I have tested this application on a real webOS TV.
- [ ] I confirm that this submission complies with the repository rules.

#### AI-use declaration

- [ ] No AI tools were used.
- [ ] AI tools were used for limited assistance (for example, explanations, small snippets, or editing).
- [ ] AI tools were used for research or planning; the application was developed by a human.
- [ ] AI coding agents were used; an experienced developer has reviewed and tested all generated code.
- [ ] The application was produced primarily by AI without meaningful human development or review.
- [ ] Other (please describe below).
