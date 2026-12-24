"use client";

import { useSyncExternalStore } from "react";
import { formatDateTime } from "../../lib/deadline-format";

const never = () => () => {};

/** A date in the reader's own time zone. The server doesn't know it, so it sends UTC and says so. */
export function LocalTime({ ms }: { ms: number }) {
  const hydrated = useSyncExternalStore(never, () => true, () => false);
  return <time dateTime={new Date(ms).toISOString()}>{formatDateTime(ms, hydrated ? undefined : "UTC")}</time>;
}
