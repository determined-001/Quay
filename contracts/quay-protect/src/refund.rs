//! `refund` entry-point logic for `quay-protect` (issue 9.7 / #629).
//!

use crate::{QuayProtect, QuayProtectArgs, QuayProtectClient};
use soroban_sdk::{contractimpl, token, BytesN, Env};

use crate::errors::Error;
use crate::events::Refunded;
use crate::storage;
use crate::types::OrderState;

/// Refunds `amount` of the configured token back to the stored paying buyer.
///
/// Takes no destination address parameter: a seller (or anyone holding the
/// seller's key) can only return held money to `order.buyer`.
///
/// Honest limit: if the buyer has removed their USDC trustline (or the issuer
/// has frozen it), the token transfer fails, the entire call reverts, and the
/// funds remain held until the buyer can receive USDC again. The contract never
/// redirects refunds to an alternative address.
pub fn execute(env: Env, order_id: BytesN<32>, amount: i128) -> Result<(), Error> {
    let mut order = storage::load_order(&env, &order_id).ok_or(Error::OrderNotFound)?;
    order.seller.require_auth();

    if !matches!(order.state, OrderState::Held | OrderState::Accepted) {
        return Err(Error::OrderClosed);
    }
    if amount <= 0 {
        return Err(Error::InvalidAmount);
    }
    if amount > order.remaining {
        return Err(Error::RefundExceedsRemaining);
    }

    order.remaining = order.remaining.checked_sub(amount).ok_or(Error::Overflow)?;
    if order.remaining == 0 {
        order.state = OrderState::Refunded;
    }
    // Save state before transferring tokens out of the contract.
    storage::save_order(&env, &order_id, &order);

    let config = storage::load_config(&env);
    token::TokenClient::new(&env, &config.token).transfer(
        &env.current_contract_address(),
        &order.buyer,
        &amount,
    );

    Refunded {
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
    /// The seller returns all or part of the held money to the paying wallet.
    pub fn refund(env: Env, order_id: BytesN<32>, amount: i128) -> Result<(), Error> {
        execute(env, order_id, amount)
    }
}
