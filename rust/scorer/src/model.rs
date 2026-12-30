use crate::pack::{CompactConfig, ScorerError, Tensor};
use open_optcg_compact::{
    build_observation_view, compact_decision_from_observation, encode_compact_decision,
    filter_pruned_actions, pruned_actions_from_observation, rich_legal_actions, CompactAssets,
    CompactEncoded, CompactFeatures,
};
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::fx::FxHashMap;
use open_optcg_engine::mechanic_dsl::PlayerId;
use open_optcg_engine::model::GameState;
use serde::{Deserialize, Serialize};
use serde_json::Value;

const CARD_INDEX: usize = 2;
const OPTION_INDEX: usize = 5;
const OPTION_ROW_COLUMN: usize = 22;
const LAYER_NORM_EPS: f32 = 1e-5;

const BOARD_ZONES: [i32; 2] = [2, 5];
const STAGE_ZONES: [i32; 2] = [3, 6];
const POOLED_ZONES: [i32; 2] = [16, 17];

const SICK_COLUMN: usize = 4;
const BOARD_FIELD_COLUMNS: [usize; 3] = [5, 6, 7];
const STAGE_COLUMNS: [usize; 2] = [3, 9];

const V5_CARD_NUMBERS: usize = 27;
const V8_CARD_NUMBERS: usize = 37;
const CARD_NUMBERS_BASE: usize = 38;

const V4_OPTION_NUMBERS: usize = 47;
const V9_OPTION_NUMBERS: usize = 56;

const PLAY_CARD_TYPE: i32 = 1;
const BLOCK_TYPE: i32 = 4;
const COUNTER_TYPE: i32 = 5;
const COUNTER_EVENT_TYPE: i32 = 6;
const RESOLVE_EFFECT_TYPE: i32 = 8;
const RESOLVE_TRIGGER_TYPE: i32 = 9;

const KIND_CONFIRM: i32 = 2;
const KIND_POSITION: i32 = 4;
const KIND_MODE: i32 = 7;
const KIND_CARD: i32 = 8;
const KIND_ORDER: i32 = 10;
const KIND_OTHER: i32 = 11;
const KIND_FACE_DOWN: i32 = 12;

fn is_play_payoff_column(col: isize) -> bool {
    matches!(col, 10 | 11 | 12 | 13 | 15 | 28..=46)
}

#[derive(Debug, Clone, Serialize)]
pub struct CompactScore {
    pub probs: Vec<f32>,
    pub value: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScorerChoice {
    pub action_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub probs: Option<Vec<f32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<f32>,
}

#[derive(Debug, Deserialize)]
struct DecisionJson {
    global: Vec<f32>,
    cards: Vec<Vec<f32>>,
    options: Vec<Vec<f32>>,
}

#[inline]
pub fn erf_approx(x: f32) -> f32 {
    let xd = x as f64;
    let sign = if xd < 0.0 { -1.0 } else { 1.0 };
    let t = 1.0 / (1.0 + 0.3275911 * xd.abs());
    let y = 1.0
        - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t
            + 0.254829592)
            * t)
            * (-xd * xd).exp();
    (sign * y) as f32
}

#[inline]
fn gelu_in_place(x: &mut [f32]) {
    let inv_sqrt2 = std::f32::consts::FRAC_1_SQRT_2;
    for v in x.iter_mut() {
        let cur = *v;
        *v = 0.5 * cur * (1.0 + erf_approx(cur * inv_sqrt2));
    }
}

/// Matches JS `roundHalf` (IEEE 754 float32 -> float16 ties-to-even quantization).
#[inline]
pub fn round_half(x: f32) -> f32 {
    if !x.is_finite() || x == 0.0 {
        return x;
    }
    let bits = x.to_bits();
    let sign = bits >> 31;
    let exponent = ((bits >> 23) & 0xff) as i32 - 127 + 15;
    let mut mantissa = bits & 0x7fffff;
    if exponent >= 31 {
        return if sign != 0 { -65504.0 } else { 65504.0 };
    }
    if exponent <= 0 {
        let step = 2.0f64.powi(-24);
        return (((x as f64) / step).round() * step) as f32;
    }
    let dropped = mantissa & 0x1fff;
    mantissa >>= 13;
    if dropped > 0x1000 || (dropped == 0x1000 && (mantissa & 1) != 0) {
        mantissa += 1;
    }
    let value = (1.0 + (mantissa as f64) / 1024.0) * 2.0f64.powi(exponent - 15);
    (if sign != 0 { -value } else { value }) as f32
}

