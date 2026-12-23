# `quay-protect`

Soroban contract for Quay protected payments.

> **Status:** in development. This contract is **not audited**.

## Errors

Numeric error codes are permanent ABI values exposed in the contract interface and consumed by `@checkout/soroban`, the API, and the web client. **Never renumber or reuse a code; add new ones at the end.**

| Code | Name | When | What the user should do |
| --- | --- | --- | --- |
| 1 | `InvalidConfig` | Constructor configuration values are invalid. | Contact the deployment operator; this payment cannot be prepared. |
| 2 | `InvalidAmount` | `pay` or `refund` receives an amount `<= 0`. | Enter an amount greater than zero and try again. |
| 3 | `AmountAboveCap` | `pay` amount exceeds the configured per-payment cap. | Use an amount within the protected-payment limit. |
| 4 | `AcceptWindowOutOfBounds` | `pay` acceptance window is outside configured bounds. | Refresh the link and retry with a valid acceptance window. |
| 5 | `ReleaseWindowOutOfBounds` | `pay` release window is outside configured bounds. | Refresh the link and retry with a valid release window. |
| 6 | `OrderExists` | `pay` uses an order ID that already exists. | Prepare the payment again to get a fresh order ID. |
| 7 | `OrderNotFound` | Any call taking an order ID that does not exist. | Refresh the page and verify the order ID. |
| 8 | `NotHeld` | `accept` or `reclaim` called when the order is not `Held`. | Refresh the order to see its current state. |
| 9 | `NotAccepted` | `confirm` or `release` called when the order is not `Accepted`. | Refresh the order to see its current state. |
| 10 | `OrderClosed` | `refund` called on a terminal order (`Refunded`, `Reclaimed`, or `Released`). | No further action is possible; refresh to view the final state. |
| 11 | `AcceptDeadlinePassed` | `accept` called after the accept deadline. | The buyer can reclaim the funds instead. |
| 12 | `AcceptDeadlineNotPassed` | `reclaim` called at or before the accept deadline. | Wait until after the accept deadline to reclaim. |
| 13 | `ReleaseNotDue` | `release` called before the release window ends. | Wait until the release date, or have the buyer confirm early. |
| 14 | `RefundExceedsRemaining` | `refund` amount exceeds the order's remaining balance. | Enter a refund amount up to what remains in the order. |
| 15 | `SelfPayment` | `pay` has `buyer == seller`, or either equals the contract address. | Pay from a different wallet than the seller's address. |
| 16 | `Overflow` | Checked arithmetic overflows on an amount or timestamp. | This payment could not be prepared; contact the operator if it persists. |

## If an order entry is archived

Every state change extends the order and the contract to the longest lifetime the network allows. An order left untouched for longer than that is archived, not deleted: the money is still held by the contract and nothing is lost.

A normal simulated call restores an archived entry automatically (the caller pays a restore fee). To restore by hand:

```bash
stellar contract restore --id <CONTRACT_ID> --key-xdr <ORDER_KEY_XDR> --durability persistent --network testnet --source <identity>
```

See [state archival](https://developers.stellar.org/docs/learn/fundamentals/contract-development/storage/state-archival) and [restoring data](https://developers.stellar.org/docs/build/guides/archival/restore-data).
