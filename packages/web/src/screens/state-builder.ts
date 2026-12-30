import { cardRegistry, type CardDefinition } from "@one-piece-sim/cards";
import { findDeckManifest } from "@one-piece-sim/decks";
import {
  formatCompactStat,
  GRANTED_KEYWORD_CONSEQUENCE,
  type GameState,
} from "@one-piece-sim/engine-core";
import type {
  GameObservation,
  GrantedKeywordObservation,
  PlayerId,
} from "@one-piece-sim/protocol";
import { assetUrl } from "../assets.js";
import { escapeHtml } from "../card-text.js";
import {
  bindCatalogFilters,
  closeCatalogMenus,
  EMPTY_CATALOG_FILTER,
  matchesCatalogFilter,
  renderCatalogFilters,
  sortCatalogCards,
  type CatalogFilter,
  type CatalogSortKey,
} from "../catalog.js";
import { bindDeckBuilds, renderDeckBuilds } from "../deck-builds-view.js";
import type { SavedDeck } from "../deck-labels.js";
import {
  bindDeckPickerFilter,
  deckPickerDialog,
  pickerDeckLabel,
} from "../deck-select.js";
import type { MatchConfig } from "../controller.js";
import { bindAppDialogDismissal, toggleAppDialog } from "../dialogs.js";
import { downloadText } from "../dom.js";
import { hydrateIcons, icon } from "../icons.js";
import {
  autoDonForTurn,
  boardInstanceId,
  buildExportedEvalState,
  createBoardCardDraft,
  createDefaultDraft,
  createLifeCardDraft,
  createStageDraft,
  createZoneCardDraft,
  fillRemainingDeck,
  GRANTABLE_KEYWORD_LIST,
  LEADER_KEYWORD_LIST,
  MAX_BOARD_SIZE,
  otherPlayer,
  parseImportedEvalState,
  randomFillSection,
  randomizeMidgameBoard,
  remainingDeckCounts,
  resolvePlayerDeck,
  serializeEvalStateJson,
  swapPlayers,
  synthesizeEngineState,
  totalPlacedCards,
  totalPlacedDon,
  validatePlayableState,
  type BoardBuilderDraft,
  type BoardCardDraft,
  type BuilderZone,
  type GrantableKeywordName,
  type LeaderKeywordName,
  type LifeCardDraft,
  type SynthesisResult,
  type ZoneCardDraft,
} from "../state-builder.js";

const DECK_COLLAPSED_LIMIT = 20;

export type FillableZone = Exclude<BuilderZone, "stage">;

export type ActiveModal =
  | { kind: "zone"; seat: PlayerId; zone: BuilderZone }
  | { kind: "board-card"; seat: PlayerId; uid: string }
  | { kind: "hand-card"; seat: PlayerId; uid: string }
  | { kind: "leader"; seat: PlayerId }
  | { kind: "don"; seat: PlayerId }
  | { kind: "stage"; seat: PlayerId }
  | { kind: "export"; name: string }
  | {
      kind: "play";
      humanSeat: PlayerId;
      opponent: "scorer" | "rules" | "human";
    }
  | {
      kind: "picker";
      seat: PlayerId;
      target: BuilderZone;
      scope: "deck" | "all";
      filter: CatalogFilter;
      sort: CatalogSortKey;
    };

export interface StateBuilderScreenState {
  draft: BoardBuilderDraft;
  rollCounter: number;
  sectionFillCounts: Record<PlayerId, Record<FillableZone, number>>;
  expandedDeck: Record<PlayerId, boolean>;
  activeModal: ActiveModal | null;
  notice: string | null;
  error: string | null;
  cardDetailCard: string | null;
}

export interface StateBuilderContext {
  savedDecks: Record<string, SavedDeck>;
  scorerAvailable(): boolean;
  applyTheme(): void;
  rerender(): void;
  goToTournament(): void;
  playFromState(config: MatchConfig, state: GameState): void;
  openCardDetail(cardNumber: string): void;
  renderCardDetailDialog(): string;
  bindCardDetailDialog(rerender: () => void): void;
}

const DEFAULT_FILL_COUNTS: Record<FillableZone, number> = {
  hand: 5,
  board: 2,
  life: 4,
  trash: 5,
  deck: 20,
};

export function emptyState(
  p1DeckId: string,
  p2DeckId: string,
  savedDecks: Record<string, SavedDeck>,
): StateBuilderScreenState {
  return {
    draft: createDefaultDraft(p1DeckId, p2DeckId, savedDecks),
    rollCounter: 0,
    sectionFillCounts: {
      p1: { ...DEFAULT_FILL_COUNTS },
      p2: { ...DEFAULT_FILL_COUNTS },
    },
    expandedDeck: { p1: false, p2: false },
    activeModal: null,
    notice: null,
    error: null,
    cardDetailCard: null,
  };
}

function formatCardStats(def: CardDefinition | undefined): string {
  if (!def) return "";
  const parts: string[] = [];
  if (def.cost !== null) parts.push(`C${def.cost}`);
  if (def.power !== null) parts.push(formatCompactStat(def.power));
  if (def.counter !== null && def.counter > 0) {
    parts.push(`+${formatCompactStat(def.counter)}`);
  }
  return parts.join(" · ");
}

function cardStyle(cardNumber: string): string {
  const def = cardRegistry.get(cardNumber);
  const color = def?.colors?.[0]?.toLowerCase() ?? "neutral";
  const art = assetUrl(cardNumber);
  return `--card-color:var(--${color})${art ? `;--card-art:url('${art}')` : ""}`;
}

function renderCardThumb(cardNumber: string, label = ""): string {
  const art = assetUrl(cardNumber);
  const def = cardRegistry.get(cardNumber);
  return `<div class="game-card sb-thumb-card ${art ? "has-art" : ""}" style="${cardStyle(cardNumber)}"><span class="card-top"><b>${escapeHtml(label || String(def?.cost ?? ""))}</b><small>${escapeHtml(cardNumber)}</small></span><strong>${escapeHtml(def?.name ?? cardNumber)}</strong></div>`;
}

function renderMatCard(
  card: {
    instanceId: string;
    cardNumber: string;
    name: string;
    cost?: number;
    currentCost?: number;
    power?: number;
    currentPower?: number;
    rested?: boolean;
    blocker?: boolean;
    attachedDon?: number;
    playedTurn?: number;
    cannotAttackUntilTurn?: number;
    cannotRestUntilTurn?: number;
    cannotRefreshUntilTurn?: number;
    negated?: boolean;
    onPlayNegated?: boolean;
    grantedKeywords?: readonly GrantedKeywordObservation[];
  },
  turn: number,
  activeBattle: GameObservation["activeBattle"] | null,
  size: "normal" | "leader" | "stage" | "mini",
  extraClass: string,
  extraAttrs: string,
  element: "button" | "div" = "button",
): string {
  const def = cardRegistry.get(card.cardNumber);
  const color = def?.colors?.[0]?.toLowerCase() ?? "neutral";
  const art = assetUrl(card.cardNumber);
  const basePower = card.power ?? def?.power ?? null;
  const livePower = card.currentPower ?? basePower;
  const powerModified =
    livePower !== null && basePower !== null && livePower !== basePower;
  const powerDirection =
    powerModified && livePower > basePower ? "increased" : "decreased";

  const baseCost = card.cost ?? def?.cost ?? null;
  const liveCost = card.currentCost ?? baseCost;
  const costModified =
    size !== "leader" &&
    liveCost !== null &&
    baseCost !== null &&
    liveCost !== baseCost;
  const costDirection =
    costModified && liveCost > baseCost ? "raised" : "lowered";

  const attachedDon = card.attachedDon ?? 0;
  const battleRole =
    activeBattle?.attackerInstanceId === card.instanceId
      ? "attacking"
      : activeBattle?.targetInstanceId === card.instanceId
        ? "attack-target"
        : "";
  const attackLocked =
    card.cannotAttackUntilTurn !== undefined &&
    card.cannotAttackUntilTurn >= turn;
  const restLocked =
    card.cannotRestUntilTurn !== undefined && card.cannotRestUntilTurn >= turn;
  const refreshLocked =
    card.cannotRefreshUntilTurn !== undefined &&
    card.cannotRefreshUntilTurn >= turn;
  const summoningSick =
    size === "normal" &&
    card.playedTurn === turn &&
    !(card.grantedKeywords ?? []).some((g) => g.keyword === "Rush");

  const flags = [
    attackLocked ? `<span class="attack-lock-badge">Can't attack</span>` : "",
    restLocked ? `<span class="rest-lock-badge">Can't rest</span>` : "",
    refreshLocked ? `<span class="refresh-lock-badge">Stays rested</span>` : "",
    summoningSick ? `<span class="summoning-sick-badge">Sick</span>` : "",
    card.negated ? `<span class="negated-badge">Negated</span>` : "",
    card.onPlayNegated
      ? `<span class="on-play-off-badge">No [On Play]</span>`
      : "",
    ...(card.grantedKeywords ?? []).map(
      (grant) =>
        `<span class="granted-keyword-badge" title="${escapeHtml(GRANTED_KEYWORD_CONSEQUENCE[grant.keyword])}">${escapeHtml(grant.keyword)}</span>`,
    ),
  ].filter(Boolean);

  const typeAttr = element === "button" ? `type="button"` : `role="img"`;
  const classes = [
    "game-card",
    size,
    card.rested ? "rested" : "",
    attackLocked ? "attack-locked" : "",
    restLocked ? "rest-locked" : "",
    refreshLocked ? "refresh-locked" : "",
    attachedDon ? "has-don" : "",
    battleRole,
    art ? "has-art" : "",
    extraClass,
  ]
    .filter(Boolean)
    .join(" ");

  return `<${element} ${typeAttr} class="${classes}" ${extraAttrs} style="--card-color:var(--${color})${art ? `;--card-art:url('${art}')` : ""}" title="${escapeHtml(card.name)} [${escapeHtml(card.cardNumber)}]">
    <span class="card-top"><b>${card.cost ?? "L"}</b><small>${escapeHtml(card.cardNumber)}</small></span>
    ${costModified ? `<span class="cost-overlay ${costDirection}"><small>C</small><b>${liveCost}</b></span>` : ""}
    ${card.blocker ? `<span class="blocker-badge" title="Blocker">${icon("shield", "Blocker")}</span>` : ""}
    ${flags.length ? `<span class="card-flags">${flags.join("")}</span>` : ""}
    ${attachedDon ? `<span class="don-badge"><small>DON!!</small><b>×${attachedDon}</b></span>` : ""}
    <strong>${escapeHtml(card.name)}</strong>
    ${
      powerModified
        ? `<span class="power-overlay ${powerDirection}"><small>P</small><b>${formatCompactStat(livePower)}</b></span>`
        : ""
    }
  </${element}>`;
}