#[inline]
fn matmul(a: &[f32], m: usize, w: &Tensor, bias: &[f32]) -> Vec<f32> {
    let k = w.shape[0];
    let n = w.shape[1];
    let b = &w.data;
    if m == 0 || n == 0 {
        return Vec::new();
    }
    let mut out = vec![0.0f32; m * n];
    for row_dst in out.chunks_exact_mut(n) {
        row_dst.copy_from_slice(&bias[..n]);
    }
    const N_TILE: usize = 256;
    let mut i = 0usize;
    while i + 8 <= m {
        let a_base = i * k;
        let (head, rest) = out[i * n..(i + 8) * n].split_at_mut(4 * n);
        let (r01, r23) = head.split_at_mut(2 * n);
        let (r0, r1) = r01.split_at_mut(n);
        let (r2, r3) = r23.split_at_mut(n);
        let (r45, r67) = rest.split_at_mut(2 * n);
        let (r4, r5) = r45.split_at_mut(n);
        let (r6, r7) = r67.split_at_mut(n);

        let mut j0 = 0usize;
        while j0 < n {
            let j1 = (j0 + N_TILE).min(n);
            let len = j1 - j0;
            let d0 = &mut r0[j0..j1];
            let d1 = &mut r1[j0..j1];
            let d2 = &mut r2[j0..j1];
            let d3 = &mut r3[j0..j1];
            let d4 = &mut r4[j0..j1];
            let d5 = &mut r5[j0..j1];
            let d6 = &mut r6[j0..j1];
            let d7 = &mut r7[j0..j1];
            for p in 0..k {
                let a0 = a[a_base + p];
                let a1 = a[a_base + k + p];
                let a2 = a[a_base + 2 * k + p];
                let a3 = a[a_base + 3 * k + p];
                let a4 = a[a_base + 4 * k + p];
                let a5 = a[a_base + 5 * k + p];
                let a6 = a[a_base + 6 * k + p];
                let a7 = a[a_base + 7 * k + p];
                if (a0 == 0.0)
                    & (a1 == 0.0)
                    & (a2 == 0.0)
                    & (a3 == 0.0)
                    & (a4 == 0.0)
                    & (a5 == 0.0)
                    & (a6 == 0.0)
                    & (a7 == 0.0)
                {
                    continue;
                }
                let src = &b[p * n + j0..p * n + j1];
                for idx in 0..len {
                    let s = src[idx];
                    d0[idx] += a0 * s;
                    d1[idx] += a1 * s;
                    d2[idx] += a2 * s;
                    d3[idx] += a3 * s;
                    d4[idx] += a4 * s;
                    d5[idx] += a5 * s;
                    d6[idx] += a6 * s;
                    d7[idx] += a7 * s;
                }
            }
            j0 = j1;
        }
        i += 8;
    }
    while i < m {
        let dst = &mut out[i * n..(i + 1) * n];
        let ao = i * k;
        for p in 0..k {
            let av = a[ao + p];
            if av == 0.0 {
                continue;
            }
            let src = &b[p * n..(p + 1) * n];
            for (d, &s) in dst.iter_mut().zip(src.iter()) {
                *d += av * s;
            }
        }
        i += 1;
    }
    out
}

#[inline]
fn is_v10_p1(row: &[f32]) -> bool {
    let t = row[0] as i32;
    let knd = row[1] as i32;
    t == RESOLVE_TRIGGER_TYPE
        || (t == RESOLVE_EFFECT_TYPE
            && (knd == KIND_CONFIRM || knd == KIND_POSITION || knd == KIND_ORDER))
}

#[inline]
fn is_v10_p2(row: &[f32]) -> bool {
    let t = row[0] as i32;
    let knd = row[1] as i32;
    t == BLOCK_TYPE
        || t == COUNTER_TYPE
        || t == COUNTER_EVENT_TYPE
        || (t == RESOLVE_EFFECT_TYPE && knd != KIND_CARD)
}

#[inline]
fn is_v10_searched(row: &[f32]) -> bool {
    let t = row[0] as i32;
    let knd = row[1] as i32;
    let searched = row
        .get(OPTION_INDEX + OPTION_ROW_COLUMN)
        .copied()
        .unwrap_or(-1.0);
    (t != RESOLVE_EFFECT_TYPE || knd != KIND_CARD || row[2] >= 0.0) && searched >= 0.0
}

