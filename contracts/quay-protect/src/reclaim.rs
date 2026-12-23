//! `reclaim` entry-point logic for `quay-protect` (issue 9.8 / #630).
//!

use crate::{QuayProtect, QuayProtectArgs, QuayProtectClient};
use soroban_sdk::{contractimpl, token, BytesN, Env};

use crate::errors::Error;
use crate::events::Reclaimed;
use crate::storage;
use crate::types::OrderState;

/// Returns any remaining funds of an unaccepted order back to the stored buyer
/// once the accept deadline has strictly passed (`now > accept_deadline`).
///
/// Requires **no authorization** and takes **no address argument**: the only
/// destination is `order.buyer` read from storage, so anyone willing to pay the
/// transaction fee may call it.
///
/// Honest limit: if the buyer has removed their USDC trustline (or the issuer
/// has frozen it), the token transfer fails, the entire call reverts, and the
/// funds remain held until the buyer can receive USDC again.
pub fn execute(env: Env, order_id: BytesN<32>) -> Result<(), Error> {
    let mut order = storage::load_order(&env, &order_id).ok_or(Error::OrderNotFound)?;

    if order.state != OrderState::Held {
        return Err(Error::NotHeld);
    }

    let now = env.ledger().timestamp();
    // Strictly greater than `accept_deadline`, matching `accept`'s inclusive `<=`.
    if now <= order.accept_deadline {
        return Err(Error::AcceptDeadlineNotPassed);
    }

    let amount = order.remaining;
    order.remaining = 0;
    order.state = OrderState::Reclaimed;
    storage::save_order(&env, &order_id, &order);

    let config = storage::load_config(&env);
    token::TokenClient::new(&env, &config.token).transfer(
        &env.current_contract_address(),
        &order.buyer,
        &amount,
    );

    Reclaimed {
        seller: order.seller.clone(),
        order_id,
        buyer: order.buyer.clone(),
        amount,
        remaining: order.remaining,
    }
    .publish(&env);
    Ok(())
}

#[contractimpl]
impl QuayProtect {
    /// Returns an unaccepted order to its buyer after the accept deadline. Anyone may call it.
    pub fn reclaim(env: Env, order_id: BytesN<32>) -> Result<(), Error> {
        execute(env, order_id)
    }
}
