"use client";

import { useCallback, useState } from "react";
import { describeProtectedError, type ProtectedErrorContext } from "./protected-errors";
import { connectWallet } from "./wallet";

export type SignedAction = "pay" | "reclaim" | "confirm" | "accept" | "refund" | "release";

export type SignedStep =
  | { name: "idle" }
  | { name: "signing"; action: SignedAction }
  /** Posted to the network: nothing asks the wallet to sign again from here. */
  | { name: "sent"; action: SignedAction; txHash: string; orderId: string };

/**
 * One wallet-signed step on a protected order: connect, sign, submit. The caller watches the chain
 * for the result and decides when the step is over.
 */
export function useSignedStep() {
  const [step, setStep] = useState<SignedStep>({ name: "idle" });
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async (
      action: SignedAction,
      send: (address: string) => Promise<{ txHash: string; orderId: string }>,
      context?: ProtectedErrorContext,
    ): Promise<{ txHash: string; orderId: string } | null> => {
      setError(null);
      setStep({ name: "signing", action });
      try {
        const address = await connectWallet();
        if (!address) {
          // Closing the wallet picker is a change of mind, not an error.
          setStep({ name: "idle" });
          return null;
        }
        const sent = await send(address);
        setStep({ name: "sent", action, ...sent });
        return sent;
      } catch (err) {
        setError(describeProtectedError(err, { ...context, action }));
        setStep({ name: "idle" });
        return null;
      }
    },
    [],
  );

  const reset = useCallback(() => {
    setError(null);
    setStep({ name: "idle" });
  }, []);

  return { step, error, run, reset };
}
