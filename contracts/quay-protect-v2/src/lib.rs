//! `quay-protect-v2`: holds a buyer's USDC until it goes to the seller or back to the buyer, whose
//! refund address may be on another chain.
//!
//! What it adds to `quay-protect`:
//! - The buyer is named by a refund address, not by whoever paid. That address may be an EVM wallet:
//!   its refunds leave through Circle's CCTP, and it confirms or disputes with a signature.
//! - Money can arrive from another chain already protected. [`QuayProtectV2::register`] stores the
//!   terms and returns a ticket; [`QuayProtectV2::deposit`] opens the order when the money lands.
//! - An optional referee, agreed before payment, who can only split a disputed order between its
//!   buyer and its seller, and only after the buyer has asked.
//!
//! Hard rules, unchanged: no admin, no owner, no upgrade, no pause, no sweep.
#![no_std]
#![cfg_attr(
    not(test),
    deny(
        clippy::unwrap_used,
        clippy::expect_used,
        clippy::arithmetic_side_effects
    )
)]

use soroban_sdk::{
    contract, contractimpl, panic_with_error, token::TokenClient, xdr::ToXdr, Address, Bytes,
    BytesN, Env, Vec,
};

mod buyer;
mod errors;
mod events;
mod money;
mod storage;
#[cfg(test)]
mod test;
mod types;

use buyer::Ask;
pub use errors::Error;
pub use types::{Config, Order, OrderState, RefundTo, Terms};

/// Nobody's money is held longer than this, all windows together.
pub const MAX_TOTAL_SECS: u64 = 28 * 86_400;

/// Ids that start like this belong to stray payments. If anyone could pay into one, they could
/// block a stray payment from landing, and money from another chain would be stuck.
const STRAY_PREFIX: [u8; 8] = [0; 8];

#[contract]
pub struct QuayProtectV2;

#[contractimpl]
impl QuayProtectV2 {
    /// Runs exactly once, at deployment. These settings can never change.
    pub fn __constructor(env: Env, config: Config) {
        let total = config
            .max_accept_secs
            .checked_add(config.max_release_secs)
            .and_then(|t| t.checked_add(config.referee_secs));
        let this = env.current_contract_address();
        let valid = config.max_amount > 0
            && config.max_amount <= i64::MAX as i128
            && config.min_accept_secs > 0
            && config.min_accept_secs <= config.max_accept_secs
            && config.min_release_secs > 0
            && config.min_release_secs <= config.max_release_secs
            && config.referee_secs > 0
            && total.is_some_and(|t| t <= MAX_TOTAL_SECS)
            && config.token != this
            && config.messenger != this
            && config.token != config.messenger;
        if !valid {
            panic_with_error!(&env, Error::InvalidConfig);
        }
        storage::save_config(&env, &config);
    }

    /// Pays for an order from a Stellar account. The payer signs, and need not be the buyer.
    pub fn pay(env: Env, payer: Address, terms: Terms) -> Result<(), Error> {
        payer.require_auth();
        check_terms(&env, &terms)?;
        if payer == terms.seller || payer == env.current_contract_address() {
            return Err(Error::SelfPayment);
        }
        if storage::has_order(&env, &terms.order_id) {
            return Err(Error::OrderExists);
        }
        open(&env, &payer, &terms)?;
        pull(&env, &payer, terms.amount);
        Ok(())
    }

    /// Stores terms for a payment from another chain and returns their ticket. Anyone may call it.
    ///
    /// The ticket is a hash of the terms, so nobody can register different terms under it. The
    /// buyer signs it on their own chain, as `min_shares` of an arrival hook that names this
    /// contract as both adapter and beneficiary. Register first: an arrival whose terms are not
    /// here fails, unused, until they are.
    ///
    /// The arrival contract sends plain USDC to the beneficiary when an amount is over its own
    /// `max_action`, and plain USDC sent here is lost. So this contract's `max_amount` must never
    /// be above that, and a buyer's page must burn exactly the agreed amount plus the arrival fee.
    pub fn register(env: Env, terms: Terms) -> Result<i128, Error> {
        check_terms(&env, &terms)?;
        let ticket = ticket_of(&env, &terms);
        storage::save_terms(&env, ticket, &terms);
        Ok(ticket)
    }

    /// The arrival adapter call: pulls `amount` from `from` and opens the order registered under
    /// `min_shares`. Returns the ticket, which is what the caller checks for.
    ///
    /// Money from another chain cannot be refused, only stranded. So if it cannot open the order
    /// (wrong amount, or the order id is taken) it is kept as an order of its own that the seller
    /// can never accept and anyone can send back to the buyer at once.
    pub fn deposit(
        env: Env,
        from: Address,
        beneficiary: Address,
        amount: i128,
        min_shares: i128,
    ) -> Result<i128, Error> {
        // Who gets the money is in the terms.
        let _ = beneficiary;
        from.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let terms = storage::terms(&env, min_shares)?;
        if amount == terms.amount && !storage::has_order(&env, &terms.order_id) {
            open(&env, &from, &terms)?;
        } else {
            open_stray(&env, &terms, amount)?;
        }
        pull(&env, &from, amount);
        Ok(min_shares)
    }

