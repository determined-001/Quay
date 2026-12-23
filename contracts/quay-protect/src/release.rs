//! `release`: after the release window, the remaining money goes to the seller (9.10).

use crate::{QuayProtect, QuayProtectArgs, QuayProtectClient};
use soroban_sdk::{contractimpl, token, BytesN, Env};

use crate::errors::Error;
use crate::events::Released;
use crate::storage;
use crate::types::OrderState;

/// Pays what is left of an accepted order to its seller once `release_at` has passed.
///
/// Needs no authorization and takes no address: the only destination is the stored
/// seller, so it does not matter who calls it.
pub fn execute(env: Env, order_id: BytesN<32>) -> Result<(), Error> {
    let mut order = storage::load_order(&env, &order_id).ok_or(Error::OrderNotFound)?;
    if order.state != OrderState::Accepted {
        return Err(Error::NotAccepted);
    }
    let release_at = order.release_at.ok_or(Error::NotAccepted)?;
    if env.ledger().timestamp() < release_at {
        return Err(Error::ReleaseNotDue);
    }

    let amount = order.remaining;
    order.remaining = 0;
    order.state = OrderState::Released;
    // State is saved before the token call.
    storage::save_order(&env, &order_id, &order);

    let config = storage::load_config(&env);
    token::TokenClient::new(&env, &config.token).transfer(
        &env.current_contract_address(),
        &order.seller,
        &amount,
    );

    Released {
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
    /// Pays an accepted order to its seller after the release window. Anyone may call it.
    pub fn release(env: Env, order_id: BytesN<32>) -> Result<(), Error> {
        execute(env, order_id)
    }
}