function renderBoardLife(
  seat: PlayerId,
  life: readonly LifeCardDraft[],
  turn: number,
): string {
  const faceUpCount = life.filter((c) => c.faceUp).length;
  const slots = life.length
    ? life
        .map((card, index) => {
          const def = cardRegistry.get(card.cardNumber);
          const name = def?.name ?? card.cardNumber;
          const depth =
            index === 0
              ? "top"
              : index === life.length - 1
                ? "bottom"
                : `#${index + 1}`;
          return card.faceUp
            ? `<span class="life-slot face-up" style="--stack:${index}" title="${escapeHtml(name)} (face-up ${depth})">${renderMatCard(
                {
                  instanceId: `${seat}-life-${index + 1}`,
                  cardNumber: card.cardNumber,
                  name,
                },
                turn,
                null,
                "normal",
                "sb-life-face",
                "",
                "div",
              )}</span>`
            : `<span class="life-slot" style="--stack:${index}" title="Face-down Life (${depth})"><span class="physical-card-back"></span></span>`;
        })
        .join("")
    : `<span class="life-slot" style="--stack:0"><span class="sb-empty-pile-slot">Life</span></span>`;
  return `<div class="life-zone sb-zone-host" data-sb-zone="${seat}:life">
    <button type="button" class="life-stack sb-clickable-slot ${faceUpCount ? "has-face-up" : ""} ${life.length === 1 ? "life-danger" : life.length === 0 ? "life-empty" : ""}" data-sb-open-zone="${seat}:life" aria-label="Edit ${seat.toUpperCase()} Life (${life.length})" title="Click to edit ${seat.toUpperCase()} Life">
      <span class="life-slots">${slots}</span>
      <b>${life.length}</b>
    </button>
  </div>`;
}

function renderBoardCharacters(
  seat: PlayerId,
  board: readonly BoardCardDraft[],
  obsSide: GameObservation["self"] | null,
  turn: number,
  activeBattle: GameObservation["activeBattle"] | null,
  selectedUid: string | null,
): string {
  const slots = Array.from({ length: MAX_BOARD_SIZE }, (_, idx) => {
    const draftCard = board[idx];
    if (!draftCard) {
      return `<button type="button" class="empty-slot character sb-clickable-slot" data-sb-open-zone="${seat}:board" title="Click to edit ${seat.toUpperCase()} Board"><span>Character</span></button>`;
    }
    const obsCard = obsSide?.board[idx];
    const def = cardRegistry.get(draftCard.cardNumber);
    const cardData = obsCard
      ? {
          ...obsCard,
          ...(def?.cost !== null && def?.cost !== undefined
            ? { cost: def.cost }
            : {}),
          ...(def?.power !== null && def?.power !== undefined
            ? { power: def.power }
            : {}),
        }
      : {
          instanceId: boardInstanceId(seat, idx),
          cardNumber: draftCard.cardNumber,
          name: def?.name ?? draftCard.cardNumber,
          ...(def?.cost !== null && def?.cost !== undefined
            ? { cost: def.cost }
            : {}),
          ...(def?.power !== null && def?.power !== undefined
            ? { power: def.power }
            : {}),
          currentPower: (def?.power ?? 0) + draftCard.powerMod,
          rested: draftCard.rested,
          attachedDon: draftCard.attachedDon,
          playedTurn: draftCard.playedThisTurn ? turn : Math.max(1, turn - 1),
        };
    return renderMatCard(
      cardData,
      turn,
      activeBattle,
      "normal",
      selectedUid === draftCard.uid ? "selected-source" : "",
      `data-sb-edit-board="${seat}:${draftCard.uid}"`,
    );
  }).join("");

  return `<div class="character-row sb-zone-host" data-sb-zone="${seat}:board">${slots}</div>`;
}

function renderBoardLeader(
  seat: PlayerId,
  state: StateBuilderScreenState,
  ctx: StateBuilderContext,
  obsSide: GameObservation["self"] | null,
  turn: number,
  activeBattle: GameObservation["activeBattle"] | null,
): string {
  const pDraft = state.draft.players[seat];
  const manifest = resolvePlayerDeck(pDraft, ctx.savedDecks);
  const def = cardRegistry.get(manifest.leader);
  const isEditing =
    state.activeModal?.kind === "leader" && state.activeModal.seat === seat;
  const leaderCard = obsSide
    ? {
        ...obsSide.leader,
        instanceId: `${seat}-leader`,
        cost: 0,
        power: def?.power ?? 5000,
        onPlayNegated: obsSide.onPlayNegated,
      }
    : {
        instanceId: `${seat}-leader`,
        cardNumber: manifest.leader,
        name: def?.name ?? manifest.leader,
        cost: 0,
        power: def?.power ?? 5000,
        currentPower: (def?.power ?? 5000) + pDraft.leader.powerMod,
        rested: pDraft.leader.rested,
        attachedDon: pDraft.leader.attachedDon,
      };

  return `<div class="mat-leader sb-zone-host" data-sb-zone="${seat}:leader">
    ${renderMatCard(
      leaderCard,
      turn,
      activeBattle,
      "leader",
      isEditing ? "selected-source" : "",
      `data-sb-edit-leader="${seat}"`,
    )}
  </div>`;
}

function renderBoardStage(
  seat: PlayerId,
  state: StateBuilderScreenState,
  obsSide: GameObservation["self"] | null,
  turn: number,
): string {
  const stage = state.draft.players[seat].stage;
  const def = stage ? cardRegistry.get(stage.cardNumber) : undefined;
  const isEditing =
    state.activeModal?.kind === "stage" && state.activeModal.seat === seat;
  const inner = stage
    ? renderMatCard(
        {
          instanceId: `${seat}-stage`,
          cardNumber: stage.cardNumber,
          name: def?.name ?? stage.cardNumber,
          cost: def?.cost ?? 0,
          rested: stage.rested,
          ...(obsSide?.stage?.rested !== undefined
            ? { rested: obsSide.stage.rested }
            : {}),
        },
        turn,
        null,
        "stage",
        isEditing ? "selected-source" : "",
        `data-sb-edit-stage="${seat}"`,
      )
    : `<button type="button" class="empty-slot sb-clickable-slot" data-sb-edit-stage="${seat}" title="Click to edit ${seat.toUpperCase()} Stage"><span>Stage</span></button>`;

  return `<div class="mat-stage sb-zone-host" data-sb-zone="${seat}:stage">${inner}</div>`;
}

function renderBoardDeck(seat: PlayerId, count: number): string {
  return `<div class="deck-pile sb-zone-host" data-sb-zone="${seat}:deck">
    <button type="button" class="sb-pile-btn" data-sb-open-zone="${seat}:deck" aria-label="Edit ${seat.toUpperCase()} Deck (${count})" title="Click to edit ${seat.toUpperCase()} Deck">
      <span class="physical-card-back"></span>
    </button>
    <small>Deck</small>
    <b>${count}</b>
  </div>`;
}

function renderBoardTrash(
  seat: PlayerId,
  trash: readonly ZoneCardDraft[],
  turn: number,
): string {
  const count = trash.length;
  const topCard = trash[count - 1];
  const topDef = topCard ? cardRegistry.get(topCard.cardNumber) : undefined;
  return `<div class="trash-zone-button sb-zone-host" data-sb-zone="${seat}:trash">
    <button type="button" class="sb-pile-btn trash-pile" data-sb-open-zone="${seat}:trash" aria-label="Edit ${seat.toUpperCase()} Trash (${count})" title="Click to edit ${seat.toUpperCase()} Trash">
      ${
        topCard
          ? `${count > 1 ? `<span class="trash-card-back"></span>` : ""}<span class="trash-top-face">${renderMatCard(
              {
                instanceId: `trash-top-${seat}`,
                cardNumber: topCard.cardNumber,
                name: topDef?.name ?? topCard.cardNumber,
                ...(topDef?.cost !== null && topDef?.cost !== undefined
                  ? { cost: topDef.cost }
                  : {}),
              },
              turn,
              null,
              "mini",
              "",
              "",
              "div",
            )}</span>`
          : `<span class="trash-empty-slot"></span>`
      }
    </button>
    <small>Trash</small>
    <b>${count}</b>
  </div>`;
}

function renderBoardDon(
  seat: PlayerId,
  activeDon: number,
  restedDon: number,
  donDeckCount: number,
): { donDeckHtml: string; costAreaHtml: string } {
  const slots = [
    ...Array.from(
      { length: activeDon },
      () =>
        `<span class="don-slot active"><span class="don-card"></span></span>`,
    ),
    ...Array.from(
      { length: restedDon },
      () =>
        `<span class="don-slot rested"><span class="don-card"></span></span>`,
    ),
  ].join("");
  const empty = `<span class="don-slot active"><span class="don-card pile-empty"></span></span>`;

  const donDeckHtml = `<div class="don-deck-zone sb-zone-host" data-sb-zone="${seat}:don">
    <button type="button" class="sb-pile-btn don-deck-pile don-slot" data-sb-edit-don="${seat}" aria-label="Edit ${seat.toUpperCase()} DON!! (${donDeckCount} in deck)" title="Click to edit ${seat.toUpperCase()} DON!!">
      <span class="don-card ${donDeckCount ? "" : "pile-empty"}"></span>
    </button>
    <small>DON!! deck</small>
    <b>${donDeckCount}</b>
  </div>`;

  const costAreaHtml = `<div class="cost-area sb-zone-host sb-cost-area" data-sb-zone="${seat}:don">
    <button type="button" class="sb-cost-click" data-sb-edit-don="${seat}" aria-label="Edit ${seat.toUpperCase()} DON!! (${activeDon} active, ${restedDon} rested)" title="Click to edit ${seat.toUpperCase()} DON!!">
      <span class="cost-area-label">Cost area</span>
      <span class="cost-dons" style="--don-count:${Math.max(activeDon + restedDon, 1)}">${slots || empty}</span>
    </button>
  </div>`;

  return { donDeckHtml, costAreaHtml };
}

function renderBoardHand(
  seat: PlayerId,
  hand: readonly ZoneCardDraft[],
  obsSide: GameObservation["self"] | null,
  turn: number,
  isOpponent: boolean,
  selectedUid: string | null,
): string {
  const rows = hand.length > 5 ? [hand.slice(0, 5), hand.slice(5)] : [hand];
  const rowHtml = hand.length
    ? rows
        .map(
          (row, rowIdx) =>
            `<div class="hand-row">${row
              .map((draftCard, colIdx) => {
                const flatIdx = rowIdx * 5 + colIdx;
                const obsCard = obsSide?.hand[flatIdx];
                const def = cardRegistry.get(draftCard.cardNumber);
                return renderMatCard(
                  {
                    instanceId: `${seat}-hand-${flatIdx + 1}`,
                    cardNumber: draftCard.cardNumber,
                    name: def?.name ?? draftCard.cardNumber,
                    ...(def?.cost !== null && def?.cost !== undefined
                      ? { cost: def.cost }
                      : {}),
                    ...(obsCard?.currentCost !== undefined
                      ? { currentCost: obsCard.currentCost }
                      : {}),
                    ...(obsSide?.onPlayNegated &&
                    def?.rules.clauses.includes("[On Play]")
                      ? { onPlayNegated: true }
                      : {}),
                  },
                  turn,
                  null,
                  "normal",
                  selectedUid === draftCard.uid ? "selected-source" : "",
                  `data-sb-edit-hand="${seat}:${draftCard.uid}"`,
                );
              })
              .join("")}</div>`,
        )
        .join("")
    : `<button type="button" class="sb-hand-empty" data-sb-open-zone="${seat}:hand" title="Click to edit ${seat.toUpperCase()} Hand"><span>Hand (0)</span></button>`;

  const innerClass = isOpponent
    ? `opponent-hand-fan revealed-hand ${rows.length > 1 ? "hand-two-rows" : ""}`
    : `hand-cards ${rows.length > 1 ? "hand-two-rows" : ""}`;

  return `<div class="hand-zone ${isOpponent ? "opponent-hand-zone" : ""} sb-zone-host sb-hand-clickable" data-sb-zone="${seat}:hand" data-sb-hand-bg="${seat}" title="Click hand area to edit ${seat.toUpperCase()} Hand">
    <div class="${innerClass}" aria-label="${seat.toUpperCase()} hand (${hand.length})">${rowHtml}</div>
  </div>`;
}

