//! Holds a buyer's USDC until it goes to one of two places fixed at payment time: the stored
//! seller or the stored buyer. No admin, no upgrade, no pause, no sweep.
//!
//! Only `release` is implemented here; the other entry points arrive with their own issues.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, token, Address, BytesN, Env,
};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub token: Address,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum OrderState {
    Held = 0,
    Accepted = 1,
    Refunded = 2,
    Reclaimed = 3,
    Released = 4,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Order {
    pub buyer: Address,
    pub seller: Address,
    pub amount: i128,
    pub remaining: i128,
    pub state: OrderState,
    pub created_at: u64,
    pub accept_deadline: u64,
    pub release_secs: u64,
    pub release_at: Option<u64>,
}

#[contracttype]
pub enum DataKey {
    Config,
    Order(BytesN<32>),
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    OrderNotFound = 1,
    NotAccepted = 2,
    ReleaseNotDue = 3,
}

#[contract]
pub struct QuayProtect;

#[contractimpl]
impl QuayProtect {
    /// Pays what is left of an accepted order to its seller once `release_at` has passed.
    ///
    /// Needs no authorization and takes no address: the only destination is the stored seller,
    /// so it does not matter who calls it.
    pub fn release(env: Env, order_id: BytesN<32>) -> Result<(), Error> {
        let key = DataKey::Order(order_id);
        let mut order: Order = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::OrderNotFound)?;
        if order.state != OrderState::Accepted {
            return Err(Error::NotAccepted);
        }
        let release_at = order.release_at.ok_or(Error::NotAccepted)?;
        if env.ledger().timestamp() < release_at {
            return Err(Error::ReleaseNotDue);
        }
        let config: Config = env
            .storage()
            .instance()
            .get(&DataKey::Config)
            .ok_or(Error::OrderNotFound)?;

        let amount = order.remaining;
        order.remaining = 0;
        order.state = OrderState::Released;
        // State is saved before the token call.
        env.storage().persistent().set(&key, &order);
        token::TokenClient::new(&env, &config.token).transfer(
            &env.current_contract_address(),
            &order.seller,
            &amount,
        );
        Ok(())
    }
}

#[cfg(test)]
mod test;