pub struct CompactModel {
    pub config: CompactConfig,
    tensors: FxHashMap<String, Tensor>,
    card_rows: FxHashMap<String, i32>,
    zones: usize,
    v1: bool,
    globals: usize,
    options: usize,
    card_numbers: usize,
    leader_adaln: bool,
    opp_leader_adaln: bool,
    play_payoff: bool,
    has_v10_ptrs: bool,
    has_pool: bool,
}

impl CompactModel {
    pub fn new(
        config: CompactConfig,
        tensors: FxHashMap<String, Tensor>,
        cards: Vec<String>,
        zones_override: Option<usize>,
    ) -> Result<Self, ScorerError> {
        let get_shape0 = |name: &str| -> Result<usize, ScorerError> {
            tensors
                .get(name)
                .and_then(|t| t.shape.first().copied())
                .ok_or_else(|| ScorerError(format!("COMPACT_TENSOR_MISSING: {name}")))
        };
        let zones = match zones_override {
            Some(z) => z,
            None => get_shape0("zone.weight")?,
        };
        let globals = get_shape0("glob.layers.0.w")?;
        let options = get_shape0("option_num.layers.0.w")?;
        let card_numbers = get_shape0("card_num.layers.0.w")?;
        let has_v10_ptrs = tensors.contains_key("v10_ptr1.w");
        let has_pool = tensors.contains_key("pool.w");
        let adaln_weight = tensors.get("blocks.0.adaln.w");
        let opp_leader_adaln = config.opp_leader_adaln.unwrap_or(false)
            || adaln_weight
                .and_then(|t| t.shape.first().copied())
                .is_some_and(|s| s == config.d * 2);
        let leader_adaln =
            config.leader_adaln.unwrap_or(false) || opp_leader_adaln || adaln_weight.is_some();
        let play_payoff = config.play_payoff.unwrap_or(false);
        let mut card_rows = FxHashMap::default();
        for (row, number) in cards.into_iter().enumerate() {
            card_rows.insert(number, row as i32);
        }
        Ok(Self {
            config,
            tensors,
            card_rows,
            zones,
            v1: zones_override.is_some(),
            globals,
            options,
            card_numbers,
            leader_adaln,
            opp_leader_adaln,
            play_payoff,
            has_v10_ptrs,
            has_pool,
        })
    }

    pub fn card_rows(&self) -> &FxHashMap<String, i32> {
        &self.card_rows
    }

    #[inline]
    fn t(&self, name: &str) -> Result<&Tensor, ScorerError> {
        self.tensors
            .get(name)
            .ok_or_else(|| ScorerError(format!("COMPACT_TENSOR_MISSING: {name}")))
    }

    #[inline]
    fn linear(&self, name: &str, x: &[f32], rows: usize) -> Result<Vec<f32>, ScorerError> {
        let w = self.t(&format!("{name}.w"))?;
        let b = self.t(&format!("{name}.b"))?;
        Ok(matmul(x, rows, w, &b.data))
    }

    #[inline]
    fn mlp(&self, name: &str, x: &[f32], rows: usize) -> Result<Vec<f32>, ScorerError> {
        let mut h = self.linear(&format!("{name}.layers.0"), x, rows)?;
        gelu_in_place(&mut h);
        self.linear(&format!("{name}.layers.2"), &h, rows)
    }

    fn layer_norm(&self, name: &str, x: &[f32], rows: usize) -> Result<Vec<f32>, ScorerError> {
        let d = self.config.d;
        let gain = &self.t(&format!("{name}.weight"))?.data;
        let bias = &self.t(&format!("{name}.bias"))?.data;
        let mut out = vec![0.0f32; x.len()];
        for r in 0..rows {
            let o = r * d;
            let mut mean = 0.0f32;
            for i in 0..d {
                mean += x[o + i];
            }
            mean /= d as f32;
            let mut var = 0.0f32;
            for i in 0..d {
                let diff = x[o + i] - mean;
                var += diff * diff;
            }
            let scale = 1.0 / (var / (d as f32) + LAYER_NORM_EPS).sqrt();
            for i in 0..d {
                out[o + i] = (x[o + i] - mean) * scale * gain[i] + bias[i];
            }
        }
        Ok(out)
    }

