import { observe } from "@one-piece-sim/engine-core";
import { formatCompactStat } from "@one-piece-sim/engine-core";
import { cardRegistry, requireKnownCard } from "@one-piece-sim/cards";
import { resolveDeck } from "@one-piece-sim/decks";
import {
  PAYOFF_KINDS,
  type GameObservation,
  type PlayerId,
} from "@one-piece-sim/protocol";
import {
  compactDecision,
  type CompactDecision,
} from "@one-piece-sim/agents/scorer";
import {
  CARD_NUMBERS,
  GLOBAL_NUMBERS,
  OPTION_NUMBERS,
  V6_CARD_NUMBERS,
  ZONES,
} from "../../packages/agents/src/scorer/compact.js";
import { prunedActions } from "../../packages/agents/src/scorer/dominance.js";
import { escapeHtml } from "../../packages/web/src/card-text.js";
import { galleryScenarios, type GalleryScenario } from "./scenarios.js";

const cardNumbers = [...cardRegistry.keys()].sort();
const rows = new Map(cardNumbers.map((number, index) => [number, index]));
const root = document.querySelector<HTMLElement>("#gallery")!;
let selected = 0;
let mode: "v6" | "v7" = "v6";
let tab: "overview" | "global" | "cards" | "options" = "overview";

const ownDeck = (id: string) => {
  const cards: Record<string, number> = {};
  for (const number of resolveDeck(id).cards)
    cards[number] = (cards[number] ?? 0) + 1;
  return cards;
};
const priors = {
  p1: ownDeck("(Red) Monkey.D.Luffy - Starter Deck 31"),
  p2: ownDeck("(Green) Roronoa Zoro - Starter Deck 32"),
};

interface PreparedScenario {
  definition: GalleryScenario;
  observation: GameObservation;
  v6: CompactDecision;
  v7: CompactDecision;
}

const prepared = galleryScenarios.map((definition): PreparedScenario => {
  const observation = observe(definition.build(), definition.viewer);
  const pruned = prunedActions(observation);
  const offered = observation.legalActions.filter(
    (_, index) => !pruned.has(index),
  );
  const context = { ownDeck: priors[definition.viewer] };
  const v7 = compactDecision(observation, offered, rows, context);
  const v6 = {
    global: v7.global.slice(0, 45),
    cards: v7.cards
      .filter((row) => row[1]! < 28)
      .map((row) => {
        const legacy = row.slice(0, 2 + V6_CARD_NUMBERS);
        if ((row[1] === 2 || row[1] === 5) && legacy[2 + 4] === 0) {
          // v6's summoningSick discriminator also zeroed these inputs on a
          // healthy body. Dropping the new columns alone would not restore it.
          for (const column of [4, 5, 6, 7]) legacy[2 + column] = 0;
        }
        return legacy;
      }),
    options: v7.options.map((row) => [...row]),
  };
  return { definition, observation, v6, v7 };
});

const current = () => prepared[selected]!;
const number = (value: number | undefined) =>
  value === undefined
    ? "—"
    : Number.isInteger(value)
      ? String(value)
      : value.toFixed(3);
const cardName = (row: number) =>
  row >= 0 ? (cardNumbers[row] ?? `row ${row}`) : "none";
const sideLabel = (observation: GameObservation, seat: PlayerId) =>
  seat === observation.viewer ? "You" : "Opponent";

