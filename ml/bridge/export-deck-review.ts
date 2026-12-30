import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { cardFacts } from "@one-piece-sim/cards";
import {
  DEFAULT_DECK_INDEX,
  LEADER_DECKS,
  LEADER_IDS,
  deckIdOf,
} from "@one-piece-sim/decks";

interface CardMeta {
  n: string;
  c: string;
  cost: number;
  pow: number;
  ctr: number;
  col: string[];
  img?: string;
}

interface DeckItem {
  id: string;
  index: number;
  cards: Record<string, number>;
  total: number;
}

interface LeaderItem {
  code: string;
  name: string;
  colors: string[];
  playRate: number | null;
  rank: number | null;
  defaultIndex: number;
  decks: DeckItem[];
}

interface Payload {
  leaders: LeaderItem[];
  cards: Record<string, CardMeta>;
}

const repoRoot = path.resolve(import.meta.dirname, "../..");
const outPath =
  process.argv[2] ??
  "/Users/davidd/Desktop/open-optcg/dist/deck-review.html";

const ART_EXT_PRIORITY = new Map<string, number>([
  [".webp", 0],
  [".png", 1],
  [".jpg", 2],
  [".jpeg", 3],
]);

function scanArtFiles(artDir: string): Map<string, string> {
  const byStem = new Map<string, { file: string; rank: number }>();
  if (!existsSync(artDir)) return new Map();
  for (const file of readdirSync(artDir)) {
    const ext = path.extname(file).toLowerCase();
    const rank = ART_EXT_PRIORITY.get(ext);
    if (rank === undefined) continue;
    const stem = path.basename(file, path.extname(file)).toUpperCase();
    const prev = byStem.get(stem);
    if (!prev || rank < prev.rank) byStem.set(stem, { file, rank });
  }
  const out = new Map<string, string>();
  for (const [stem, info] of byStem.entries()) out.set(stem, info.file);
  return out;
}

function main(): void {
  const artFiles = scanArtFiles(path.join(path.dirname(outPath), "art"));
  const metaPath = path.join(repoRoot, "ml/oplay-meta-stats.json");
  const metaByCode = new Map<string, { playRate: number; rank: number }>();
  if (existsSync(metaPath)) {
    const raw = JSON.parse(readFileSync(metaPath, "utf8")) as {
      leaders: Array<{ code: string; playRate: number; rank: number }>;
    };
    for (const row of raw.leaders) {
      metaByCode.set(row.code, { playRate: row.playRate, rank: row.rank });
    }
  }

  const cardsMap: Record<string, CardMeta> = {};
  const ensureCard = (cardNumber: string): CardMeta => {
    const existing = cardsMap[cardNumber];
    if (existing) return existing;
    const f = cardFacts(cardNumber);
    const img = artFiles.get(cardNumber.toUpperCase());
    const meta: CardMeta = {
      n: f.name,
      c: f.category,
      cost: f.cost,
      pow: f.power,
      ctr: f.counter,
      col: [...f.colors],
      ...(img ? { img } : {}),
    };
    cardsMap[cardNumber] = meta;
    return meta;
  };

  const leaders: LeaderItem[] = [];
  let totalDecks = 0;

  for (const code of LEADER_IDS) {
    const lc = ensureCard(code);
    const rawDecks = LEADER_DECKS[code] ?? [];
    const decks: DeckItem[] = rawDecks.map((cards, index) => {
      const clean: Record<string, number> = {};
      let total = 0;
      for (const [cn, count] of Object.entries(cards)) {
        if (count <= 0) continue;
        clean[cn] = count;
        ensureCard(cn);
        total += count;
      }
      return { id: deckIdOf(code, index), index, cards: clean, total };
    });
    totalDecks += decks.length;
    const m = metaByCode.get(code);
    leaders.push({
      code,
      name: lc.n,
      colors: lc.col,
      playRate: m?.playRate ?? null,
      rank: m?.rank ?? null,
      defaultIndex: DEFAULT_DECK_INDEX[code] ?? 0,
      decks,
    });
  }

  leaders.sort((a, b) => {
    const ap = a.playRate ?? -1;
    const bp = b.playRate ?? -1;
    if (ap !== bp) return bp - ap;
    return a.code.localeCompare(b.code);
  });

  const payload: Payload = { leaders, cards: cardsMap };
  const withArt = Object.values(cardsMap).filter((c) => Boolean(c.img)).length;
  const html = renderHtml(payload);
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, html, "utf8");
  console.log(
    `wrote ${outPath} (${(Buffer.byteLength(html, "utf8") / (1024 * 1024)).toFixed(2)} MB): ` +
      `${String(leaders.length)} leaders, ${String(totalDecks)} unique decks, ` +
      `${String(withArt)}/${String(Object.keys(cardsMap).length)} cards with local art`,
  );
}

