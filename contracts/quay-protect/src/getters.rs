//! Read-only getter logic for `quay-protect` (issue 9.12 / #634).
//!

use crate::{QuayProtect, QuayProtectArgs, QuayProtectClient};
use soroban_sdk::{contractimpl, BytesN, Env};

use crate::errors::Error;
use crate::storage;
use crate::types::{Config, Order};

/// Returns the stored order for `order_id`, or `Error::OrderNotFound` if absent.
pub fn get_order(env: &Env, order_id: &BytesN<32>) -> Result<Order, Error> {
    storage::load_order(env, order_id).ok_or(Error::OrderNotFound)
}

/// Returns the immutable configuration set once in the contract constructor.
pub fn config(env: &Env) -> Config {
    storage::load_config(env)
}

#[contractimpl]
impl QuayProtect {
    /// Reads one order. Anyone may call it.
    pub fn get_order(env: Env, order_id: BytesN<32>) -> Result<Order, Error> {
        get_order(&env, &order_id)
    }

    /// The settings fixed at deployment. Anyone may call it.
    pub fn config(env: Env) -> Config {
        config(&env)
    }
}
