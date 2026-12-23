//! `pay` entry-point logic for `quay-protect` (issue 9.5 / #627).
//!
//! Drafted ahead of #625 (`Cargo.toml`, `src/lib.rs`, `src/storage.rs`), #626
//! (`Config`), and #636 (`Error`, draft PR #789) merging on `dev`.
//! Once those land, call `pay::execute(...)` from `QuayProtect::pay(...)` in
//! `src/lib.rs` (and wire `events::Paid` in #633 and TTL extension in #635).

use soroban_sdk::{token, Address, BytesN, Env};

use crate::errors::Error;
use crate::storage::{self, Order, OrderState};

/// Moves `amount` of the configured token from `buyer` into protection for one
/// new order.
///
/// Order IDs are first come, first served: the contract cannot know who "owns"
/// an order ID, so the first valid `pay` wins and any subsequent `pay` with the
/// same `order_id` fails with `Error::OrderExists` without overwriting.
pub fn execute(
    env: Env,
    buyer: Address,
    seller: Address,
    order_id: BytesN<32>,
    amount: i128,
    accept_secs: u64,
    release_secs: u64,
) -> Result<(), Error> {
    buyer.require_auth();

    let config = storage::load_config(&env)?;

    if amount <= 0 {
        return Err(Error::InvalidAmount);
    }
    if amount > config.max_amount {
        return Err(Error::AmountAboveCap);
    }
    if accept_secs < config.min_accept_secs || accept_secs > config.max_accept_secs {
        return Err(Error::AcceptWindowOutOfBounds);
    }
    if release_secs < config.min_release_secs || release_secs > config.max_release_secs {
        return Err(Error::ReleaseWindowOutOfBounds);
    }

    let contract_addr = env.current_contract_address();
    if buyer == seller || buyer == contract_addr || seller == contract_addr {
        return Err(Error::SelfPayment);
    }

    if storage::has_order(&env, &order_id) {
        return Err(Error::OrderExists);
    }

    let now = env.ledger().timestamp();
    let accept_deadline = now.checked_add(accept_secs).ok_or(Error::Overflow)?;

    let order = Order {
        buyer: buyer.clone(),
        seller,
        amount,
        remaining: amount,
        state: OrderState::Held,
        created_at: now,
        accept_deadline,
        release_secs,
        release_at: None,
    };
    storage::save_order(&env, &order_id, &order);

    token::TokenClient::new(&env, &config.token).transfer(&buyer, &contract_addr, &amount);

    Ok(())
}
