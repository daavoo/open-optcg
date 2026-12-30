pub mod determinize;

pub use determinize::determinize_for_viewer;

use open_optcg_compact::types::RichLegalAction;
use open_optcg_compact::{
    build_observation_view, encode_compact_decision, filter_pruned_actions, rich_legal_actions,
    CompactAssets, CompactFeatures,
};
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::engine::apply_action_id;
use open_optcg_engine::fx::FxHashMap;
use open_optcg_engine::mechanic_dsl::{Keyword, PlayerId};
use open_optcg_engine::model::{GameState, Phase};
use open_optcg_engine::static_eval::{has_keyword, has_leader_keyword};
use open_optcg_scorer::{CompactModel, ScorerError};
use serde::{Deserialize, Serialize};

fn default_determinizations() -> usize {
    2
}
fn default_top_k() -> usize {
    3
}
fn default_max_depth() -> usize {
    2
}
fn default_prior_weight() -> f32 {
    0.35
}
fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchConfig {
    #[serde(default = "default_determinizations")]
    pub determinizations: usize,
    #[serde(default = "default_top_k")]
    pub top_k: usize,
    #[serde(default = "default_max_depth")]
    pub max_depth: usize,
    #[serde(default = "default_prior_weight")]
    pub prior_weight: f32,
    #[serde(default = "default_true")]
    pub check_tactics: bool,
}

