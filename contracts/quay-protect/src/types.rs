use soroban_sdk::{contracttype, Address, BytesN};

/// Settings fixed when the contract is created. There is no setter.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub token: Address,
    pub max_amount: i128,
    pub min_accept_secs: u64,
    pub max_accept_secs: u64,
    pub min_release_secs: u64,
    pub max_release_secs: u64,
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