    #[inline]
    fn embed_add(
        &self,
        name: &str,
        row: usize,
        into: &mut [f32],
        offset: usize,
    ) -> Result<(), ScorerError> {
        let t = self.t(&format!("{name}.weight"))?;
        let d = t.shape[1];
        let src = &t.data[row * d..row * d + d];
        let dst = &mut into[offset..offset + d];
        for i in 0..d {
            dst[i] += src[i];
        }
        Ok(())
    }

    #[inline]
    fn card_row_index(&self, row: f32) -> usize {
        if row < 0.0 {
            self.config.cards
        } else {
            row as usize
        }
    }

    fn known_adapt(
        &self,
        global_in: &[f32],
        cards_in: &[Vec<f32>],
        options_in: &[Vec<f32>],
    ) -> (Vec<f32>, Vec<Vec<f32>>, Vec<Vec<f32>>) {
        let mut options = options_in.to_vec();
        if !self.play_payoff {
            for row in &mut options {
                if row[0] as i32 == PLAY_CARD_TYPE {
                    for (i, v) in row.iter_mut().enumerate() {
                        if is_play_payoff_column(i as isize - OPTION_INDEX as isize) {
                            *v = 0.0;
                        }
                    }
                }
            }
        }

        let mut cards = cards_in.to_vec();
        if self.card_numbers < V8_CARD_NUMBERS {
            for row in &mut cards {
                let z = row[1] as i32;
                if BOARD_ZONES.contains(&z) && row[CARD_INDEX + SICK_COLUMN] == 0.0 {
                    for col in BOARD_FIELD_COLUMNS {
                        if let Some(slot) = row.get_mut(CARD_INDEX + col) {
                            *slot = 0.0;
                        }
                    }
                }
            }
        }

        if self.options <= V9_OPTION_NUMBERS {
            for row in &mut options {
                let clear_p1 = is_v10_p1(row);
                let clear_p2 = is_v10_p2(row);
                let clear_searched = is_v10_searched(row);
                if clear_p1 {
                    row[2] = -1.0;
                }
                if clear_p2 {
                    row[3] = -1.0;
                }
                if clear_searched && row.len() > OPTION_INDEX + OPTION_ROW_COLUMN {
                    row[OPTION_INDEX + OPTION_ROW_COLUMN] = -1.0;
                }
            }
        }

        if self.options <= V4_OPTION_NUMBERS {
            for row in &mut options {
                let knd = row[1] as i32;
                if knd == KIND_MODE {
                    row[2] = -1.0;
                } else if knd == KIND_FACE_DOWN {
                    row[1] = KIND_OTHER as f32;
                    if let Some(slot) = row.get_mut(OPTION_INDEX + 21) {
                        *slot = 0.0;
                    }
                    if let Some(slot) = row.get_mut(OPTION_INDEX + 23) {
                        *slot = 0.0;
                    }
                }
            }
        }

        let card_width = CARD_INDEX + self.card_numbers;
        if self.card_numbers < CARD_NUMBERS_BASE || cards.iter().any(|r| r.len() != card_width) {
            let clear_stage = self.card_numbers < V5_CARD_NUMBERS;
            for row in &mut cards {
                row.resize(card_width, 0.0);
                if clear_stage && STAGE_ZONES.contains(&(row[1] as i32)) {
                    for col in STAGE_COLUMNS {
                        if let Some(slot) = row.get_mut(CARD_INDEX + col) {
                            *slot = 0.0;
                        }
                    }
                }
            }
        }

        let mut global = global_in.to_vec();
        if global.len() != self.globals {
            global.resize(self.globals, 0.0);
        }

        let option_row = OPTION_INDEX + self.options;
        if options.iter().any(|r| r.len() != option_row) {
            for row in &mut options {
                row.resize(option_row, 0.0);
            }
        }

        let zones = self.zones as f32;
        if cards.iter().any(|r| r[1] >= zones) {
            cards.retain(|r| r[1] < zones);
        }

        if self.v1 {
            for row in &mut options {
                if row.len() > OPTION_INDEX + OPTION_ROW_COLUMN
                    && row[OPTION_INDEX + OPTION_ROW_COLUMN] < 0.0
                {
                    row[OPTION_INDEX + OPTION_ROW_COLUMN] = 0.0;
                }
            }
        }

        (global, cards, options)
    }