const globalLabels = [
  "turn / 10",
  "my turn",
  "phase: mulligan",
  "phase: main",
  "phase: block",
  "phase: counter",
  "phase: trigger",
  "my Life",
  "my deck / 10",
  "my hand",
  "my active DON!!",
  "my rested DON!!",
  "my DON!! deck",
  "my trash / 10",
  "their Life",
  "their deck / 10",
  "their hand",
  "their active DON!!",
  "their rested DON!!",
  "their DON!! deck",
  "their trash / 10",
  "battle active",
  "attack power / 1000",
  "target power / 1000",
  "counter power / 1000",
  "counter shortfall / 1000",
  "battle Life cost",
  "offered options / 10",
  "my board size",
  "their board size",
  "known opposing hand cards",
  "my Leader base power / 1000",
  "my Leader reaction spent",
  "their Leader base power / 1000",
  "their Leader reaction spent",
  "timed game",
  "time called",
  "turns after call / 3",
  "turns until call / 10",
  "my DON!! held from Refresh",
  "my extra turns",
  "my On Play negated",
  "their DON!! held from Refresh",
  "their extra turns",
  "their On Play negated",
  "my DON!! rested next Main",
  "their DON!! rested next Main",
  "my installed replacements",
  "their installed replacements",
];
const cardLabels = [
  "current power / 1000",
  "attached DON!!",
  "power modifiers / 1000",
  "rested",
  "summoning sick",
  "attack lock",
  "negated",
  "cost delta",
  "count / copies",
  "dormant ability",
  "active attacker",
  "attack target",
  "mine",
  "modifier outlasts turn",
  "Blocker",
  "Rush",
  "Rush: Character",
  "Banish",
  "Unblockable",
  "Double Attack",
  "conditional Blocker",
  "conditional Rush",
  "conditional Rush: Character",
  "conditional Banish",
  "conditional Unblockable",
  "conditional Double Attack",
  "hand Counter delta / 1000",
  "top face-up Life",
  "rest-lock turns",
  "refresh-lock turns",
  "Life stack position",
];
const optionLabels = [
  "decision / battle power",
  "attack target power",
  "counter shortfall / DON!! returned",
  "DON!! needed / available activations",
  "DON!! to win / eligible attacks",
  "DON!! to win battle",
  "unspent active DON!!",
  "attacker is Blocker",
  "attacker is Leader",
  "effective target power / 1000",
  "DON!! ramp",
  "DON!! gift",
  "granted keyword",
  "has explicit cost",
  "position: top/bottom",
  "selects nothing",
  "self power for turn",
  "power change / 1000",
  "power expires this turn",
  "destination zone",
  "destination owner",
  "choice / amount / mode bucket",
  "searched card row",
  "option zone",
  "amount / DON!! available",
  "current power / remaining",
  "rested",
  "valid option",
  "cost: DON!! returned",
  "cost: hand trashed",
  "cost: DON!! rested",
  ...PAYOFF_KINDS.map((kind) => `payoff: ${kind}`),
];

interface VisualCard {
  instanceId: string;
  cardNumber: string;
  name: string;
  cost?: number;
  currentCost?: number;
  power?: number | null;
  currentPower?: number;
  rested?: boolean;
  blocker?: boolean;
  attachedDon?: number;
  playedTurn?: number;
  cannotAttackUntilTurn?: number;
  cannotRestUntilTurn?: number;
  cannotRefreshUntilTurn?: number;
  negated?: boolean;
  attacksActiveUntilTurn?: number;
}

function visualCard(card: VisualCard, size = "normal"): string {
  const definition = requireKnownCard(card.cardNumber);
  const color = definition.colors?.[0]?.toLowerCase() ?? "neutral";
  const basePower = card.power ?? definition.power;
  const power = card.currentPower ?? card.power;
  const changed = power !== undefined && power !== null && power !== basePower;
  const flags = [
    card.cannotAttackUntilTurn !== undefined ? "Can't attack" : "",
    card.cannotRestUntilTurn !== undefined ? "Can't rest" : "",
    card.cannotRefreshUntilTurn !== undefined ? "Stays rested" : "",
    card.negated ? "Negated" : "",
  ].filter(Boolean);
  const costChanged =
    card.cost !== undefined &&
    card.currentCost !== undefined &&
    card.cost !== card.currentCost;
  return `<div class="game-card ${size} ${card.rested ? "rested" : ""} ${card.attachedDon ? "has-don" : ""}" style="--card-color:var(--${color})" role="img" aria-label="${escapeHtml(card.name)}${flags.length ? `, ${flags.join(", ")}` : ""}">
    <span class="card-top"><b>${card.cost ?? "L"}</b><small>${card.cardNumber}</small></span>
    ${costChanged ? `<span class="cost-overlay ${card.currentCost! < card.cost! ? "lowered" : "raised"}"><small>C</small><b>${card.currentCost}</b></span>` : ""}
    ${card.blocker ? `<span class="blocker-badge" title="Blocker ready">B</span>` : ""}
    ${flags.length ? `<span class="card-flags">${flags.map((flag) => `<span class="rest-lock-badge">${flag}</span>`).join("")}</span>` : ""}
    ${card.attachedDon ? `<span class="don-badge"><small>DON!!</small><b>×${card.attachedDon}</b></span>` : ""}
    <strong>${escapeHtml(card.name)}</strong>
    ${changed ? `<span class="power-overlay ${power > Number(basePower) ? "increased" : "decreased"}"><small>P</small><b>${formatCompactStat(power)}</b></span>` : ""}
  </div>`;
}

