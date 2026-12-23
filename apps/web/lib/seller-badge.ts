// The embeddable seller record badge (5.69). Colours are the docs/BRAND.md values: an SVG
// served as an image cannot read the page's CSS variables.

export interface BadgeCounts {
  paid: number;
  refunded: number;
  reclaimed: number;
}

export type BadgeTheme = "dark" | "light";

const THEMES = {
  dark: { background: "#080C0B", text: "#E8EEEB", accent: "#4FD8AA" },
  light: { background: "#F3F5F2", text: "#080C0B", accent: "#0A7D5E" },
};

export const BADGE_TITLE = "Quay seller record: counts of on-chain facts, not a rating";

/** `null` counts draw a neutral "unavailable" badge: an outage must never read as zeros. */
export function sellerBadgeSvg(counts: BadgeCounts | null, theme: BadgeTheme): string {
  const { background, text, accent } = THEMES[theme];
  const label = counts
    ? `Paid ${counts.paid} · Refunded ${counts.refunded} · Reclaimed ${counts.reclaimed}`
    : "Seller record unavailable";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="28" viewBox="0 0 320 28">
<title>${BADGE_TITLE}</title>
<rect width="320" height="28" rx="6" fill="${background}"/>
<g transform="translate(8 4) scale(0.625)">
<path d="M24.85 11.37A10.5 10.5 0 1 0 11.37 24.85ZM9.80 14.20A4.4 4.4 0 1 0 18.60 14.20A4.4 4.4 0 1 0 9.80 14.20Z" fill="${text}" fill-rule="evenodd"/>
<path d="M25.29 12.91A10.5 10.5 0 0 1 12.91 25.29Z" transform="translate(2.12 2.12)" fill="${accent}"/>
</g>
<text x="36" y="18" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="12" fill="${text}">${label}</text>
</svg>`;
}
