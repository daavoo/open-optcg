use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

const MAX_ARRAY_INDEX: u64 = 4_294_967_294;

fn is_array_index_key(key: &str) -> bool {
    if key.is_empty() || key.len() > 10 {
        return false;
    }
    if key == "0" {
        return true;
    }
    if key.starts_with('0') {
        return false;
    }
    if !key.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    key.parse::<u64>()
        .map(|n| n <= MAX_ARRAY_INDEX)
        .unwrap_or(false)
}

fn js_locale_compare(a: &str, b: &str) -> std::cmp::Ordering {
    for (ca, cb) in a.chars().zip(b.chars()) {
        let la = ca.to_ascii_lowercase();
        let lb = cb.to_ascii_lowercase();
        if la != lb {
            return la.cmp(&lb);
        }
        // JS localeCompare (en) sorts lowercase before uppercase on equal base letters (e.g. "events" < "eventSequence").
        if ca != cb {
            return cb.cmp(&ca);
        }
    }
    a.len().cmp(&b.len())
}

fn ordered_keys(map: &Map<String, Value>) -> Vec<&String> {
    let mut index_keys: Vec<(&String, u64)> = Vec::new();
    let mut named_keys: Vec<&String> = Vec::new();
    for key in map.keys() {
        if is_array_index_key(key) {
            index_keys.push((key, key.parse::<u64>().unwrap()));
        } else {
            named_keys.push(key);
        }
    }
    index_keys.sort_by_key(|(_, n)| *n);
    named_keys.sort_by(|a, b| js_locale_compare(a.as_str(), b.as_str()));
    index_keys
        .into_iter()
        .map(|(k, _)| k)
        .chain(named_keys)
        .collect()
}

fn write_json_string(out: &mut String, s: &str) {
    out.push_str(&serde_json::to_string(s).expect("string serialization never fails"));
}

fn write_canonical(out: &mut String, value: &Value) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => out.push_str(&n.to_string()),
        Value::String(s) => write_json_string(out, s),
        Value::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                write_canonical(out, item);
            }
            out.push(']');
        }
        Value::Object(map) => {
            out.push('{');
            for (index, key) in ordered_keys(map).into_iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                write_json_string(out, key);
                out.push(':');
                write_canonical(out, &map[key]);
            }
            out.push('}');
        }
    }
}

pub fn canonical_json(value: &Value) -> String {
    let mut out = String::new();
    write_canonical(&mut out, value);
    out
}

pub fn hash_state(value: &Value) -> String {
    let serialized = canonical_json(value);
    hex::encode(Sha256::digest(serialized.as_bytes()))
}
