//! Every event has topics `(name, seller, order_id)` and carries `amount` (moved by this action)
//! and `remaining` (still held after it), as in `quay-protect`.

use soroban_sdk::{contractevent, Address, BytesN};

use crate::types::RefundTo;

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Paid {
    #[topic]
    pub seller: Address,
    #[topic]
    pub order_id: BytesN<32>,
    pub amount: i128,
    pub remaining: i128,
    pub payer: Address,
    pub refund_to: RefundTo,
    pub accept_deadline: u64,
}

/// Money arrived that could not open the order it was sent for. It can be reclaimed at once.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Strayed {
    #[topic]
    pub seller: Address,
    #[topic]
    pub order_id: BytesN<32>,
    pub amount: i128,
    pub remaining: i128,
    pub for_order: BytesN<32>,
    pub refund_to: RefundTo,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Accepted {
    #[topic]
    pub seller: Address,
    #[topic]
    pub order_id: BytesN<32>,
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
    pub amount: i128,
    pub remaining: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Disputed {
    #[topic]
    pub seller: Address,
    #[topic]
    pub order_id: BytesN<32>,
    pub amount: i128,
    pub remaining: i128,
    pub resolve_by: u64,
}

/// `amount` went to the buyer, `to_seller` to the seller.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Resolved {
    #[topic]
    pub seller: Address,
    #[topic]
    pub order_id: BytesN<32>,
    pub amount: i128,
    pub remaining: i128,
    pub to_seller: i128,
}
