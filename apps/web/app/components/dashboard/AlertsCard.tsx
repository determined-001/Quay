"use client";

import { useEffect, useState, type FormEvent } from "react";
import { api, CheckoutError, type SellerAlerts } from "../../../lib/api";

const PROBLEM: Record<string, string> = {
  invalid_email: "That doesn't look like an email address.",
  wrong_code: "That code isn't right. Check the email and try again.",
  code_expired: "That code no longer works. Send a new one.",
  too_many_codes: "Too many codes were sent. Try again later.",
  send_failed: "The email couldn't be sent. Try again in a moment.",
};

/** Email alerts. Absent where the operator has no email service, since nothing here would work. */
export default function AlertsCard() {
  const [alerts, setAlerts] = useState<SellerAlerts | null>(null);
  const [editing, setEditing] = useState(false);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .getSellerAlerts()
      .then((state) => live && setAlerts(state))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  if (!alerts) return null;

  async function run(call: () => Promise<SellerAlerts>) {
    setBusy(true);
    setError(null);
    try {
      setAlerts(await call());
      setEditing(false);
      setCode("");
    } catch (err) {
      setError((err instanceof CheckoutError && PROBLEM[err.detail]) || "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  }
  const submit = (call: () => Promise<SellerAlerts>) => (event: FormEvent) => {
    event.preventDefault();
    void run(call);
  };
  const edit = () => {
    setError(null);
    setEmail("");
    setEditing(true);
  };

  const waiting = alerts.pendingEmail && !editing;
  const asking = editing || (!alerts.email && !alerts.pendingEmail);

  return (
    <section className="card" aria-labelledby="alerts-h">
      <h2 id="alerts-h">Email alerts</h2>
      <p className="card__hint">
        Hear about new orders, orders you&apos;re about to miss, payments and refunds. If you don&apos;t accept a
        protected order in time, the buyer can take the money back.
      </p>

      {alerts.email && (
        <p className="alerts-to">
          Alerts go to <strong>{alerts.email}</strong>
        </p>
      )}

      {waiting ? (
        <form className="alerts-form" onSubmit={submit(() => api.confirmAlertCode(code.trim()))}>
          <div className="field">
            <label htmlFor="alerts-code">Code sent to {alerts.pendingEmail}</label>
            <input
              id="alerts-code"
              className="mono"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </div>
          <button type="submit" className="btn btn--primary" disabled={busy || code.trim().length !== 6}>
            {busy ? "Checking" : "Confirm"}
          </button>
          <button type="button" className="btn btn--ghost" onClick={edit} disabled={busy}>
            Use another address
          </button>
        </form>
      ) : asking ? (
        <form className="alerts-form" onSubmit={submit(() => api.requestAlertCode(email.trim()))}>
          <div className="field">
            <label htmlFor="alerts-email">Email address</label>
            <input
              id="alerts-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <button type="submit" className="btn btn--primary" disabled={busy || email.trim() === ""}>
            {busy ? "Sending" : "Send me a code"}
          </button>
          {editing && (
            <button type="button" className="btn btn--ghost" onClick={() => setEditing(false)} disabled={busy}>
              Cancel
            </button>
          )}
        </form>
      ) : (
        <div className="alerts-form">
          <button type="button" className="btn btn--ghost" onClick={edit} disabled={busy}>
            Change address
          </button>
          <button type="button" className="btn btn--ghost" onClick={() => void run(api.stopAlerts)} disabled={busy}>
            Stop alerts
          </button>
        </div>
      )}
      {error && (
        <p className="error-banner__text" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
