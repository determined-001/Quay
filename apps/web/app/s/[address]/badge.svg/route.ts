import { StrKey } from "@stellar/stellar-sdk";
import { apiBase } from "../../../../lib/api";
import { protectedPaymentsEnabled } from "../../../../lib/protected-payments";
import { type BadgeCounts, sellerBadgeSvg } from "../../../../lib/seller-badge";

export async function GET(request: Request, { params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  const enabled = protectedPaymentsEnabled();
  if (!enabled || !StrKey.isValidEd25519PublicKey(address)) {
    return new Response("Not found", { status: 404 });
  }
  const theme = new URL(request.url).searchParams.get("theme") === "light" ? "light" : "dark";

  let counts: BadgeCounts | null = null;
  try {
    const response = await fetch(`${apiBase()}/sellers/${address}/record`, {
      signal: AbortSignal.timeout(5000),
    });
    if (response.ok) counts = readCounts(await response.json());
  } catch {
    // Unreachable API: the neutral badge below.
  }

  return new Response(sellerBadgeSvg(counts, theme), {
    headers: {
      "content-type": "image/svg+xml; charset=utf-8",
      // Never cache an outage for as long as a real answer.
      "cache-control": counts ? "public, max-age=300" : "no-store",
    },
  });
}

/** Counts go into markup, so anything that is not a whole number is rejected. */
function readCounts(body: unknown): BadgeCounts | null {
  const counts = (body as { counts?: Record<string, unknown> } | null)?.counts;
  const { paid, refunded, reclaimed } = counts ?? {};
  const ok = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0;
  return ok(paid) && ok(refunded) && ok(reclaimed) ? { paid, refunded, reclaimed } : null;
}
