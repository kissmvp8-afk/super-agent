# Super Agent for Android

A small app around the phone page the computer serves (`desktop/src/phone.js`, `desktop/src/mobile/`). It is the same
remote control as the page in a phone browser; the app only adds an icon on the home screen, a full-screen window, and its own
QR scanner, so nobody has to find the page again or add it to the home screen by hand.

- **First time:** the app's own page (`assets/setup.html`) asks to scan the QR code from 「用手机连接」 on the computer, or to type
  the address. The app remembers that computer (scheme, host and port only) and opens its page; the one-time `#pair=` code
  goes along once, and the page keeps its own token, as in a browser.
- **After that:** it opens the computer's page straight away. If the computer does not answer and the page was never cached,
  the app shows 「连不上你的电脑」 with 再试一次 / 换一台电脑.
- **When the computer forgets this phone** (or the QR code was old), the computer's page falls back to its 「连上你的电脑」 view;
  the app notices and shows its scanner with the page's own words.
- Links to other sites open in the phone's browser. The camera is only ever allowed for the app's own page.
- **One QR code, every address:** the computer's page tells the app every address the computer has (its fixed public one,
  Tailscale, home Wi-Fi) and moves itself to the best one. The app remembers each address this phone is signed in at and, when
  the one it opens does not answer, tries the next before showing 「连不上你的电脑」.
- **Notifications:** Web Push does not reach a WebView, so after 「有事等你时通知我」 the app asks the computer itself
  (`InboxJob`, Android's JobScheduler, about every 15 minutes with a network) what it told since last time (`POST /api/inbox`),
  and shows it; a tap opens the request. Android 13+ asks for the notification permission the first time.

## Build

No Gradle and nothing from Google's servers: everything comes from Ubuntu/Debian packages.

```sh
sudo apt-get install android-sdk-platform-23 aapt dalvik-exchange apksigner zipalign openjdk-17-jdk python3-pil
KEYSTORE=/path/super-agent-android.jks KEYSTORE_PASS=... ./build.sh /tmp/apk
```

It builds against API 23's `android.jar` (the newest one Debian packages), targets API 34 and runs on Android 7 (API 24) and
newer. Icons are made from `desktop/build/resources/icon.png`. Every version must be signed with the same keystore, or phones
refuse to install the update over the old one; the keystore is kept out of the repository.

Raise `android:versionCode` (and `versionName`) in `AndroidManifest.xml` for each release.
