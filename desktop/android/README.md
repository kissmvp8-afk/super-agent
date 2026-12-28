# Super Agent for Android

A small app around the phone page the computer serves (`desktop/src/phone.js`, `desktop/src/mobile/`). It is the same
remote control as the page in a phone browser; the app only adds an icon on the home screen, a full-screen window, and its own
QR scanner, so nobody has to find the page again or add it to the home screen by hand.

- **First time:** the app's own page (`assets/setup.html`) asks to scan the QR code from 「设置 → 手机」 on the computer, or to type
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
- **灵动岛 (Live Updates, 2026-12-23):** with notifications on, each task in progress or waiting on the computer shows as one
  Android 16 Live Update (`LiveUpdates`): the promoted ongoing notification that Xiaomi HyperOS 3 draws on its Super Island,
  OPPO / OnePlus ColorOS 16 on Fluid Cloud, vivo OriginOS 6 on its Origin Island, Honor MagicOS 10 in its capsule, Samsung
  One UI 8.5+ in the Now Bar (one extra key, `android.ongoingActivityNoti.automation`) and stock Android as a status-bar chip.
  Older Android shows the same as an ordinary ongoing notification with a progress bar. What each says comes from the computer
  (`POST /api/live`, phone.js → `desktop/src/live-rooms.js`, the same picture the iPhone gets through PushWard): the stage,
  「等你…」 in orange, the few characters for the chip (`android.shortCriticalText`: 等你, `3/8`, `75%`, a metric value or the
  stage name; the islands of Xiaomi, OPPO and vivo read only these), and a progress bar. It asks when the app comes to the
  front, then about every minute while something is in progress (`LiveTick`, an inexact non-waking alarm), and InboxJob
  asks every ~15 minutes. A finished task says 已交付 for half an hour; a swiped-away one stays away until it changes
  (`LiveDismissed`). If Android 16 says Live Updates are off for the app, one notification says where the switch is.
  On Android 16 with Live Updates allowed, a message from the computer about something whose Live Update is already up adds no
  second notification: the Live Update itself rings once (`LiveUpdates.ring`; the message's `live` names it). Every other phone
  gets the ordinary notification as before.
  Built against API 23, so the Android 16 parts are extras set by their string keys; no foreground service (the API 23
  manifest cannot declare the type Android 14 asks for).
  To check on a phone: `adb shell dumpsys notification --noredact | grep -A3 com.superagent.app` should show
  `FLAG_PROMOTED_ONGOING`; vivo and ColorOS also want "allow background activity" for the minute-by-minute look.

## Build

No Gradle and nothing from Google's servers: everything comes from Ubuntu/Debian packages.

```sh
sudo apt-get install android-sdk-platform-23 aapt dalvik-exchange apksigner zipalign openjdk-17-jdk python3-pil
KEYSTORE=/path/super-agent-android.jks KEYSTORE_PASS=... ./build.sh /tmp/apk
```

It builds against API 23's `android.jar` (the newest one Debian packages), targets API 34 and runs on Android 7 (API 24) and
newer. Icons are made from `icon.png` and `icon-mark.png` in `desktop/build/resources/`. Every version must be signed with the same keystore, or phones
refuse to install the update over the old one; the keystore is kept out of the repository.

Raise `android:versionCode` (and `versionName`) in `AndroidManifest.xml` for each release.
