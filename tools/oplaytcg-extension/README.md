# Open-OPTCG for OPlayTCG (Chrome & Firefox Extension)

Lets any OPlayTCG user play against the Open-OPTCG learned model in **Solo mode** (`/play?solo=1`) or get live move suggestions in **Assist mode**, directly in Chrome or Firefox with no terminal or Playwright setup.

## Build

```sh
pnpm extension:build
```

This outputs two unpacked MV3 extension folders:

- `dist/extension/chrome/`
- `dist/extension/firefox/`

## Load unpacked

- **Chrome / Edge / Brave:** open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `dist/extension/chrome/`.
- **Firefox (128+):** open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…**, and select `dist/extension/firefox/manifest.json`.

## Modes

- **Solo (AI = P2):** Open `/play?solo=1` on `oplaytcg.com`. You play Seat 1 (`p0`), and the extension pilots Seat 2 (`p1`).
- **Assist (Suggest):** Open `/play?cpu=1` or `/play?solo=1`. The extension watches your decisions and displays the model's recommended move in the top-right HUD without sending anything.
- **Auto (AI = P1):** Pilots Seat 1 automatically.
- **Off:** Disables the hook for the current tab.