function renderLife(life: GameObservation["self"]["life"]): string {
  return `<div class="life-stack"><span class="life-slots">${life.map((entry, index) => `<span class="life-slot" style="--stack:${index}">${entry.faceUp && entry.cardNumber ? visualCard({ instanceId: entry.instanceId ?? `life-${index}`, cardNumber: entry.cardNumber, name: entry.name! }) : `<span class="physical-card-back"></span>`}</span>`).join("")}</span><b>${life.length}</b></div>`;
}
function renderDon(active: number, rested: number): string {
  const slot = (kind: string) =>
    `<span class="don-slot ${kind}"><span class="don-card"></span></span>`;
  return `<span class="cost-area-label">Cost area</span><span class="cost-dons" style="--don-count:${Math.max(1, active + rested)}">${Array.from({ length: active }, () => slot("active")).join("")}${Array.from({ length: rested }, () => slot("rested")).join("")}</span>`;
}
function renderSide(observation: GameObservation, seat: PlayerId): string {
  const side =
    seat === observation.viewer ? observation.self : observation.opponent;
  const own = seat === observation.viewer;
  const leader = { ...side.leader, instanceId: `${seat}-leader` };
  const hand = own
    ? `<div class="hand-cards"><div class="hand-row">${observation.self.hand.map((card) => visualCard(card)).join("")}</div></div>`
    : `<div class="opponent-hand-fan">${Array.from({ length: Math.min(5, observation.opponent.handCount) }, () => `<span class="physical-card-back"></span>`).join("")}</div>`;
  return `<section class="player-board ${own ? "self-board" : "opponent-board"}"><div class="mat-frame"><div class="player-mat">
    <div class="life-zone">${renderLife(side.life)}</div>
    <div class="character-row">${side.board.map((card) => visualCard(card)).join("")}</div>
    <div class="mat-leader">${visualCard(leader, "leader")}</div>
    <div class="mat-stage">${side.stage ? visualCard({ ...side.stage, currentCost: side.stage.cost }, "stage") : ""}</div>
    <div class="deck-pile"><span class="physical-card-back"></span><small>Deck</small><b>${side.deckCount}</b></div>
    <div class="trash-zone-button"><span class="trash-pile"><span class="trash-empty-slot"></span></span><small>Trash</small><b>${side.trash.length}</b></div>
    <div class="don-deck-zone"><span class="don-deck-pile don-slot"><span class="don-card"></span></span><small>DON!! deck</small><b>${side.donDeckCount}</b></div>
    <div class="cost-area">${renderDon(side.activeDon, side.restedDon)}</div>
  </div></div><div class="hand-zone ${own ? "" : "opponent-hand-zone"}">${hand}</div><span class="gallery-side-label">${sideLabel(observation, seat)} · ${seat.toUpperCase()}</span></section>`;
}
function renderBoard(observation: GameObservation): string {
  const other: PlayerId = observation.viewer === "p1" ? "p2" : "p1";
  return `<div class="table gallery-table">${renderSide(observation, other)}${renderSide(observation, observation.viewer)}</div><div class="board-caption"><span>TURN ${observation.turn} / ${observation.phase.toUpperCase()}</span><span>Viewer ${observation.viewer.toUpperCase()} · read-only board</span></div>`;
}