function renderHtml(payload: Payload): string {
  const jsonText = JSON.stringify(payload).replace(/<\/script/gi, "<\\/script");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>OPTCG Deck Defaults</title>
<style>
  :root {
    --bg: #0c1016;
    --surface: #131922;
    --surface-2: #19212d;
    --surface-3: #212b3a;
    --border: #253042;
    --border-strong: #37465f;
    --text: #e8eef7;
    --muted: #8b9bb4;
    --accent: #58a6ff;
    --accent-soft: rgba(88, 166, 255, 0.14);
    --green: #3fb950;
    --green-soft: rgba(63, 185, 80, 0.16);
    --red: #f85149;
    --amber: #e3b341;
    --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; background: var(--bg); color: var(--text); font-family: var(--sans); font-size: 13px; overflow: hidden; }
  button, input { font-family: inherit; font-size: 12px; color: var(--text); }
  .app { display: grid; grid-template-rows: 50px 1fr; height: 100vh; }
  .topbar { display: flex; align-items: center; gap: 12px; padding: 0 16px; background: var(--surface); border-bottom: 1px solid var(--border); }
  .topbar h1 { margin: 0; font-size: 15px; font-weight: 700; }
  .summary { font-size: 12px; color: var(--muted); font-family: var(--mono); }
  .top-right { margin-left: auto; display: flex; gap: 8px; }
  .btn { padding: 6px 11px; border-radius: 6px; border: 1px solid var(--border-strong); background: var(--surface-2); cursor: pointer; font-weight: 600; }
  .btn:hover { background: var(--surface-3); border-color: var(--accent); }
  .btn.primary { background: #1f6feb; border-color: #388bfd; color: #fff; }
  .layout { display: grid; grid-template-columns: 260px 1fr; min-height: 0; overflow: hidden; }
  .sidebar { display: flex; flex-direction: column; min-height: 0; background: var(--surface); border-right: 1px solid var(--border); }
  .sidebar-top { padding: 10px; border-bottom: 1px solid var(--border); }
  .search { width: 100%; padding: 7px 10px; border-radius: 6px; border: 1px solid var(--border-strong); background: var(--bg); outline: none; }
  .search:focus { border-color: var(--accent); }
  .leader-list { flex: 1; overflow-y: auto; padding: 6px; }
  .leader-row { display: flex; align-items: center; gap: 10px; padding: 6px 8px; margin-bottom: 3px; border-radius: 7px; border: 1px solid transparent; cursor: pointer; }
  .leader-row:hover { background: var(--surface-2); }
  .leader-row.active { background: var(--accent-soft); border-color: rgba(88,166,255,0.5); }
  .leader-thumb { width: 38px; height: 53px; border-radius: 4px; object-fit: cover; border: 1px solid var(--border); flex-shrink: 0; }
  .leader-info { flex: 1; min-width: 0; }
  .leader-name { font-weight: 600; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .leader-sub { font-family: var(--mono); font-size: 11px; color: var(--muted); margin-top: 2px; }
  .stage { display: grid; grid-template-rows: auto auto 1fr; min-height: 0; min-width: 0; overflow: hidden; }
  .stage-header { display: flex; align-items: center; gap: 12px; padding: 10px 16px; background: var(--surface); border-bottom: 1px solid var(--border); }
  .stage-header h2 { margin: 0; font-size: 16px; }
  .stage-code { font-family: var(--mono); font-size: 12px; color: var(--muted); }
  .stage-def { margin-left: auto; font-family: var(--mono); font-size: 12px; color: #68d977; font-weight: 600; }
  .variant-strip { display: flex; gap: 6px; overflow-x: auto; padding: 9px 16px; background: var(--surface); border-bottom: 1px solid var(--border); }
  .vchip { display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; border-radius: 6px; border: 1px solid var(--border-strong); background: var(--bg); color: var(--muted); cursor: pointer; font-family: var(--mono); font-size: 12px; white-space: nowrap; }
  .vchip:hover { color: var(--text); border-color: var(--accent); }
  .vchip.active { background: var(--accent-soft); border-color: var(--accent); color: #9ecbff; }
  .vchip.is-def { border-color: var(--green); box-shadow: inset 0 -2px 0 var(--green); color: #7ee787; }
  .cards-area { display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
  .cards-bar { display: flex; align-items: center; gap: 10px; padding: 8px 16px; border-bottom: 1px solid var(--border); }
  .cards-bar strong { font-family: var(--mono); font-size: 13px; }
  .seg-group { display: inline-flex; border: 1px solid var(--border-strong); border-radius: 6px; overflow: hidden; background: var(--surface); }
  .seg { padding: 4px 10px; border: none; background: transparent; color: var(--muted); font-size: 11px; font-weight: 600; cursor: pointer; }
  .seg.active { background: var(--accent-soft); color: #9ecbff; }
  .bar-right { margin-left: auto; display: flex; align-items: center; gap: 8px; }
  .cards-scroll { flex: 1; overflow-y: auto; padding: 14px 16px 24px; }
  .section-title { margin: 0 0 10px; padding-bottom: 4px; border-bottom: 1px solid var(--border); font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); display: flex; justify-content: space-between; }
  .section-title.add { color: #68d977; border-bottom-color: rgba(63,185,80,0.35); }
  .section-title.rem { color: #ff8b85; border-bottom-color: rgba(248,81,73,0.35); }
  .card-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(var(--card-min, 134px), 1fr)); gap: 12px; margin-bottom: 18px; }
  .card-grid.m { --card-min: 98px; gap: 10px; }
  .card-tile { cursor: zoom-in; transition: transform 0.12s; }
  .card-tile:hover { transform: translateY(-2px); }
  .card-tile.rem { opacity: 0.72; }
  .card-frame { position: relative; aspect-ratio: 63/88; border-radius: 7px; overflow: hidden; background: var(--surface-2); border: 1px solid var(--border-strong); }
  .card-tile.leader .card-frame { border: 2px solid var(--amber); }
  .card-tile.add .card-frame { border: 2px solid var(--green); }
  .card-tile.rem .card-frame { border: 2px solid var(--red); }
  .card-frame img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .qty { position: absolute; right: 6px; bottom: 6px; padding: 2px 7px; border-radius: 999px; background: rgba(8,11,16,0.9); border: 1px solid rgba(255,255,255,0.28); color: #fff; font-family: var(--mono); font-size: 13px; font-weight: 800; }
  .qty.leader { left: 6px; right: auto; font-size: 10px; color: #161206; background: var(--amber); }
  .qty.add { background: rgba(24,108,42,0.94); border-color: #56d364; }
  .qty.rem { background: rgba(145,28,28,0.94); border-color: #ff7b72; }
  .cap { padding: 4px 2px 0; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
  .cap-sub { font-family: var(--mono); font-size: 10px; color: var(--muted); }
  .ph { width: 100%; height: 100%; padding: 10px 8px; display: flex; flex-direction: column; justify-content: space-between; text-align: center; background: linear-gradient(145deg,#2b3545,#141a24); font-weight: 700; }
  .lightbox { position: fixed; inset: 0; background: rgba(5,8,13,0.86); display: none; align-items: center; justify-content: center; z-index: 99; cursor: zoom-out; padding: 20px; }
  .lightbox.open { display: flex; }
  .lightbox img { max-width: 360px; max-height: 80vh; border-radius: 10px; }
</style>
</head>
<body>
<div class="app">
  <header class="topbar">
    <h1>OPTCG Deck Defaults</h1>
    <span class="summary" id="top-summary"></span>
    <div class="top-right">
      <button class="btn" id="btn-copy">Copy defaults.json</button>
      <button class="btn primary" id="btn-download">Download defaults.json</button>
    </div>
  </header>
  <main class="layout">
    <aside class="sidebar">
      <div class="sidebar-top">
        <input class="search" id="search" type="search" placeholder="Search leader..." />
      </div>
      <div class="leader-list" id="leader-list"></div>
    </aside>
    <section class="stage">
      <div id="stage-header"></div>
      <div class="variant-strip" id="variant-strip"></div>
      <div class="cards-area">
        <div class="cards-bar" id="cards-bar"></div>
        <div class="cards-scroll" id="cards-scroll"></div>
      </div>
    </section>
  </main>
</div>
<div class="lightbox" id="lightbox"><img id="lightbox-img" alt="" /></div>
<script id="deck-data" type="application/json">${jsonText}</script>
<script>
(() => {
  const DATA = JSON.parse(document.getElementById("deck-data").textContent);
  const KEY = "open_optcg_defaults_v2";
  const byCode = new Map(DATA.leaders.map((l) => [l.code, l]));
  const defaults = {};
  for (const l of DATA.leaders) defaults[l.code] = l.defaultIndex;
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "null");
    if (saved && typeof saved === "object") {
      for (const l of DATA.leaders) {
        const v = saved[l.code];
        if (Number.isInteger(v) && v >= 0 && v < l.decks.length) defaults[l.code] = v;
      }
    }
  } catch {}
  const ui = { search: "", leader: DATA.leaders[0]?.code, index: 0, view: "cards", size: "l" };
  if (ui.leader) ui.index = defaults[ui.leader] || 0;
  const esc = (s) => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(defaults)); } catch {} };
  const diffCount = (a, b) => {
    let add = 0, rem = 0;
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const d = (a[k] || 0) - (b[k] || 0);
      if (d > 0) add += d; else if (d < 0) rem -= d;
    }
    return Math.max(add, rem);
  };
  const sortCards = (keys) => {
    const rank = { Character: 0, Event: 1, Stage: 2, Leader: 3 };
    return keys.slice().sort((a, b) => {
      const ca = DATA.cards[a], cb = DATA.cards[b];
      const d = (rank[ca?.c] ?? 9) - (rank[cb?.c] ?? 9);
      if (d) return d;
      const cd = (ca?.cost ?? 0) - (cb?.cost ?? 0);
      return cd || a.localeCompare(b);
    });
  };
  const cardTile = (cn, label, cls, qcls) => {
    const c = DATA.cards[cn];
    const media = c?.img
      ? '<img loading="lazy" src="art/' + esc(c.img) + '" alt="' + esc(c.n) + '" />'
      : '<div class="ph"><small>' + esc(cn) + '</small><span>' + esc(c?.n || cn) + '</span><small>C' + (c?.cost ?? 0) + '</small></div>';
    return '<div class="card-tile ' + (cls || "") + '" data-zoom="' + esc(cn) + '">' +
      '<div class="card-frame">' + media + '<span class="qty ' + (qcls || "") + '">' + esc(label) + '</span></div>' +
      '<div class="cap">' + esc(c?.n || cn) + '</div>' +
      '<div class="cap-sub">' + esc(cn + (c && c.c !== "Leader" ? " · C" + c.cost + (c.ctr ? " · +" + (c.ctr/1000) + "k" : "") : "")) + '</div></div>';
  };
  const render = () => {
    const totalDecks = DATA.leaders.reduce((s, l) => s + l.decks.length, 0);
    document.getElementById("top-summary").textContent = DATA.leaders.length + " leaders · " + totalDecks + " unique decks";
    const listEl = document.getElementById("leader-list");
    const q = ui.search.toLowerCase();
    const filtered = DATA.leaders.filter((l) => !q || l.code.toLowerCase().includes(q) || l.name.toLowerCase().includes(q));
    listEl.innerHTML = filtered.map((l) => {
      const lc = DATA.cards[l.code];
      const img = lc?.img ? '<img class="leader-thumb" loading="lazy" src="art/' + esc(lc.img) + '" alt="' + esc(l.name) + '" />' : '';
      const play = l.playRate != null ? (l.playRate * 100).toFixed(1) + "%" : "off-meta";
      return '<div class="leader-row' + (l.code === ui.leader ? " active" : "") + '" data-code="' + esc(l.code) + '">' +
        img + '<div class="leader-info"><div class="leader-name">' + esc(l.name) + '</div>' +
        '<div class="leader-sub">' + esc(l.code + " · #" + defaults[l.code] + " · " + l.decks.length + " lists · " + play) + '</div></div></div>';
    }).join("");
    listEl.querySelectorAll("[data-code]").forEach((el) => el.addEventListener("click", () => {
      ui.leader = el.dataset.code;
      ui.index = defaults[ui.leader] || 0;
      render();
    }));

    const l = byCode.get(ui.leader);
    if (!l) return;
    const defIdx = defaults[l.code] ?? 0;
    const deck = l.decks[ui.index] || l.decks[0];
    const defDeck = l.decks[defIdx] || l.decks[0];

    document.getElementById("stage-header").innerHTML =
      '<div class="stage-header"><h2>' + esc(l.name) + '</h2><span class="stage-code">' + esc(l.code) + ' · ' + l.decks.length + ' variants</span>' +
      '<span class="stage-def">default: ' + esc(l.code + "#" + defIdx) + '</span></div>';

    const strip = document.getElementById("variant-strip");
    strip.innerHTML = l.decks.map((d) => {
      const diff = d.index === defIdx ? "default" : "±" + diffCount(d.cards, defDeck.cards);
      return '<button class="vchip' + (d.index === ui.index ? " active" : "") + (d.index === defIdx ? " is-def" : "") + '" data-idx="' + d.index + '">#' + d.index + ' <span>' + diff + '</span></button>';
    }).join("");
    strip.querySelectorAll("[data-idx]").forEach((btn) => btn.addEventListener("click", () => {
      ui.index = Number(btn.dataset.idx);
      render();
    }));

    const bar = document.getElementById("cards-bar");
    const isDef = deck.index === defIdx;
    bar.innerHTML =
      '<strong>' + esc(l.code + "#" + deck.index) + '</strong>' +
      (isDef ? '<span class="summary" style="color:#7ee787">DEFAULT</span>' : '<button class="btn" id="btn-set-def">Set as default</button>') +
      '<div class="bar-right">' +
        '<div class="seg-group"><button class="seg' + (ui.view === "cards" ? " active" : "") + '" data-view="cards">Cards</button>' +
        '<button class="seg' + (ui.view === "diff" ? " active" : "") + '" data-view="diff">Diff vs #' + defIdx + '</button></div>' +
        '<div class="seg-group"><button class="seg' + (ui.size === "m" ? " active" : "") + '" data-size="m">M</button>' +
        '<button class="seg' + (ui.size === "l" ? " active" : "") + '" data-size="l">L</button></div>' +
      '</div>';
    const setDef = document.getElementById("btn-set-def");
    if (setDef) setDef.addEventListener("click", () => { defaults[l.code] = deck.index; save(); render(); });
    bar.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => { ui.view = b.dataset.view; render(); }));
    bar.querySelectorAll("[data-size]").forEach((b) => b.addEventListener("click", () => { ui.size = b.dataset.size; render(); }));

    const scroll = document.getElementById("cards-scroll");
    const gcls = "card-grid " + ui.size;
    if (ui.view === "cards") {
      const tiles = [cardTile(l.code, "LEADER", "leader", "leader"), ...sortCards(Object.keys(deck.cards)).map((cn) => cardTile(cn, "×" + deck.cards[cn]))];
      scroll.innerHTML = '<div class="' + gcls + '">' + tiles.join("") + '</div>';
    } else if (isDef) {
      scroll.innerHTML = '<p class="summary">Viewing the current default. Pick another #' + ' variant above to diff.</p>';
    } else {
      const keys = sortCards(Array.from(new Set([...Object.keys(deck.cards), ...Object.keys(defDeck.cards)])));
      const add = [], rem = [];
      for (const k of keys) {
        const d = (deck.cards[k] || 0) - (defDeck.cards[k] || 0);
        if (d > 0) add.push([k, d]); else if (d < 0) rem.push([k, d]);
      }
      let html = "";
      if (add.length) html += '<div class="section-title add"><span>Added</span><span>+' + add.reduce((s,x)=>s+x[1],0) + '</span></div><div class="' + gcls + '">' + add.map(([k,d]) => cardTile(k, "+" + d, "add", "add")).join("") + '</div>';
      if (rem.length) html += '<div class="section-title rem"><span>Removed</span><span>' + rem.reduce((s,x)=>s+x[1],0) + '</span></div><div class="' + gcls + '">' + rem.map(([k,d]) => cardTile(k, String(d), "rem", "rem")).join("") + '</div>';
      scroll.innerHTML = html;
    }
    scroll.querySelectorAll("[data-zoom]").forEach((t) => t.addEventListener("click", () => {
      const c = DATA.cards[t.dataset.zoom];
      if (!c?.img) return;
      document.getElementById("lightbox-img").src = "art/" + c.img;
      document.getElementById("lightbox").classList.add("open");
    }));
  };
  document.getElementById("search").addEventListener("input", (e) => { ui.search = e.target.value.trim(); render(); });
  document.getElementById("lightbox").addEventListener("click", (e) => e.currentTarget.classList.remove("open"));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") document.getElementById("lightbox").classList.remove("open"); });
  const exportText = () => JSON.stringify(Object.fromEntries(Object.keys(defaults).sort().map((k) => [k, defaults[k]])), null, 2) + "\\n";
  document.getElementById("btn-copy").addEventListener("click", async (e) => {
    const b = e.currentTarget;
    try { await navigator.clipboard.writeText(exportText()); } catch {}
    b.textContent = "Copied!"; setTimeout(() => b.textContent = "Copy defaults.json", 1200);
  });
  document.getElementById("btn-download").addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([exportText()], { type: "application/json" }));
    a.download = "defaults.json";
    a.click();
  });
  render();
})();
</script>
</body>
</html>
`;
}

main();
