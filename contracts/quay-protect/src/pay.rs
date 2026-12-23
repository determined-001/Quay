//! `pay` entry-point logic for `quay-protect` (issue 9.5 / #627).
//!

use crate::{QuayProtect, QuayProtectArgs, QuayProtectClient};
use soroban_sdk::{contractimpl, token, Address, BytesN, Env};

use crate::errors::Error;
use crate::events::Paid;
use crate::storage;
use crate::types::{Order, OrderState};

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

    let config = storage::load_config(&env);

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

    Paid {
        seller: order.seller.clone(),
        order_id,
        buyer: order.buyer.clone(),
        amount,
        remaining: order.remaining,
        accept_deadline,
    }
    .publish(&env);
    Ok(())
}

#[contractimpl]
impl QuayProtect {
    /// Moves the buyer's money into protection for one new order. The buyer signs.
    pub fn pay(
        env: Env,
        buyer: Address,
        seller: Address,
        order_id: BytesN<32>,
        amount: i128,
        accept_secs: u64,
        release_secs: u64,
    ) -> Result<(), Error> {
        execute(
            env,
            buyer,
            seller,
            order_id,
            amount,
            accept_secs,
            release_secs,
        )
    }
}
