use open_optcg_compact::CompactAssets;
use open_optcg_engine::bundle::MechanicsBundle;
use open_optcg_engine::card_db::CardDb;
use open_optcg_scorer::load_compact;
use open_optcg_server::Server;
use std::env;
use std::fs;
use std::io::{self, BufRead, BufWriter, Write};
use std::path::PathBuf;

const VERSION: &str = match option_env!("OPTCG_RELEASE_VERSION") {
    Some(v) => v,
    None => env!("CARGO_PKG_VERSION"),
};

fn arg_val(args: &[String], flag: &str) -> Option<String> {
    args.windows(2).find(|w| w[0] == flag).map(|w| w[1].clone())
}

fn resolve_default_path(repo_rel: &str, sibling_name: &str) -> Option<PathBuf> {
    let rel = PathBuf::from(repo_rel);
    if rel.is_file() {
        return Some(rel);
    }
    let exe_sibling = env::current_exe().ok()?.parent()?.join(sibling_name);
    if exe_sibling.is_file() {
        return Some(exe_sibling);
    }
    None
}

fn print_help() {
    println!(
        "open-optcg-server {VERSION}

Usage: open-optcg-server [options]

Options:
  --bundle <path>    Path to mechanics-bundle.json (default: dist/mechanics-bundle.json or beside executable)
  --assets <path>    Path to compact-assets.json (default: dist/compact-assets.json or beside executable)
  --model <path>     Optional path to scorer-model.json to enable scorer.choose
  --adapter <path>   Optional path to a LoRA adapter JSON (requires --model)
  -V, --version      Print version and exit
  -h, --help         Print this help and exit"
    );
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.iter().any(|a| a == "--version" || a == "-V") {
        println!("open-optcg-server {VERSION}");
        return;
    }
    if args.iter().any(|a| a == "--help" || a == "-h") {
        print_help();
        return;
    }

    let bundle_path = match arg_val(&args, "--bundle") {
        Some(p) => PathBuf::from(p),
        None => resolve_default_path("dist/mechanics-bundle.json", "mechanics-bundle.json")
            .unwrap_or_else(|| {
                eprintln!(
                    "Could not find mechanics bundle (pass --bundle <path>, or place mechanics-bundle.json at dist/mechanics-bundle.json or beside the executable)"
                );
                std::process::exit(1);
            }),
    };
    let assets_flag = arg_val(&args, "--assets");
    let model_flag = arg_val(&args, "--model");
    let adapter_flag = arg_val(&args, "--adapter");

    let bundle_raw = fs::read_to_string(&bundle_path).unwrap_or_else(|e| {
        eprintln!("Failed to read bundle {}: {e}", bundle_path.display());
        std::process::exit(1);
    });
    let bundle: MechanicsBundle = serde_json::from_str(&bundle_raw).unwrap_or_else(|e| {
        eprintln!("Failed to parse bundle {}: {e}", bundle_path.display());
        std::process::exit(1);
    });
    let db = CardDb::from_bundle(bundle);

    let assets_path = match assets_flag {
        Some(path) => Some(PathBuf::from(path)),
        None => resolve_default_path("dist/compact-assets.json", "compact-assets.json"),
    };
    let assets = match assets_path {
        Some(path) => {
            let raw = fs::read_to_string(&path).unwrap_or_else(|e| {
                eprintln!("Failed to read assets {}: {e}", path.display());
                std::process::exit(1);
            });
            Some(CompactAssets::from_json_str(&raw).unwrap_or_else(|e| {
                eprintln!("Failed to parse assets {}: {e}", path.display());
                std::process::exit(1);
            }))
        }
        None => None,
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