interface Gap {
  subject: string;
  state: string;
  v6: string;
  v7: string;
  bug?: boolean;
}
function gaps(observation: GameObservation, v7: CompactDecision): Gap[] {
  const out: Gap[] = [];
  for (const seat of ["p1", "p2"] as const) {
    const side =
      seat === observation.viewer ? observation.self : observation.opponent;
    const zone = seat === observation.viewer ? "my-board" : "op-board";
    for (const card of side.board) {
      const prefix = `${sideLabel(observation, seat)} · ${card.name}`;
      const boardRow = v7.cards.find(
        (row) =>
          row[0] === rows.get(card.cardNumber) &&
          row[1] === ZONES.indexOf(zone),
      );
      if (card.cannotRestUntilTurn !== undefined)
        out.push({
          subject: prefix,
          state: `Cannot rest through turn ${card.cannotRestUntilTurn}`,
          v6: "No rest-lock input",
          v7: `rest-lock turns = ${number(boardRow?.[30])}`,
        });
      if (card.cannotRefreshUntilTurn !== undefined)
        out.push({
          subject: prefix,
          state: `Cannot refresh through turn ${card.cannotRefreshUntilTurn}`,
          v6: "Only rested = 1",
          v7: `refresh-lock turns = ${number(boardRow?.[31])}`,
        });
      if (!card.summoningSick && card.cannotAttackUntilTurn !== undefined)
        out.push({
          subject: prefix,
          state: `Attack lock through turn ${card.cannotAttackUntilTurn}`,
          v6: "attack lock = 0 — discriminator bug",
          v7: "attack lock = 1",
          bug: true,
        });
      if (!card.summoningSick && card.negated)
        out.push({
          subject: prefix,
          state: "Effects negated",
          v6: "negated = 0 — discriminator bug",
          v7: "negated = 1",
          bug: true,
        });
      if (!card.summoningSick && card.currentCost !== card.cost)
        out.push({
          subject: prefix,
          state: `Cost ${card.cost} → ${card.currentCost}`,
          v6: "cost delta = 0 — discriminator bug",
          v7: `cost delta = ${card.currentCost - card.cost}`,
          bug: true,
        });
    }
    if ((side.donRestedAtNextMain ?? 0) > 0)
      out.push({
        subject: `${sideLabel(observation, seat)} · DON!!`,
        state: `${side.donRestedAtNextMain} rests next Main`,
        v6: "No future-DON!! input",
        v7: `global = ${side.donRestedAtNextMain}`,
      });
    if ((side.installedReplacements?.length ?? 0) > 0)
      out.push({
        subject: `${sideLabel(observation, seat)} · K.O. protection`,
        state: side.installedReplacements!.join(", "),
        v6: "No replacement input",
        v7: `replacement count = ${side.installedReplacements!.length}`,
      });
    if (side.life.filter((card) => card.faceUp).length > 1)
      out.push({
        subject: `${sideLabel(observation, seat)} · Life`,
        state: side.life
          .map((card) => (card.faceUp ? card.cardNumber : "hidden"))
          .join(" → "),
        v6: "Counts + top card only; later order lost",
        v7: "One token per visible card + stack position",
      });
  }
  return out;
}

