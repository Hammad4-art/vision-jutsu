# Vision Jutsu: browser extension

Hand-sign jutsu for your webcam in **Google Meet, Microsoft Teams and Zoom in the browser**, on Mac and Windows.
It adds a camera called **Vision Jutsu Camera** to the meeting. Pick it, and everyone in the call sees the jutsu.
Works in **Google Chrome** and **Microsoft Edge**.

## Install (each person, once)

1. Download **Vision-Jutsu-extension.zip** from the [latest release](https://github.com/Hammad4-art/vision-jutsu/releases/latest) and unzip it. You get a folder called **Vision-Jutsu-extension** with `manifest.json` inside. Keep it somewhere permanent (e.g. Documents): the browser loads the extension from that folder.
2. Open the extensions page: `chrome://extensions` in Chrome, `edge://extensions` in Edge.
3. Turn on **Developer mode** (top right in Chrome, left sidebar in Edge).
4. Click **Load unpacked** and choose the **Vision-Jutsu-extension** folder.
5. Pin it: click the puzzle-piece icon in the toolbar, then the pin next to Vision Jutsu.
6. Reload any meeting tab that was already open.

## Use it in a meeting

1. Open the meeting **in the browser**: meet.google.com, teams.microsoft.com (or teams.live.com) or Zoom's "Join from your browser".
2. In the meeting's camera settings choose **Vision Jutsu Camera**.
   - Meet: ⋮ → Settings → Video → Camera
   - Teams: ⋯ → Settings → Device settings → Camera
   - Zoom web: the ^ next to Start Video → Vision Jutsu Camera
3. Click the 忍 toolbar icon for the controls, or just use your hands:
   - **Vanish / reappear**: hold your hands apart, then press your palms together.
   - **Instant Transmission**: two fingers on your forehead.
4. For a clean vanish, click **Capture** in the popup once, then step out of view during the 5-second countdown.

Shortcuts: **Alt+Shift+V** (⌥⇧V on Mac) vanish / reappear, **Alt+Shift+C** capture the empty room.
Change them at `chrome://extensions/shortcuts`.

Settings in the popup: hand signs on/off, sounds and volume, **Teammates hear sounds (beta)**
(mixes the jutsu sounds into your microphone; turn it on before joining; muting yourself mutes them too), and
**Replace every camera** for meeting pages that don't let you choose a camera. Hover the ⓘ next to a setting for details.

## Privacy

Everything runs on your computer. The person cut-out and hand tracking run inside the extension; your video only goes
to the meeting you're in, exactly as your normal camera would. The extension has no server, no account, no analytics,
and its security policy blocks every network address. It only runs on Meet, Teams and Zoom pages.

## Troubleshooting

- **"Vision Jutsu Camera" isn't in the list**: reload the meeting tab. Make sure the site has camera permission
  (the list only appears after the browser has let the site use a camera once).
- **The Teams or Zoom desktop app**: the extension can't reach desktop apps. Join from the browser instead.
- **Chrome warns about developer-mode extensions** at startup: that's normal for extensions loaded this way.
  Click "Keep" (or ignore it).
- **Slow / choppy**: close other tabs using the camera. The popup shows fps and how long the cut-out takes.

## Building from source

`python3 build.py --zip` builds `dist/` and `Vision-Jutsu-extension.zip` (needs Python 3, and Node for a syntax check). `python3 build.py --dev` builds `dist-dev/`, which also runs on localhost for testing.
Source: `src/` (page hook, renderer, effects, sounds, bridge, background) and `static/` (popup, engine frame, worker,
MediaPipe, models, art and sounds).

## Credits

- Inspired by [adamosmanski/vision](https://github.com/adamosmanski/vision).
- The crow, substitution and teleport effects are ports of the techniques in [Nicovic17/vanish_webcam](https://github.com/Nicovic17/vanish_webcam); its vanish and teleport sounds are used with the author's permission.
- Hand and body tracking: [MediaPipe](https://github.com/google-ai-edge/mediapipe) (Apache-2.0, `static/vendor/mediapipe/LICENSE`), bundled so nothing is downloaded at runtime.
- Crow and log art: made for this project. See `static/NOTICE.txt`.
