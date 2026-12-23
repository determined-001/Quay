import { ImageResponse } from "next/og";
import { api, type LinkWithRequest } from "../../../../lib/api";
import { stellarNetwork } from "../../../../lib/explorer";
import {
  getProtectedSellerRecord,
  protectedPaymentsEnabled,
  shortenAddress,
  type SellerRecord,
} from "../../../../lib/protected-payments";

const HARBOUR = "#080C0B";
const SURFACE = "#0E1413";
const BORDER = "#1D2825";
const CHALK = "#E8EEEB";
const MUTED = "#8B9A95";
const TIDE = "#4FD8AA";
const LANTERN = "#E3B25A";

const CACHE_CONTROL = "public, max-age=300, s-maxage=300";

export function PreviewCard({
  data,
  record,
  isTestnet,
}: {
  data: LinkWithRequest;
  record: SellerRecord;
  isTestnet: boolean;
}) {
  const seller = shortenAddress(data.link.destination);
  const notice = isTestnet ? "Testnet: no real money" : "Not yet audited";

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        width: "1200px",
        height: "630px",
        backgroundColor: HARBOUR,
        color: CHALK,
        padding: "56px 64px",
        fontFamily: "sans-serif",
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
          <svg width="40" height="40" viewBox="0 0 32 32" fill="none">
            <path
              d="M24.85 11.37A10.5 10.5 0 1 0 11.37 24.85ZM9.80 14.20A4.4 4.4 0 1 0 18.60 14.20A4.4 4.4 0 1 0 9.80 14.20Z"
              fill={CHALK}
              fillRule="evenodd"
            />
            <path
              d="M25.29 12.91A10.5 10.5 0 0 1 12.91 25.29Z"
              transform="translate(2.12 2.12)"
              fill={TIDE}
            />
          </svg>
          <span style={{ fontSize: "30px", fontWeight: 600, letterSpacing: "-0.03em" }}>Quay</span>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            padding: "8px 18px",
            borderRadius: "999px",
            border: `1px solid ${isTestnet ? LANTERN : BORDER}`,
            color: isTestnet ? LANTERN : MUTED,
            fontSize: "20px",
          }}
        >
          {notice}
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "12px",
            fontSize: "22px",
            fontWeight: 600,
            color: TIDE,
          }}
        >
          <span>Protected payment</span>
        </div>

        <div
          style={{
            display: "flex",
            fontSize: "40px",
            fontWeight: 600,
            letterSpacing: "-0.03em",
            color: CHALK,
          }}
        >
          {data.link.title}
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "baseline",
            gap: "16px",
          }}
        >
          <span style={{ fontSize: "76px", fontWeight: 700, letterSpacing: "-0.04em", color: CHALK }}>
            {data.link.amount}
          </span>
          <span style={{ fontSize: "32px", fontWeight: 500, color: MUTED }}>
            {data.link.asset.code}
          </span>
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
        <div
          style={{
            display: "flex",
            backgroundColor: SURFACE,
            border: `1px solid ${BORDER}`,
            borderRadius: "16px",
            padding: "24px 32px",
            gap: "48px",
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            <span style={{ fontSize: "18px", color: MUTED }}>Paid</span>
            <span style={{ fontSize: "36px", fontWeight: 600, color: TIDE }}>{record.paid}</span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            <span style={{ fontSize: "18px", color: MUTED }}>Refunded</span>
            <span style={{ fontSize: "36px", fontWeight: 600, color: CHALK }}>{record.refunded}</span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            <span style={{ fontSize: "18px", color: MUTED }}>Reclaimed</span>
            <span style={{ fontSize: "36px", fontWeight: 600, color: CHALK }}>{record.reclaimed}</span>
          </div>
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            fontSize: "18px",
            color: MUTED,
          }}
        >
          <span>Counts of on-chain facts, not a rating</span>
          <span>Seller: {seller}</span>
        </div>
      </div>
    </div>
  );
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  if (!protectedPaymentsEnabled()) {
    return new Response(null, { status: 404 });
  }

  const { id } = await params;

  let data: LinkWithRequest;
  try {
    data = await api.getLink(id);
  } catch {
    return new Response(null, { status: 404 });
  }

  const record = getProtectedSellerRecord(data);
  if (!record) {
    return new Response(null, { status: 404 });
  }

  const isTestnet = stellarNetwork() !== "public";

  return new ImageResponse(<PreviewCard data={data} record={record} isTestnet={isTestnet} />, {
    width: 1200,
    height: 630,
    headers: {
      "Cache-Control": CACHE_CONTROL,
    },
  });
}