function overview(scenario: PreparedScenario): string {
  const items = gaps(scenario.observation, scenario.v7);
  return `<section class="encoding-panel"><div class="panel-heading"><div><span class="eyebrow">OBSERVE → COMPACT</span><h2>What the model receives</h2></div><div class="shape-stats"><span><b>${scenario[mode].global.length}</b> globals</span><span><b>${scenario[mode].cards.length}</b> card tokens</span><span><b>${scenario[mode].options.length}</b> options</span></div></div>
  <div class="gap-table"><div class="gap-header"><span>Public UI / observation state</span><span>v6 · current v49</span><span>v7 · all experiments</span></div>${items.length ? items.map((gap) => `<div class="gap-row ${gap.bug ? "is-bug" : ""}"><span><b>${escapeHtml(gap.subject)}</b><small>${escapeHtml(gap.state)}</small></span><span class="v6-value">${escapeHtml(gap.v6)}</span><span class="v7-value">${escapeHtml(gap.v7)}</span></div>`).join("") : `<div class="empty-gaps"><b>No special lock or future-state flag in this position.</b><span>Inspect the raw tabs to compare ordinary board state with its option pointers.</span></div>`}</div>
  <div class="raw-pair"><details><summary>Exact ${mode.toUpperCase()} model input JSON</summary><pre>${escapeHtml(JSON.stringify(scenario[mode], null, 2))}</pre></details><details><summary>Public observation JSON</summary><pre>${escapeHtml(JSON.stringify(scenario.observation, null, 2))}</pre></details></div></section>`;
}
function renderGlobal(decision: CompactDecision): string {
  return `<section class="encoding-panel"><div class="panel-heading"><div><span class="eyebrow">ONE GLOBAL TOKEN</span><h2>${decision.global.length} numeric inputs</h2></div></div><div class="number-grid">${decision.global.map((value, index) => `<div class="number-cell ${index >= 45 ? "new-input" : ""} ${value !== 0 ? "is-nonzero" : ""}"><small>g${index} · ${globalLabels[index] ?? "unnamed"}</small><b>${number(value)}</b></div>`).join("")}</div><details class="raw-block"><summary>Raw vector</summary><pre>${escapeHtml(JSON.stringify(decision.global))}</pre></details></section>`;
}
function renderCards(decision: CompactDecision): string {
  return `<section class="encoding-panel"><div class="panel-heading"><div><span class="eyebrow">ONE TOKEN PER ROW</span><h2>${decision.cards.length} visible card inputs</h2></div><p>Indices [card row, zone], then ${mode === "v6" ? V6_CARD_NUMBERS : CARD_NUMBERS} numbers. Zero fields omitted below.</p></div><div class="token-list">${decision.cards
    .map((row, index) => {
      const values = row.slice(2);
      const chips = values
        .map((value, field) =>
          value !== 0
            ? `<span><small>c${field} ${cardLabels[field] ?? ""}</small><b>${number(value)}</b></span>`
            : "",
        )
        .join("");
      return `<details class="token-row ${row[1]! >= 28 ? "new-input" : ""}"><summary><span class="token-index">#${index}</span><span class="zone-chip">${ZONES[row[1]!] ?? `zone ${row[1]}`}</span><strong>${escapeHtml(cardName(row[0]!))}</strong><span class="token-summary">${chips || `<em>identity + zone only</em>`}</span></summary><div class="token-detail"><b>Raw [row, zone, …numbers]</b><pre>${escapeHtml(JSON.stringify(row))}</pre></div></details>`;
    })
    .join("")}</div></section>`;
}
function renderOptions(decision: CompactDecision): string {
  return `<section class="encoding-panel"><div class="panel-heading"><div><span class="eyebrow">ONE TOKEN PER OFFERED ACTION</span><h2>${decision.options.length} option inputs</h2></div><p>Indices [type, kind, ptr1, ptr2, source row], then ${OPTION_NUMBERS} numbers.</p></div><div class="option-list">${decision.options
    .map((row, index) => {
      const action = current().observation.legalActions.filter(
        (_, i) => !prunedActions(current().observation).has(i),
      )[index];
      const nums = row.slice(5);
      const chips = nums
        .map((value, field) =>
          value !== 0 && field !== 27
            ? `<span><small>n${field} ${optionLabels[field] ?? ""}</small><b>${field === 22 && value >= 0 ? cardName(value) : number(value)}</b></span>`
            : "",
        )
        .join("");
      return `<details class="option-row"><summary><span class="token-index">#${index}</span><strong>${action?.type ?? `type ${row[0]}`}</strong><span class="option-kind">${action && "option" in action ? escapeHtml(action.option.kind) : `kind ${row[1]}`}</span><span class="pointers">ptr ${row[2]} / ${row[3]} · row ${cardName(row[4]!)}</span></summary><div class="token-detail"><div class="option-values">${chips}</div><pre>${escapeHtml(JSON.stringify(row))}</pre></div></details>`;
    })
    .join("")}</div></section>`;
}

function render(): void {
  const scenario = current();
  const { definition, observation } = scenario;
  root.innerHTML = `<aside class="scenario-nav"><div class="nav-brand"><span class="brand-symbol">⌁</span><div><b>OBSERVATORY</b><small>MODEL INPUT / 010</small></div></div><p class="nav-intro">Ten public positions.<br>One engine. Two encodings.</p><nav>${prepared.map((entry, index) => `<button data-scenario="${index}" class="scenario-link ${index === selected ? "active" : ""}"><span>${String(index + 1).padStart(2, "0")}</span><span><b>${escapeHtml(entry.definition.title)}</b><small>${entry.definition.category}</small></span></button>`).join("")}</nav><div class="nav-foot"><span class="status-dot"></span> engine + observe()<br><span class="status-dot"></span> same compactDecision()</div></aside>
  <main class="gallery-main"><header class="gallery-header"><div><span class="eyebrow">SCENARIO ${String(selected + 1).padStart(2, "0")} / ${definition.category}</span><h1>${escapeHtml(definition.title)}</h1><p>${escapeHtml(definition.summary)}</p></div><div class="encoding-toggle" role="group" aria-label="Encoding version"><button data-mode="v6" class="${mode === "v6" ? "active" : ""}"><small>CURRENT MODEL</small>v6 / v49</button><button data-mode="v7" class="${mode === "v7" ? "active" : ""}"><small>ALL EXPERIMENTS</small>v7 / decoded</button></div></header>
  <div class="comparison-grid"><section class="board-panel"><div class="panel-heading"><div><span class="eyebrow">WHAT A PLAYER SEES</span><h2>Public board</h2></div><span class="read-only">READ ONLY</span></div>${renderBoard(observation)}<p class="scenario-question">${escapeHtml(definition.question)}</p></section><section class="model-panel"><div class="model-tabs">${(["overview", "global", "cards", "options"] as const).map((name) => `<button data-tab="${name}" class="${tab === name ? "active" : ""}">${name === "overview" ? "What changed?" : name === "global" ? `Global · ${scenario[mode].global.length}` : name === "cards" ? `Cards · ${scenario[mode].cards.length}` : `Options · ${scenario[mode].options.length}`}</button>`).join("")}</div>${tab === "overview" ? overview(scenario) : tab === "global" ? renderGlobal(scenario[mode]) : tab === "cards" ? renderCards(scenario[mode]) : renderOptions(scenario[mode])}</section></div>
  <footer class="gallery-footer"><span><i class="legend-chip kept"></i> existing input</span><span><i class="legend-chip added"></i> v7 appended input / zone</span><span><i class="legend-chip lost"></i> public state not readable in v6</span><span>Own-deck prior: ${observation.viewer === "p1" ? "ST31" : "ST32"} · opponent prior: public Leader lists</span></footer></main>`;
}

root.addEventListener("click", (event) => {
  const target = (event.target as HTMLElement).closest<HTMLElement>("button");
  if (!target) return;
  if (target.dataset.scenario !== undefined) {
    selected = Number(target.dataset.scenario);
    history.replaceState(null, "", `#${current().definition.id}`);
    render();
  } else if (target.dataset.mode) {
    mode = target.dataset.mode as "v6" | "v7";
    render();
  } else if (target.dataset.tab) {
    tab = target.dataset.tab as typeof tab;
    render();
  }
});
window.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  if ((event.target as HTMLElement).closest("details,button")) return;
  event.preventDefault();
  selected =
    (selected + (event.key === "ArrowDown" ? 1 : -1) + prepared.length) %
    prepared.length;
  history.replaceState(null, "", `#${current().definition.id}`);
  render();
});

const hash = location.hash.slice(1);
const initial = prepared.findIndex((entry) => entry.definition.id === hash);
if (initial >= 0) selected = initial;
if (GLOBAL_NUMBERS !== 49 || CARD_NUMBERS !== 31)
  throw new Error("Gallery must be built with all v7 experiment inputs");
render();

// Small read-only hook for the build check and for exploring a row in DevTools.
Object.defineProperty(window, "__observationGallery", {
  value: {
    scenarioIds: galleryScenarios.map((scenario) => scenario.id),
    get current() {
      return {
        definition: current().definition,
        observation: current().observation,
        v6: current().v6,
        v7: current().v7,
      };
    },
    select(id: string) {
      const index = galleryScenarios.findIndex(
        (scenario) => scenario.id === id,
      );
      if (index < 0) throw new Error(`Unknown scenario: ${id}`);
      selected = index;
      render();
    },
  },
});
