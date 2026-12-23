use soroban_sdk::contracterror;

/// Typed errors returned by `quay-protect` entry points.
///
/// Numeric codes are permanent ABI values consumed by the TypeScript client
/// (`@checkout/soroban`), the API, and the web app. Never renumber or reuse a
/// code; add new variants at the end.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The constructor configuration values are invalid.
    InvalidConfig = 1,
    /// The payment or refund amount must be greater than zero.
    InvalidAmount = 2,
    /// The payment amount exceeds the contract's configured per-payment cap.
    AmountAboveCap = 3,
    /// The acceptance window is outside the contract's allowed bounds.
    AcceptWindowOutOfBounds = 4,
    /// The release window is outside the contract's allowed bounds.
    ReleaseWindowOutOfBounds = 5,
    /// An order with this order ID already exists and cannot be overwritten.
    OrderExists = 6,
    /// No order was found for the given order ID.
    OrderNotFound = 7,
    /// The order is not in the Held state required for this action.
    NotHeld = 8,
    /// The order is not in the Accepted state required for this action.
    NotAccepted = 9,
    /// The order was already refunded, reclaimed, or released.
    OrderClosed = 10,
    /// The seller's deadline to accept this order has already passed.
    AcceptDeadlinePassed = 11,
    /// The seller's deadline to accept this order has not passed yet.
    AcceptDeadlineNotPassed = 12,
    /// The release window has not ended yet.
    ReleaseNotDue = 13,
    /// The requested refund amount exceeds the order's remaining balance.
    RefundExceedsRemaining = 14,
    /// Buyer and seller must be distinct accounts and neither may be the contract.
    SelfPayment = 15,
    /// Checked arithmetic overflowed while computing an amount or deadline.
    Overflow = 16,
}

#[cfg(test)]
mod tests {
    use super::Error;

    // Never renumber or reuse a code; add new ones at the end.
    #[test]
    fn error_codes_are_stable() {
        assert_eq!(Error::InvalidConfig as u32, 1);
        assert_eq!(Error::InvalidAmount as u32, 2);
        assert_eq!(Error::AmountAboveCap as u32, 3);
        assert_eq!(Error::AcceptWindowOutOfBounds as u32, 4);
        assert_eq!(Error::ReleaseWindowOutOfBounds as u32, 5);
        assert_eq!(Error::OrderExists as u32, 6);
        assert_eq!(Error::OrderNotFound as u32, 7);
        assert_eq!(Error::NotHeld as u32, 8);
        assert_eq!(Error::NotAccepted as u32, 9);
        assert_eq!(Error::OrderClosed as u32, 10);
        assert_eq!(Error::AcceptDeadlinePassed as u32, 11);
        assert_eq!(Error::AcceptDeadlineNotPassed as u32, 12);
        assert_eq!(Error::ReleaseNotDue as u32, 13);
        assert_eq!(Error::RefundExceedsRemaining as u32, 14);
        assert_eq!(Error::SelfPayment as u32, 15);
        assert_eq!(Error::Overflow as u32, 16);
    }
}
