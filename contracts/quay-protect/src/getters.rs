//! Read-only getter logic for `quay-protect` (issue 9.12 / #634).
//!
//! Drafted ahead of #625 (`Cargo.toml`, `src/lib.rs`, `src/types.rs`,
//! `src/storage.rs`), #626 (`Config`), #627 (`pay`), and #636 (`Error`).
//! Neither getter calls `require_auth`, writes storage, extends TTL, or emits
//! any event.

use soroban_sdk::{BytesN, Env};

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
