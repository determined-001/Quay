//! `accept`: the seller commits to delivering a held order (9.6).

use crate::{QuayProtect, QuayProtectArgs, QuayProtectClient};
use soroban_sdk::{contractimpl, BytesN, Env};

use crate::errors::Error;
use crate::events::Accepted;
use crate::storage;
use crate::types::OrderState;

/// Moves a `Held` order to `Accepted` and starts its release window.
///
/// The deadline is inclusive: accepting at exactly `accept_deadline` works, and
/// `reclaim` needs `now > accept_deadline`, so both can never succeed at once.
pub fn execute(env: Env, order_id: BytesN<32>) -> Result<(), Error> {
    let mut order = storage::load_order(&env, &order_id).ok_or(Error::OrderNotFound)?;
    // The seller comes from storage, so nobody can accept on their behalf.
    order.seller.require_auth();

    if order.state != OrderState::Held {
        return Err(Error::NotHeld);
    }
    let now = env.ledger().timestamp();
    if now > order.accept_deadline {
        return Err(Error::AcceptDeadlinePassed);
    }

    order.state = OrderState::Accepted;
    let release_at = now.checked_add(order.release_secs).ok_or(Error::Overflow)?;
    order.release_at = Some(release_at);
    storage::save_order(&env, &order_id, &order);

    Accepted {
        seller: order.seller.clone(),
        order_id,
        buyer: order.buyer.clone(),
        amount: 0,
        remaining: order.remaining,
        release_at,
    }
    .publish(&env);
    Ok(())
}

#[contractimpl]
impl QuayProtect {
    /// The seller commits to a held order. The seller signs.
    pub fn accept(env: Env, order_id: BytesN<32>) -> Result<(), Error> {
        execute(env, order_id)
    }
}
