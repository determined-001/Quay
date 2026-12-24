import { redirect } from "next/navigation";

/** Taking the money back lives on the link's own page, next to the rest of the order. */
export default async function ReclaimPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/pay/${encodeURIComponent(id)}`);
}
