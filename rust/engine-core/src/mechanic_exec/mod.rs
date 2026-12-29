pub mod control;
pub mod don;
pub mod helpers;
pub mod modifiers;
pub mod zones;

use crate::card_db::CardDb;
use crate::mechanic_conditions::SOURCE_BINDING;
use crate::mechanic_dsl::{
    MechanicContext, MechanicEffect, MechanicExecution, MechanicPendingChoice, MechanicProgram,
    MechanicResult,
};
use crate::model::GameState;
use helpers::{flatten, ExecStepContext};
use std::collections::BTreeMap;

pub fn continue_execution(
    state: &mut GameState,
    execution: MechanicExecution,
    db: &CardDb,
) -> MechanicResult {
    let mut ctx = ExecStepContext {
        state,
        execution,
        events: Vec::new(),
        signals: Vec::new(),
        db,
    };
    while !ctx.execution.queue.is_empty() {
        let effect = ctx.execution.queue.remove(0);
        let pending = run_step(effect, &mut ctx);
        if let Some(choice) = pending {
            return MechanicResult {
                pending: Some(choice),
                events: ctx.events,
                signals: ctx.signals,
            };
        }
    }
    MechanicResult {
        pending: None,
        events: ctx.events,
        signals: ctx.signals,
    }
}

pub fn execute_mechanic_program(
    state: &mut GameState,
    context: MechanicContext,
    program: &MechanicProgram,
    db: &CardDb,
    mut initial_bindings: BTreeMap<String, Vec<String>>,
) -> MechanicResult {
    initial_bindings.insert(
        SOURCE_BINDING.to_string(),
        vec![context.source.instance_id.clone()],
    );
    let mut queue = Vec::new();
    flatten(program.effect.clone(), &mut queue);
    continue_execution(
        state,
        MechanicExecution {
            context,
            bindings: initial_bindings,
            queue,
        },
        db,
    )
}

fn run_step(effect: MechanicEffect, ctx: &mut ExecStepContext<'_>) -> Option<MechanicPendingChoice> {
    match effect {
        MechanicEffect::Sequence { .. }
        | MechanicEffect::If { .. }
        | MechanicEffect::Optional { .. }
        | MechanicEffect::Choice { .. }
        | MechanicEffect::Select { .. }
        | MechanicEffect::LookAt { .. }
        | MechanicEffect::DealDamage { .. }
        | MechanicEffect::Choose { .. }
        | MechanicEffect::Draw { .. }
        | MechanicEffect::InstallReplacement { .. }
        | MechanicEffect::ExtraTurn { .. }
        | MechanicEffect::TrashTop { .. }
        | MechanicEffect::SpendOncePerTurn { .. }
        | MechanicEffect::AtEndOfTurnEffect { .. }
        | MechanicEffect::OrderToBottom { .. }
        | MechanicEffect::ShuffleDeck { .. }
        | MechanicEffect::PickFromHand { .. }
        | MechanicEffect::TrashLifeDownTo { .. }
        | MechanicEffect::TrashHandDownTo { .. }
        | MechanicEffect::RevealDeckTop { .. }
        | MechanicEffect::Reveal { .. }
        | MechanicEffect::ActivateEvent { .. }
        | MechanicEffect::ActivateTrigger { .. }
        | MechanicEffect::RememberTarget { .. }
        | MechanicEffect::AtEndOfTurn { .. } => control::handle_control(effect, ctx),

        MechanicEffect::AttachDon { .. }
        | MechanicEffect::GiveRestedDon { .. }
        | MechanicEffect::ReturnDon { .. }
        | MechanicEffect::ReturnDonChoice { .. }
        | MechanicEffect::RestDon { .. }
        | MechanicEffect::ReturnGivenDon { .. }
        | MechanicEffect::ActivateDon { .. }
        | MechanicEffect::AddDonAtEndOfTurn { .. }
        | MechanicEffect::EqualizeDonAtEndOfTurn { .. }
        | MechanicEffect::DeckTopToLifeAtEndOfTurn { .. }
        | MechanicEffect::RestDonAtNextMain { .. }
        | MechanicEffect::HoldDonFromRefresh { .. }
        | MechanicEffect::DiscountNextPlay { .. }
        | MechanicEffect::AddDon { .. }
        | MechanicEffect::ActivateDonAtEndOfTurn { .. } => don::handle_don(effect, ctx),

        MechanicEffect::Play { .. }
        | MechanicEffect::Move { .. }
        | MechanicEffect::KnockOut { .. } => zones::handle_zones(effect, ctx),

        MechanicEffect::RestOpponentCards { .. }
        | MechanicEffect::RestrictPlayer { .. }
        | MechanicEffect::BattlePower { .. }
        | MechanicEffect::CopyPower { .. }
        | MechanicEffect::SetBasePower { .. }
        | MechanicEffect::BindBattleTarget { .. }
        | MechanicEffect::SwapBasePower { .. }
        | MechanicEffect::DisableBlockers {}
        | MechanicEffect::SetLeaderBasePower { .. }
        | MechanicEffect::Restrict { .. }
        | MechanicEffect::Rest { .. }
        | MechanicEffect::GrantAttackActive { .. }
        | MechanicEffect::GrantKeyword { .. }
        | MechanicEffect::RedirectAttack { .. }
        | MechanicEffect::GrantAttribute { .. }
        | MechanicEffect::Negate { .. }
        | MechanicEffect::ModifyPower { .. }
        | MechanicEffect::ModifyCost { .. }
        | MechanicEffect::Update { .. } => modifiers::handle_modifiers(effect, ctx),
    }
}