impl Default for SearchConfig {
    fn default() -> Self {
        Self {
            determinizations: default_determinizations(),
            top_k: default_top_k(),
            max_depth: default_max_depth(),
            prior_weight: default_prior_weight(),
            check_tactics: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchChoice {
    pub action_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub probs: Option<Vec<f32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root_value: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub q_values: Option<Vec<Option<f32>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tactical_override: Option<String>,
}

fn count_active_blockers(state: &GameState, db: &CardDb, defender: PlayerId) -> usize {
    let p = state.players.get(defender);
    let mut count = 0usize;
    if !p.leader_rested && has_leader_keyword(state, defender, Keyword::Blocker, db) {
        count += 1;
    }
    for card in &p.board {
        if !card.rested && has_keyword(state, defender, card, Keyword::Blocker, db) {
            count += 1;
        }
    }
    count
}

/// Bounded main-phase DFS for a 100%-guaranteed uncounterable lethal sequence
/// (`attach-don` + `attack` on opponent Leader) when the opponent is at 0 Life
/// and holds 0 cards in hand (so zero hidden counters or counter events exist).
fn find_guaranteed_main_lethal(
    det_root: &GameState,
    viewer: PlayerId,
    offered: &[&RichLegalAction],
    db: &CardDb,
) -> Option<usize> {
    if det_root.phase != Phase::Main
        || det_root.active_player != viewer
        || det_root.pending_effect.is_some()
        || det_root.pending_trigger.is_some()
    {
        return None;
    }
    let opp = viewer.opponent();
    let opp_state = det_root.players.get(opp);
    if !opp_state.life.is_empty() || !opp_state.hand.is_empty() {
        return None;
    }
    let opp_leader_id = format!("{}-leader", opp.as_str());
    let blockers = count_active_blockers(det_root, db, opp);

    // Quick upper-bound check: do we even have more ready units (Leader + board) than blockers?
    let me = det_root.players.get(viewer);
    let max_possible_attackers =
        usize::from(!me.leader_rested) + me.board.iter().filter(|c| !c.rested).count();
    if max_possible_attackers <= blockers {
        return None;
    }

    let mut budget = 64usize;
    for (idx, act) in offered.iter().enumerate() {
        let relevant = match act {
            RichLegalAction::Attack {
                target_instance_id, ..
            } => target_instance_id == &opp_leader_id,
            RichLegalAction::AttachDon { .. } => true,
            _ => false,
        };
        if !relevant {
            continue;
        }
        let mut sim = det_root.clone();
        sim.fast_events = true;
        if apply_action_id(&mut sim, db, act.action_id()).is_err() {
            continue;
        }
        if guaranteed_lethal_dfs(&mut sim, viewer, &opp_leader_id, db, &mut budget, 8) {
            return Some(idx);
        }
        if budget == 0 {
            break;
        }
    }
    None
}

fn guaranteed_lethal_dfs(
    state: &mut GameState,
    viewer: PlayerId,
    opp_leader_id: &str,
    db: &CardDb,
    budget: &mut usize,
    rem_depth: usize,
) -> bool {
    if state.phase == Phase::Finished {
        return state.winner == Some(viewer);
    }
    if rem_depth == 0 || *budget == 0 {
        return false;
    }
    *budget -= 1;

    let opp = viewer.opponent();
    // If an effect drew opponent a card or added Life, lethal is no longer guaranteed.
    if !state.players.get(opp).life.is_empty() || !state.players.get(opp).hand.is_empty() {
        return false;
    }

    let mover = state.active_player;
    let legal = rich_legal_actions(state, mover, db);
    if legal.is_empty() {
        return false;
    }

    if mover == opp {
        // Adversarial (ALL-node): every legal defender response (e.g. Block or Pass) must still lose.
        for resp in &legal {
            let mut branch = state.clone();
            branch.fast_events = true;
            if apply_action_id(&mut branch, db, resp.action_id()).is_err() {
                return false;
            }
            if !guaranteed_lethal_dfs(
                &mut branch,
                viewer,
                opp_leader_id,
                db,
                budget,
                rem_depth - 1,
            ) {
                return false;
            }
        }
        true
    } else {
        // Viewer (EXISTS-node): try direct Leader attacks first, then DON!! attachments / forced effect resolutions.
        for act in &legal {
            let try_it = match act {
                RichLegalAction::Attack {
                    target_instance_id, ..
                } => target_instance_id == opp_leader_id,
                RichLegalAction::AttachDon { .. } | RichLegalAction::ResolveEffect { .. } => true,
                _ => legal.len() == 1,
            };
            if !try_it {
                continue;
            }
            let mut branch = state.clone();
            branch.fast_events = true;
            if apply_action_id(&mut branch, db, act.action_id()).is_err() {
                continue;
            }
            if guaranteed_lethal_dfs(
                &mut branch,
                viewer,
                opp_leader_id,
                db,
                budget,
                rem_depth - 1,
            ) {
                return true;
            }
            if *budget == 0 {
                break;
            }
        }
        false
    }
}

struct RolloutEnv<'a> {
    viewer: PlayerId,
    max_depth: usize,
    own_deck: Option<&'a FxHashMap<String, i32>>,
    model: &'a CompactModel,
    db: &'a CardDb,
    bound_assets: &'a CompactAssets,
    features: CompactFeatures,
}

fn evaluate_rollout(
    mut sim: GameState,
    first_action_id: &str,
    env: &RolloutEnv<'_>,
) -> Result<f32, ScorerError> {
    let RolloutEnv {
        viewer,
        max_depth,
        own_deck,
        model,
        db,
        bound_assets,
        features,
    } = *env;
    sim.fast_events = true;
    apply_action_id(&mut sim, db, first_action_id)
        .map_err(|e| ScorerError(format!("SEARCH_APPLY_ROOT: {e:?}")))?;

    let mut decisions_taken = 0usize;
    let mut transitions = 0usize;

    while sim.phase != Phase::Finished && transitions < 48 {
        let mover = sim.active_player;
        let rich = rich_legal_actions(&mut sim, mover, db);
        if rich.is_empty() {
            break;
        }
        if rich.len() == 1 {
            let aid = rich[0].action_id().to_string();
            let _ = apply_action_id(&mut sim, db, &aid);
            transitions += 1;
            continue;
        }
        let obs = build_observation_view(&sim, mover, db);
        let offered = filter_pruned_actions(&rich, &sim, &obs, db, bound_assets);
        if offered.len() == 1 {
            let aid = offered[0].action_id().to_string();
            let _ = apply_action_id(&mut sim, db, &aid);
            transitions += 1;
            continue;
        }
        let mover_deck = if mover == viewer { own_deck } else { None };
        let enc =
            encode_compact_decision(&sim, &obs, &offered, mover_deck, db, bound_assets, features);
        let score = model.score_encoded(&enc)?;
        if decisions_taken >= max_depth {
            let leaf_v = if mover == viewer {
                score.value
            } else {
                -score.value
            };
            return Ok(leaf_v);
        }
        let mut best = 0usize;
        for k in 1..score.probs.len() {
            if score.probs[k] > score.probs[best] {
                best = k;
            }
        }
        let aid = offered[best].action_id().to_string();
        if apply_action_id(&mut sim, db, &aid).is_err() {
            break;
        }
        decisions_taken += 1;
        transitions += 1;
    }

    if sim.phase == Phase::Finished {
        return Ok(match sim.winner {
            Some(w) if w == viewer => 1.0,
            Some(_) => -1.0,
            None => 0.0,
        });
    }

    let mover = sim.active_player;
    let rich = rich_legal_actions(&mut sim, mover, db);
    if rich.is_empty() {
        return Ok(0.0);
    }
    let obs = build_observation_view(&sim, mover, db);
    let offered = filter_pruned_actions(&rich, &sim, &obs, db, bound_assets);
    let mover_deck = if mover == viewer { own_deck } else { None };
    let enc = encode_compact_decision(&sim, &obs, &offered, mover_deck, db, bound_assets, features);
    let score = model.score_encoded(&enc)?;
    Ok(if mover == viewer {
        score.value
    } else {
        -score.value
    })
}

/// Choose an action for `viewer` using two-stage `System-1.5` tactical search:
/// 1. Strict `observe()`-compliant hidden-information determinization (never reads
///    opponent's true hidden hand/deck/life or `state.rng_state`).
/// 2. Stage A exact tactical checks (1-step win, forced-survival loss pruning,
///    and guaranteed unblocked 0-life/0-hand main-phase lethal).
/// 3. Stage B paired Common-Random-Number determinized root lookahead over `CompactModel`.
#[allow(clippy::too_many_arguments)]
pub fn search_choose_from_state(
    state: &mut GameState,
    viewer: PlayerId,
    model: &CompactModel,
    db: &CardDb,
    bound_assets: &CompactAssets,
    own_deck: Option<&FxHashMap<String, i32>>,
    features: CompactFeatures,
    config: SearchConfig,
) -> Result<SearchChoice, ScorerError> {
    let legal = rich_legal_actions(state, viewer, db);
    if legal.is_empty() {
        return Err(ScorerError("SCORER_NO_LEGAL_ACTIONS".to_string()));
    }
    if legal.len() == 1 {
        return Ok(SearchChoice {
            action_id: legal[0].action_id().to_string(),
            probs: None,
            value: None,
            root_value: None,
            q_values: None,
            tactical_override: None,
        });
    }
    let obs = build_observation_view(state, viewer, db);
    let offered = filter_pruned_actions(&legal, state, &obs, db, bound_assets);
    if offered.is_empty() {
        return Err(ScorerError("SCORER_ALL_ACTIONS_PRUNED".to_string()));
    }
    if offered.len() == 1 {
        return Ok(SearchChoice {
            action_id: offered[0].action_id().to_string(),
            probs: None,
            value: None,
            root_value: None,
            q_values: None,
            tactical_override: None,
        });
    }

    // Build determinized worlds from viewer's information set ONLY.
    let num_worlds = config
        .determinizations
        .max(usize::from(config.check_tactics));
    let worlds: Vec<GameState> = (0..num_worlds)
        .map(|w| {
            determinize_for_viewer(
                state,
                viewer,
                &offered,
                own_deck,
                db,
                bound_assets,
                w as u64,
            )
        })
        .collect();

    // Score root decision on world 0 (identical observable features to `state`,
    // guaranteeing zero dependence on any hidden field of `state`).
    let root_state = worlds.first().unwrap_or(&*state);
    let root_obs = build_observation_view(root_state, viewer, db);
    let root_enc = encode_compact_decision(
        root_state,
        &root_obs,
        &offered,
        own_deck,
        db,
        bound_assets,
        features,
    );
    let root_score = model.score_encoded(&root_enc)?;

    // --- Stage A: Exact Tactical Combat & Lethal Checks ---
    let mut surviving_indices: Vec<usize> = (0..offered.len()).collect();
    let mut tactical_override: Option<String> = None;

    if config.check_tactics && !worlds.is_empty() {
        let mut wins_all = Vec::new();
        let mut survives_any = Vec::new();
        for (idx, act) in offered.iter().enumerate() {
            let mut all_win = true;
            let mut any_survive = false;
            for w in &worlds {
                let mut sim = w.clone();
                sim.fast_events = true;
                if apply_action_id(&mut sim, db, act.action_id()).is_ok() {
                    let immediate_win = sim.phase == Phase::Finished && sim.winner == Some(viewer);
                    let immediate_loss = sim.phase == Phase::Finished && sim.winner != Some(viewer);
                    if !immediate_win {
                        all_win = false;
                    }
                    if !immediate_loss {
                        any_survive = true;
                    }
                } else {
                    all_win = false;
                }
            }
            if all_win {
                wins_all.push(idx);
            }
            if any_survive {
                survives_any.push(idx);
            }
        }

        if let Some(&win_idx) = wins_all
            .iter()
            .max_by(|&&a, &&b| root_score.probs[a].total_cmp(&root_score.probs[b]))
        {
            let mut probs = vec![0.0f32; offered.len()];
            probs[win_idx] = 1.0;
            return Ok(SearchChoice {
                action_id: offered[win_idx].action_id().to_string(),
                probs: Some(probs),
                value: Some(1.0),
                root_value: Some(root_score.value),
                q_values: None,
                tactical_override: Some("immediate-win".to_string()),
            });
        }

        if !survives_any.is_empty() && survives_any.len() < offered.len() {
            surviving_indices = survives_any;
            tactical_override = Some("forced-survival".to_string());
            if surviving_indices.len() == 1 {
                let only = surviving_indices[0];
                let mut probs = vec![0.0f32; offered.len()];
                probs[only] = 1.0;
                return Ok(SearchChoice {
                    action_id: offered[only].action_id().to_string(),
                    probs: Some(probs),
                    value: Some(root_score.value),
                    root_value: Some(root_score.value),
                    q_values: None,
                    tactical_override,
                });
            }
        }

        if let Some(lethal_idx) = find_guaranteed_main_lethal(&worlds[0], viewer, &offered, db) {
            let mut probs = vec![0.0f32; offered.len()];
            probs[lethal_idx] = 1.0;
            return Ok(SearchChoice {
                action_id: offered[lethal_idx].action_id().to_string(),
                probs: Some(probs),
                value: Some(1.0),
                root_value: Some(root_score.value),
                q_values: None,
                tactical_override: Some("guaranteed-lethal".to_string()),
            });
        }
    }

    // If rollouts are disabled (`determinizations == 0`), pick highest root prior among survivors.
    if config.determinizations == 0 || config.top_k <= 1 {
        let best = *surviving_indices
            .iter()
            .max_by(|&&a, &&b| root_score.probs[a].total_cmp(&root_score.probs[b]))
            .unwrap_or(&0);
        return Ok(SearchChoice {
            action_id: offered[best].action_id().to_string(),
            probs: Some(root_score.probs),
            value: Some(root_score.value),
            root_value: Some(root_score.value),
            q_values: None,
            tactical_override,
        });
    }

    // --- Stage B: Paired CRN Determinized Root Lookahead ---
    surviving_indices.sort_by(|&a, &b| root_score.probs[b].total_cmp(&root_score.probs[a]));
    let k = config.top_k.min(surviving_indices.len());
    let candidates = &surviving_indices[..k];
    let rollout_worlds = &worlds[..config.determinizations];

    let mut q_values: Vec<Option<f32>> = vec![None; offered.len()];
    let mut best_idx = candidates[0];
    let mut best_combined = f32::NEG_INFINITY;
    let mut best_q = root_score.value;

    let d_len = rollout_worlds.len();
    let rollout_env = RolloutEnv {
        viewer,
        max_depth: config.max_depth,
        own_deck,
        model,
        db,
        bound_assets,
        features,
    };
    #[cfg(not(target_arch = "wasm32"))]
    let branch_results: Vec<Option<f32>> = if candidates.len() * d_len > 1 {
        let env_ref = &rollout_env;
        std::thread::scope(|scope| {
            let mut handles = Vec::with_capacity(candidates.len() * d_len);
            for &cand_idx in candidates {
                let aid = offered[cand_idx].action_id();
                for w in rollout_worlds {
                    let sim = w.clone();
                    handles.push(scope.spawn(move || evaluate_rollout(sim, aid, env_ref).ok()));
                }
            }
            handles
                .into_iter()
                .map(|h| h.join().ok().flatten())
                .collect()
        })
    } else {
        candidates
            .iter()
            .flat_map(|&cand_idx| {
                let aid = offered[cand_idx].action_id();
                rollout_worlds
                    .iter()
                    .map(|w| evaluate_rollout(w.clone(), aid, &rollout_env).ok())
            })
            .collect()
    };

    #[cfg(target_arch = "wasm32")]
    let branch_results: Vec<Option<f32>> = candidates
        .iter()
        .flat_map(|&cand_idx| {
            let aid = offered[cand_idx].action_id();
            rollout_worlds
                .iter()
                .map(|w| evaluate_rollout(w.clone(), aid, &rollout_env).ok())
        })
        .collect();

    for (ci, &cand_idx) in candidates.iter().enumerate() {
        let mut sum_q = 0.0f32;
        let mut count_q = 0usize;
        for wi in 0..d_len {
            if let Some(q) = branch_results[ci * d_len + wi] {
                sum_q += q;
                count_q += 1;
            }
        }
        let mean_q = if count_q > 0 {
            sum_q / (count_q as f32)
        } else {
            root_score.value
        };
        q_values[cand_idx] = Some(mean_q);
        let combined = mean_q + config.prior_weight * root_score.probs[cand_idx];
        if combined > best_combined {
            best_combined = combined;
            best_idx = cand_idx;
            best_q = mean_q;
        }
    }

    Ok(SearchChoice {
        action_id: offered[best_idx].action_id().to_string(),
        probs: Some(root_score.probs),
        value: Some(best_q),
        root_value: Some(root_score.value),
        q_values: Some(q_values),
        tactical_override,
    })
}