function renderPlayerHalf(
  seat: PlayerId,
  isOpponent: boolean,
  state: StateBuilderScreenState,
  synthesis: SynthesisResult,
  ctx: StateBuilderContext,
): string {
  const pDraft = state.draft.players[seat];
  const obsSide = synthesis.ok ? synthesis.seatObservations[seat].self : null;
  const activeBattle = synthesis.ok ? synthesis.observation.activeBattle : null;
  const turn = Math.max(1, Math.trunc(state.draft.turn));
  const donTotal = totalPlacedDon(pDraft);
  const donDeckCount = Math.max(0, 10 - donTotal);
  const { donDeckHtml, costAreaHtml } = renderBoardDon(
    seat,
    pDraft.activeDon,
    pDraft.restedDon,
    donDeckCount,
  );
  const selectedBoardUid =
    state.activeModal?.kind === "board-card" && state.activeModal.seat === seat
      ? state.activeModal.uid
      : null;
  const selectedHandUid =
    state.activeModal?.kind === "hand-card" && state.activeModal.seat === seat
      ? state.activeModal.uid
      : null;
  const isActiveTurn = state.draft.turnPlayer === seat;

  return `<section class="player-board ${isOpponent ? "opponent-board" : "self-board"} ${isActiveTurn ? "active-side" : ""}" data-seat="${seat}">
    <div class="mat-frame">
      <div class="player-mat">
        ${renderBoardLife(seat, pDraft.life, turn)}
        ${renderBoardCharacters(seat, pDraft.board, obsSide, turn, activeBattle, selectedBoardUid)}
        ${renderBoardLeader(seat, state, ctx, obsSide, turn, activeBattle)}
        ${renderBoardStage(seat, state, obsSide, turn)}
        ${renderBoardDeck(seat, pDraft.deck.length)}
        ${renderBoardTrash(seat, pDraft.trash, turn)}
        ${donDeckHtml}
        ${costAreaHtml}
      </div>
    </div>
    ${renderBoardHand(seat, pDraft.hand, obsSide, turn, isOpponent, selectedHandUid)}
  </section>`;
}

function renderSidebar(
  state: StateBuilderScreenState,
  synthesis: SynthesisResult,
): string {
  const { draft } = state;
  return `<aside class="sb-rail" aria-label="State builder controls">
    <div class="sb-rail-head">
      <span class="spectator-tag">Builder</span>
      <button class="text-button" type="button" id="sb-back-tournament" title="Back to Tournament">${icon("arrow-left", "Tournament")}</button>
    </div>
    <div class="sb-rail-group">
      <span class="sb-tb-stepper" title="Combined turn count (both players' turns). Controls turn-1/2 no-attack rule, Auto DON!!, and the model's turn input.">
        <button type="button" data-sb-turn-delta="-1" aria-label="Previous turn">−</button>
        <span>Turn ${draft.turn}</span>
        <button type="button" data-sb-turn-delta="1" aria-label="Next turn">+</button>
      </span>
      <span class="sb-tb-seg" role="group" aria-label="Turn player">
        <button type="button" class="${draft.turnPlayer === "p1" ? "active" : ""}" data-sb-turn-player="p1">P1</button>
        <button type="button" class="${draft.turnPlayer === "p2" ? "active" : ""}" data-sb-turn-player="p2">P2</button>
      </span>
    </div>
    <div class="sb-rail-group">
      <button class="text-button" type="button" id="sb-swap-players" title="Swap P1 and P2">${icon("arrow-left-right", "Swap P1/P2")}<span>Swap</span></button>
      <button class="text-button" type="button" id="sb-quick-midgame" title="Randomize a midgame board">${icon("shuffle", "Random Board")}<span>Random Board</span></button>
      <button class="text-button" type="button" id="sb-reset-blank" title="Clear board">${icon("rotate-ccw", "Clear")}<span>Clear</span></button>
    </div>
    <div class="sb-rail-group sb-rail-footer">
      <button class="text-button" type="button" id="sb-import-btn" title="Import state JSON">${icon("file-up", "Import")}<span>Import</span></button>
      <input type="file" id="sb-import-input" accept=".json,application/json" hidden />
      <button class="text-button" type="button" id="sb-export-state" ${synthesis.ok ? "" : "disabled"} title="Export current state JSON">${icon("download", "Export JSON")}<span>Export .json</span></button>
      <button class="text-button sb-play-btn" type="button" id="sb-play-state" ${synthesis.ok ? "" : "disabled"} title="Play from this state">${icon("play", "Play")}<span>Play</span></button>
    </div>
  </aside>`;
}

function renderSeamStatus(state: StateBuilderScreenState): string {
  const { draft } = state;
  return `<p class="turn-status"><span>Turn ${draft.turn} · ${draft.turnPlayer.toUpperCase()}</span><b>Main</b></p>`;
}

function renderActiveModal(
  state: StateBuilderScreenState,
  synthesis: SynthesisResult,
  ctx: StateBuilderContext,
): string {
  const modal = state.activeModal;
  if (!modal) return "";

  if (modal.kind === "picker") {
    return renderCardPickerModal(state, modal, ctx);
  }
  if (modal.kind === "zone") {
    return renderZoneModal(state, modal.seat, modal.zone, ctx);
  }
  if (modal.kind === "board-card") {
    return renderBoardCardModal(state, modal.seat, modal.uid);
  }
  if (modal.kind === "hand-card") {
    return renderHandCardModal(state, modal.seat, modal.uid);
  }
  if (modal.kind === "leader") {
    return renderLeaderModal(state, modal.seat, ctx);
  }
  if (modal.kind === "don") {
    return renderDonModal(state, modal.seat);
  }
  if (modal.kind === "stage") {
    return renderStageModal(state, modal.seat);
  }
  if (modal.kind === "play") {
    return renderPlayModal(modal, synthesis, ctx);
  }
  return renderExportModal(modal, synthesis);
}

function modalShell(title: string, body: string, wide = false): string {
  return `<div class="sb-modal-backdrop" data-sb-close-modal>
    <div class="trash-inspector-dialog sb-modal ${wide ? "sb-modal-wide" : ""}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
      <header>
        <h2>${escapeHtml(title)}</h2>
        <button type="button" class="card-detail-close" data-sb-close-modal title="Close">${icon("x", "Close")}</button>
      </header>
      ${body}
    </div>
  </div>`;
}

