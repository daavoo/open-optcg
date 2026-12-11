# Open-OPTCG for OPlayTCG (Chrome & Firefox Extension)

Lets any OPlayTCG user play against the Open-OPTCG learned model in **Solo mode** (`/play?solo=1`) or get live move suggestions in **Assist mode**, directly in Chrome or Firefox with no terminal or Playwright setup.

## Install from Releases (recommended)

1. Download `open-optcg-oplaytcg-chrome.zip` (Chrome / Edge / Brave) or `open-optcg-oplaytcg-firefox.zip` (Firefox 128+) from the latest `extension-v*` release on [GitHub Releases](https://github.com/daavoo/open-optcg/releases), and unzip it.
2. Load it in your browser:
   - **Chrome / Edge / Brave:** open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the unzipped folder.
   - **Firefox (128+):** open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…**, and select `manifest.json` inside the unzipped folder.
3. Open [oplaytcg.com](https://oplaytcg.com), start **Solo mode** (`/play?solo=1`), and play — the extension defaults to **Solo (AI = P2)** and pilots Seat 2 automatically. Use the extension popup or the top-right HUD to switch modes (**Solo**, **Assist**, **Auto**, or **Off**).

## Build from source

```sh
pnpm extension:build
```

This outputs two unpacked MV3 extension folders (`dist/extension/chrome/` and `dist/extension/firefox/`) that you can load using the same browser steps above.

## Modes

- **Solo (AI = P2):** Open `/play?solo=1` on `oplaytcg.com`. You play Seat 1 (`p0`), and the extension pilots Seat 2 (`p1`).
- **Assist (Suggest):** Open `/play?cpu=1` or `/play?solo=1`. The extension watches your decisions and displays the model's recommended move in the top-right HUD without sending anything.
- **Auto (AI = P1):** Pilots Seat 1 automatically.
- **Off:** Disables the hook for the current tab.
