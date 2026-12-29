use crate::model::BasePowerSetter;

pub fn stored_base_power(setters: Option<&[BasePowerSetter]>, turn: u32) -> Option<i64> {
    let mut highest: Option<i64> = None;
    for setter in setters.unwrap_or(&[]) {
        if setter.expires_at_turn < turn {
            continue;
        }
        if highest.map(|h| setter.value > h).unwrap_or(true) {
            highest = Some(setter.value);
        }
    }
    highest
}

fn outlasts(a: &BasePowerSetter, b: &BasePowerSetter) -> bool {
    if a.expires_at_turn != b.expires_at_turn {
        return a.expires_at_turn > b.expires_at_turn;
    }
    !a.battle_scoped.unwrap_or(false) || b.battle_scoped.unwrap_or(false)
}

pub fn with_base_power_setter(
    setters: Option<&[BasePowerSetter]>,
    added: BasePowerSetter,
    turn: u32,
) -> Vec<BasePowerSetter> {
    let mut live: Vec<BasePowerSetter> = setters
        .unwrap_or(&[])
        .iter()
        .cloned()
        .chain(std::iter::once(added))
        .filter(|setter| setter.expires_at_turn >= turn)
        .collect();
    let snapshot = live.clone();
    live = snapshot
        .iter()
        .enumerate()
        .filter(|(index, setter)| {
            !snapshot.iter().enumerate().any(|(other_index, other)| {
                other_index != *index
                    && other.value >= setter.value
                    && outlasts(other, setter)
                    && !(other_index > *index
                        && other.value == setter.value
                        && outlasts(setter, other))
            })
        })
        .map(|(_, setter)| setter.clone())
        .collect();
    live
}

pub fn without_base_power_setters<F>(
    setters: Option<Vec<BasePowerSetter>>,
    mut drop: F,
) -> Option<Vec<BasePowerSetter>>
where
    F: FnMut(&BasePowerSetter) -> bool,
{
    let kept: Vec<BasePowerSetter> = setters?
        .into_iter()
        .filter(|setter| !drop(setter))
        .collect();
    if kept.is_empty() {
        None
    } else {
        Some(kept)
    }
}
