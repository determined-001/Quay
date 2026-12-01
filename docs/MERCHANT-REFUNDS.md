# Refunding a buyer: a guide for merchants

> **Not available yet:** refunds are built but switched off on every deployment (`REFUNDS_ENABLED`, off by default). They stay off until the testnet end-to-end test ([#542](https://github.com/determined-001/Quay/issues/542)) passes and a refund signed in a real wallet has been checked by hand.

When a customer overpays, cancels an order, or requests a return, this guide
describes how you will be able to refund them directly from your Quay dashboard
or through the API once refunds are enabled. It explains how refunds work, what
your wallet is asked to sign, and how to resolve issues if a buyer's account
cannot receive the refund.

> A refund here is you paying your buyer back. An anchor refund is the anchor returning a failed cash-out to you.

If you are looking for information on cashing out your sales to your local bank account
or handling a failed cash-out, see [Cashing out a payment: a guide for merchants](MERCHANT-CASH-OUT.md).

## Why your wallet signs

Quay is non-custodial: it never holds merchant funds and never stores your private
wallet keys. When you refund a customer, USDC moves directly out of your Stellar wallet
into the customer's wallet.

To protect you:
- **The server prepares the transaction:** Quay checks how much is still refundable, runs
  preflight checks on the buyer's destination account, atomically reserves the refund
  amount so you cannot accidentally double-refund, and sets a 300-second expiration timebound.
- **Your wallet authorizes the transfer:** Only your wallet (such as [Freighter](https://www.freighter.app/))
  holds the private key needed to sign the transaction. Quay cannot move funds on your behalf.
- **The server validates the signed transaction:** Before relaying the transaction to
  the Stellar network, Quay verifies that the destination, amount, asset, memo, and
  unsigned transaction hash match the prepared refund exactly.

## How a seller refunds

```
 1. Select payment     -> Choose which payment on the link to refund
 2. Preflight check    -> Quay checks if the buyer's account can receive USDC
 3. Confirm amount     -> Enter the full or partial refund amount (and memo if needed)
 4. Sign with wallet   -> Review and approve the transaction in Freighter
 5. Settle on ledger   -> The refund confirms on-chain and updates your dashboard
```

### 1. Select the payment to refund

Press **Refund** on the payment's row in your dashboard, or on the link's own
page. A link can have more than one payment (a top-up, for example), so you pick
which one the refund is for.

### 2. Destination preflight

Before prompting your wallet, Quay automatically inspects the buyer's address on the
Stellar ledger. It ensures:
- The buyer's account exists and is funded on Stellar.
- The account holds an active, authorized trustline for the link's asset (e.g. USDC).
- The account has enough trustline headroom to receive the refund amount.
- Whether the destination requires a deposit memo (SEP-29).

If the check succeeds, the refund sheet shows where the money will go. That address
comes from the payment itself and cannot be changed. You confirm it by ticking
**I've checked this is where the buyer wants the money back**.

### 3. Enter the amount

You can issue a full refund or a partial refund:
- **Full refund:** Returns the entire payment amount.
- **Partial refund:** Useful when returning overpayment (`overpaidAmount`) or partial
  order cancellations. You can issue multiple partial refunds against a single payment
  as long as the cumulative total does not exceed the paid amount.

### 4. Review and sign with your wallet

When you press the **Refund** button in the sheet (it names the amount), Quay builds
the transaction, the dashboard checks it against what is on screen, and your wallet
asks you to sign:
- **Operation:** Payment
- **Amount & Asset:** for example `0.5 USDC`
- **Destination:** the address shown in the sheet (a muxed address if the buyer paid from one)
- **Memo:** `refund <reference>`, or the buyer's deposit memo

If you cancel in the wallet, nothing is sent.

### 5. Confirmation

Quay checks that the signed transaction is the one it built and submits it. The sheet
shows it as sent and waiting until Quay sees it on the ledger, then as confirmed. If
the network gives no clear answer, it stays waiting: **do not refund the same money
again**, Quay settles it from the ledger, which can take ten minutes or more.

---

## Why a memo is sometimes required

When a customer pays you from a cryptocurrency exchange (such as Binance, Coinbase, or Kraken)
or a custodial wallet service, all users at that exchange share one or more pooled deposit
accounts.

The exchange uses a **deposit memo** (a unique number or text string) to credit the
specific customer's account.
- If a customer pays from an exchange account that configured **SEP-29 memo requirements**
  (`config.memo_required = 1`), the destination account refuses or flags payments without a memo.
- Refunding a pooled account without a memo means the exchange will receive the funds into its
  pool without knowing which user deposited them, causing the buyer's funds to be delayed or lost.

When the buyer's account requires a memo:
- The refund sheet asks for the **Buyer's deposit memo** and its type (text, number or hash).
- Ask the buyer for the memo shown on their deposit address, and enter it exactly.
- When the account does not require one, the memo is `refund <reference>`.

---

## What to do when the buyer's account can't receive

If the preflight check fails, Quay returns `refund_destination_cannot_receive` and prevents
you from signing an unexecutable transaction. Here is what each reason means and how to resolve it:

| Preflight Reason | What it means | How to resolve |
| --- | --- | --- |
| `account_not_found` | The buyer's account does not exist on the ledger or was merged into another. | The refund cannot be sent to it from Quay. Arrange another way with the buyer. |
| `no_trustline` | The account has no trustline for the asset. This can happen when the buyer paid with another asset through a path payment. | Ask the buyer to add the trustline, then check again. |
| `trustline_not_authorized` | The asset issuer has not authorized the trustline. | The buyer must resolve it with the issuer. |
| `trustline_limit_exceeded` | The buyer's trustline limit is too low for the amount. | Ask the buyer to raise the limit, or refund a smaller amount. |

---

## Common questions

### What if I close the browser window after preparing the refund?
A prepared refund is valid for 300 seconds. If you close the sheet without signing, the amount
stays reserved until then, so **Refund** may be unavailable for up to five minutes. After that
the amount is released and you can start again.

### Can I refund after cashing out?
Yes. Link settlement and refunds are independent. If you have already cashed out the payment
to your bank account via an anchor, you can still refund your buyer if your Stellar wallet
contains enough USDC to fund the transaction.

### What is the difference between this and an anchor refund?
- **Seller refund (this guide):** You are refunding a customer who purchased from your store. Money moves from your Stellar wallet to the buyer's Stellar wallet.
- **Anchor refund:** You attempted to cash out USDC to local fiat money through an anchor, but the withdrawal failed (e.g. invalid bank account details). The anchor returns the USDC to your wallet (SEP-6/24 `refunded` status). See [Cashing out a payment: a guide for merchants](MERCHANT-CASH-OUT.md) for details.

Related: [HTTP API reference](API.md#refunds) for integrating refunds into your own backend.