function renderZoneModal(
  state: StateBuilderScreenState,
  seat: PlayerId,
  zone: BuilderZone,
  ctx: StateBuilderContext,
): string {
  const pDraft = state.draft.players[seat];
  const label = `${seat.toUpperCase()} ${zone.charAt(0).toUpperCase()}${zone.slice(1)}`;
  const fillVal = zone === "stage" ? 1 : state.sectionFillCounts[seat][zone];

  const toolbar = `<div class="sb-modal-toolbar">
    <button type="button" class="action-button secondary sb-sm-btn" data-sb-open-picker="${seat}:${zone}">${icon("plus", "")}${zone === "board" ? "Add Character" : "Add Card"}</button>
    ${zone !== "stage" ? `<input type="number" class="sb-num-input" min="1" max="${zone === "board" ? MAX_BOARD_SIZE : 50}" value="${fillVal}" data-sb-fill-count="${seat}:${zone}" aria-label="Random fill count" />` : ""}
    <button type="button" class="action-button secondary sb-sm-btn" data-sb-random-fill="${seat}:${zone}">${icon("shuffle", "")}Random Fill</button>
    ${zone === "deck" ? `<button type="button" class="action-button secondary sb-sm-btn" data-sb-fill-rest="${seat}">${icon("layers", "")}Fill Rest (to 50)</button>` : ""}
    <button type="button" class="action-button secondary sb-sm-btn" data-sb-clear-zone="${seat}:${zone}">${icon("trash-2", "")}Clear</button>
  </div>`;

  if (zone === "board") {
    const body = `${toolbar}
      ${
        pDraft.board.length
          ? `<div class="trash-card-list">${pDraft.board
              .map((c) => {
                const def = cardRegistry.get(c.cardNumber);
                const stateLabel = [
                  c.rested ? "Rested" : "Active",
                  c.attachedDon ? `${c.attachedDon} DON!!` : "",
                  c.powerMod ? `${c.powerMod > 0 ? "+" : ""}${c.powerMod}` : "",
                  c.playedThisTurn ? "Sick" : "",
                ]
                  .filter(Boolean)
                  .join(" · ");
                return `<div class="trash-card sb-zcard">
                  ${renderCardThumb(c.cardNumber)}
                  <span>
                    <b>${escapeHtml(def?.name ?? c.cardNumber)}</b>
                    <small>${escapeHtml(c.cardNumber)} · ${escapeHtml(formatCardStats(def))}</small>
                    <small>${escapeHtml(stateLabel)}</small>
                    <span class="sb-zcard-btns">
                      <button type="button" class="sb-mini-btn" data-sb-edit-board="${seat}:${c.uid}">Edit</button>
                      <button type="button" class="sb-mini-btn" data-inspect-card="${escapeHtml(c.cardNumber)}">View</button>
                      <button type="button" class="sb-mini-btn" data-sb-remove-board="${seat}:${c.uid}">×</button>
                    </span>
                  </span>
                </div>`;
              })
              .join("")}</div>`
          : `<p class="trash-empty">No Characters on board.</p>`
      }`;
    return modalShell(
      `${label} (${pDraft.board.length}/${MAX_BOARD_SIZE})`,
      body,
      true,
    );
  }

  if (zone === "deck") {
    const shown = state.expandedDeck[seat]
      ? pDraft.deck
      : pDraft.deck.slice(0, DECK_COLLAPSED_LIMIT);
    const hidden = pDraft.deck.length - shown.length;
    const body = `${toolbar}
      <div class="sb-flag-row">
        <label><input type="checkbox" data-sb-deck-known="${seat}:own" ${pDraft.knownOwnDeckTop ? "checked" : ""} /> Knows own top card</label>
        <label><input type="checkbox" data-sb-deck-known="${seat}:opp" ${pDraft.knownOpponentDeckTop ? "checked" : ""} /> Knows opp top card</label>
      </div>
      ${
        shown.length
          ? `<div class="trash-card-list">${shown
              .map((c, idx) => {
                const def = cardRegistry.get(c.cardNumber);
                return `<div class="trash-card sb-zcard">
                  ${renderCardThumb(c.cardNumber, idx === 0 ? "TOP" : "")}
                  <span>
                    <b>${escapeHtml(def?.name ?? c.cardNumber)}</b>
                    <small>${escapeHtml(c.cardNumber)}${idx === 0 ? " · TOP" : ` · #${idx + 1}`}</small>
                    <span class="sb-zcard-btns">
                      ${idx > 0 ? `<button type="button" class="sb-mini-btn" data-sb-deck-top="${seat}:${c.uid}">Top</button>` : ""}
                      <button type="button" class="sb-mini-btn" data-inspect-card="${escapeHtml(c.cardNumber)}">View</button>
                      <button type="button" class="sb-mini-btn" data-sb-remove-zone="${seat}:deck:${c.uid}">×</button>
                    </span>
                  </span>
                </div>`;
              })
              .join("")}</div>
              ${hidden > 0 ? `<button type="button" class="action-button secondary sb-sm-btn" data-sb-toggle-deck="${seat}">Show all ${pDraft.deck.length} (+${hidden} more)</button>` : ""}`
          : `<p class="trash-empty">Deck is empty.</p>`
      }`;
    return modalShell(`${label} (${pDraft.deck.length})`, body, true);
  }

  if (zone === "life") {
    const body = `${toolbar}
      ${
        pDraft.life.length
          ? `<div class="trash-card-list">${pDraft.life
              .map((c, idx) => {
                const def = cardRegistry.get(c.cardNumber);
                return `<div class="trash-card sb-zcard ${c.faceUp ? "is-face-up" : ""}">
                  ${renderCardThumb(c.cardNumber, idx === 0 ? "TOP" : `#${idx + 1}`)}
                  <span>
                    <b>${escapeHtml(def?.name ?? c.cardNumber)}</b>
                    <small>${escapeHtml(c.cardNumber)} · ${c.faceUp ? "Face up" : "Face down"}${def?.rules.hasTrigger ? " · Trigger" : ""}</small>
                    <span class="sb-zcard-btns">
                      <button type="button" class="sb-mini-btn" data-sb-life-face="${seat}:${c.uid}">${c.faceUp ? "Flip down" : "Face up"}</button>
                      ${idx > 0 ? `<button type="button" class="sb-mini-btn" data-sb-life-move="${seat}:${c.uid}:-1">↑</button>` : ""}
                      ${idx < pDraft.life.length - 1 ? `<button type="button" class="sb-mini-btn" data-sb-life-move="${seat}:${c.uid}:1">↓</button>` : ""}
                      <button type="button" class="sb-mini-btn" data-inspect-card="${escapeHtml(c.cardNumber)}">View</button>
                      <button type="button" class="sb-mini-btn" data-sb-remove-zone="${seat}:life:${c.uid}">×</button>
                    </span>
                  </span>
                </div>`;
              })
              .join("")}</div>`
          : `<p class="trash-empty">0 Life (lethal range).</p>`
      }`;
    return modalShell(`${label} (${pDraft.life.length})`, body, true);
  }

  if (zone === "hand" || zone === "trash") {
    const list = pDraft[zone];
    const body = `${toolbar}
      ${
        list.length
          ? `<div class="trash-card-list">${list
              .map((c) => {
                const def = cardRegistry.get(c.cardNumber);
                return `<div class="trash-card sb-zcard">
                  ${renderCardThumb(c.cardNumber)}
                  <span>
                    <b>${escapeHtml(def?.name ?? c.cardNumber)}</b>
                    <small>${escapeHtml(c.cardNumber)} · ${escapeHtml(formatCardStats(def))}</small>
                    <span class="sb-zcard-btns">
                      <button type="button" class="sb-mini-btn" data-sb-dup-zone="${seat}:${zone}:${c.cardNumber}">+1</button>
                      <button type="button" class="sb-mini-btn" data-inspect-card="${escapeHtml(c.cardNumber)}">View</button>
                      <button type="button" class="sb-mini-btn" data-sb-remove-zone="${seat}:${zone}:${c.uid}">×</button>
                    </span>
                  </span>
                </div>`;
              })
              .join("")}</div>`
          : `<p class="trash-empty">${zone === "hand" ? "Hand is empty." : "Trash is empty."}</p>`
      }`;
    return modalShell(`${label} (${list.length})`, body, true);
  }

  const manifest = resolvePlayerDeck(pDraft, ctx.savedDecks);
  return modalShell(
    label,
    `${toolbar}<p class="sb-muted">Deck: ${escapeHtml(pickerDeckLabel(ctx.savedDecks, manifest.id))}.</p>`,
    false,
  );
}

function renderBoardCardModal(
  state: StateBuilderScreenState,
  seat: PlayerId,
  uid: string,
): string {
  const card = state.draft.players[seat].board.find((c) => c.uid === uid);
  if (!card) return "";
  const def = cardRegistry.get(card.cardNumber);
  const body = `
    <div class="sb-editor-head">
      ${renderCardThumb(card.cardNumber)}
      <div>
        <strong>${escapeHtml(def?.name ?? card.cardNumber)}</strong>
        <p class="sb-muted">${escapeHtml(card.cardNumber)} · ${escapeHtml(formatCardStats(def))}</p>
        <div class="sb-modal-toolbar">
          <button type="button" class="action-button secondary sb-sm-btn" data-sb-open-zone="${seat}:board">Manage Board / Random Fill</button>
          <button type="button" class="action-button secondary sb-sm-btn" data-inspect-card="${escapeHtml(card.cardNumber)}">${icon("eye", "")}Inspect</button>
          <button type="button" class="action-button secondary sb-sm-btn" data-sb-remove-board="${seat}:${card.uid}">${icon("trash-2", "")}Remove</button>
        </div>
      </div>
    </div>
    <div class="sb-controls-grid">
      <button type="button" class="sb-toggle-btn ${card.rested ? "active" : ""}" data-sb-board-toggle="${seat}:${card.uid}:rested">${card.rested ? "Rested" : "Active"}</button>
      <button type="button" class="sb-toggle-btn ${card.playedThisTurn ? "active" : ""}" data-sb-board-toggle="${seat}:${card.uid}:playedThisTurn">Played this turn (Sick)</button>
      <div class="sb-ctl-row"><span>Attached DON!!</span>
        <span class="sb-p-step">
          <button type="button" data-sb-board-don="${seat}:${card.uid}:-1">−</button>
          <b>${card.attachedDon}</b>
          <button type="button" data-sb-board-don="${seat}:${card.uid}:1">+</button>
        </span>
      </div>
      <div class="sb-ctl-row"><span>Power modifier</span>
        <span class="sb-p-step">
          <button type="button" data-sb-board-power="${seat}:${card.uid}:-1000">−1k</button>
          <b>${card.powerMod >= 0 ? `+${card.powerMod}` : card.powerMod}</b>
          <button type="button" data-sb-board-power="${seat}:${card.uid}:1000">+1k</button>
        </span>
      </div>
      <div class="sb-ctl-row"><span>Cost modifier</span>
        <span class="sb-p-step">
          <button type="button" data-sb-board-cost="${seat}:${card.uid}:-1">−1</button>
          <b>${card.costMod >= 0 ? `+${card.costMod}` : card.costMod}</b>
          <button type="button" data-sb-board-cost="${seat}:${card.uid}:1">+1</button>
        </span>
      </div>
    </div>
    <div class="sb-flag-row">
      <label><input type="checkbox" data-sb-board-flag="${seat}:${card.uid}:cannotAttack" ${card.cannotAttack ? "checked" : ""} /> Cannot attack</label>
      <label><input type="checkbox" data-sb-board-flag="${seat}:${card.uid}:cannotRest" ${card.cannotRest ? "checked" : ""} /> Cannot rest</label>
      <label><input type="checkbox" data-sb-board-flag="${seat}:${card.uid}:cannotRefresh" ${card.cannotRefresh ? "checked" : ""} /> Cannot refresh</label>
      <label><input type="checkbox" data-sb-board-flag="${seat}:${card.uid}:blockerDisabled" ${card.blockerDisabled ? "checked" : ""} /> Blocker disabled</label>
      <label><input type="checkbox" data-sb-board-flag="${seat}:${card.uid}:effectsNegated" ${card.effectsNegated ? "checked" : ""} /> Effects negated</label>
      <label><input type="checkbox" data-sb-board-flag="${seat}:${card.uid}:activatedThisTurn" ${card.activatedThisTurn ? "checked" : ""} /> Used (1/turn)</label>
    </div>
    <div class="sb-flag-row">
      ${GRANTABLE_KEYWORD_LIST.map(
        (kw) =>
          `<label><input type="checkbox" data-sb-board-kw="${seat}:${card.uid}:${kw}" ${card.keywords.includes(kw) ? "checked" : ""} /> +${kw}</label>`,
      ).join("")}
    </div>`;
  return modalShell(`${seat.toUpperCase()} Board Character`, body);
}

function renderHandCardModal(
  state: StateBuilderScreenState,
  seat: PlayerId,
  uid: string,
): string {
  const card = state.draft.players[seat].hand.find((c) => c.uid === uid);
  if (!card) return "";
  const def = cardRegistry.get(card.cardNumber);
  const canMoveBoard =
    def?.category === "character" &&
    state.draft.players[seat].board.length < MAX_BOARD_SIZE;
  const body = `
    <div class="sb-editor-head">
      ${renderCardThumb(card.cardNumber)}
      <div>
        <strong>${escapeHtml(def?.name ?? card.cardNumber)}</strong>
        <p class="sb-muted">${escapeHtml(card.cardNumber)} · ${escapeHtml(formatCardStats(def))}</p>
      </div>
    </div>
    <div class="sb-modal-toolbar">
      ${canMoveBoard ? `<button type="button" class="action-button secondary sb-sm-btn" data-sb-move-hand="${seat}:${uid}:board">Play to Board</button>` : ""}
      <button type="button" class="action-button secondary sb-sm-btn" data-sb-move-hand="${seat}:${uid}:trash">Move to Trash</button>
      <button type="button" class="action-button secondary sb-sm-btn" data-sb-move-hand="${seat}:${uid}:life">Move to Life</button>
      <button type="button" class="action-button secondary sb-sm-btn" data-sb-move-hand="${seat}:${uid}:deck">Move to Deck Top</button>
      <button type="button" class="action-button secondary sb-sm-btn" data-sb-dup-zone="${seat}:hand:${card.cardNumber}">Duplicate</button>
      <button type="button" class="action-button secondary sb-sm-btn" data-inspect-card="${escapeHtml(card.cardNumber)}">${icon("eye", "")}Inspect</button>
      <button type="button" class="action-button secondary sb-sm-btn" data-sb-remove-zone="${seat}:hand:${uid}">${icon("trash-2", "")}Remove</button>
    </div>
    <hr class="sb-sep" />
    <div class="sb-modal-toolbar">
      <button type="button" class="action-button secondary sb-sm-btn" data-sb-open-zone="${seat}:hand">Edit Hand / Random Fill</button>
    </div>`;
  return modalShell(`${seat.toUpperCase()} Hand Card`, body);
}

function renderLeaderModal(
  state: StateBuilderScreenState,
  seat: PlayerId,
  ctx: StateBuilderContext,
): string {
  const pDraft = state.draft.players[seat];
  const manifest = resolvePlayerDeck(pDraft, ctx.savedDecks);
  const def = cardRegistry.get(manifest.leader);
  const placed = totalPlacedCards(pDraft);
  const body = `
    <div class="sb-editor-head">
      ${renderCardThumb(manifest.leader, "L")}
      <div>
        <strong>${escapeHtml(def?.name ?? manifest.leader)}</strong>
        <p class="sb-muted">${escapeHtml(pickerDeckLabel(ctx.savedDecks, pDraft.deckId))} · ${placed}/50 cards placed</p>
        <div class="sb-modal-toolbar">
          <button type="button" class="action-button secondary sb-sm-btn" data-open-picker="${seat}">${icon("layers", "")}Change Deck</button>
          <button type="button" class="action-button secondary sb-sm-btn" data-sb-auto-don="${seat}">Auto DON!!</button>
          <button type="button" class="action-button secondary sb-sm-btn" data-sb-fill-rest="${seat}">Fill Rest → Deck</button>
          <button type="button" class="action-button secondary sb-sm-btn" data-inspect-card="${escapeHtml(manifest.leader)}">${icon("eye", "")}Inspect</button>
        </div>
      </div>
    </div>
    <div class="sb-controls-grid">
      <button type="button" class="sb-toggle-btn ${pDraft.leader.rested ? "active" : ""}" data-sb-leader-toggle="${seat}:rested">${pDraft.leader.rested ? "Rested" : "Active"}</button>
      <button type="button" class="sb-toggle-btn ${pDraft.leader.cannotAttack ? "active" : ""}" data-sb-leader-toggle="${seat}:cannotAttack">Cannot attack</button>
      <button type="button" class="sb-toggle-btn ${pDraft.leader.activatedThisTurn ? "active" : ""}" data-sb-leader-toggle="${seat}:activatedThisTurn">Used (1/turn)</button>
      <div class="sb-ctl-row"><span>Attached DON!!</span>
        <span class="sb-p-step">
          <button type="button" data-sb-leader-don="${seat}:-1">−</button>
          <b>${pDraft.leader.attachedDon}</b>
          <button type="button" data-sb-leader-don="${seat}:1">+</button>
        </span>
      </div>
      <div class="sb-ctl-row"><span>Power modifier</span>
        <span class="sb-p-step">
          <button type="button" data-sb-leader-power="${seat}:-1000">−1k</button>
          <b>${pDraft.leader.powerMod >= 0 ? `+${pDraft.leader.powerMod}` : pDraft.leader.powerMod}</b>
          <button type="button" data-sb-leader-power="${seat}:1000">+1k</button>
        </span>
      </div>
    </div>
    <div class="sb-flag-row">
      ${LEADER_KEYWORD_LIST.map(
        (kw) =>
          `<label><input type="checkbox" data-sb-leader-kw="${seat}:${kw}" ${pDraft.leader.keywords.includes(kw) ? "checked" : ""} /> +${kw}</label>`,
      ).join("")}
    </div>
    <hr class="sb-sep" />
    <div class="sb-flag-row">
      <label><input type="checkbox" data-sb-history="${seat}:handTrashedThisTurn" ${pDraft.history.handTrashedThisTurn ? "checked" : ""} /> Hand trashed this turn</label>
      <label><input type="checkbox" data-sb-history="${seat}:characterKoedThisTurn" ${pDraft.history.characterKoedThisTurn ? "checked" : ""} /> Character K.O.'d this turn</label>
      <label><input type="checkbox" data-sb-history="${seat}:onPlayNegated" ${pDraft.history.onPlayNegated ? "checked" : ""} /> On Play negated</label>
      <label>Max Event cost <input type="number" class="sb-num-input" min="0" max="10" value="${pDraft.history.maxEventCostThisTurn}" data-sb-history-cost="${seat}" /></label>
    </div>`;
  return modalShell(`${seat.toUpperCase()} Leader & Deck`, body);
}

function renderDonModal(
  state: StateBuilderScreenState,
  seat: PlayerId,
): string {
  const pDraft = state.draft.players[seat];
  const attached =
    pDraft.leader.attachedDon +
    pDraft.board.reduce((sum, c) => sum + c.attachedDon, 0);
  const deck = Math.max(0, 10 - totalPlacedDon(pDraft));
  const body = `
    <div class="sb-controls-grid">
      <div class="sb-ctl-row"><span>Active DON!!</span>
        <span class="sb-p-step">
          <button type="button" data-sb-don="${seat}:activeDon:-1">−</button>
          <b>${pDraft.activeDon}</b>
          <button type="button" data-sb-don="${seat}:activeDon:1">+</button>
        </span>
      </div>
      <div class="sb-ctl-row"><span>Rested DON!!</span>
        <span class="sb-p-step">
          <button type="button" data-sb-don="${seat}:restedDon:-1">−</button>
          <b>${pDraft.restedDon}</b>
          <button type="button" data-sb-don="${seat}:restedDon:1">+</button>
        </span>
      </div>
    </div>
    <p class="sb-muted">Attached to Leader/Characters: ${attached} · Remaining in DON!! deck: ${deck}</p>
    <div class="sb-modal-toolbar">
      <button type="button" class="action-button secondary sb-sm-btn" data-sb-auto-don="${seat}">Auto DON!! for Turn ${state.draft.turn}</button>
    </div>`;
  return modalShell(`${seat.toUpperCase()} DON!!`, body);
}

function renderStageModal(
  state: StateBuilderScreenState,
  seat: PlayerId,
): string {
  const stage = state.draft.players[seat].stage;
  const def = stage ? cardRegistry.get(stage.cardNumber) : undefined;
  const body = stage
    ? `<div class="sb-editor-head">
        ${renderCardThumb(stage.cardNumber, "S")}
        <div>
          <strong>${escapeHtml(def?.name ?? stage.cardNumber)}</strong>
          <p class="sb-muted">${escapeHtml(stage.cardNumber)}</p>
        </div>
      </div>
      <div class="sb-controls-grid">
        <button type="button" class="sb-toggle-btn ${stage.rested ? "active" : ""}" data-sb-stage-toggle="${seat}:rested">${stage.rested ? "Rested" : "Active"}</button>
        <button type="button" class="sb-toggle-btn ${stage.activatedThisTurn ? "active" : ""}" data-sb-stage-toggle="${seat}:activatedThisTurn">Used (1/turn)</button>
      </div>
      <div class="sb-modal-toolbar">
        <button type="button" class="action-button secondary sb-sm-btn" data-sb-open-picker="${seat}:stage">Change Stage</button>
        <button type="button" class="action-button secondary sb-sm-btn" data-sb-random-fill="${seat}:stage">${icon("shuffle", "")}Random</button>
        <button type="button" class="action-button secondary sb-sm-btn" data-inspect-card="${escapeHtml(stage.cardNumber)}">${icon("eye", "")}Inspect</button>
        <button type="button" class="action-button secondary sb-sm-btn" data-sb-clear-zone="${seat}:stage">${icon("trash-2", "")}Clear</button>
      </div>`
    : `<p class="sb-muted">No Stage in play.</p>
      <div class="sb-modal-toolbar">
        <button type="button" class="action-button secondary sb-sm-btn" data-sb-open-picker="${seat}:stage">Set Stage</button>
        <button type="button" class="action-button secondary sb-sm-btn" data-sb-random-fill="${seat}:stage">${icon("shuffle", "")}Random Stage</button>
      </div>`;
  return modalShell(`${seat.toUpperCase()} Stage`, body);
}

function renderStatusSummary(synthesis: SynthesisResult): string {
  if (!synthesis.ok) {
    return `<p class="sb-status-err">${icon("alert-triangle", "")} ${escapeHtml(synthesis.error)}</p>`;
  }
  return `<div class="sb-status-row">
    <span class="sb-status-ok">${icon("check", "")} Valid state · ${synthesis.observation.activePlayer.toUpperCase()} to act (${synthesis.observation.phase})</span>
    ${
      synthesis.warnings.length
        ? `<span class="sb-warn-pill" title="${escapeHtml(synthesis.warnings.join("\n"))}">${synthesis.warnings.length} warning${synthesis.warnings.length === 1 ? "" : "s"}</span>`
        : ""
    }
  </div>`;
}

function formatExportTimestamp(now: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function resolveExportId(name: string, now = new Date()): string {
  const sanitized = name
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return sanitized || `state-${formatExportTimestamp(now)}`;
}

function renderExportModal(
  modal: Extract<ActiveModal, { kind: "export" }>,
  synthesis: SynthesisResult,
): string {
  const body = `<form id="sb-export-form" class="sb-export-form">
    <label>Name (optional) <input type="text" id="sb-export-name" value="${escapeHtml(modal.name)}" placeholder="Leave blank for timestamp" autocomplete="off" /></label>
    <p class="sb-muted">File: <code id="sb-export-preview">${escapeHtml(resolveExportId(modal.name))}.json</code></p>
    ${renderStatusSummary(synthesis)}
    <div class="sb-modal-toolbar sb-export-actions">
      <button type="button" class="action-button secondary sb-sm-btn" data-sb-close-modal>Cancel</button>
      <button type="submit" class="action-button sb-sm-btn" id="sb-confirm-export" ${synthesis.ok ? "" : "disabled"}>${icon("download", "")}Export .json</button>
    </div>
  </form>`;
  return modalShell("Export State", body);
}

function renderPlayModal(
  modal: Extract<ActiveModal, { kind: "play" }>,
  synthesis: SynthesisResult,
  ctx: StateBuilderContext,
): string {
  const scorerReady = ctx.scorerAvailable();
  const playError = synthesis.ok
    ? validatePlayableState(synthesis.state)
    : synthesis.error;
  const body = `<form id="sb-play-form" class="sb-export-form">
    <div class="sb-play-row">
      <span>Play as</span>
      <span class="sb-modal-seg" role="group" aria-label="Your seat">
        <button type="button" class="${modal.humanSeat === "p1" ? "active" : ""}" data-sb-play-seat="p1">P1</button>
        <button type="button" class="${modal.humanSeat === "p2" ? "active" : ""}" data-sb-play-seat="p2">P2</button>
      </span>
    </div>
    <div class="sb-play-row">
      <span>Opponent</span>
      <span class="sb-modal-seg" role="group" aria-label="Opponent">
        <button type="button" class="${modal.opponent === "scorer" ? "active" : ""}" data-sb-play-opp="scorer" ${scorerReady ? "" : `disabled title="Learned model is not available in this build"`}>Learned Model</button>
        <button type="button" class="${modal.opponent === "rules" ? "active" : ""}" data-sb-play-opp="rules">Rules AI</button>
        <button type="button" class="${modal.opponent === "human" ? "active" : ""}" data-sb-play-opp="human">Human (2P)</button>
      </span>
    </div>
    ${renderStatusSummary(synthesis)}
    ${playError ? `<p class="sb-status-err">${icon("alert-triangle", "")} ${escapeHtml(playError)}</p>` : ""}
    <div class="sb-modal-toolbar sb-export-actions">
      <button type="button" class="action-button secondary sb-sm-btn" data-sb-close-modal>Cancel</button>
      <button type="submit" class="action-button sb-sm-btn" id="sb-confirm-play" ${playError ? "disabled" : ""}>${icon("play", "")}Start Match</button>
    </div>
  </form>`;
  return modalShell("Play From State", body);
}

function zoneCategoryAllowed(
  card: CardDefinition,
  target: BuilderZone,
): boolean {
  if (card.category === "leader") return false;
  if (target === "board") return card.category === "character";
  if (target === "stage") return card.category === "stage";
  return true;
}

function renderCardPickerModal(
  state: StateBuilderScreenState,
  picker: Extract<ActiveModal, { kind: "picker" }>,
  ctx: StateBuilderContext,
): string {
  const pDraft = state.draft.players[picker.seat];
  const manifest = resolvePlayerDeck(pDraft, ctx.savedDecks);
  const remCounts = remainingDeckCounts(pDraft, manifest);
  const targetLabel = `${picker.seat.toUpperCase()} ${picker.target.charAt(0).toUpperCase()}${picker.target.slice(1)}`;

  let bodyHtml: string;
  if (picker.scope === "deck") {
    const deckCards = Object.keys(manifest.cards)
      .map((cn) => cardRegistry.get(cn))
      .filter((def): def is CardDefinition => def !== undefined)
      .filter((def) => zoneCategoryAllowed(def, picker.target));
    const sorted = sortCatalogCards(deckCards, picker.sort);
    bodyHtml = sorted.length
      ? `<div class="trash-card-list">${sorted
          .map((def) => {
            const total = manifest.cards[def.cardNumber] ?? 0;
            const rem = remCounts.get(def.cardNumber) ?? 0;
            return `<div class="trash-card sb-zcard">
              <button type="button" class="sb-pick-click" data-sb-pick-card="${escapeHtml(def.cardNumber)}">
                ${renderCardThumb(def.cardNumber)}
                <span>
                  <b>${escapeHtml(def.name)}</b>
                  <small>${escapeHtml(def.cardNumber)} · ${rem}/${total} left</small>
                  <small>${escapeHtml(formatCardStats(def))}</small>
                </span>
              </button>
              <button type="button" class="sb-mini-btn" data-inspect-card="${escapeHtml(def.cardNumber)}">View</button>
            </div>`;
          })
          .join("")}</div>`
      : `<p class="trash-empty">No eligible cards in this deck.</p>`;
  } else {
    const pool = [...cardRegistry.values()].filter(
      (def) =>
        !def.cardNumber.startsWith("FIX-") &&
        zoneCategoryAllowed(def, picker.target),
    );
    const matched = sortCatalogCards(
      pool.filter((def) => matchesCatalogFilter(def, picker.filter)),
      picker.sort,
    );
    const shown = matched.slice(0, 180);
    bodyHtml = `${renderCatalogFilters("sb-cat", picker.filter, picker.sort, pool)}
      <p class="sb-muted">Showing ${shown.length} of ${matched.length} cards</p>
      <div class="trash-card-list">${shown
        .map(
          (def) => `<div class="trash-card sb-zcard">
            <button type="button" class="sb-pick-click" data-sb-pick-card="${escapeHtml(def.cardNumber)}">
              ${renderCardThumb(def.cardNumber)}
              <span>
                <b>${escapeHtml(def.name)}</b>
                <small>${escapeHtml(def.cardNumber)}</small>
                <small>${escapeHtml(formatCardStats(def))}</small>
              </span>
            </button>
            <button type="button" class="sb-mini-btn" data-inspect-card="${escapeHtml(def.cardNumber)}">View</button>
          </div>`,
        )
        .join("")}</div>`;
  }

  const content = `<div class="sb-modal-toolbar">
      <span class="sb-tb-seg">
        <button type="button" class="${picker.scope === "deck" ? "active" : ""}" data-sb-picker-scope="deck">This Deck</button>
        <button type="button" class="${picker.scope === "all" ? "active" : ""}" data-sb-picker-scope="all">All Cards</button>
      </span>
    </div>
    <div class="sb-picker-scroll" id="sb-picker-body">${bodyHtml}</div>`;

  return `<div class="sb-modal-backdrop sb-picker-layer" id="sb-card-picker" data-sb-close-modal>
    <div class="trash-inspector-dialog sb-modal sb-modal-wide" role="dialog" aria-modal="true" aria-label="Add card to ${escapeHtml(targetLabel)}">
      <header>
        <h2>Add to ${escapeHtml(targetLabel)}</h2>
        <button type="button" class="card-detail-close" id="sb-picker-close" data-sb-close-modal title="Close">${icon("x", "Close")}</button>
      </header>
      ${content}
    </div>
  </div>`;
}

function renderToast(state: StateBuilderScreenState): string {
  if (!state.notice && !state.error) return "";
  return `<div class="sb-toast ${state.error ? "is-error" : ""}" role="${state.error ? "alert" : "status"}">
    <span>${escapeHtml(state.error ?? state.notice ?? "")}</span>
    <button type="button" data-sb-dismiss-notice aria-label="Dismiss">${icon("x", "Dismiss")}</button>
  </div>`;
}

export function render(
  state: StateBuilderScreenState,
  ctx: StateBuilderContext,
): string {
  state.draft.phase = "main";
  const synthesis = synthesizeEngineState(state.draft, ctx.savedDecks);
  const p1DeckPicker = deckPickerDialog(
    ctx.savedDecks,
    "p1",
    "Choose P1 deck",
    state.draft.players.p1.deckId,
  );
  const p2DeckPicker = deckPickerDialog(
    ctx.savedDecks,
    "p2",
    "Choose P2 deck",
    state.draft.players.p2.deckId,
  );

  return `<div class="game-shell sb-board-shell">
    ${renderSidebar(state, synthesis)}
    <div class="sb-table-stage">
      <main class="table" aria-label="Board State Builder">
        ${renderPlayerHalf("p2", true, state, synthesis, ctx)}
        ${renderPlayerHalf("p1", false, state, synthesis, ctx)}
      </main>
      ${renderSeamStatus(state)}
      ${renderToast(state)}
    </div>
    ${renderActiveModal(state, synthesis, ctx)}
    ${p1DeckPicker}
    ${p2DeckPicker}
    ${ctx.renderCardDetailDialog()}
  </div>`;
}

function addCardToTarget(
  state: StateBuilderScreenState,
  seat: PlayerId,
  target: BuilderZone,
  cardNumber: string,
): void {
  const player = state.draft.players[seat];
  if (target === "board") {
    if (player.board.length >= MAX_BOARD_SIZE) {
      state.notice = `${seat.toUpperCase()} board is full (${MAX_BOARD_SIZE} max).`;
      return;
    }
    player.board.push(createBoardCardDraft(cardNumber));
  } else if (target === "stage") {
    player.stage = createStageDraft(cardNumber);
    state.activeModal = null;
    closeCatalogMenus();
  } else if (target === "hand") {
    player.hand.push(createZoneCardDraft(cardNumber));
  } else if (target === "life") {
    player.life.push(createLifeCardDraft(cardNumber, false));
  } else if (target === "trash") {
    player.trash.push(createZoneCardDraft(cardNumber));
  } else {
    player.deck.unshift(createZoneCardDraft(cardNumber));
  }
}

function parseSeatZone(
  raw: string,
): { seat: PlayerId; zone: BuilderZone } | null {
  const [seat, zone] = raw.split(":");
  if ((seat !== "p1" && seat !== "p2") || !zone) return null;
  if (
    zone !== "hand" &&
    zone !== "board" &&
    zone !== "stage" &&
    zone !== "life" &&
    zone !== "trash" &&
    zone !== "deck"
  ) {
    return null;
  }
  return { seat, zone };
}

function pickDeckForSeat(
  state: StateBuilderScreenState,
  seat: PlayerId,
  deckId: string,
): void {
  state.draft.players[seat].deckId = deckId;
  state.draft.players[seat].leaderOverride = null;
  state.notice = null;
  state.error = null;
}

let activeEscapeHandler: ((ev: KeyboardEvent) => void) | null = null;

export function bind(
  state: StateBuilderScreenState,
  ctx: StateBuilderContext,
): void {
  const rerender = (): void => {
    const pickerScroll =
      document.querySelector<HTMLElement>("#sb-picker-body")?.scrollTop ?? 0;
    ctx.rerender();
    const nextPicker = document.querySelector<HTMLElement>("#sb-picker-body");
    if (nextPicker) nextPicker.scrollTop = pickerScroll;
  };

  const currentSynthesis = synthesizeEngineState(state.draft, ctx.savedDecks);

  bindAppDialogDismissal();
  ctx.bindCardDetailDialog(rerender);

  if (activeEscapeHandler) {
    document.removeEventListener("keydown", activeEscapeHandler);
  }
  activeEscapeHandler = (ev: KeyboardEvent): void => {
    if (ev.key !== "Escape" || !state.activeModal) return;
    if (document.querySelector(".card-detail-backdrop")) return;
    if (document.querySelector(".app-dialog-backdrop:not([hidden])")) return;
    state.activeModal = null;
    closeCatalogMenus();
    rerender();
  };
  document.addEventListener("keydown", activeEscapeHandler);

  document
    .querySelector("[data-sb-dismiss-notice]")
    ?.addEventListener("click", () => {
      state.notice = null;
      state.error = null;
      rerender();
    });

  document
    .querySelector("#sb-back-tournament")
    ?.addEventListener("click", () => {
      ctx.goToTournament();
    });
  document.querySelector("#sb-swap-players")?.addEventListener("click", () => {
    state.draft = swapPlayers(state.draft);
    state.activeModal = null;
    ctx.applyTheme();
    rerender();
  });
  document.querySelector("#sb-quick-midgame")?.addEventListener("click", () => {
    state.rollCounter += 1;
    state.draft = randomizeMidgameBoard(
      state.draft,
      ctx.savedDecks,
      state.rollCounter,
    );
    state.notice = "Randomized midgame board.";
    state.error = null;
    rerender();
  });
  document.querySelector("#sb-reset-blank")?.addEventListener("click", () => {
    state.draft = createDefaultDraft(
      state.draft.players.p1.deckId,
      state.draft.players.p2.deckId,
      ctx.savedDecks,
    );
    state.activeModal = null;
    state.notice = "Cleared board.";
    state.error = null;
    rerender();
  });
  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-turn-delta]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        state.draft.turn = Math.max(
          1,
          state.draft.turn + Number(btn.dataset.sbTurnDelta),
        );
        state.draft = autoDonForTurn(autoDonForTurn(state.draft, "p1"), "p2");
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-turn-player]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const seat = btn.dataset.sbTurnPlayer as PlayerId;
        if (state.draft.turnPlayer === seat) return;
        state.draft.turnPlayer = seat;
        state.draft.battle.attackerInstanceId = `${seat}-leader`;
        state.draft.battle.targetInstanceId = `${otherPlayer(seat)}-leader`;
        rerender();
      });
    });

  const importInput =
    document.querySelector<HTMLInputElement>("#sb-import-input");
  document.querySelector("#sb-import-btn")?.addEventListener("click", () => {
    importInput?.click();
  });
  importInput?.addEventListener("change", () => {
    const file = importInput.files?.[0];
    importInput.value = "";
    if (!file) return;
    void file
      .text()
      .then((text) => {
        const entry = parseImportedEvalState(text);
        state.draft = structuredClone(entry.draft);
        state.draft.phase = "main";
        state.activeModal = null;
        state.notice = `Loaded "${entry.id}".`;
        state.error = null;
        ctx.applyTheme();
        rerender();
      })
      .catch((error: unknown) => {
        state.error = error instanceof Error ? error.message : String(error);
        rerender();
      });
  });

  // Hand background clicks open the Hand zone modal without interfering with clicking individual cards.
  document
    .querySelectorAll<HTMLElement>("[data-sb-hand-bg]")
    .forEach((zoneEl) => {
      zoneEl.addEventListener("click", (ev) => {
        const target = ev.target as HTMLElement | null;
        if (target?.closest("[data-sb-edit-hand], [data-sb-open-zone]")) return;
        const seat = zoneEl.dataset.sbHandBg as PlayerId;
        state.activeModal = { kind: "zone", seat, zone: "hand" };
        rerender();
      });
    });

  document
    .querySelectorAll<HTMLElement>("[data-sb-edit-board]")
    .forEach((el) => {
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const [seat, uid] = el.dataset.sbEditBoard!.split(":");
        if ((seat !== "p1" && seat !== "p2") || !uid) return;
        state.activeModal = { kind: "board-card", seat, uid };
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLElement>("[data-sb-edit-hand]")
    .forEach((el) => {
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const [seat, uid] = el.dataset.sbEditHand!.split(":");
        if ((seat !== "p1" && seat !== "p2") || !uid) return;
        state.activeModal = { kind: "hand-card", seat, uid };
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLElement>("[data-sb-edit-leader]")
    .forEach((el) => {
      el.addEventListener("click", () => {
        const seat = el.dataset.sbEditLeader as PlayerId;
        state.activeModal = { kind: "leader", seat };
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLElement>("[data-sb-edit-stage]")
    .forEach((el) => {
      el.addEventListener("click", () => {
        const seat = el.dataset.sbEditStage as PlayerId;
        state.activeModal = { kind: "stage", seat };
        rerender();
      });
    });
  document.querySelectorAll<HTMLElement>("[data-sb-edit-don]").forEach((el) => {
    el.addEventListener("click", () => {
      const seat = el.dataset.sbEditDon as PlayerId;
      state.activeModal = { kind: "don", seat };
      rerender();
    });
  });
  document
    .querySelectorAll<HTMLElement>("[data-sb-open-zone]")
    .forEach((el) => {
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const parsed = parseSeatZone(el.dataset.sbOpenZone!);
        if (!parsed) return;
        state.activeModal = {
          kind: "zone",
          seat: parsed.seat,
          zone: parsed.zone,
        };
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLElement>("[data-sb-open-picker]")
    .forEach((el) => {
      el.addEventListener("click", () => {
        const parsed = parseSeatZone(el.dataset.sbOpenPicker!);
        if (!parsed) return;
        state.activeModal = {
          kind: "picker",
          seat: parsed.seat,
          target: parsed.zone,
          scope: "deck",
          filter: { ...EMPTY_CATALOG_FILTER },
          sort: "cost",
        };
        closeCatalogMenus();
        rerender();
      });
    });

  document
    .querySelectorAll<HTMLElement>("[data-sb-close-modal]")
    .forEach((el) => {
      el.addEventListener("click", (ev) => {
        if (el.classList.contains("sb-modal-backdrop") && ev.target !== el) {
          return;
        }
        state.activeModal = null;
        closeCatalogMenus();
        rerender();
      });
    });

  for (const seat of ["p1", "p2"] as const) {
    const pickerEl = document.querySelector(`#${seat}-deck-picker`);
    document.querySelectorAll(`[data-open-picker="${seat}"]`).forEach((btn) => {
      btn.addEventListener("click", () => {
        toggleAppDialog(`${seat}-deck-picker`, true);
      });
    });
    if (!pickerEl) continue;
    bindDeckPickerFilter(pickerEl);
    const shelves = pickerEl.querySelector<HTMLElement>(".deck-picker-shelves");
    const builds = pickerEl.querySelector<HTMLElement>(`#${seat}-deck-builds`);
    pickerEl
      .querySelectorAll<HTMLButtonElement>(`[data-pick-deck="${seat}"]`)
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const deckId = btn.dataset.deckId;
          if (!deckId) return;
          pickDeckForSeat(state, seat, deckId);
          toggleAppDialog(`${seat}-deck-picker`, false);
          ctx.applyTheme();
          rerender();
        });
      });
    pickerEl
      .querySelectorAll<HTMLButtonElement>(`[data-builds-deck="${seat}"]`)
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const leader = btn.dataset.leader;
          if (!leader || !shelves || !builds) return;
          shelves.hidden = true;
          builds.hidden = false;
          builds.innerHTML = renderDeckBuilds(
            leader,
            state.draft.players[seat].deckId,
          );
          hydrateIcons();
          bindDeckBuilds(builds, leader, {
            play: (buildId) => {
              pickDeckForSeat(state, seat, buildId);
              toggleAppDialog(`${seat}-deck-picker`, false);
              ctx.applyTheme();
              rerender();
            },
            edit: () => {},
            back: () => {
              builds.hidden = true;
              builds.innerHTML = "";
              shelves.hidden = false;
            },
          });
        });
      });
    pickerEl
      .querySelectorAll<HTMLElement>(
        ".deck-tile-builder, .deck-tile-edit, .deck-tile-delete",
      )
      .forEach((el) => {
        el.hidden = true;
      });
  }

  document
    .querySelectorAll<HTMLInputElement>("[data-sb-fill-count]")
    .forEach((input) => {
      input.addEventListener("input", () => {
        const parsed = parseSeatZone(input.dataset.sbFillCount!);
        if (!parsed || parsed.zone === "stage") return;
        const val = Number(input.value);
        if (Number.isFinite(val)) {
          state.sectionFillCounts[parsed.seat][parsed.zone] = Math.max(
            1,
            Math.min(50, Math.trunc(val)),
          );
        }
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-random-fill]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const parsed = parseSeatZone(btn.dataset.sbRandomFill!);
        if (!parsed) return;
        state.rollCounter += 1;
        const count =
          parsed.zone === "stage"
            ? 1
            : state.sectionFillCounts[parsed.seat][parsed.zone];
        const res = randomFillSection(
          state.draft,
          parsed.seat,
          parsed.zone,
          count,
          ctx.savedDecks,
          state.rollCounter,
        );
        state.draft = res.draft;
        state.notice =
          res.notice ??
          (res.added
            ? `Added ${res.added} to ${parsed.seat.toUpperCase()} ${parsed.zone}.`
            : null);
        state.error = null;
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-fill-rest]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const seat = btn.dataset.sbFillRest as PlayerId;
        state.rollCounter += 1;
        const res = fillRemainingDeck(
          state.draft,
          seat,
          ctx.savedDecks,
          state.rollCounter,
        );
        state.draft = res.draft;
        state.notice =
          res.notice ??
          `Filled ${res.added} remaining card${res.added === 1 ? "" : "s"} into ${seat.toUpperCase()} deck.`;
        state.error = null;
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-clear-zone]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const parsed = parseSeatZone(btn.dataset.sbClearZone!);
        if (!parsed) return;
        const player = state.draft.players[parsed.seat];
        if (parsed.zone === "stage") player.stage = null;
        else if (parsed.zone === "board") player.board = [];
        else if (parsed.zone === "hand") player.hand = [];
        else if (parsed.zone === "life") player.life = [];
        else if (parsed.zone === "trash") player.trash = [];
        else player.deck = [];
        rerender();
      });
    });

  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-auto-don]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const seat = btn.dataset.sbAutoDon as PlayerId;
        state.draft = autoDonForTurn(state.draft, seat);
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-don]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const [seat, field, deltaStr] = btn.dataset.sbDon!.split(":");
        if (seat !== "p1" && seat !== "p2") return;
        const key = field === "restedDon" ? "restedDon" : "activeDon";
        state.draft.players[seat][key] = Math.max(
          0,
          Math.min(10, state.draft.players[seat][key] + Number(deltaStr)),
        );
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-leader-toggle]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const [seat, field] = btn.dataset.sbLeaderToggle!.split(":");
        if (seat !== "p1" && seat !== "p2") return;
        const l = state.draft.players[seat].leader;
        if (field === "rested") l.rested = !l.rested;
        else if (field === "cannotAttack") l.cannotAttack = !l.cannotAttack;
        else if (field === "activatedThisTurn")
          l.activatedThisTurn = !l.activatedThisTurn;
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-leader-don]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const [seat, deltaStr] = btn.dataset.sbLeaderDon!.split(":");
        if (seat !== "p1" && seat !== "p2") return;
        const l = state.draft.players[seat].leader;
        l.attachedDon = Math.max(
          0,
          Math.min(10, l.attachedDon + Number(deltaStr)),
        );
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-leader-power]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const [seat, deltaStr] = btn.dataset.sbLeaderPower!.split(":");
        if (seat !== "p1" && seat !== "p2") return;
        state.draft.players[seat].leader.powerMod += Number(deltaStr);
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLInputElement>("[data-sb-leader-kw]")
    .forEach((box) => {
      box.addEventListener("change", () => {
        const [seat, kw] = box.dataset.sbLeaderKw!.split(":");
        if (seat !== "p1" && seat !== "p2") return;
        const keyword = kw as LeaderKeywordName;
        const list = state.draft.players[seat].leader.keywords;
        state.draft.players[seat].leader.keywords = box.checked
          ? [...new Set([...list, keyword])]
          : list.filter((k) => k !== keyword);
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-stage-toggle]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const [seat, field] = btn.dataset.sbStageToggle!.split(":");
        if (seat !== "p1" && seat !== "p2") return;
        const s = state.draft.players[seat].stage;
        if (!s) return;
        if (field === "rested") s.rested = !s.rested;
        else if (field === "activatedThisTurn")
          s.activatedThisTurn = !s.activatedThisTurn;
        rerender();
      });
    });

  const findBoardCard = (
    seat: string,
    uid: string,
  ): BoardCardDraft | undefined => {
    if (seat !== "p1" && seat !== "p2") return undefined;
    return state.draft.players[seat].board.find((c) => c.uid === uid);
  };
  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-board-toggle]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const [seat, uid, field] = btn.dataset.sbBoardToggle!.split(":");
        const c = findBoardCard(seat!, uid!);
        if (!c) return;
        if (field === "rested") c.rested = !c.rested;
        else if (field === "playedThisTurn")
          c.playedThisTurn = !c.playedThisTurn;
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-board-don]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const [seat, uid, deltaStr] = btn.dataset.sbBoardDon!.split(":");
        const c = findBoardCard(seat!, uid!);
        if (!c) return;
        c.attachedDon = Math.max(
          0,
          Math.min(10, c.attachedDon + Number(deltaStr)),
        );
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-board-power]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const [seat, uid, deltaStr] = btn.dataset.sbBoardPower!.split(":");
        const c = findBoardCard(seat!, uid!);
        if (!c) return;
        c.powerMod += Number(deltaStr);
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-board-cost]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const [seat, uid, deltaStr] = btn.dataset.sbBoardCost!.split(":");
        const c = findBoardCard(seat!, uid!);
        if (!c) return;
        c.costMod += Number(deltaStr);
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLInputElement>("[data-sb-board-flag]")
    .forEach((box) => {
      box.addEventListener("change", () => {
        const [seat, uid, flag] = box.dataset.sbBoardFlag!.split(":");
        const c = findBoardCard(seat!, uid!);
        if (!c) return;
        if (flag === "cannotAttack") c.cannotAttack = box.checked;
        else if (flag === "cannotRest") c.cannotRest = box.checked;
        else if (flag === "cannotRefresh") c.cannotRefresh = box.checked;
        else if (flag === "blockerDisabled") c.blockerDisabled = box.checked;
        else if (flag === "effectsNegated") c.effectsNegated = box.checked;
        else if (flag === "activatedThisTurn")
          c.activatedThisTurn = box.checked;
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLInputElement>("[data-sb-board-kw]")
    .forEach((box) => {
      box.addEventListener("change", () => {
        const [seat, uid, ...rest] = box.dataset.sbBoardKw!.split(":");
        const kw = rest.join(":") as GrantableKeywordName;
        const c = findBoardCard(seat!, uid!);
        if (!c) return;
        c.keywords = box.checked
          ? [...new Set([...c.keywords, kw])]
          : c.keywords.filter((k) => k !== kw);
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-remove-board]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const [seat, uid] = btn.dataset.sbRemoveBoard!.split(":");
        if (seat !== "p1" && seat !== "p2") return;
        state.draft.players[seat].board = state.draft.players[
          seat
        ].board.filter((c) => c.uid !== uid);
        if (state.activeModal?.kind === "board-card") state.activeModal = null;
        rerender();
      });
    });

  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-move-hand]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const [seat, uid, dest] = btn.dataset.sbMoveHand!.split(":");
        if (seat !== "p1" && seat !== "p2") return;
        const player = state.draft.players[seat];
        const idx = player.hand.findIndex((c) => c.uid === uid);
        if (idx < 0) return;
        const [card] = player.hand.splice(idx, 1);
        const cn = card!.cardNumber;
        if (dest === "board" && player.board.length < MAX_BOARD_SIZE) {
          player.board.push(createBoardCardDraft(cn));
        } else if (dest === "trash") {
          player.trash.push(createZoneCardDraft(cn));
        } else if (dest === "life") {
          player.life.unshift(createLifeCardDraft(cn, false));
        } else if (dest === "deck") {
          player.deck.unshift(createZoneCardDraft(cn));
        }
        state.activeModal = null;
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-dup-zone]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const [seat, zone, cn] = btn.dataset.sbDupZone!.split(":");
        if ((seat !== "p1" && seat !== "p2") || !cn) return;
        if (zone === "hand")
          state.draft.players[seat].hand.push(createZoneCardDraft(cn));
        else if (zone === "trash")
          state.draft.players[seat].trash.push(createZoneCardDraft(cn));
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-remove-zone]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const [seat, zone, uid] = btn.dataset.sbRemoveZone!.split(":");
        if ((seat !== "p1" && seat !== "p2") || !uid) return;
        const p = state.draft.players[seat];
        if (zone === "hand") p.hand = p.hand.filter((c) => c.uid !== uid);
        else if (zone === "life") p.life = p.life.filter((c) => c.uid !== uid);
        else if (zone === "trash")
          p.trash = p.trash.filter((c) => c.uid !== uid);
        else if (zone === "deck") p.deck = p.deck.filter((c) => c.uid !== uid);
        if (state.activeModal?.kind === "hand-card") state.activeModal = null;
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-life-face]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const [seat, uid] = btn.dataset.sbLifeFace!.split(":");
        if (seat !== "p1" && seat !== "p2") return;
        const c = state.draft.players[seat].life.find((x) => x.uid === uid);
        if (!c) return;
        c.faceUp = !c.faceUp;
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-life-move]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const [seat, uid, dir] = btn.dataset.sbLifeMove!.split(":");
        if (seat !== "p1" && seat !== "p2") return;
        const life = state.draft.players[seat].life;
        const idx = life.findIndex((x) => x.uid === uid);
        const target = idx + Number(dir);
        if (idx < 0 || target < 0 || target >= life.length) return;
        const [moved] = life.splice(idx, 1);
        life.splice(target, 0, moved!);
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-deck-top]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const [seat, uid] = btn.dataset.sbDeckTop!.split(":");
        if (seat !== "p1" && seat !== "p2") return;
        const deck = state.draft.players[seat].deck;
        const idx = deck.findIndex((x) => x.uid === uid);
        if (idx <= 0) return;
        const [moved] = deck.splice(idx, 1);
        deck.unshift(moved!);
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-sb-toggle-deck]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const seat = btn.dataset.sbToggleDeck as PlayerId;
        state.expandedDeck[seat] = !state.expandedDeck[seat];
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLInputElement>("[data-sb-deck-known]")
    .forEach((box) => {
      box.addEventListener("change", () => {
        const [seat, which] = box.dataset.sbDeckKnown!.split(":");
        if (seat !== "p1" && seat !== "p2") return;
        if (which === "own")
          state.draft.players[seat].knownOwnDeckTop = box.checked;
        else state.draft.players[seat].knownOpponentDeckTop = box.checked;
        rerender();
      });
    });

  document
    .querySelectorAll<HTMLInputElement>("[data-sb-history]")
    .forEach((box) => {
      box.addEventListener("change", () => {
        const [seat, field] = box.dataset.sbHistory!.split(":");
        if (seat !== "p1" && seat !== "p2") return;
        const h = state.draft.players[seat].history;
        if (field === "handTrashedThisTurn")
          h.handTrashedThisTurn = box.checked;
        else if (field === "characterKoedThisTurn")
          h.characterKoedThisTurn = box.checked;
        else if (field === "onPlayNegated") h.onPlayNegated = box.checked;
        rerender();
      });
    });
  document
    .querySelectorAll<HTMLInputElement>("[data-sb-history-cost]")
    .forEach((input) => {
      input.addEventListener("change", () => {
        const seat = input.dataset.sbHistoryCost as PlayerId;
        const v = Number(input.value);
        state.draft.players[seat].history.maxEventCostThisTurn =
          Number.isFinite(v) ? Math.max(0, Math.min(10, Math.trunc(v))) : 0;
        rerender();
      });
    });

  if (state.activeModal?.kind === "picker") {
    const picker = state.activeModal;
    document
      .querySelectorAll<HTMLButtonElement>("[data-sb-picker-scope]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          picker.scope = btn.dataset.sbPickerScope as "deck" | "all";
          closeCatalogMenus();
          rerender();
        });
      });
    document
      .querySelectorAll<HTMLButtonElement>("[data-sb-pick-card]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const cn = btn.dataset.sbPickCard;
          if (!cn) return;
          addCardToTarget(state, picker.seat, picker.target, cn);
          rerender();
        });
      });
    if (picker.scope === "all") {
      bindCatalogFilters("sb-cat", picker.filter, rerender);
      document
        .querySelector<HTMLSelectElement>("#sb-cat-sort")
        ?.addEventListener("change", (ev) => {
          picker.sort = (ev.currentTarget as HTMLSelectElement)
            .value as CatalogSortKey;
          rerender();
        });
    }
  }

  document
    .querySelectorAll<HTMLElement>("[data-inspect-card]")
    .forEach((el) => {
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const cn = el.dataset.inspectCard;
        if (!cn) return;
        ctx.openCardDetail(cn);
        rerender();
      });
    });

  document.querySelector("#sb-export-state")?.addEventListener("click", () => {
    if (!currentSynthesis.ok) return;
    state.activeModal = { kind: "export", name: "" };
    rerender();
    document.querySelector<HTMLInputElement>("#sb-export-name")?.focus();
  });

  document.querySelector("#sb-play-state")?.addEventListener("click", () => {
    if (!currentSynthesis.ok) return;
    state.activeModal = {
      kind: "play",
      humanSeat: "p1",
      opponent: ctx.scorerAvailable() ? "scorer" : "rules",
    };
    rerender();
    document.querySelector<HTMLButtonElement>("#sb-confirm-play")?.focus();
  });

  if (state.activeModal?.kind === "play") {
    const playModal = state.activeModal;
    document
      .querySelectorAll<HTMLButtonElement>("[data-sb-play-seat]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const seat = btn.dataset.sbPlaySeat;
          if (seat !== "p1" && seat !== "p2") return;
          playModal.humanSeat = seat;
          rerender();
        });
      });
    document
      .querySelectorAll<HTMLButtonElement>("[data-sb-play-opp]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const opp = btn.dataset.sbPlayOpp;
          if (opp !== "scorer" && opp !== "rules" && opp !== "human") return;
          playModal.opponent = opp;
          rerender();
        });
      });
    document
      .querySelector<HTMLFormElement>("#sb-play-form")
      ?.addEventListener("submit", (ev) => {
        ev.preventDefault();
        if (!currentSynthesis.ok) return;
        const playError = validatePlayableState(currentSynthesis.state);
        if (playError) return;
        const p1Deck = state.draft.players.p1.deckId;
        const p2Deck = state.draft.players.p2.deckId;
        const startingPlayer: PlayerId =
          state.draft.turn % 2 === 1
            ? state.draft.turnPlayer
            : otherPlayer(state.draft.turnPlayer);
        const config: MatchConfig = {
          p1Deck,
          p2Deck,
          ...(!findDeckManifest(p1Deck)
            ? {
                p1CustomDeck: resolvePlayerDeck(
                  state.draft.players.p1,
                  ctx.savedDecks,
                ),
              }
            : {}),
          ...(!findDeckManifest(p2Deck)
            ? {
                p2CustomDeck: resolvePlayerDeck(
                  state.draft.players.p2,
                  ctx.savedDecks,
                ),
              }
            : {}),
          p1Controller:
            playModal.humanSeat === "p1" ? "human" : playModal.opponent,
          p2Controller:
            playModal.humanSeat === "p2" ? "human" : playModal.opponent,
          seed: state.draft.seed || "state-builder",
          startingPlayer,
        };
        state.activeModal = null;
        ctx.playFromState(config, currentSynthesis.state);
      });
  }

  if (state.activeModal?.kind === "export") {
    const exportModal = state.activeModal;
    const nameInput =
      document.querySelector<HTMLInputElement>("#sb-export-name");
    const previewEl = document.querySelector<HTMLElement>("#sb-export-preview");
    nameInput?.addEventListener("input", () => {
      exportModal.name = nameInput.value;
      if (previewEl) {
        previewEl.textContent = `${resolveExportId(exportModal.name)}.json`;
      }
    });
    document
      .querySelector<HTMLFormElement>("#sb-export-form")
      ?.addEventListener("submit", (ev) => {
        ev.preventDefault();
        if (!currentSynthesis.ok) return;
        const exportId = resolveExportId(exportModal.name);
        state.draft.id = exportId;
        const entry = buildExportedEvalState(state.draft, currentSynthesis);
        downloadText(`${exportId}.json`, serializeEvalStateJson(entry));
        state.activeModal = null;
        state.notice = `Exported ${exportId}.json.`;
        rerender();
      });
  }
}
