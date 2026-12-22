# Open-OPTCG Table Bridge Extension (Firefox & Chrome)

Unified MV3 WebExtension supporting both **OPlayTCG** (`oplaytcg.com`) and
**optcgwebsim** (`optcgwebsim.com`) with no Playwright or local Node server
required.

## Build

```sh
pnpm extension:build
```

Outputs two unpacked MV3 folders:

- `dist/extension/firefox/` (Firefox 128+)
- `dist/extension/chrome/` (Chrome / Edge / Brave)

## Load in Firefox

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…**.
3. Select `dist/extension/firefox/manifest.json`.

## Load in Chrome / Edge / Brave

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select `dist/extension/chrome/`.

## Usage

### optcgwebsim.com

- Open `https://optcgwebsim.com/play-ai` (already signed in for Hard/Pro/Ultra).
- Defaults to **Assist (Suggest)** so you can verify recommendations before
  switching the top-right HUD dropdown to **Auto (Play AI)**.
- Decklists are captured automatically from the outbound `createAiRoom` /
  `createUltraRoom` frame.
- Rematches over the persistent `/socket.io/` connection automatically start a
  fresh session and alternate `chooseFirst` decisions (1st/2nd balanced).
- Click **Log** in the HUD to download a `.jsonl` recording of frames,
  decisions, and match outcomes.

### oplaytcg.com

- Open `/play?solo=1` (defaults to **Solo (AI = P2)**) or `/play?cpu=1`
  (defaults to **Assist (Suggest)**).
- Switch between **Solo**, **Assist**, **Auto (AI = P1)**, and **Off** in the
  top-right HUD.
- From any logged-in `oplaytcg.com` tab, click the **Open-OPTCG Table Bridge**
  toolbar icon to download match replay tickets
  (`oplaytcg-replay-tickets-YYYY-MM-DD.json`).
  - Downloads are **incremental** by default: previously downloaded match IDs
    are saved in extension storage, and pagination stops as soon as a history
    page contains only known IDs.
  - After reloading a temporary add-on, click **Import known JSON…** and pick
    your previous `oplaytcg-replay-tickets-*.json` file to skip those matches
    immediately, or lower **Max pages** to grab only recent pages.
  - Check **Download all** to ignore saved IDs and re-fetch every page.
- In the **OPlayTCG Meta Stats** section of the same popup, choose a **Window**
  (`7 days`, `30 days`, or `Format`) and **Scope** (`Ranked`, `Top 20%`,
  `Casual`, or `All`), toggle **Include decklists & card stats** as needed, and
  click **Download meta stats** to save
  `oplaytcg-meta-stats-<window>-<scope>-YYYY-MM-DD.json`.
  - Top-level fields match `ml/oplay-meta-stats.json` (`source`, `mode`,
    `window`, `retrievedAt`, `gamesAnalyzed`, and ranked `leaders`), and the
    file also includes the full matchup `slice`, `cards` metadata, and optional
    per-leader `decks` and `ap` entries.