    pub fn score_raw(
        &self,
        global_in: &[f32],
        cards_in: &[Vec<f32>],
        options_in: &[Vec<f32>],
    ) -> Result<CompactScore, ScorerError> {
        let d = self.config.d;
        let (global, cards_rows, options_rows) = self.known_adapt(global_in, cards_in, options_in);
        let c_count = cards_rows.len();
        let k_count = options_rows.len();
        if k_count == 0 {
            return Err(ScorerError("SCORER_NO_OPTIONS".to_string()));
        }

        let card_width = if c_count > 0 {
            cards_rows[0].len() - CARD_INDEX
        } else {
            self.card_numbers
        };
        let option_width = options_rows[0].len() - OPTION_INDEX;
        let global_width = global.len();

        let mut card_numbers = vec![0.0f32; c_count * card_width];
        for (c, row) in cards_rows.iter().enumerate() {
            let o = c * card_width;
            for i in 0..card_width {
                card_numbers[o + i] = round_half(row[CARD_INDEX + i]);
            }
        }

        let mut option_numbers = vec![0.0f32; k_count * option_width];
        for (k, row) in options_rows.iter().enumerate() {
            let o = k * option_width;
            for i in 0..option_width {
                option_numbers[o + i] = if i == OPTION_ROW_COLUMN {
                    0.0
                } else {
                    round_half(row[OPTION_INDEX + i])
                };
            }
        }

        let mut globals = vec![0.0f32; global_width];
        for (i, &v) in global.iter().enumerate() {
            globals[i] = round_half(v);
        }

        let options_emb = self.mlp("option_num", &option_numbers, k_count)?;
        let glob_emb = self.mlp("glob", &globals, 1)?;
        let mut cards_emb = if c_count > 0 {
            self.mlp("card_num", &card_numbers, c_count)?
        } else {
            Vec::new()
        };
        for (c, row) in cards_rows.iter().enumerate() {
            let o = c * d;
            self.embed_add("card", self.card_row_index(row[0]), &mut cards_emb, o)?;
            self.embed_add("zone", row[1].max(0.0) as usize, &mut cards_emb, o)?;
        }

        let gather_pointed = |column: usize, keep: fn(&[f32]) -> bool, invert: bool| -> Vec<f32> {
            let mut gathered = vec![0.0f32; k_count * d];
            for (k, row) in options_rows.iter().enumerate() {
                let matched = keep(row);
                if (!invert && !matched) || (invert && matched) {
                    continue;
                }
                let ptr = row[column] as i32;
                if ptr < 0 {
                    continue;
                }
                let from = (ptr as usize) * d;
                let to = k * d;
                gathered[to..to + d].copy_from_slice(&cards_emb[from..from + d]);
            }
            gathered
        };
        let always_true = |_: &[f32]| -> bool { true };

        let gather_named =
            |use_searched: bool, v10_mode: Option<bool>| -> Result<Vec<f32>, ScorerError> {
                let mut table = vec![0.0f32; k_count * d];
                for (k, row) in options_rows.iter().enumerate() {
                    let idx_val = if !use_searched {
                        row[4]
                    } else {
                        let s = row[OPTION_INDEX + OPTION_ROW_COLUMN];
                        match v10_mode {
                            None => s,
                            Some(false) => {
                                if is_v10_searched(row) {
                                    -1.0
                                } else {
                                    s
                                }
                            }
                            Some(true) => {
                                if is_v10_searched(row) {
                                    s
                                } else {
                                    -1.0
                                }
                            }
                        }
                    };
                    self.embed_add("card", self.card_row_index(idx_val), &mut table, k * d)?;
                }
                Ok(table)
            };

        let mut pool_sums: Vec<f32> = Vec::new();
        let mut pool_count: usize = 0;
        if self.has_pool {
            for zone in POOLED_ZONES {
                let mut sum = vec![0.0f32; d];
                let mut members = 0usize;
                for (c, row) in cards_rows.iter().enumerate() {
                    if row[1] as i32 != zone {
                        continue;
                    }
                    members += 1;
                    let o = c * d;
                    for i in 0..d {
                        sum[i] += cards_emb[o + i];
                    }
                }
                if members > 0 {
                    pool_sums.extend_from_slice(&sum);
                    pool_count += 1;
                }
            }
        }

        let p1_in = if self.has_v10_ptrs {
            gather_pointed(2, is_v10_p1, true)
        } else {
            gather_pointed(2, always_true, false)
        };
        let p2_in = if self.has_v10_ptrs {
            gather_pointed(3, is_v10_p2, true)
        } else {
            gather_pointed(3, always_true, false)
        };
        let opt_card_in = gather_named(false, None)?;
        let searched_in = gather_named(true, if self.has_v10_ptrs { Some(false) } else { None })?;

        let p1 = self.linear("ptr1", &p1_in, k_count)?;
        let p2 = self.linear("ptr2", &p2_in, k_count)?;
        let option_card = self.linear("option_card", &opt_card_in, k_count)?;
        let searched = self.linear("searched_card", &searched_in, k_count)?;

        let (v10_p1, v10_p2, v10_searched) = if self.has_v10_ptrs {
            let v1_in = gather_pointed(2, is_v10_p1, false);
            let v2_in = gather_pointed(3, is_v10_p2, false);
            let vs_in = gather_named(true, Some(true))?;
            (
                Some(self.linear("v10_ptr1", &v1_in, k_count)?),
                Some(self.linear("v10_ptr2", &v2_in, k_count)?),
                Some(self.linear("v10_searched", &vs_in, k_count)?),
            )
        } else {
            (None, None, None)
        };

        let pool_out = if pool_count > 0 {
            Some(self.linear("pool", &pool_sums, pool_count)?)
        } else {
            None
        };

        let adaln_out: Option<Vec<Vec<f32>>> = if self.leader_adaln {
            let cond_width = if self.opp_leader_adaln { 2 * d } else { d };
            let mut leader = vec![0.0f32; cond_width];
            for row in &cards_rows {
                let z = row[1] as i32;
                if z == 0 {
                    self.embed_add("card", self.card_row_index(row[0]), &mut leader, 0)?;
                } else if self.opp_leader_adaln && z == 4 {
                    self.embed_add("card", self.card_row_index(row[0]), &mut leader, d)?;
                }
            }
            let mut mods = Vec::with_capacity(self.config.layers);
            for l in 0..self.config.layers {
                mods.push(self.linear(&format!("blocks.{l}.adaln"), &leader, 1)?);
            }
            Some(mods)
        } else {
            None
        };

        let kept_cards = if self.has_pool {
            cards_rows
                .iter()
                .filter(|r| !POOLED_ZONES.contains(&(r[1] as i32)))
                .count()
        } else {
            c_count
        };
        let before = 1 + kept_cards + pool_count;
        let total = before + k_count;
        let mut x = vec![0.0f32; total * d];
        let mut t = 0usize;
        x[..d].copy_from_slice(&glob_emb);
        t += 1;
        for (c, row) in cards_rows.iter().enumerate() {
            if self.has_pool && POOLED_ZONES.contains(&(row[1] as i32)) {
                continue;
            }
            x[t * d..t * d + d].copy_from_slice(&cards_emb[c * d..c * d + d]);
            t += 1;
        }
        if let Some(ref po) = pool_out {
            for p in 0..pool_count {
                x[t * d..t * d + d].copy_from_slice(&po[p * d..p * d + d]);
                t += 1;
            }
        }
        for (k, row) in options_rows.iter().enumerate() {
            let from = k * d;
            let to = t * d;
            self.embed_add("type", row[0].max(0.0) as usize, &mut x, to)?;
            self.embed_add("kind", row[1].max(0.0) as usize, &mut x, to)?;
            let has_card = row[4] >= 0.0;
            let v10_searched_active = self.has_v10_ptrs && is_v10_searched(row);
            let has_v9_searched =
                !v10_searched_active && row[OPTION_INDEX + OPTION_ROW_COLUMN] >= 0.0;
            let v10_p1_active = self.has_v10_ptrs && is_v10_p1(row) && row[2] >= 0.0;
            let v10_p2_active = self.has_v10_ptrs && is_v10_p2(row) && row[3] >= 0.0;
            let dst = &mut x[to..to + d];
            for i in 0..d {
                let mut acc = options_emb[from + i] + p1[from + i] + p2[from + i];
                if has_card {
                    acc += option_card[from + i];
                }
                if has_v9_searched {
                    acc += searched[from + i];
                }
                if v10_p1_active {
                    acc += v10_p1.as_ref().unwrap()[from + i];
                }
                if v10_p2_active {
                    acc += v10_p2.as_ref().unwrap()[from + i];
                }
                if v10_searched_active {
                    acc += v10_searched.as_ref().unwrap()[from + i];
                }
                dst[i] += acc;
            }
            t += 1;
        }

        let encoded = self.blocks(&mut x, total, adaln_out.as_deref())?;

        let option_rows_emb = &encoded[before * d..(before + k_count) * d];
        let global_row_emb = &encoded[..d];

        let policy_h = self.mlp("policy", option_rows_emb, k_count)?;
        let logits = self.linear("policy_out", &policy_h, k_count)?;
        let value_h = self.mlp("value", global_row_emb, 1)?;
        let values = self.linear("value_out", &value_h, 1)?;

        let mut max_logit = f32::NEG_INFINITY;
        for &v in &logits {
            if v > max_logit {
                max_logit = v;
            }
        }
        let mut probs = Vec::with_capacity(k_count);
        let mut sum = 0.0f32;
        for &v in &logits {
            let e = (v - max_logit).exp();
            probs.push(e);
            sum += e;
        }
        for p in &mut probs {
            *p /= sum;
        }
        Ok(CompactScore {
            probs,
            value: values[0].tanh(),
        })
    }

