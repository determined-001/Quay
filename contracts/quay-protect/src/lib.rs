//! `quay-protect`: holds a buyer's USDC until it goes to one of two places fixed at
//! payment time, the stored seller or the stored buyer.
//!
//! Hard rules: no admin, no owner, no upgrade, no pause, no sweep. No key can move
//! held money anywhere else.
#![no_std]
#![cfg_attr(
    not(test),
    deny(
        clippy::unwrap_used,
        clippy::expect_used,
        clippy::arithmetic_side_effects
    )
)]

use soroban_sdk::{contract, contractimpl, panic_with_error, Address, Env};

mod accept;
mod confirm;
mod errors;
mod events;
mod getters;
mod pay;
mod reclaim;
mod refund;
mod release;
mod storage;
mod types;

pub use errors::Error;
pub use types::{Config, Order, OrderState};

#[contract]
pub struct QuayProtect;

/// The longest accept window plus the longest release window a deployment may allow:
/// nobody's money is held longer than 21 days.
pub const MAX_TOTAL_WINDOW_SECS: u64 = 21 * 86_400;

#[contractimpl]
impl QuayProtect {
    /// Runs exactly once, at deployment. There is deliberately no setter: these
    /// settings can never change.
    pub fn __constructor(
        env: Env,
        token: Address,
        max_amount: i128,
        min_accept_secs: u64,
        max_accept_secs: u64,
        min_release_secs: u64,
        max_release_secs: u64,
    ) {
        let total = max_accept_secs.checked_add(max_release_secs);
        let valid = max_amount > 0
            && max_amount <= i64::MAX as i128
            && min_accept_secs > 0
            && min_accept_secs <= max_accept_secs
            && min_release_secs > 0
            && min_release_secs <= max_release_secs
            && total.is_some_and(|t| t <= MAX_TOTAL_WINDOW_SECS)
            && token != env.current_contract_address();
        if !valid {
            panic_with_error!(&env, Error::InvalidConfig);
        }
        storage::save_config(
            &env,
            &Config {
                token,
                max_amount,
                min_accept_secs,
                max_accept_secs,
                min_release_secs,
                max_release_secs,
            },
        );
    }
}

#[cfg(test)]
mod test;
#[cfg(test)]
extern crate std;
