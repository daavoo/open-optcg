use open_optcg_compact::CompactAssets;
use open_optcg_engine::bundle::MechanicsBundle;
use open_optcg_engine::card_db::CardDb;
use open_optcg_scorer::{load_compact, CompactConfig, CompactPack, TensorEntry};
use open_optcg_server::Server;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn load_inputs() -> Option<(CardDb, CompactAssets)> {
    let root = repo_root();
    let bundle_path = root.join("dist/mechanics-bundle.json");
    let assets_path = root.join("dist/compact-assets.json");
    if !bundle_path.exists() || !assets_path.exists() {
        return None;
    }
    let bundle: MechanicsBundle =
        serde_json::from_str(&std::fs::read_to_string(bundle_path).unwrap()).unwrap();
    let assets =
        CompactAssets::from_json_str(&std::fs::read_to_string(assets_path).unwrap()).unwrap();
    Some((CardDb::from_bundle(bundle), assets))
}

fn send(server: &mut Server, req: Value) -> Value {
    serde_json::from_str(&server.handle_line(&req.to_string())).unwrap()
}

fn encode_base64(bytes: &[u8]) -> String {
    const ALPHA: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    let mut i = 0;
    while i < bytes.len() {
        let b0 = bytes[i] as u32;
        let b1 = if i + 1 < bytes.len() {
            bytes[i + 1] as u32
        } else {
            0
        };
        let b2 = if i + 2 < bytes.len() {
            bytes[i + 2] as u32
        } else {
            0
        };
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

fn zero_pack(cards: Vec<String>) -> String {
    let d = 8usize;
    let mut offset = 0usize;
    let mut entries = BTreeMap::new();
    let mut push = |name: &str, shape: Vec<usize>| {
        let size: usize = shape.iter().product();
        entries.insert(name.to_string(), TensorEntry { offset, shape });
        offset += size;
    };
    let n_cards = cards.len();
    push("card.weight", vec![n_cards + 1, d]);
    push("zone.weight", vec![28, d]);
    push("type.weight", vec![11, d]);
    push("kind.weight", vec![13, d]);
    for (name, inp) in [
        ("glob", 43usize),
        ("card_num", 38),
        ("option_num", 130),
        ("policy", d),
        ("value", d),
    ] {
        push(&format!("{name}.layers.0.w"), vec![inp, d]);
        push(&format!("{name}.layers.0.b"), vec![d]);
        push(&format!("{name}.layers.2.w"), vec![d, d]);
        push(&format!("{name}.layers.2.b"), vec![d]);
    }
    for name in ["ptr1", "ptr2", "option_card", "searched_card"] {
        push(&format!("{name}.w"), vec![d, d]);
        push(&format!("{name}.b"), vec![d]);
    }
    push("blocks.0.norm1.weight", vec![d]);
    push("blocks.0.norm1.bias", vec![d]);
    push("blocks.0.norm2.weight", vec![d]);
    push("blocks.0.norm2.bias", vec![d]);
    push("blocks.0.qkv.w", vec![d, 3 * d]);
    push("blocks.0.qkv.b", vec![3 * d]);
    push("blocks.0.out.w", vec![d, d]);
    push("blocks.0.out.b", vec![d]);
    push("blocks.0.ff.layers.0.w", vec![d, 2 * d]);
    push("blocks.0.ff.layers.0.b", vec![2 * d]);
    push("blocks.0.ff.layers.2.w", vec![2 * d, d]);
    push("blocks.0.ff.layers.2.b", vec![d]);
    push("norm.weight", vec![d]);
    push("norm.bias", vec![d]);
    push("policy_out.w", vec![d, 1]);
    push("policy_out.b", vec![1]);
    push("value_out.w", vec![d, 1]);
    push("value_out.b", vec![1]);
    let data = encode_base64(&vec![0u8; offset * 2]);
    serde_json::to_string(&CompactPack {
        kind: "compact".to_string(),
        version: 1,
        compact_version: 10,
        source: "zero-test".to_string(),
        trained_on_printed_text: Some(false),
        config: CompactConfig {
            d,
            layers: 1,
            heads: 2,
            cards: n_cards,
            leader_adaln: Some(false),
            opp_leader_adaln: Some(false),
            play_payoff: Some(true),
        },
        cards,
        tensors: entries,
        data,
    })
    .unwrap()
}

#[test]
fn server_handles_full_lifecycle_save_restore_and_errors() {
    let Some((db, assets)) = load_inputs() else {
        return;
    };
    let d1_id = assets.selectable_deck_ids[0].clone();
    let d2_id = assets.selectable_deck_ids[1].clone();
    let d1 = assets.decks[&d1_id].as_resolved();
    let d2 = assets.decks[&d2_id].as_resolved();
    let mut server = Server::new(db, Some(assets), None);

    // Invalid JSON and version checks
    let bad_json: Value = serde_json::from_str(&server.handle_line("{bad")).unwrap();
    assert_eq!(bad_json["error"]["code"], "INVALID_REQUEST");
    let bad_ver = send(
        &mut server,
        json!({ "v": "99", "id": "1", "method": "server.info" }),
    );
    assert_eq!(bad_ver["error"]["code"], "INVALID_REQUEST");

    // server.info
    let info = send(
        &mut server,
        json!({ "v": "1", "id": "info", "method": "server.info" }),
    );
    assert_eq!(info["result"]["protocolVersion"], "1");
    assert_eq!(info["result"]["scorerLoaded"], false);
    assert!(info["result"]["cardCount"].as_u64().unwrap() > 1000);

    // Named-deck game.create
    let created = send(
        &mut server,
        json!({
            "v": "1",
            "id": "c1",
            "method": "game.create",
            "params": { "p1Deck": d1_id, "p2Deck": d2_id, "seed": "srv-test-1" }
        }),
    );
    let game_id = created["result"]["gameId"].as_str().unwrap().to_string();
    assert_eq!(created["result"]["phase"], "mulligan");

    // Hidden information check on opponent observation
    let opp_obs = send(
        &mut server,
        json!({
            "v": "1",
            "id": "obs2",
            "method": "game.observe",
            "params": { "gameId": game_id, "playerId": "p2" }
        }),
    );
    assert!(opp_obs["result"]["opponent"]["handCount"].as_u64().unwrap() > 0);
    assert!(opp_obs["result"]["opponent"].get("hand").is_none());

    // scorer.choose errors cleanly when no model loaded
    let no_scorer = send(
        &mut server,
        json!({ "v": "1", "id": "sc", "method": "scorer.choose", "params": { "gameId": game_id } }),
    );
    assert_eq!(no_scorer["error"]["code"], "SCORER_NOT_LOADED");

    // Stale action error
    let stale = send(
        &mut server,
        json!({
            "v": "1",
            "id": "st",
            "method": "game.act",
            "params": { "gameId": game_id, "revision": 999, "actionId": "bogus" }
        }),
    );
    assert_eq!(stale["error"]["code"], "STALE_ACTION");

    // Save + incompatible restore + valid restore into a new gameId
    let saved = send(
        &mut server,
        json!({ "v": "1", "id": "sv", "method": "game.save", "params": { "gameId": game_id } }),
    );
    let mut bad_saved = saved["result"].clone();
    bad_saved["rules"]["programHash"] = Value::String("0".repeat(64));
    let incompatible = send(
        &mut server,
        json!({
            "v": "1",
            "id": "rs-bad",
            "method": "game.restore",
            "params": { "saved": bad_saved, "gameId": "bad-copy" }
        }),
    );
    assert_eq!(incompatible["error"]["code"], "INCOMPATIBLE_SAVE");

    let restored = send(
        &mut server,
        json!({
            "v": "1",
            "id": "rs-ok",
            "method": "game.restore",
            "params": { "saved": saved["result"], "gameId": "copy-1" }
        }),
    );
    assert_eq!(
        restored["result"]["revision"],
        created["result"]["revision"]
    );

    // Inline-deck game.create and play to finish
    let mut view = send(
        &mut server,
        json!({
            "v": "1",
            "id": "c2",
            "method": "game.create",
            "params": {
                "p1": { "leader": d1.leader, "cards": d1.cards, "seedKey": d1.seed_key },
                "p2": { "leader": d2.leader, "cards": d2.cards, "seedKey": d2.seed_key },
                "seed": "srv-test-inline"
            }
        }),
    )["result"]
        .clone();
    let inline_id = view["gameId"].as_str().unwrap().to_string();
    for step in 0..2000 {
        if view["phase"] == "finished" {
            break;
        }
        let action_id = view["legalActions"][0]["actionId"].as_str().unwrap();
        let rev = view["revision"].as_u64().unwrap();
        let resp = send(
            &mut server,
            json!({
                "v": "1",
                "id": format!("a-{step}"),
                "method": "game.act",
                "params": { "gameId": inline_id, "revision": rev, "actionId": action_id }
            }),
        );
        view = resp["result"].clone();
    }
    assert_eq!(view["phase"], "finished");

    // Drop & unknown game error
    let dropped = send(
        &mut server,
        json!({ "v": "1", "id": "d1", "method": "game.drop", "params": { "gameId": game_id } }),
    );
    assert_eq!(dropped["result"]["dropped"], true);
    let missing = send(
        &mut server,
        json!({ "v": "1", "id": "m1", "method": "game.observe", "params": { "gameId": game_id, "playerId": "p1" } }),
    );
    assert_eq!(missing["error"]["code"], "ILLEGAL_ACTION");
}

#[test]
fn server_scorer_choose_and_subprocess_stdio() {
    let Some((db, assets)) = load_inputs() else {
        return;
    };
    let d1_id = assets.selectable_deck_ids[0].clone();
    let d2_id = assets.selectable_deck_ids[1].clone();
    let mut cards: Vec<String> = assets.card_rows.keys().cloned().collect();
    cards.sort();
    let model = load_compact(&zero_pack(cards), None).unwrap();
    let mut server = Server::new(db, Some(assets), Some(model));
    let info = send(
        &mut server,
        json!({ "v": "1", "id": "i", "method": "server.info" }),
    );
    assert_eq!(info["result"]["scorerLoaded"], true);
    let created = send(
        &mut server,
        json!({
            "v": "1",
            "id": "c",
            "method": "game.create",
            "params": { "p1Deck": d1_id, "p2Deck": d2_id, "seed": "srv-sc" }
        }),
    );
    let game_id = created["result"]["gameId"].as_str().unwrap();
    let chosen = send(
        &mut server,
        json!({
            "v": "1",
            "id": "ch",
            "method": "scorer.choose",
            "params": { "gameId": game_id }
        }),
    );
    let action_id = chosen["result"]["actionId"].as_str().unwrap();
    assert!(action_id.starts_with("r0:"));

    let searched = send(
        &mut server,
        json!({
            "v": "1",
            "id": "ch-search",
            "method": "scorer.choose",
            "params": {
                "gameId": game_id,
                "search": { "determinizations": 2, "topK": 2, "maxDepth": 1 }
            }
        }),
    );
    let searched_id = searched["result"]["actionId"].as_str().unwrap();
    assert!(searched_id.starts_with("r0:"));
    assert!(searched["result"]["qValues"].is_array());
    assert!(searched["result"]["rootValue"].is_number());

    // Subprocess smoke test via real binary stdio
    let root = repo_root();
    let mut child = Command::new(env!("CARGO_BIN_EXE_open-optcg-server"))
        .arg("--bundle")
        .arg(root.join("dist/mechanics-bundle.json"))
        .arg("--assets")
        .arg(root.join("dist/compact-assets.json"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("spawn open_optcg_server");
    let mut stdin = child.stdin.take().unwrap();
    writeln!(stdin, r#"{{"v":"1","id":"p1","method":"server.info"}}"#).unwrap();
    writeln!(
        stdin,
        r#"{{"v":"1","id":"p2","method":"game.create","params":{{"p1Deck":"{d1_id}","p2Deck":"{d2_id}","seed":"sub"}}}}"#
    )
    .unwrap();
    drop(stdin);
    let mut reader = BufReader::new(child.stdout.take().unwrap());
    let mut l1 = String::new();
    let mut l2 = String::new();
    reader.read_line(&mut l1).unwrap();
    reader.read_line(&mut l2).unwrap();
    assert!(child.wait().unwrap().success());
    let r1: Value = serde_json::from_str(&l1).unwrap();
    let r2: Value = serde_json::from_str(&l2).unwrap();
    assert_eq!(r1["result"]["protocolVersion"], "1");
    assert_eq!(r2["result"]["phase"], "mulligan");
}

#[test]
fn cli_flags_and_temp_cwd() {
    let bin = env!("CARGO_BIN_EXE_open-optcg-server");

    let version_out = Command::new(bin)
        .arg("--version")
        .output()
        .expect("run --version");
    assert!(version_out.status.success());
    let version_stdout = String::from_utf8(version_out.stdout).unwrap();
    assert!(
        version_stdout.starts_with("open-optcg-server "),
        "unexpected --version output: {version_stdout:?}"
    );

    let help_out = Command::new(bin).arg("--help").output().expect("run --help");
    assert!(help_out.status.success());
    let help_stdout = String::from_utf8(help_out.stdout).unwrap();
    assert!(help_stdout.contains("--bundle"));
    assert!(help_stdout.contains("--model"));

    let root = repo_root();
    let bundle_path = root.join("dist/mechanics-bundle.json");
    let assets_path = root.join("dist/compact-assets.json");
    if !bundle_path.exists() || !assets_path.exists() {
        return;
    }

    let mut child = Command::new(bin)
        .current_dir(std::env::temp_dir())
        .arg("--bundle")
        .arg(bundle_path)
        .arg("--assets")
        .arg(assets_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("spawn open-optcg-server from temp dir");
    let mut stdin = child.stdin.take().unwrap();
    writeln!(stdin, r#"{{"v":"1","id":"1","method":"server.info"}}"#).unwrap();
    drop(stdin);
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    assert!(child.wait().unwrap().success());
    let reply: Value = serde_json::from_str(&line).unwrap();
    assert_eq!(reply["result"]["protocolVersion"], "1");
    assert!(reply["result"]["cardCount"].as_u64().unwrap() > 0);
}
