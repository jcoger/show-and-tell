# Show & Tell

Show your coding agent what you mean on any web page. Hold Control, click the thing, and say what you want. Show & Tell saves it as a review your agent can read: one note per click, with your words, the element and a screenshot.

![Show & Tell: hold Control, click, and talk](docs/images/01-show-your-agent.png)

Show & Tell is a Chrome extension. It records your voice, turns it into text on your computer, and ties each sentence to the element you clicked. There's no account and no API key, and nothing you record leaves your computer.

A Chrome Web Store version is planned. For now, you install it from a ZIP.

## Install

1. Download the ZIP from the [latest release](https://github.com/jcoger/show-and-tell/releases/latest) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the unzipped folder.
4. A setup tab opens. Press **I agree** to agree to voice recording, then **Ask Chrome**, and allow the microphone.
5. Click the puzzle-piece icon in Chrome's toolbar and pin Show & Tell, so its icon stays in view.

Keep the folder where it is: Chrome loads the extension from it. The extension is about 96 MB, almost all of it the speech model.

Tested in Chrome on macOS. Not yet tested on Windows or Linux.

## Use

1. Open any website: your own build, or a site you want yours to look like.
2. Click the Show & Tell icon and press **Start review**, or press `Control+Shift+R`.
3. Talk through the page. When you mention something, hold Control and click it. An outline shows what you're pointing at, and a "Note 1 saved" message confirms each click. Control-clicking a link doesn't follow it, and on a Mac it doesn't open the right-click menu.
4. To make a note about the whole view, press `Control+Shift+M`.
5. Click the icon and press **Stop review**. A review tab opens and shows its progress. A short review is ready in a few seconds.
6. Press **Copy for your agent** and paste the line into your coding agent. It looks like this:

   ```
   Work through my Show & Tell notes on Northline homepage: /Users/you/Downloads/Show and Tell/2026-12-11-103518-northline-homepage/review.md
   ```

   Use an agent that can read files outside your project, such as Claude Code.

On Windows and Linux the shortcuts use Alt: `Alt+Shift+R` and `Alt+Shift+M`. You can change them at `chrome://extensions/shortcuts`.

## What your agent gets

Each review is a folder in `Downloads/Show and Tell/`:

- `review.md`: everything you said, with a number where each click fell. Then one note per click: what you said about it, the element (tag, text, CSS selector and a few computed styles), and a screenshot cropped to it.
- `review.html`: the same review, to read in a browser.
- `review.json`: the same data, for scripts.
- `shots/`: the screenshots.

The newest review is also saved as `Downloads/Show and Tell/latest.md`.

A note in `review.md`, from a review of a demo shop page:

```markdown
## 1. h1: "Mugs that hold the morning."

> This headline is jammed under the nav. Give it more room up top.

- Element: `#hero`
- Styles: font 76px/77.52px 400 Georgia; color rgb(31, 42, 36); margin 6px 0px 22px; letter-spacing -1.52px
- Text: "Mugs that hold the morning."
- Images: crop `.../shots/001-crop.png` · full `.../shots/001-full.png`
```

On a Mac, the first time an agent reads your Downloads folder, macOS asks you to allow it.

## Privacy

Everything happens in your browser. The speech model ships inside the extension, so your voice is turned into text on your computer, and the audio is deleted once the text is made. There are no accounts, analytics or tracking, and the extension makes no network requests. The end-to-end test checks this: it records a whole review and fails if the extension sends any request off the computer. The full policy is in [extension/privacy.html](extension/privacy.html).

## Build from source

You need Node 22 or later.

```bash
npm install
npm run fetch-model
npm run build
```

`fetch-model` downloads the speech model once (about 77 MB) and checks each file's hash. Then load the `extension/` folder with **Load unpacked**. `npm run package` writes the release ZIP to `out/`.

The model is Whisper base (int8, with word timestamps) from [onnx-community/whisper-base_timestamped](https://huggingface.co/onnx-community/whisper-base_timestamped), pinned to one revision in `scripts/model.mjs`. Only `fetch-model` downloads it. The extension never does.

## Tests

```bash
npm test
npm run e2e
```

`npm test` runs the ZIP writer, the matcher (54 checks) and the renderer (28 checks).

`npm run e2e` records a whole review in a throwaway Chrome for Testing with a fake microphone. It checks the files the review saves, and fails if any request leaves the computer. It needs a build and Playwright (`npm install --no-save playwright && npx playwright install chromium`, or set `PLAYWRIGHT` to an existing `node_modules/playwright`). It runs on macOS only, because it makes its test voice with `say`.

## How it works

| Piece | File | Job |
|---|---|---|
| Content script | `extension/content.js` | The Control outline, the clicks and the saved-note messages. |
| Service worker | `src/background.js` | Review state, a screenshot on each click, the offscreen document and the downloads. |
| Offscreen document | `src/offscreen.js` | Holds the microphone and records 16 kHz audio. On Stop it runs Whisper to get each word and its timing. |
| Matcher | `src/match.js` | Ties each sentence to the click it's about, using timing and words like "this" and "these two". |
| Renderer | `src/render.js` | Writes `review.md`, `review.html` and `review.json`. |
| Storage | `src/db.js` | IndexedDB: reviews, clicks, screenshots, audio and results. |

## License

MIT. See [LICENSE](LICENSE). The bundled libraries and the speech model keep their own licences: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Made by [Dyno Labs](https://dynolabs.co).
