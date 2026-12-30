use crate::model::CompactModel;
use open_optcg_compact::COMPACT_VERSION;
use open_optcg_engine::fx::FxHashMap;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fmt;

pub const V1_ZONES: usize = 16;

#[derive(Debug, Clone)]
pub struct ScorerError(pub String);

impl fmt::Display for ScorerError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for ScorerError {}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactConfig {
    pub d: usize,
    pub layers: usize,
    pub heads: usize,
    pub cards: usize,
    #[serde(default)]
    pub leader_adaln: Option<bool>,
    #[serde(default)]
    pub opp_leader_adaln: Option<bool>,
    #[serde(default)]
    pub play_payoff: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TensorEntry {
    pub offset: usize,
    pub shape: Vec<usize>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactPack {
    pub kind: String,
    pub version: u32,
    pub compact_version: u32,
    pub source: String,
    #[serde(default)]
    pub trained_on_printed_text: Option<bool>,
    pub config: CompactConfig,
    pub cards: Vec<String>,
    pub tensors: BTreeMap<String, TensorEntry>,
    pub data: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdapterDeck {
    pub id: String,
    pub leader: String,
    pub cards: BTreeMap<String, i32>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactAdapter {
    pub kind: String,
    pub version: u32,
    pub deck: AdapterDeck,
    #[serde(default)]
    pub scope: Option<String>,
    pub base: String,
    pub source: String,
    #[serde(default)]
    pub trained_on_printed_text: Option<bool>,
    #[serde(default)]
    pub play_payoff: Option<bool>,
    pub rank: usize,
    #[serde(default)]
    pub card_rows: Option<Vec<String>>,
    pub tensors: BTreeMap<String, TensorEntry>,
    pub data: String,
}

#[derive(Debug, Clone)]
pub struct Tensor {
    pub data: Vec<f32>,
    pub shape: Vec<usize>,
}

#[inline]
pub fn float16(bits: u16) -> f32 {
    let sign = if (bits & 0x8000) != 0 { -1.0f64 } else { 1.0f64 };
    let exponent = ((bits >> 10) & 0x1f) as i32;
    let fraction = (bits & 0x3ff) as f64;
    if exponent == 0 {
        return (sign * 2.0f64.powi(-14) * (fraction / 1024.0)) as f32;
    }
    if exponent == 31 {
        return if fraction != 0.0 {
            f32::NAN
        } else if sign < 0.0 {
            f32::NEG_INFINITY
        } else {
            f32::INFINITY
        };
    }
    (sign * 2.0f64.powi(exponent - 15) * (1.0 + fraction / 1024.0)) as f32
}

pub fn decode_base64(text: &str) -> Result<Vec<u8>, ScorerError> {
    let mut out = Vec::with_capacity(text.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;
    for byte in text.bytes() {
        let val = match byte {
            b'A'..=b'Z' => (byte - b'A') as u32,
            b'a'..=b'z' => (byte - b'a' + 26) as u32,
            b'0'..=b'9' => (byte - b'0' + 52) as u32,
            b'+' => 62,
            b'/' => 63,
            b'=' | b'\n' | b'\r' | b' ' | b'\t' => continue,
            _ => return Err(ScorerError(format!("BASE64_INVALID_BYTE: {byte}"))),
        };
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Ok(out)
}

fn decode_tensors(
    data: &str,
    entries: &BTreeMap<String, TensorEntry>,
) -> Result<FxHashMap<String, Tensor>, ScorerError> {
    let bytes = decode_base64(data)?;
    if bytes.len() % 2 != 0 {
        return Err(ScorerError("TENSOR_DATA_ODD_LENGTH".to_string()));
    }
    let halves_len = bytes.len() / 2;
    let mut table = [0.0f32; 65536];
    for (bits, slot) in table.iter_mut().enumerate() {
        *slot = float16(bits as u16);
    }
    let mut tensors = FxHashMap::default();
    for (name, entry) in entries {
        let size = entry.shape.iter().copied().product::<usize>();
        let end = entry
            .offset
            .checked_add(size)
            .ok_or_else(|| ScorerError(format!("TENSOR_OUT_OF_BOUNDS: {name}")))?;
        if end > halves_len {
            return Err(ScorerError(format!("TENSOR_OUT_OF_BOUNDS: {name}")));
        }
        let mut values = Vec::with_capacity(size);
        for i in entry.offset..end {
            let bits = u16::from_le_bytes([bytes[i * 2], bytes[i * 2 + 1]]);
            values.push(table[bits as usize]);
        }
        tensors.insert(
            name.clone(),
            Tensor {
                data: values,
                shape: entry.shape.clone(),
            },
        );
    }
    Ok(tensors)
}

fn shared_cards(left: &BTreeMap<String, i32>, right: &BTreeMap<String, i32>) -> i32 {
    let mut shared = 0;
    for (card, &count) in left {
        let other = right.get(card).copied().unwrap_or(0);
        shared += count.min(other);
    }
    shared
}

fn list_size(cards: &BTreeMap<String, i32>) -> i32 {
    cards.values().copied().sum()
}

pub fn adapter_for<'a>(
    adapters: &'a [CompactAdapter],
    leader: &str,
    cards: &BTreeMap<String, i32>,
) -> Option<&'a CompactAdapter> {
    let mut best: Option<&'a CompactAdapter> = None;
    let mut best_shared: i32 = -1;
    let target_size = list_size(cards);
    for adapter in adapters {
        if adapter.deck.leader != leader {
            continue;
        }
        let shared = shared_cards(&adapter.deck.cards, cards);
        if adapter.scope.as_deref() == Some("list")
            && (shared != list_size(&adapter.deck.cards) || shared != target_size)
        {
            continue;
        }
        if shared > best_shared {
            best = Some(adapter);
            best_shared = shared;
        }
    }
    best
}

fn apply_adapter(
    tensors: &mut FxHashMap<String, Tensor>,
    adapter: &CompactAdapter,
    cards: &[String],
) -> Result<(), ScorerError> {
    let factors = decode_tensors(&adapter.data, &adapter.tensors)?;
    if let Some(card_rows) = adapter.card_rows.as_ref().filter(|r| !r.is_empty()) {
        let rows = factors
            .get("card.rows")
            .ok_or_else(|| ScorerError("ADAPTER_TENSOR_MISSING: card.rows".to_string()))?;
        let table = tensors
            .get_mut("card.weight")
            .ok_or_else(|| ScorerError("ADAPTER_TENSOR_MISSING: card.rows".to_string()))?;
        let d = *table
            .shape
            .get(1)
            .ok_or_else(|| ScorerError("ADAPTER_SHAPE_MISMATCH: card.rows".to_string()))?;
        if rows.shape.first().copied() != Some(card_rows.len())
            || rows.shape.get(1).copied() != Some(d)
        {
            return Err(ScorerError("ADAPTER_SHAPE_MISMATCH: card.rows".to_string()));
        }
        let mut card_index: FxHashMap<&str, usize> = FxHashMap::default();
        for (idx, cn) in cards.iter().enumerate() {
            card_index.insert(cn.as_str(), idx);
        }
        for (i, card) in card_rows.iter().enumerate() {
            let at = card_index
                .get(card.as_str())
                .copied()
                .ok_or_else(|| ScorerError(format!("ADAPTER_UNKNOWN_CARD: {card}")))?;
            let dst = at * d;
            let src = i * d;
            table.data[dst..dst + d].copy_from_slice(&rows.data[src..src + d]);
        }
    }

    let mut lora_layers: Vec<String> = factors
        .keys()
        .filter_map(|k| k.strip_suffix(".a").map(str::to_string))
        .collect();
    lora_layers.sort();
    for layer in lora_layers {
        let a = &factors[&format!("{layer}.a")];
        let b = factors
            .get(&format!("{layer}.b"))
            .ok_or_else(|| ScorerError(format!("ADAPTER_TENSOR_MISSING: {layer}")))?;
        let w = tensors
            .get_mut(&format!("{layer}.w"))
            .ok_or_else(|| ScorerError(format!("ADAPTER_TENSOR_MISSING: {layer}")))?;
        if a.shape.len() != 2 || b.shape.len() != 2 || w.shape.len() != 2 {
            return Err(ScorerError(format!("ADAPTER_SHAPE_MISMATCH: {layer}")));
        }
        let inputs = a.shape[0];
        let rank = a.shape[1];
        let outputs = b.shape[1];
        if w.shape[0] != inputs || w.shape[1] != outputs || b.shape[0] != rank {
            return Err(ScorerError(format!("ADAPTER_SHAPE_MISMATCH: {layer}")));
        }
        for i in 0..inputs {
            let row = i * outputs;
            for k in 0..rank {
                let scale = a.data[i * rank + k];
                let from = k * outputs;
                for j in 0..outputs {
                    w.data[row + j] += scale * b.data[from + j];
                }
            }
        }
    }
    Ok(())
}

pub fn load_compact_structs(
    pack: CompactPack,
    adapter: Option<CompactAdapter>,
) -> Result<CompactModel, ScorerError> {
    if pack.version != 1 {
        return Err(ScorerError("COMPACT_PACK_VERSION".to_string()));
    }
    if pack.compact_version < 1 || pack.compact_version > COMPACT_VERSION {
        return Err(ScorerError(format!(
            "COMPACT_ENCODING_MISMATCH: the model reads compact version {}, this build writes {COMPACT_VERSION}",
            pack.compact_version
        )));
    }
    let mut tensors = decode_tensors(&pack.data, &pack.tensors)?;
    let mut config = pack.config;
    if let Some(ad) = adapter {
        if ad.version != 1 {
            return Err(ScorerError("COMPACT_ADAPTER_VERSION".to_string()));
        }
        if ad.base != pack.source {
            return Err(ScorerError(format!(
                "ADAPTER_BASE_MISMATCH: the {} adapter was trained over {}, not {}",
                ad.deck.id, ad.base, pack.source
            )));
        }
        apply_adapter(&mut tensors, &ad, &pack.cards)?;
        if ad.play_payoff == Some(true) {
            config.play_payoff = Some(true);
        }
    }
    let zones_override = if pack.compact_version == 1 {
        Some(V1_ZONES)
    } else {
        None
    };
    CompactModel::new(config, tensors, pack.cards, zones_override)
}

pub fn load_compact(pack_json: &str, adapter_json: Option<&str>) -> Result<CompactModel, ScorerError> {
    let pack: CompactPack = serde_json::from_str(pack_json)
        .map_err(|e| ScorerError(format!("COMPACT_PACK_PARSE: {e}")))?;
    let adapter: Option<CompactAdapter> = match adapter_json {
        Some(raw) => Some(
            serde_json::from_str(raw)
                .map_err(|e| ScorerError(format!("COMPACT_ADAPTER_PARSE: {e}")))?,
        ),
        None => None,
    };
    load_compact_structs(pack, adapter)
}