    fn blocks(
        &self,
        x: &mut [f32],
        t_len: usize,
        adaln: Option<&[Vec<f32>]>,
    ) -> Result<Vec<f32>, ScorerError> {
        let d = self.config.d;
        let heads = self.config.heads;
        let hd = d / heads;
        let scale = 1.0 / (hd as f32).sqrt();
        let modulate = |normed: &mut [f32], mod_vec: Option<&[f32]>, half: usize| {
            let Some(m) = mod_vec else { return };
            let base = half * 2 * d;
            for r in 0..t_len {
                let ro = r * d;
                for i in 0..d {
                    normed[ro + i] = normed[ro + i] * (1.0 + m[base + d + i]) + m[base + i];
                }
            }
        };

        let mut weights = vec![0.0f32; t_len];
        for l in 0..self.config.layers {
            let mod_vec = adaln.map(|a| a[l].as_slice());
            let mut n1 = self.layer_norm(&format!("blocks.{l}.norm1"), x, t_len)?;
            modulate(&mut n1, mod_vec, 0);
            let qkv = self.linear(&format!("blocks.{l}.qkv"), &n1, t_len)?;
            let mut attended = vec![0.0f32; t_len * d];
            for h in 0..heads {
                let qo = h * hd;
                let ko = d + h * hd;
                let vo = 2 * d + h * hd;
                for i in 0..t_len {
                    let qi = &qkv[i * 3 * d + qo..i * 3 * d + qo + hd];
                    let mut max_w = f32::NEG_INFINITY;
                    for (j, w_slot) in weights.iter_mut().enumerate() {
                        let kj = &qkv[j * 3 * d + ko..j * 3 * d + ko + hd];
                        let mut dot = 0.0f32;
                        for e in 0..hd {
                            dot += qi[e] * kj[e];
                        }
                        let s = dot * scale;
                        *w_slot = s;
                        if s > max_w {
                            max_w = s;
                        }
                    }
                    let mut sum = 0.0f32;
                    for w_slot in &mut weights {
                        let e = (*w_slot - max_w).exp();
                        *w_slot = e;
                        sum += e;
                    }
                    let inv_sum = 1.0 / sum;
                    let dst = &mut attended[i * d + h * hd..i * d + h * hd + hd];
                    for (j, &wj) in weights.iter().enumerate() {
                        let w = wj * inv_sum;
                        let vj = &qkv[j * 3 * d + vo..j * 3 * d + vo + hd];
                        for e in 0..hd {
                            dst[e] += w * vj[e];
                        }
                    }
                }
            }
            let out = self.linear(&format!("blocks.{l}.out"), &attended, t_len)?;
            for i in 0..x.len() {
                x[i] += out[i];
            }
            let mut n2 = self.layer_norm(&format!("blocks.{l}.norm2"), x, t_len)?;
            modulate(&mut n2, mod_vec, 1);
            let ff = self.mlp(&format!("blocks.{l}.ff"), &n2, t_len)?;
            for i in 0..x.len() {
                x[i] += ff[i];
            }
        }
        self.layer_norm("norm", x, t_len)
    }

