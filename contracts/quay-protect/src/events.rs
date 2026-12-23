//! Contract events emitted by `quay-protect` (issue 9.11 / #633).
//!
//! Every event uses `#[contractevent]` (Protocol 23) with topics
//! `(snake_case_name, seller, order_id)` so Soroban RPC `getEvents` can filter
//! all activity for one seller with `["*", <seller>, "*"]`.
//!
//! | Struct | Topic 0 | Data fields |
//! | --- | --- | --- |
//! | `Paid` | `paid` | `buyer`, `amount`, `remaining`, `accept_deadline` |
//! | `Accepted` | `accepted` | `buyer`, `amount` (always `0`), `remaining`, `release_at` |
//! | `Refunded` | `refunded` | `buyer`, `amount`, `remaining` |
//! | `Reclaimed` | `reclaimed` | `buyer`, `amount`, `remaining` (always `0`) |
//! | `Confirmed` | `confirmed` | `buyer`, `amount`, `remaining` (always `0`) |
//! | `Released` | `released` | `buyer`, `amount`, `remaining` (always `0`) |
//!
//! Every event carries both `amount` (money moved by this action) and
//! `remaining` (amount still held after this action) using the default map data
//! format so off-chain decoders apply events idempotently by setting values
//! rather than adding/subtracting.
//!
//! Note: the USDC Stellar Asset Contract also emits its own `transfer` event;
//! indexers must not rely on it.
//!
//! Honest limit: anyone can call `pay` naming any seller, so a `paid` event
//! alone shows that money was paid toward a seller, not that the seller agreed
//! to the order. Quay's seller record counts only orders matched to the
//! seller's own Quay links (exact amount and asset), and a seller paying their
//! own links can still inflate those counts.

use soroban_sdk::{contractevent, Address, BytesN};

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Paid {
    #[topic]
    pub seller: Address,
    #[topic]
    pub order_id: BytesN<32>,
    pub buyer: Address,
    pub amount: i128,
    pub remaining: i128,
    pub accept_deadline: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Accepted {
    #[topic]
    pub seller: Address,
    #[topic]
    pub order_id: BytesN<32>,
    pub buyer: Address,
    pub amount: i128,
    pub remaining: i128,
    pub release_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Refunded {
    #[topic]
    pub seller: Address,
    #[topic]
    pub order_id: BytesN<32>,
    pub buyer: Address,
    pub amount: i128,
    pub remaining: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Reclaimed {
    #[topic]
    pub seller: Address,
    #[topic]
    pub order_id: BytesN<32>,
    pub buyer: Address,
    pub amount: i128,
    pub remaining: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Confirmed {
    #[topic]
    pub seller: Address,
    #[topic]
    pub order_id: BytesN<32>,
    pub buyer: Address,
    pub amount: i128,
    pub remaining: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Released {
    #[topic]
    pub seller: Address,
    #[topic]
    pub order_id: BytesN<32>,
    pub buyer: Address,
    pub amount: i128,
    pub remaining: i128,
}
