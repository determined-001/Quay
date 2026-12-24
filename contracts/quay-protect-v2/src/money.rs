//! The only code that moves money out. It goes to an order's stored seller or stored refund
//! address, and nowhere else.

use soroban_sdk::{contractclient, token::TokenClient, Address, BytesN, Env};

use crate::errors::Error;
use crate::storage;
use crate::types::{Order, RefundTo};

/// USDC has 7 decimals on Stellar and 6 elsewhere, so CCTP carries multiples of 10.
pub const CCTP_UNIT: i128 = 10;
/// Circle's Standard Transfer: slower, and the cheapest there is.
const STANDARD_FINALITY: u32 = 2000;

/// Circle's TokenMessengerMinter.
#[contractclient(name = "MessengerClient")]
#[allow(dead_code)] // Only the client made from it is used.
pub trait Messenger {
    /// The least fee Circle takes for `amount`. Zero today, but Circle can change it.
    fn get_min_fee_amount(env: Env, burn_token: Address, amount: i128) -> i128;

    #[allow(clippy::too_many_arguments)]
    fn deposit_for_burn(
        env: Env,
        caller: Address,
        amount: i128,
        destination_domain: u32,
        mint_recipient: BytesN<32>,
        burn_token: Address,
        destination_caller: BytesN<32>,
        max_fee: i128,
        min_finality_threshold: u32,
    );
}

/// Whether `amount` can be sent back to this buyer exactly.
pub fn sendable(to: &RefundTo, amount: i128) -> bool {
    matches!(to, RefundTo::Stellar(_)) || amount.checked_rem(CCTP_UNIT) == Some(0)
}

pub fn pay_seller(env: &Env, order: &Order, amount: i128) {
    let token = storage::config(env).token;
    TokenClient::new(env, &token).transfer(&env.current_contract_address(), &order.seller, &amount);
}

/// Sends `amount` to the refund address. On another chain it lands once someone submits Circle's
/// message there; anyone can, and it can only pay that address.
///
/// Circle can pause its contract or raise its fee. A paused refund fails, keeps the money here and
/// can be tried again.
///
/// Less than a millionth of a USDC cannot cross chains. Only a stray payment can have such a rest,
/// and it stays here for good.
pub fn pay_buyer(env: &Env, order: &Order, amount: i128) -> Result<(), Error> {
    let config = storage::config(env);
    let this = env.current_contract_address();
    let usdc = TokenClient::new(env, &config.token);
    match &order.refund_to {
        RefundTo::Stellar(to) => usdc.transfer(&this, to, &amount),
        RefundTo::Cctp(domain, recipient) => {
            let rest = amount.checked_rem(CCTP_UNIT).ok_or(Error::Overflow)?;
            let burn = amount.checked_sub(rest).ok_or(Error::Overflow)?;
            if burn <= 0 {
                return Err(Error::InvalidAmount);
            }
            let messenger = MessengerClient::new(env, &config.messenger);
            // Circle refuses a fee limit below its minimum. A fixed limit would block every refund
            // for good the day that minimum rose, so the buyer pays what Circle asks and no more.
            let max_fee = messenger.get_min_fee_amount(&config.token, &burn);
            // Good for this ledger only, and the burn below uses all of it.
            usdc.approve(&this, &config.messenger, &burn, &env.ledger().sequence());
            messenger.deposit_for_burn(
                &this,
                &burn,
                domain,
                recipient,
                &config.token,
                &BytesN::from_array(env, &[0; 32]),
                &max_fee,
                &STANDARD_FINALITY,
            );
        }
    }
    Ok(())
}
