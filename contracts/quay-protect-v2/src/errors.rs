use soroban_sdk::contracterror;

/// Codes are permanent ABI values. 1 to 16 mean what they mean in `quay-protect`; new ones go at
/// the end.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvalidConfig = 1,
    InvalidAmount = 2,
    AmountAboveCap = 3,
    AcceptWindowOutOfBounds = 4,
    ReleaseWindowOutOfBounds = 5,
    OrderExists = 6,
    OrderNotFound = 7,
    NotHeld = 8,
    NotAccepted = 9,
    OrderClosed = 10,
    AcceptDeadlinePassed = 11,
    AcceptDeadlineNotPassed = 12,
    ReleaseNotDue = 13,
    RefundExceedsRemaining = 14,
    /// Buyer, seller, referee and this contract must all be different.
    SelfPayment = 15,
    Overflow = 16,
    /// The refund chain is not allowed, or its address is not an EVM address.
    BadRefundAddress = 17,
    /// No terms were registered under this ticket. Register them, then complete the arrival again.
    TicketNotFound = 18,
    /// The buyer of this order signs the other way: on Stellar, or with an EVM wallet.
    WrongBuyerKind = 19,
    /// The signature is not the buyer's.
    BadSignature = 20,
    /// The order was made without a referee.
    NoReferee = 21,
    NotDisputed = 22,
    /// The release window has ended, so a dispute can no longer be opened.
    DisputeTooLate = 23,
    /// The referee's time to rule has ended.
    RulingTooLate = 24,
    /// The order id is in the range kept for stray payments.
    ReservedOrderId = 25,
}