    /// The seller commits to a held order. The seller signs.
    pub fn accept(env: Env, order_id: BytesN<32>) -> Result<(), Error> {
        let mut order = storage::order(&env, &order_id)?;
        order.seller.require_auth();
        if order.state != OrderState::Held {
            return Err(Error::NotHeld);
        }
        let now = env.ledger().timestamp();
        if now > order.accept_deadline {
            return Err(Error::AcceptDeadlinePassed);
        }
        let release_at = now.checked_add(order.release_secs).ok_or(Error::Overflow)?;
        order.state = OrderState::Accepted;
        order.release_at = Some(release_at);
        storage::save_order(&env, &order_id, &order);
        events::Accepted {
            seller: order.seller,
            order_id,
            amount: 0,
            remaining: order.remaining,
            release_at,
        }
        .publish(&env);
        Ok(())
    }

    /// The seller returns all or part of the held money to the buyer. The seller signs.
    pub fn refund(env: Env, order_id: BytesN<32>, amount: i128) -> Result<(), Error> {
        let mut order = storage::order(&env, &order_id)?;
        order.seller.require_auth();
        if !matches!(
            order.state,
            OrderState::Held | OrderState::Accepted | OrderState::Disputed
        ) {
            return Err(Error::OrderClosed);
        }
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if amount > order.remaining {
            return Err(Error::RefundExceedsRemaining);
        }
        // A stray payment may hold a rest that cannot cross chains; giving all of it back is fine.
        if amount != order.remaining && !money::sendable(&order.refund_to, amount) {
            return Err(Error::InvalidAmount);
        }
        order.remaining = order.remaining.checked_sub(amount).ok_or(Error::Overflow)?;
        if order.remaining == 0 {
            order.state = OrderState::Refunded;
        }
        storage::save_order(&env, &order_id, &order);
        money::pay_buyer(&env, &order, amount)?;
        events::Refunded {
            seller: order.seller,
            order_id,
            amount,
            remaining: order.remaining,
        }
        .publish(&env);
        Ok(())
    }

    /// Returns an unaccepted order to its buyer after the accept deadline. Anyone may call it.
    pub fn reclaim(env: Env, order_id: BytesN<32>) -> Result<(), Error> {
        let mut order = storage::order(&env, &order_id)?;
        if order.state != OrderState::Held {
            return Err(Error::NotHeld);
        }
        if env.ledger().timestamp() <= order.accept_deadline {
            return Err(Error::AcceptDeadlineNotPassed);
        }
        let amount = close(&env, &order_id, &mut order, OrderState::Reclaimed);
        money::pay_buyer(&env, &order, amount)?;
        events::Reclaimed {
            seller: order.seller,
            order_id,
            amount,
            remaining: 0,
        }
        .publish(&env);
        Ok(())
    }

    /// The buyer pays the seller early. A buyer on Stellar signs.
    pub fn confirm(env: Env, order_id: BytesN<32>) -> Result<(), Error> {
        let order = storage::order(&env, &order_id)?;
        buyer::require_stellar(&order)?;
        confirmed(&env, order_id, order)
    }

    /// The same for a buyer with an EVM wallet, who signs [`Self::confirm_message`]. Anyone may
    /// submit it.
    pub fn confirm_evm(
        env: Env,
        order_id: BytesN<32>,
        signature: BytesN<64>,
        recovery_id: u32,
    ) -> Result<(), Error> {
        let order = storage::order(&env, &order_id)?;
        buyer::require_evm(
            &env,
            &order,
            &order_id,
            Ask::Confirm,
            &signature,
            recovery_id,
        )?;
        confirmed(&env, order_id, order)
    }

    /// The buyer asks the referee to rule, which stops the release. A buyer on Stellar signs.
    pub fn dispute(env: Env, order_id: BytesN<32>) -> Result<(), Error> {
        let order = storage::order(&env, &order_id)?;
        buyer::require_stellar(&order)?;
        disputed(&env, order_id, order)
    }

    /// The same for a buyer with an EVM wallet, who signs [`Self::dispute_message`].
    pub fn dispute_evm(
        env: Env,
        order_id: BytesN<32>,
        signature: BytesN<64>,
        recovery_id: u32,
    ) -> Result<(), Error> {
        let order = storage::order(&env, &order_id)?;
        buyer::require_evm(
            &env,
            &order,
            &order_id,
            Ask::Dispute,
            &signature,
            recovery_id,
        )?;
        disputed(&env, order_id, order)
    }