    pub fn score_encoded(&self, encoded: &CompactEncoded) -> Result<CompactScore, ScorerError> {
        let mut cards = Vec::with_capacity(encoded.cards_count);
        for c in 0..encoded.cards_count {
            let start = c * encoded.card_width;
            cards.push(encoded.cards[start..start + encoded.card_width].to_vec());
        }
        let mut options = Vec::with_capacity(encoded.options_count);
        for k in 0..encoded.options_count {
            let start = k * encoded.option_width;
            options.push(encoded.options[start..start + encoded.option_width].to_vec());
        }
        self.score_raw(&encoded.global, &cards, &options)
    }

    pub fn score_decision_json(&self, decision_json: &str) -> Result<CompactScore, ScorerError> {
        let d: DecisionJson = serde_json::from_str(decision_json)
            .map_err(|e| ScorerError(format!("DECISION_PARSE: {e}")))?;
        self.score_raw(&d.global, &d.cards, &d.options)
    }

    /// Chooses an action directly from a live `GameState`. `assets` must already
    /// carry this model's `card_rows` (e.g. via `CompactAssets::clone_with_card_rows`).
    pub fn choose_from_state(
        &self,
        state: &mut GameState,
        seat: PlayerId,
        db: &CardDb,
        assets: &CompactAssets,
        own_deck: Option<&FxHashMap<String, i32>>,
        features: CompactFeatures,
    ) -> Result<ScorerChoice, ScorerError> {
        let legal = rich_legal_actions(state, seat, db);
        if legal.is_empty() {
            return Err(ScorerError("SCORER_NO_LEGAL_ACTIONS".to_string()));
        }
        if legal.len() == 1 {
            return Ok(ScorerChoice {
                action_id: legal[0].action_id().to_string(),
                probs: None,
                value: None,
            });
        }
        let obs = build_observation_view(state, seat, db);
        let offered = filter_pruned_actions(&legal, state, &obs, db, assets);
        if offered.is_empty() {
            return Err(ScorerError("SCORER_ALL_ACTIONS_PRUNED".to_string()));
        }
        if offered.len() == 1 {
            return Ok(ScorerChoice {
                action_id: offered[0].action_id().to_string(),
                probs: None,
                value: None,
            });
        }
        let encoded =
            encode_compact_decision(state, &obs, &offered, own_deck, db, assets, features);
        let score = self.score_encoded(&encoded)?;
        let mut best = 0usize;
        for k in 1..score.probs.len() {
            if score.probs[k] > score.probs[best] {
                best = k;
            }
        }
        Ok(ScorerChoice {
            action_id: offered[best].action_id().to_string(),
            probs: Some(score.probs),
            value: Some(score.value),
        })
    }

