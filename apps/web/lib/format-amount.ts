/** "25" -> "25.00"; "0.4" -> "0.40"; "1.2345" is left alone. A price should
 *  never render with a bare integer, but must never lose precision either. */
export function formatAmount(amount: string): string {
  const [whole, fraction = ""] = amount.split(".");
  return fraction.length >= 2 ? amount : `${whole}.${fraction.padEnd(2, "0")}`;
}
