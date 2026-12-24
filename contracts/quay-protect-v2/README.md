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

Deployed at `CAZYU2RWUUJ24US3JKYB2WUHL7YVMAAFKJVEBINQ7A2X3QSFHPXLUO4F`, recorded in [`deployments/testnet-v2.json`](../../deployments/testnet-v2.json). It is the file our Contracts workflow built with the pinned Rust, SHA-256 `1f6f85c1cbcd5370bd4ccc0c4c1e078e1f4b5c863f658e28d9a5b0e34df67f63`, so its hash can be compared with a build of this code. The buyer in these orders has an address on Arc testnet and signs as an EVM wallet does.

| What happened | Transaction |
| --- | --- |
| Ignored order goes back to Arc | [`b248e72f`](https://stellar.expert/explorer/testnet/tx/b248e72f264e568fe9eadad66231618b52b22cf6b3b48507f6af0c3962c97193) |
| Seller refunds part, to Arc | [`5e6bbb84`](https://stellar.expert/explorer/testnet/tx/5e6bbb848cac1352ec227d09b6cb36b956c846f8f176c7b02cc61a97898d39f2) |
| Rest of that order is released | [`237c0a9d`](https://stellar.expert/explorer/testnet/tx/237c0a9dcf071a3be51fb5030d58050fc1b7656d356fa650507c697222ba5c7a) |
| Buyer confirms with an EVM signature | [`13eca0c9`](https://stellar.expert/explorer/testnet/tx/13eca0c919f12fabcf4d218d8558056be47209f49840cea86ccd98ad533ec7cb) |
| Buyer disputes with an EVM signature | [`e9caa096`](https://stellar.expert/explorer/testnet/tx/e9caa09637bdab8fa812425b9897eaeb72d3ce59a0d2ad5eca2ca10ed6162679) |
| Referee splits it: 2 USDC to Arc, 1 to the seller | [`26e95a87`](https://stellar.expert/explorer/testnet/tx/26e95a87ec58211d726e1dc1db84bca23b7ac940f3b3fe27916986cde29e4352) |
| Terms registered for a payment from another chain | [`1ff84a7e`](https://stellar.expert/explorer/testnet/tx/1ff84a7e53bcc7ae089bb12a30d249607f0c3d08b9aad740efdb52fe831a13b8) |

Circle attested the three transfers to Arc for the right address and amount. **Not shown yet:** a payment arriving from Arc, and the last step of a refund on Arc. The money in these orders was paid on Stellar.

## Build and test

```bash
cd contracts
cargo test -p quay-protect-v2
stellar contract build
node ../scripts/deploy-protect.mjs --contract quay-protect-v2 --network testnet --source <identity> --wasm <file built by CI>
```

The tests stand in for Circle and for the arrival contract. One runs random sequences of calls and checks after every step that the contract holds exactly what its open orders say.

Error codes are in [`src/errors.rs`](src/errors.rs). Codes 1 to 16 mean what they mean in `quay-protect`. **Never renumber or reuse one.**
