// Public ownership check: compares the API's record with the owner the contract reports.
import React, { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import api, { errorMessage } from "../services/api";
import { Alert, Loading } from "../components/StateViews";

export default function VerifyTicket() {
  const [params, setParams] = useSearchParams();
  const [tokenId, setTokenId] = useState(params.get("token") || "");
  const [state, setState] = useState({ loading: false, data: null, error: "" });

  async function lookup(id) {
    setState({ loading: true, data: null, error: "" });
    try {
      const { data } = await api.get(`/tickets/${id}/verify`);
      setState({ loading: false, data, error: "" });
    } catch (error) {
      setState({ loading: false, data: null, error: errorMessage(error) });
    }
  }

  useEffect(() => {
    const initial = params.get("token");
    if (initial) lookup(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { data } = state;
  return (
    <div style={{ maxWidth: 560, margin: "0 auto" }}>
      <div className="page-header">
        <h1>Verify a ticket</h1>
        <p>Check who holds a ticket on-chain before you buy it from someone, using the token number on their ticket.</p>
      </div>
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          setParams({ token: tokenId });
          lookup(tokenId);
        }}
      >
        <div className="field">
          <label htmlFor="token">Token number</label>
          <input
            id="token"
            className="input"
            inputMode="numeric"
            value={tokenId}
            onChange={(e) => setTokenId(e.target.value.replace(/\D/g, ""))}
          />
        </div>
        <button type="submit" className="btn btn-primary" disabled={!tokenId || state.loading}>
          Verify
        </button>
      </form>

      <div style={{ marginTop: "var(--space-4)" }} aria-live="polite">
        {state.loading && <Loading label="Asking the blockchain…" />}
        {state.error && <Alert tone="error">{state.error}</Alert>}
        {data && (
          <div className="card stack">
            <div className="row-between">
              <h2>
                Token #{data.tokenId} · seat {data.seat}
              </h2>
              <span className={`badge ${data.status === "valid" ? "badge-success" : ""}`}>
                {data.status === "valid" ? "Valid" : "Used"}
              </span>
            </div>
            <p className="muted">{data.eventName}</p>
            <dl className="kv">
              <dt>Owner on-chain</dt>
              <dd className="mono">{data.onChainOwner || "None (burned at entry)"}</dd>
              <dt>Owner on record</dt>
              <dd className="mono">{data.recordedOwner}</dd>
              <dt>Resellable</dt>
              <dd>{data.resellable ? "Yes, within the cap" : "No, non-transferable seat"}</dd>
              <dt>Times resold</dt>
              <dd>{data.transferCount}</dd>
            </dl>
            {data.ownerMatches === true && <Alert tone="success">The blockchain agrees with BlockSeat&apos;s record.</Alert>}
            {data.ownerMatches === false && (
              <Alert tone="error">The on-chain owner differs from BlockSeat&apos;s record. Do not buy this ticket.</Alert>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
