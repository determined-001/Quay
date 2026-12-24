"use client";

import { useState } from "react";

export function ReceiptClient() {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // No clipboard access: the address bar still has the link.
    }
  }

  return (
    <div className="receipt-actions">
      <button type="button" className="btn btn--ghost" onClick={() => window.print()}>
        Print or save as PDF
      </button>
      <button type="button" className="btn btn--ghost" onClick={() => void copy()}>
        {copied ? "Copied" : "Copy link"}
      </button>
    </div>
  );
}