    /// The referee ends a dispute: `to_buyer` goes back, the rest goes to the seller. The referee
    /// signs, and can send money nowhere else.
    pub fn resolve(env: Env, order_id: BytesN<32>, to_buyer: i128) -> Result<(), Error> {
        let mut order = storage::order(&env, &order_id)?;
        order
            .referee
            .as_ref()
            .ok_or(Error::NoReferee)?
            .require_auth();
        if order.state != OrderState::Disputed {
            return Err(Error::NotDisputed);
        }
        let resolve_by = order.resolve_by.ok_or(Error::NotDisputed)?;
        if env.ledger().timestamp() > resolve_by {
            return Err(Error::RulingTooLate);
        }
        if to_buyer < 0 || !money::sendable(&order.refund_to, to_buyer) {
            return Err(Error::InvalidAmount);
        }
        if to_buyer > order.remaining {
            return Err(Error::RefundExceedsRemaining);
        }
        let held = close(&env, &order_id, &mut order, OrderState::Resolved);
        let to_seller = held.checked_sub(to_buyer).ok_or(Error::Overflow)?;
        if to_buyer > 0 {
            money::pay_buyer(&env, &order, to_buyer)?;
        }
        if to_seller > 0 {
            money::pay_seller(&env, &order, to_seller);
        }
        events::Resolved {
            seller: order.seller,
            order_id,
            amount: to_buyer,
            remaining: 0,
            to_seller,
        }
        .publish(&env);
        Ok(())
    }

    /// Pays the seller once the release window has ended, or once a referee has let a dispute run
    /// out of time. Anyone may call it.
    pub fn release(env: Env, order_id: BytesN<32>) -> Result<(), Error> {
        let mut order = storage::order(&env, &order_id)?;
        let now = env.ledger().timestamp();
        let due = match order.state {
            OrderState::Accepted => order.release_at.is_some_and(|at| now >= at),
            OrderState::Disputed => order.resolve_by.is_some_and(|by| now > by),
            _ => return Err(Error::NotAccepted),
        };
        if !due {
            return Err(Error::ReleaseNotDue);
        }
        let amount = close(&env, &order_id, &mut order, OrderState::Released);
        money::pay_seller(&env, &order, amount);
        events::Released {
            seller: order.seller,
            order_id,
            amount,
            remaining: 0,
        }
        .publish(&env);
        Ok(())
    }

    pub fn get_order(env: Env, order_id: BytesN<32>) -> Result<Order, Error> {
        storage::order(&env, &order_id)
    }

    /// The terms behind a ticket, so a buyer can check them before paying.
    pub fn get_terms(env: Env, ticket: i128) -> Result<Terms, Error> {
        storage::terms(&env, ticket)
    }

    pub fn confirm_message(env: Env, order_id: BytesN<32>) -> Bytes {
        buyer::message(&env, &order_id, Ask::Confirm)
    }

    pub fn dispute_message(env: Env, order_id: BytesN<32>) -> Bytes {
        buyer::message(&env, &order_id, Ask::Dispute)
    }

    pub fn config(env: Env) -> Config {
        storage::config(&env)
    }
}

fn check_terms(env: &Env, terms: &Terms) -> Result<(), Error> {
    let config = storage::config(env);
    if terms.order_id.to_array().starts_with(&STRAY_PREFIX) {
        return Err(Error::ReservedOrderId);
    }
    if terms.amount <= 0 || !money::sendable(&terms.refund_to, terms.amount) {
        return Err(Error::InvalidAmount);
    }
    if terms.amount > config.max_amount {
        return Err(Error::AmountAboveCap);
    }
    if terms.accept_secs < config.min_accept_secs || terms.accept_secs > config.max_accept_secs {
        return Err(Error::AcceptWindowOutOfBounds);
    }
    if terms.release_secs < config.min_release_secs || terms.release_secs > config.max_release_secs
    {
        return Err(Error::ReleaseWindowOutOfBounds);
    }

    let this = env.current_contract_address();
    let mut parties = Vec::from_array(env, [this, terms.seller.clone()]);
    if let Some(referee) = &terms.referee {
        parties.push_back(referee.clone());
    }
    match &terms.refund_to {
        RefundTo::Stellar(buyer) => parties.push_back(buyer.clone()),
        RefundTo::Cctp(domain, recipient) => {
            let bytes = recipient.to_array();
            let (padding, address) = bytes.split_at(12);
            if !config.domains.contains(domain)
                || padding.iter().any(|b| *b != 0)
                || address.iter().all(|b| *b == 0)
            {
                return Err(Error::BadRefundAddress);
            }
        }
    }
    while let Some(party) = parties.pop_back() {
        if parties.contains(&party) {
            return Err(Error::SelfPayment);
        }
    }
    Ok(())
}

