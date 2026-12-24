//! Proving that the buyer asked for something. The buyer is whoever holds the refund address.

use soroban_sdk::{Bytes, BytesN, Env};

use crate::errors::Error;
use crate::types::{Order, RefundTo};

pub enum Ask {
    Confirm,
    Dispute,
}

pub fn require_stellar(order: &Order) -> Result<(), Error> {
    match &order.refund_to {
        RefundTo::Stellar(buyer) => {
            buyer.require_auth();
            Ok(())
        }
        RefundTo::Cctp(..) => Err(Error::WrongBuyerKind),
    }
}

/// Checks a `personal_sign` signature over [`message`]. Only a plain EVM wallet can make one: a
/// buyer with a smart contract wallet can neither confirm nor dispute, and has to be told so before
/// they pay. Their refunds work.
pub fn require_evm(
    env: &Env,
    order: &Order,
    id: &BytesN<32>,
    ask: Ask,
    signature: &BytesN<64>,
    recovery_id: u32,
) -> Result<(), Error> {
    let RefundTo::Cctp(_, padded) = &order.refund_to else {
        return Err(Error::WrongBuyerKind);
    };
    if recovery_id > 1 {
        return Err(Error::BadSignature);
    }
    let text = message(env, id, ask);
    let mut signed = Bytes::from_slice(env, b"\x19Ethereum Signed Message:\n");
    push_decimal(&mut signed, text.len());
    signed.append(&text);

    let digest = env.crypto().keccak256(&signed);
    let key = env
        .crypto()
        .secp256k1_recover(&digest, signature, recovery_id);
    // An EVM address is the last 20 bytes of the hash of the public key without its 0x04 prefix.
    let hash = env.crypto().keccak256(&Bytes::from(key).slice(1..65));
    let address = Bytes::from(hash.to_bytes()).slice(12..32);
    if address != Bytes::from(padded.clone()).slice(12..32) {
        return Err(Error::BadSignature);
    }
    Ok(())
}

/// What the buyer reads in their wallet. It names the order and this contract, so it cannot be
/// used for another order or another deployment.
pub fn message(env: &Env, id: &BytesN<32>, ask: Ask) -> Bytes {
    let mut text = Bytes::from_slice(
        env,
        match ask {
            Ask::Confirm => b"I got my order. Pay the seller.".as_slice(),
            Ask::Dispute => b"Something is wrong with my order. Ask the referee.".as_slice(),
        },
    );
    text.extend_from_slice(b"\n\nOrder: ");
    for byte in id.iter() {
        text.push_back(hex(byte >> 4));
        text.push_back(hex(byte & 15));
    }
    text.extend_from_slice(b"\nContract: ");
    let mut contract = [0u8; 56];
    env.current_contract_address()
        .to_string()
        .copy_into_slice(&mut contract);
    text.extend_from_slice(&contract);
    text
}

fn hex(nibble: u8) -> u8 {
    b"0123456789abcdef"
        .get(usize::from(nibble))
        .copied()
        .unwrap_or(b'0')
}

/// Appends a length below 1000, which every [`message`] has.
fn push_decimal(out: &mut Bytes, n: u32) {
    let digit = |d: u32| hex(u8::try_from(d % 10).unwrap_or(0));
    if n >= 100 {
        out.push_back(digit(n / 100));
    }
    if n >= 10 {
        out.push_back(digit(n / 10));
    }
    out.push_back(digit(n));
}
