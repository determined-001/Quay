export type QuayEventType = "quay:paid" | "quay:closed" | "quay:error";

export interface QuayProtectionEventData {
  state: string;
  orderId: string;
  acceptDeadline: number;
}

export interface QuayEventData {
  type: QuayEventType;
  linkId?: string;
  link?: Record<string, unknown>;
  /** Present on `quay:paid` when the link is a protected payment held by the contract. */
  protection?: QuayProtectionEventData;
  error?: string;
}

export type QuayEventHandler = (data: QuayEventData) => void;

export interface QuayOpenOptions {
  linkId: string;
  host?: string;
  payWith?: "any" | "link-asset";
  onPaid?: QuayEventHandler;
  onClosed?: QuayEventHandler;
  onError?: QuayEventHandler;
}

export interface QuaySDK {
  open: (linkId: string | QuayOpenOptions, opts?: Partial<QuayOpenOptions>) => void;
  close: () => void;
  init: () => void;
  on: (event: QuayEventType, handler: QuayEventHandler) => () => void;
}
