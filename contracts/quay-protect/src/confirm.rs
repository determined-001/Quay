//! `confirm` entry-point logic for `quay-protect` (issue 9.9 / #631).
//!

use crate::{QuayProtect, QuayProtectArgs, QuayProtectClient};
use soroban_sdk::{contractimpl, token, BytesN, Env};

use crate::errors::Error;
use crate::events::Confirmed;
use crate::storage;
use crate::types::OrderState;

/// Allows the stored buyer to release an `Accepted` order early to the stored
/// seller (works both before and after `release_at`).
///
/// Requires `order.buyer.require_auth()`. A `Held` order cannot be confirmed:
/// the seller must accept first.
pub fn execute(env: Env, order_id: BytesN<32>) -> Result<(), Error> {
    let mut order = storage::load_order(&env, &order_id).ok_or(Error::OrderNotFound)?;
    order.buyer.require_auth();

    if order.state != OrderState::Accepted {
        return Err(Error::NotAccepted);
    }

    let amount = order.remaining;
    order.remaining = 0;
    order.state = OrderState::Released;
    storage::save_order(&env, &order_id, &order);

    let config = storage::load_config(&env);
    token::TokenClient::new(&env, &config.token).transfer(
        &env.current_contract_address(),
        &order.seller,
        &amount,
    );

    Confirmed {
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
    /// The buyer releases an accepted order to the seller early.
    pub fn confirm(env: Env, order_id: BytesN<32>) -> Result<(), Error> {
        execute(env, order_id)
    }
}
