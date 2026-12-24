use soroban_sdk::{contracttype, Address, BytesN, Vec};

/// Settings fixed when the contract is created. There is no setter.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub token: Address,
    /// Circle's TokenMessengerMinter, which sends refunds to other chains.
    pub messenger: Address,
    /// CCTP domains a refund may go to. All must be EVM chains.
    pub domains: Vec<u32>,
    pub max_amount: i128,
    pub min_accept_secs: u64,
    pub max_accept_secs: u64,
    pub min_release_secs: u64,
    pub max_release_secs: u64,
    /// How long a referee has to rule on a dispute.
    pub referee_secs: u64,
}

/// Where the buyer's money goes back to. Whoever holds this address is the buyer: only they can
/// confirm or dispute.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RefundTo {
    Stellar(Address),
    /// CCTP domain, then an EVM address left-padded to 32 bytes.
    Cctp(u32, BytesN<32>),
}

/// Everything about an order that is agreed before anyone pays.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Terms {
    /// Must not start with eight zero bytes: those ids are kept for stray payments.
    pub order_id: BytesN<32>,
    pub seller: Address,
    pub amount: i128,
    pub accept_secs: u64,
    pub release_secs: u64,
    pub refund_to: RefundTo,
    /// May only split a disputed order between the buyer and the seller.
    pub referee: Option<Address>,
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
    Disputed = 5,
    Resolved = 6,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Order {
    pub seller: Address,
    pub refund_to: RefundTo,
    pub referee: Option<Address>,
    pub amount: i128,
    pub remaining: i128,
    pub state: OrderState,
    pub created_at: u64,
    pub accept_deadline: u64,
    pub release_secs: u64,
    pub release_at: Option<u64>,
    pub resolve_by: Option<u64>,
}

#[contracttype]
pub enum DataKey {
    Config,
    Order(BytesN<32>),
    /// Terms registered for a payment from another chain, by ticket.
    Ticket(i128),
    /// How many payments that could not open an order arrived for this order id.
    Strays(BytesN<32>),
}