    pub fn choose_from_observation_json(
        &self,
        obs_json: &str,
        db: &CardDb,
        assets: &CompactAssets,
        own_deck: Option<&FxHashMap<String, i32>>,
        features: CompactFeatures,
    ) -> Result<ScorerChoice, ScorerError> {
        let obs: Value =
            serde_json::from_str(obs_json).map_err(|e| ScorerError(format!("OBS_PARSE: {e}")))?;
        let legal = obs
            .get("legalActions")
            .and_then(Value::as_array)
            .ok_or_else(|| ScorerError("OBS_MISSING_LEGAL_ACTIONS".to_string()))?;
        if legal.is_empty() {
            return Err(ScorerError("SCORER_NO_LEGAL_ACTIONS".to_string()));
        }
        let id_of = |v: &Value| -> Result<String, ScorerError> {
            v.get("actionId")
                .and_then(Value::as_str)
                .map(str::to_string)
                .ok_or_else(|| ScorerError("OBS_MISSING_ACTION_ID".to_string()))
        };
        if legal.len() == 1 {
            return Ok(ScorerChoice {
                action_id: id_of(&legal[0])?,
                probs: None,
                value: None,
            });
        }
        let pruned = pruned_actions_from_observation(&obs, db, assets);
        let offered: Vec<Value> = legal
            .iter()
            .enumerate()
            .filter(|(i, _)| !pruned.contains(i))
            .map(|(_, v)| v.clone())
            .collect();
        if offered.is_empty() {
            return Err(ScorerError("SCORER_ALL_ACTIONS_PRUNED".to_string()));
        }
        if offered.len() == 1 {
            return Ok(ScorerChoice {
                action_id: id_of(&offered[0])?,
                probs: None,
                value: None,
            });
        }
        let encoded = compact_decision_from_observation(
            &obs,
            &offered,
            Some(&self.card_rows),
            own_deck,
            features,
            db,
            assets,
        );
        let score = self.score_encoded(&encoded)?;
        let mut best = 0usize;
        for k in 1..score.probs.len() {
            if score.probs[k] > score.probs[best] {
                best = k;
            }
        }
        Ok(ScorerChoice {
            action_id: id_of(&offered[best])?,
            probs: Some(score.probs),
            value: Some(score.value),
        })
    }
}
