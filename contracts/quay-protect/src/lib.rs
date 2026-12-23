//! `quay-protect`: holds a buyer's USDC until it goes to one of two places fixed at
//! payment time, the stored seller or the stored buyer.
//!
//! Hard rules: no admin, no owner, no upgrade, no pause, no sweep. No key can move
//! held money anywhere else.
#![no_std]
#![cfg_attr(not(test), deny(clippy::unwrap_used, clippy::expect_used))]

use soroban_sdk::{contract, contractimpl};

mod errors;
mod storage;
mod types;

pub use errors::Error;
pub use types::{Config, Order, OrderState};

#[contract]
pub struct QuayProtect;

#[contractimpl]
impl QuayProtect {}

#[cfg(test)]
mod test;
