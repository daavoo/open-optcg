use open_optcg_compact::CompactAssets;
use open_optcg_engine::bundle::MechanicsBundle;
use open_optcg_engine::card_db::CardDb;
use open_optcg_scorer::load_compact;
use open_optcg_server::Server;
use std::env;
use std::fs;
use std::io::{self, BufRead, BufWriter, Write};
use std::path::Path;

fn arg_val(args: &[String], flag: &str) -> Option<String> {
    args.windows(2).find(|w| w[0] == flag).map(|w| w[1].clone())
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let bundle_path =
        arg_val(&args, "--bundle").unwrap_or_else(|| "dist/mechanics-bundle.json".to_string());
    let assets_flag = arg_val(&args, "--assets");
    let model_flag = arg_val(&args, "--model");
    let adapter_flag = arg_val(&args, "--adapter");

    let bundle_raw = fs::read_to_string(&bundle_path).unwrap_or_else(|e| {
        eprintln!("Failed to read bundle {bundle_path}: {e}");
        std::process::exit(1);
    });
    let bundle: MechanicsBundle = serde_json::from_str(&bundle_raw).unwrap_or_else(|e| {
        eprintln!("Failed to parse bundle {bundle_path}: {e}");
        std::process::exit(1);
    });
    let db = CardDb::from_bundle(bundle);

    let assets = match assets_flag {
        Some(path) => {
            let raw = fs::read_to_string(&path).unwrap_or_else(|e| {
                eprintln!("Failed to read assets {path}: {e}");
                std::process::exit(1);
            });
            Some(CompactAssets::from_json_str(&raw).unwrap_or_else(|e| {
                eprintln!("Failed to parse assets {path}: {e}");
                std::process::exit(1);
            }))
        }
        None => {
            let default_path = "dist/compact-assets.json";
            if Path::new(default_path).is_file() {
                let raw = fs::read_to_string(default_path).unwrap_or_else(|e| {
                    eprintln!("Failed to read assets {default_path}: {e}");
                    std::process::exit(1);
                });
                Some(CompactAssets::from_json_str(&raw).unwrap_or_else(|e| {
                    eprintln!("Failed to parse assets {default_path}: {e}");
                    std::process::exit(1);
                }))
            } else {
                None
            }
        }
    };

    let scorer = match model_flag {
        Some(path) => {
            let model_raw = fs::read_to_string(&path).unwrap_or_else(|e| {
                eprintln!("Failed to read model {path}: {e}");
                std::process::exit(1);
            });
            let adapter_raw = adapter_flag.map(|ap| {
                fs::read_to_string(&ap).unwrap_or_else(|e| {
                    eprintln!("Failed to read adapter {ap}: {e}");
                    std::process::exit(1);
                })
            });
            Some(
                load_compact(&model_raw, adapter_raw.as_deref()).unwrap_or_else(|e| {
                    eprintln!("Failed to load scorer {path}: {e}");
                    std::process::exit(1);
                }),
            )
        }
        None => None,
    };

    let mut server = Server::new(db, assets, scorer);
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut writer = BufWriter::new(stdout.lock());
    for line in stdin.lock().lines() {
        let line = match line {
            Ok(l) => l,
            Err(e) => {
                eprintln!("stdin read error: {e}");
                std::process::exit(1);
            }
        };
        if line.trim().is_empty() {
            continue;
        }
        let response = server.handle_line(&line);
        if writeln!(writer, "{response}").is_err() || writer.flush().is_err() {
            break;
        }
    }
}
