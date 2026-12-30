use open_optcg_compact::{CompactAssets, CompactFeatures};
use open_optcg_engine::bundle::MechanicsBundle;
use open_optcg_engine::card_db::CardDb;
use open_optcg_engine::create_game::{
    create_game_with_db, CreateGameInput, SeedMode, StartingPlayer,
};
use open_optcg_engine::engine::apply_action_id;
use open_optcg_engine::model::Phase;
use open_optcg_scorer::{
    float16, load_compact, round_half, AdapterDeck, CompactAdapter, CompactConfig, CompactPack,
    TensorEntry,
};
use std::collections::BTreeMap;
use std::path::PathBuf;

fn f32_to_f16_bits(v: f32) -> u16 {
    if v.is_nan() {
        return 0x7e00;
    }
    let bits = v.to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let exp = ((bits >> 23) & 0xff) as i32 - 127 + 15;
    let mant = bits & 0x7fffff;
    if exp >= 31 {
        return sign | 0x7c00;
    }
    if exp <= 0 {
        return sign;
    }
    sign | ((exp as u16) << 10) | ((mant >> 13) as u16)
}

fn encode_base64(bytes: &[u8]) -> String {
    const ALPHA: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    let mut i = 0;
    while i < bytes.len() {
        let b0 = bytes[i] as u32;
        let b1 = if i + 1 < bytes.len() { bytes[i + 1] as u32 } else { 0 };
        let b2 = if i + 2 < bytes.len() { bytes[i + 2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(ALPHA[((n >> 18) & 63) as usize] as char);
        out.push(ALPHA[((n >> 12) & 63) as usize] as char);
        out.push(if i + 1 < bytes.len() {
            ALPHA[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if i + 2 < bytes.len() {
            ALPHA[(n & 63) as usize] as char
        } else {
            '='
        });
        i += 3;
    }
    out
}

struct TensorBuilder {
    halves: Vec<u16>,
    entries: BTreeMap<String, TensorEntry>,
}

impl TensorBuilder {
    fn new() -> Self {
        Self {
            halves: Vec::new(),
            entries: BTreeMap::new(),
        }
    }

    fn push(&mut self, name: &str, shape: Vec<usize>, values: Vec<f32>) {
        let expected: usize = shape.iter().product();
        assert_eq!(values.len(), expected, "shape mismatch for {name}");
        let offset = self.halves.len();
        for v in values {
            self.halves.push(f32_to_f16_bits(v));
        }
        self.entries
            .insert(name.to_string(), TensorEntry { offset, shape });
    }

    fn into_parts(self) -> (BTreeMap<String, TensorEntry>, String) {
        let mut bytes = Vec::with_capacity(self.halves.len() * 2);
        for h in self.halves {
            bytes.extend_from_slice(&h.to_le_bytes());
        }
        (self.entries, encode_base64(&bytes))
    }
}

fn det_vec(len: usize, seed: u32, scale: f32) -> Vec<f32> {
    let mut s = seed.wrapping_add(1);
    (0..len)
        .map(|_| {
            s = s.wrapping_mul(1664525).wrapping_add(1013904223);
            let f = ((s >> 16) as f32 / 32768.0) - 1.0;
            round_half(f * scale)
        })
        .collect()
}

fn synthetic_pack(cards: Vec<String>) -> CompactPack {
    let d = 8usize;
    let layers = 1usize;
    let heads = 2usize;
    let g_w = 43usize;
    let c_w = 38usize;
    let o_w = 130usize;
    let n_cards = cards.len();
    let mut b = TensorBuilder::new();
    b.push("card.weight", vec![n_cards + 1, d], det_vec((n_cards + 1) * d, 1, 0.2));
    b.push("zone.weight", vec![28, d], det_vec(28 * d, 2, 0.2));
    b.push("type.weight", vec![11, d], det_vec(11 * d, 3, 0.2));
    b.push("kind.weight", vec![13, d], det_vec(13 * d, 4, 0.2));
    for (name, inp) in [("glob", g_w), ("card_num", c_w), ("option_num", o_w), ("policy", d), ("value", d)] {
        b.push(&format!("{name}.layers.0.w"), vec![inp, d], det_vec(inp * d, 10 + inp as u32, 0.1));
        b.push(&format!("{name}.layers.0.b"), vec![d], det_vec(d, 20 + inp as u32, 0.05));
        b.push(&format!("{name}.layers.2.w"), vec![d, d], det_vec(d * d, 30 + inp as u32, 0.1));
        b.push(&format!("{name}.layers.2.b"), vec![d], det_vec(d, 40 + inp as u32, 0.05));
    }
    for name in ["ptr1", "ptr2", "option_card", "searched_card", "v10_ptr1", "v10_ptr2", "v10_searched", "pool"] {
        b.push(&format!("{name}.w"), vec![d, d], det_vec(d * d, 50, 0.1));
        b.push(&format!("{name}.b"), vec![d], det_vec(d, 51, 0.05));
    }
    for l in 0..layers {
        b.push(&format!("blocks.{l}.adaln.w"), vec![d, 4 * d], det_vec(d * 4 * d, 60 + l as u32, 0.05));
        b.push(&format!("blocks.{l}.adaln.b"), vec![4 * d], vec![0.0; 4 * d]);
        b.push(&format!("blocks.{l}.norm1.weight"), vec![d], vec![1.0; d]);
        b.push(&format!("blocks.{l}.norm1.bias"), vec![d], vec![0.0; d]);
        b.push(&format!("blocks.{l}.norm2.weight"), vec![d], vec![1.0; d]);
        b.push(&format!("blocks.{l}.norm2.bias"), vec![d], vec![0.0; d]);
        b.push(&format!("blocks.{l}.qkv.w"), vec![d, 3 * d], det_vec(d * 3 * d, 70, 0.1));
        b.push(&format!("blocks.{l}.qkv.b"), vec![3 * d], vec![0.0; 3 * d]);
        b.push(&format!("blocks.{l}.out.w"), vec![d, d], det_vec(d * d, 71, 0.1));
        b.push(&format!("blocks.{l}.out.b"), vec![d], vec![0.0; d]);
        b.push(&format!("blocks.{l}.ff.layers.0.w"), vec![d, 2 * d], det_vec(d * 2 * d, 72, 0.1));
        b.push(&format!("blocks.{l}.ff.layers.0.b"), vec![2 * d], vec![0.0; 2 * d]);
        b.push(&format!("blocks.{l}.ff.layers.2.w"), vec![2 * d, d], det_vec(2 * d * d, 73, 0.1));
        b.push(&format!("blocks.{l}.ff.layers.2.b"), vec![d], vec![0.0; d]);
    }
    b.push("norm.weight", vec![d], vec![1.0; d]);
    b.push("norm.bias", vec![d], vec![0.0; d]);
    b.push("policy_out.w", vec![d, 1], det_vec(d, 80, 0.2));
    b.push("policy_out.b", vec![1], vec![0.0]);
    b.push("value_out.w", vec![d, 1], det_vec(d, 81, 0.2));
    b.push("value_out.b", vec![1], vec![0.0]);
    let (tensors, data) = b.into_parts();
    CompactPack {
        kind: "compact".to_string(),
        version: 1,
        compact_version: 10,
        source: "synthetic-base".to_string(),
        trained_on_printed_text: Some(false),
        config: CompactConfig {
            d,
            layers,
            heads,
            cards: n_cards,
            leader_adaln: Some(true),
            opp_leader_adaln: Some(false),
            play_payoff: Some(true),
        },
        cards,
        tensors,
        data,
    }
}

#[test]
fn float16_and_round_half_edge_cases() {
    assert_eq!(float16(0x0000), 0.0);
    assert!(float16(0x8000).is_sign_negative() && float16(0x8000) == 0.0);
    assert_eq!(float16(0x3c00), 1.0);
    assert_eq!(float16(0x7bff), 65504.0);
    assert!(float16(0x7c00).is_infinite() && float16(0x7c00) > 0.0);
    assert!(float16(0x7e00).is_nan());
    assert!((float16(0x0001) - 2.0f32.powi(-24)).abs() < 1e-12);

    assert_eq!(round_half(0.0), 0.0);
    assert_eq!(round_half(100_000.0), 65504.0);
    assert_eq!(round_half(-100_000.0), -65504.0);
    assert_eq!(round_half(1.0), 1.0);
    assert_eq!(round_half(1.5), 1.5);
    assert!((round_half(1e-6) - 17.0 * 2.0f32.powi(-24)).abs() < 1e-10);
}

#[test]
fn synthetic_pack_adapter_and_error_codes() {
    let cards = vec!["ST21-001".to_string(), "OP01-016".to_string()];
    let pack = synthetic_pack(cards.clone());
    let pack_json = serde_json::to_string(&pack).unwrap();

    let mut bad_ver = pack.clone();
    bad_ver.version = 2;
    assert_eq!(
        load_compact(&serde_json::to_string(&bad_ver).unwrap(), None)
            .err()
            .unwrap()
            .to_string(),
        "COMPACT_PACK_VERSION"
    );

    let model = load_compact(&pack_json, None).expect("load synthetic pack");
    let c0 = vec![0.0f32; 40];
    let mut c1 = vec![0.0f32; 40];
    c1[0] = 1.0;
    c1[1] = 16.0; // pooled zone
    let mut o0 = vec![0.0f32; 135];
    o0[0] = 8.0; // resolve-effect
    o0[1] = 2.0; // confirm (v10_p1)
    o0[2] = 0.0;
    o0[3] = -1.0;
    o0[4] = 1.0;
    o0[5 + 22] = -1.0;
    let mut o1 = vec![0.0f32; 135];
    o1[0] = 10.0; // pass
    o1[1] = 0.0;
    o1[2] = -1.0;
    o1[3] = -1.0;
    o1[4] = -1.0;
    o1[5 + 22] = -1.0;
    let decision = serde_json::json!({
        "global": vec![0.0f32; 43],
        "cards": [c0, c1],
        "options": [o0, o1],
    })
    .to_string();

    let base_score = model.score_decision_json(&decision).expect("score base");
    assert_eq!(base_score.probs.len(), 2);
    let sum: f32 = base_score.probs.iter().sum();
    assert!((sum - 1.0).abs() < 1e-5, "prob sum {sum}");
    assert!((-1.0..=1.0).contains(&base_score.value));

    let mut ab = TensorBuilder::new();
    ab.push("card.rows", vec![1, 8], vec![0.5; 8]);
    ab.push("policy_out.a", vec![8, 2], vec![0.25; 16]);
    ab.push("policy_out.b", vec![2, 1], vec![0.5; 2]);
    let (ad_tensors, ad_data) = ab.into_parts();
    let adapter = CompactAdapter {
        kind: "compact-adapter".to_string(),
        version: 1,
        deck: AdapterDeck {
            id: "test".to_string(),
            leader: "ST21-001".to_string(),
            cards: BTreeMap::from([("OP01-016".to_string(), 4)]),
        },
        scope: None,
        base: "synthetic-base".to_string(),
        source: "synthetic-adapter".to_string(),
        trained_on_printed_text: Some(false),
        play_payoff: Some(true),
        rank: 2,
        card_rows: Some(vec!["OP01-016".to_string()]),
        tensors: ad_tensors,
        data: ad_data,
    };

    let mut bad_base = adapter.clone();
    bad_base.base = "wrong".to_string();
    assert!(
        load_compact(&pack_json, Some(&serde_json::to_string(&bad_base).unwrap()))
            .err()
            .unwrap()
            .to_string()
            .starts_with("ADAPTER_BASE_MISMATCH:")
    );

    let adapted = load_compact(&pack_json, Some(&serde_json::to_string(&adapter).unwrap()))
        .expect("load adapted");
    let ad_score = adapted.score_decision_json(&decision).expect("score adapted");
    assert_eq!(ad_score.probs.len(), 2);
    assert!(
        (ad_score.probs[0] - base_score.probs[0]).abs() > 1e-4
            || (ad_score.value - base_score.value).abs() > 1e-4
    );
}

#[test]
fn pure_rust_choose_from_state_finishes_game() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let bundle_path = root.join("dist/mechanics-bundle.json");
    let assets_path = root.join("dist/compact-assets.json");
    if !bundle_path.exists() || !assets_path.exists() {
        return;
    }
    let bundle: MechanicsBundle =
        serde_json::from_str(&std::fs::read_to_string(bundle_path).unwrap()).unwrap();
    let db = CardDb::from_bundle(bundle);
    let raw_assets =
        CompactAssets::from_json_str(&std::fs::read_to_string(assets_path).unwrap()).unwrap();
    let mut cards: Vec<String> = raw_assets.card_rows.keys().cloned().collect();
    cards.sort();
    let pack = synthetic_pack(cards);
    let model = load_compact(&serde_json::to_string(&pack).unwrap(), None).unwrap();
    let bound = raw_assets.clone_with_card_rows(model.card_rows().clone());
    let d1 = &raw_assets.decks[&raw_assets.selectable_deck_ids[0]];
    let d2 = &raw_assets.decks[&raw_assets.selectable_deck_ids[1]];
    let p1_deck = d1.as_resolved();
    let p2_deck = d2.as_resolved();
    let mut state = create_game_with_db(
        &db,
        &CreateGameInput {
            game_id: "scorer-smoke",
            p1: &p1_deck,
            p2: &p2_deck,
            seed: "scorer-smoke",
            seed_mode: SeedMode::Seat,
            starting_player: StartingPlayer::Fixed(
                open_optcg_engine::mechanic_dsl::PlayerId::P1,
            ),
            time_limit: None,
            recorded_shuffles: None,
        },
    );
    state.fast_events = true;
    for _ in 0..2000 {
        if state.phase == Phase::Finished {
            break;
        }
        let seat = state.active_player;
        let choice = model
            .choose_from_state(&mut state, seat, &db, &bound, Some(&d1.counts), CompactFeatures::default())
            .expect("choose");
        apply_action_id(&mut state, &db, &choice.action_id).expect("apply");
    }
    assert_eq!(state.phase, Phase::Finished);
}
