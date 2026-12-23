//! `confirm` entry-point logic for `quay-protect` (issue 9.9 / #631).
//!
//! Drafted ahead of #625 (`Cargo.toml`, `src/lib.rs`, `src/storage.rs`), #627
//! (`pay`), #628 (`accept`), and #636 (`Error`, draft PR #789) merging on
//! `dev`. Once those land, call `confirm::execute(...)` from
//! `QuayProtect::confirm(env, order_id)` in `src/lib.rs` (and emit
//! `events::Confirmed` in #633).

use soroban_sdk::{token, BytesN, Env};

use crate::errors::Error;
use crate::storage::{self, OrderState};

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

    let config = storage::load_config(&env)?;
    token::TokenClient::new(&env, &config.token).transfer(
        &env.current_contract_address(),
        &order.seller,
        &amount,
    );

    Ok(())
}