/// The first 127 bits of the hash of the terms: a positive number that fits in `min_shares`.
fn ticket_of(env: &Env, terms: &Terms) -> i128 {
    let hash = env.crypto().sha256(&terms.clone().to_xdr(env)).to_array();
    let mut head = [0u8; 16];
    for (to, from) in head.iter_mut().zip(hash) {
        *to = from;
    }
    // Never zero: the arrival contract does not accept a deposit that reports zero.
    (i128::from_be_bytes(head) & i128::MAX).max(1)
}

fn open(env: &Env, payer: &Address, terms: &Terms) -> Result<(), Error> {
    let now = env.ledger().timestamp();
    let accept_deadline = now.checked_add(terms.accept_secs).ok_or(Error::Overflow)?;
    save_new(env, &terms.order_id, terms, terms.amount, accept_deadline);
    events::Paid {
        seller: terms.seller.clone(),
        order_id: terms.order_id.clone(),
        amount: terms.amount,
        remaining: terms.amount,
        payer: payer.clone(),
        refund_to: terms.refund_to.clone(),
        accept_deadline,
    }
    .publish(env);
    Ok(())
}

fn open_stray(env: &Env, terms: &Terms, amount: i128) -> Result<(), Error> {
    let number = storage::next_stray(env, &terms.order_id)?;
    let mut seed = Bytes::from(terms.order_id.clone());
    seed.extend_from_slice(&number.to_be_bytes());
    let mut id = env.crypto().sha256(&seed).to_array();
    for (byte, zero) in id.iter_mut().zip(STRAY_PREFIX) {
        *byte = zero;
    }
    let id = BytesN::from_array(env, &id);

    // Already past: `accept` is refused and `reclaim` works in this same ledger.
    let past = env
        .ledger()
        .timestamp()
        .checked_sub(1)
        .ok_or(Error::Overflow)?;
    save_new(env, &id, terms, amount, past);
    events::Strayed {
        seller: terms.seller.clone(),
        order_id: id,
        amount,
        remaining: amount,
        for_order: terms.order_id.clone(),
        refund_to: terms.refund_to.clone(),
    }
    .publish(env);
    Ok(())
}

fn save_new(env: &Env, id: &BytesN<32>, terms: &Terms, amount: i128, accept_deadline: u64) {
    storage::save_order(
        env,
        id,
        &Order {
            seller: terms.seller.clone(),
            refund_to: terms.refund_to.clone(),
            referee: terms.referee.clone(),
            amount,
            remaining: amount,
            state: OrderState::Held,
            created_at: env.ledger().timestamp(),
            accept_deadline,
            release_secs: terms.release_secs,
            release_at: None,
            resolve_by: None,
        },
    );
}

fn pull(env: &Env, from: &Address, amount: i128) {
    let token = storage::config(env).token;
    TokenClient::new(env, &token).transfer(from, &env.current_contract_address(), &amount);
}

/// Empties the order and saves it, before any money moves. Returns what it held.
fn close(env: &Env, id: &BytesN<32>, order: &mut Order, state: OrderState) -> i128 {
    let held = order.remaining;
    order.remaining = 0;
    order.state = state;
    storage::save_order(env, id, order);
    held
}

fn confirmed(env: &Env, order_id: BytesN<32>, mut order: Order) -> Result<(), Error> {
    if !matches!(order.state, OrderState::Accepted | OrderState::Disputed) {
        return Err(Error::NotAccepted);
    }
    let amount = close(env, &order_id, &mut order, OrderState::Released);
    money::pay_seller(env, &order, amount);
    events::Confirmed {
        seller: order.seller,
        order_id,
        amount,
        remaining: 0,
    }
    .publish(env);
    Ok(())
}

fn disputed(env: &Env, order_id: BytesN<32>, mut order: Order) -> Result<(), Error> {
    if order.referee.is_none() {
        return Err(Error::NoReferee);
    }
    if order.state != OrderState::Accepted {
        return Err(Error::NotAccepted);
    }
    let now = env.ledger().timestamp();
    let release_at = order.release_at.ok_or(Error::NotAccepted)?;
    // `release` works from `release_at` on, so the two can never both succeed.
    if now >= release_at {
        return Err(Error::DisputeTooLate);
    }
    // Never before `release_at`: a silent referee must not get the seller paid sooner than if the
    // buyer had said nothing.
    let resolve_by = now
        .checked_add(storage::config(env).referee_secs)
        .ok_or(Error::Overflow)?
        .max(release_at);
    order.state = OrderState::Disputed;
    order.resolve_by = Some(resolve_by);
    storage::save_order(env, &order_id, &order);
    events::Disputed {
        seller: order.seller,
        order_id,
        amount: 0,
        remaining: order.remaining,
        resolve_by,
    }
    .publish(env);
    Ok(())
}
