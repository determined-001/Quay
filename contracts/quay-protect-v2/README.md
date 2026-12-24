# `quay-protect-v2`

Holds a buyer's USDC until it goes to the seller or back to the buyer, who may be on another chain.

> **Status:** testnet only. Reviewed by its authors and **not audited**. `quay-protect` is the contract Quay's site uses today.

## What it adds to `quay-protect`

- **The buyer can pay from another chain, and the money arrives already protected.** There is no moment when the seller holds it early.
- **Refunds go back to that chain**, through Circle's CCTP, to the EVM address the buyer named.
- **An optional referee**, agreed before payment, who can rule only after the buyer asks, and can only split the money between that buyer and that seller.

It keeps the first contract's rules: no admin, no owner, no upgrade, no pause, no sweep.

## Paying from another chain

1. Anyone calls `register(terms)`. The contract checks the terms, stores them and returns a **ticket**, which is a hash of them.
2. The buyer burns USDC on their own chain. The burn's hook names this contract as adapter and beneficiary, with the ticket as `min_shares`.
3. The [Xebra](https://github.com/determined-001/xebra) arrival contract mints the USDC on Stellar and calls `deposit`, which opens the order. This is one transaction: the order opens or nothing is minted.

Terms must be registered before the buyer burns. An arrival for an unknown ticket fails without using up the transfer, and works once the terms are registered.

If the money arrives but can't open its order (a different amount, or the order id is taken), it is kept under an id of its own. The seller can't accept it, and anyone can send it back to the buyer at once.

## Calls

```
pay / deposit ──> Held ──accept──> Accepted ──confirm / release──> Released
                   │                  ├──dispute──> Disputed ──resolve──> Resolved
                   │                  │                └──release (referee ran out of time)──> Released
                   │                  └──refund (in full)──> Refunded
                   └──reclaim (after the accept deadline)──> Reclaimed
```

| Call | Who signs | When | Money goes |
| --- | --- | --- | --- |
| `register` | nobody | any time | nowhere |
| `pay` | payer | once per order id | payer to contract |
| `deposit` | the arrival contract | terms are registered | arrival to contract |
| `accept` | seller | `Held`, up to the accept deadline | stays |
| `refund` | seller | `Held`, `Accepted` or `Disputed` | contract to buyer |
| `reclaim` | nobody | `Held`, after the accept deadline | contract to buyer |
| `confirm`, `confirm_evm` | buyer | `Accepted` or `Disputed` | contract to seller |
| `dispute`, `dispute_evm` | buyer | `Accepted`, before the release time, with a referee | stays |
| `resolve` | referee | `Disputed`, in the referee's time | split between buyer and seller |
| `release` | nobody | `Accepted` at the release time, or `Disputed` once the referee's time is over | contract to seller |

A buyer on another chain signs the text from `confirm_message` or `dispute_message` in their own wallet, and anyone can submit it. The text names the order and this contract, so it works nowhere else.

A dispute never gets the seller paid sooner: the referee's time never ends before the release time.

## Limits to know

- **Circle can stop refunds to other chains for a while.** Its contract can be paused and can block addresses. A refund then fails, the money stays here, and anyone can try again. In a dispute, the referee's time keeps running.
- **Circle's fee is zero today and can change.** The contract asks for the current minimum each time, and the buyer pays it out of the refund.
- **A refund on another chain needs a last step there.** It lands when someone submits Circle's message on that chain. Anyone can, and it can only pay the buyer.
- **A buyer with a smart contract wallet can't confirm or dispute**, because those wallets can't make the signature this checks. Their refunds work. Tell them before they pay.
- **`max_amount` must never be above the arrival contract's `max_action`.** Above it, the arrival contract sends plain USDC to this contract, and that money is lost.
- **Never send USDC straight to this contract.** Only `pay` and `deposit` open an order, and nothing else can move money out.
- **Less than a millionth of a USDC can't cross chains.** Only a payment of the wrong amount can leave such a rest, and it stays here.
- **Someone can take an order id first** by paying a tiny order under it. The buyer's money then comes straight back, and a new link is needed.
- As in `quay-protect`, a Stellar account without a USDC trustline can't be paid until it adds one.

## Proof on testnet

Deployed at `CBMZG2X4VOYVOHJOI4TZTLYINPV675L5FVLNL74JHVKJ3TJJ3HSUBCVN`, recorded in [`deployments/testnet-v2.json`](../../deployments/testnet-v2.json). The buyer in these orders has an address on Arc testnet and signs as an EVM wallet does.

| What happened | Transaction |
| --- | --- |
| Ignored order goes back to Arc | [`fd785170`](https://stellar.expert/explorer/testnet/tx/fd785170f4a8bf50cadf4d4dff36ac8c8350a3ba2899cc3e0251c224aab5bbcb) |
| Seller refunds part, to Arc | [`7ed7184d`](https://stellar.expert/explorer/testnet/tx/7ed7184db26ea6cb6e6b075351050f0e690e3ab90135b8f583d9db28b38c48d5) |
| Rest of that order is released | [`b3930d1f`](https://stellar.expert/explorer/testnet/tx/b3930d1fcd6639b55dc274f168545af8256daf38bfbf69a117bd7bcb269b6d86) |
| Buyer confirms with an EVM signature | [`fc2c0b5d`](https://stellar.expert/explorer/testnet/tx/fc2c0b5d3c2ae87f590851784109e8e45549aa78a633790adf90461fb3aa0391) |
| Buyer disputes with an EVM signature | [`f35b82b3`](https://stellar.expert/explorer/testnet/tx/f35b82b3bcbe3f48b1c07bb3719ea576ad86361312e96bb64db9e6ec2893554e) |
| Referee splits it: 2 USDC to Arc, 1 to the seller | [`1d78562e`](https://stellar.expert/explorer/testnet/tx/1d78562efde8ecf9fa311dc5bbc6054ad40813e5e609be4051385d850c5b733b) |
| Terms registered for a payment from another chain | [`76173fc3`](https://stellar.expert/explorer/testnet/tx/76173fc3ba893d610c849c6038efc4cb8438f2d6d48568c74d820ebb2987ae5c) |

Circle attested the three transfers to Arc for the right address and amount. **Not shown yet:** a payment arriving from Arc, and the last step of a refund on Arc. The money in these orders was paid on Stellar.

## Build and test

```bash
cd contracts
cargo test -p quay-protect-v2
stellar contract build
node ../scripts/deploy-protect.mjs --contract quay-protect-v2 --network testnet --source <identity>
```

The tests stand in for Circle and for the arrival contract. One runs random sequences of calls and checks after every step that the contract holds exactly what its open orders say.

Error codes are in [`src/errors.rs`](src/errors.rs). Codes 1 to 16 mean what they mean in `quay-protect`. **Never renumber or reuse one.**
