use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RngState {
    pub value: i64,
}

pub fn seed_rng(seed: &str) -> RngState {
    let digest = Sha256::digest(seed.as_bytes());
    let value = u32::from_le_bytes([digest[0], digest[1], digest[2], digest[3]]);
    RngState {
        value: (if value == 0 { 1 } else { value }) as i64,
    }
}

pub fn next_int(state: RngState, maximum: u32) -> (RngState, u32) {
    let mut value = state.value as u32;
    value ^= value << 13;
    value ^= value >> 17;
    value ^= value << 5;
    (RngState { value: value as i64 }, value % maximum)
}

pub fn shuffle<T: Clone>(items: &[T], initial_state: RngState) -> (Vec<T>, RngState) {
    let mut shuffled = items.to_vec();
    let mut state = initial_state;
    if shuffled.len() > 1 {
        for index in (1..shuffled.len()).rev() {
            let (next_state, pick) = next_int(state, (index + 1) as u32);
            state = next_state;
            shuffled.swap(index, pick as usize);
        }
    }
    (shuffled, state)
}
