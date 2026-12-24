/** One email. `key` names the thing it is about, so a retry can never send it twice. */
export interface Email {
  to: string;
  subject: string;
  text: string;
  html: string;
  key: string;
}

export type SendEmail = (email: Email) => Promise<void>;

const RETRY_AFTER_MS = [1_000, 5_000];
const TIMEOUT_MS = 10_000;

/** Sends through Resend. Errors carry the status only: never the address or the response body. */
export function createResendMailer(options: {
  apiKey: string;
  from: string;
  fetcher?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}): SendEmail {
  const { apiKey, from, fetcher = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = options;
  return async ({ key, ...email }) => {
    for (let attempt = 0; ; attempt++) {
      const status = await fetcher("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
          "idempotency-key": key,
        },
        body: JSON.stringify({ from, ...email }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }).then(
        async (res) => {
          await res.body?.cancel();
          return res.status;
        },
        () => 0, // no answer at all
      );
      if (status >= 200 && status < 300) return;
      const wait = RETRY_AFTER_MS[attempt];
      const temporary = status === 0 || status === 429 || status >= 500;
      if (!temporary || wait === undefined) throw new Error(`email not sent (status ${status})`);
      await sleep(wait);
    }
  };
}
