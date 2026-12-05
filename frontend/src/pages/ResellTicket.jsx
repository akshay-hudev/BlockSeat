import React, { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import api, { errorMessage } from "../services/api";
import { useApi } from "../hooks/useApi";
import { Alert, ErrorState, Loading } from "../components/StateViews";
import { capPercent, paise } from "../lib/format";

export default function ResellTicket() {
  const { tokenId } = useParams();
  const navigate = useNavigate();
  const { data: ticket, error, loading, reload } = useApi(
    () => api.get("/tickets").then((r) => r.data.tickets.find((t) => String(t.tokenId) === tokenId) || null),
    [tokenId]
  );
  const [price, setPrice] = useState("");
  const [mode, setMode] = useState("market");
  const [buyerBstId, setBuyerBstId] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [busy, setBusy] = useState(false);

  if (loading) return <Loading />;
  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!ticket) return <ErrorState message="Ticket not found in your wallet." />;

  const maxRupees = Math.floor(ticket.resale.maxPricePaise / 100);
  const priceNumber = Number(price);
  const overCap = price !== "" && priceNumber > maxRupees;
  const blocked = !ticket.resellable || ticket.isUsed || !ticket.resale?.open || ticket.activeListing;

  async function submit(event) {
    event.preventDefault();
    setSubmitError("");
    setBusy(true);
    try {
      await api.post("/resale/listings", {
        tokenId: ticket.tokenId,
        price: priceNumber,
        ...(mode === "private" && { buyerBstId: buyerBstId.trim().toUpperCase() }),
      });
      navigate("/tickets", { replace: true });
    } catch (err) {
      setSubmitError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ maxWidth: 560, margin: "0 auto" }}>
      <div className="page-header">
        <Link to="/tickets" className="small">
          ← My tickets
        </Link>
        <h1>Resell seat {ticket.seat}</h1>
        <p>{ticket.eventName}</p>
      </div>

      <div className="card stack">
        <dl className="kv">
          <dt>Face value</dt>
          <dd>{paise(ticket.faceValuePaise)}</dd>
          <dt>Organizer&apos;s cap</dt>
          <dd>{capPercent(ticket.resale.capBps)} of face value</dd>
          <dt>Maximum price</dt>
          <dd>{paise(ticket.resale.maxPricePaise)}</dd>
        </dl>

        {!ticket.resellable && (
          <Alert tone="warning">
            This is a non-transferable concession seat. The contract blocks every transfer of it, so it cannot be resold or
            gifted.
          </Alert>
        )}
        {ticket.resellable && !ticket.resale.open && <Alert tone="warning">The organizer has closed resale for this event.</Alert>}
        {ticket.activeListing && <Alert tone="info">This ticket is already listed. Cancel the listing first to change it.</Alert>}

        {!blocked && (
          <form onSubmit={submit} noValidate>
            <fieldset className="field" style={{ border: 0, padding: 0 }}>
              <legend className="small" style={{ fontWeight: 600, marginBottom: "var(--space-2)" }}>
                Who can buy it?
              </legend>
              <label className="checkbox">
                <input type="radio" name="mode" value="market" checked={mode === "market"} onChange={() => setMode("market")} />
                Anyone (listed on the event page)
              </label>
              <label className="checkbox">
                <input type="radio" name="mode" value="private" checked={mode === "private"} onChange={() => setMode("private")} />
                A specific person (by BST ID)
              </label>
            </fieldset>

            {mode === "private" && (
              <div className="field">
                <label htmlFor="buyer">Buyer&apos;s BST ID</label>
                <input
                  id="buyer"
                  className="input mono"
                  placeholder="BST-2026-00002"
                  value={buyerBstId}
                  onChange={(e) => setBuyerBstId(e.target.value)}
                />
              </div>
            )}

            <div className="field">
              <label htmlFor="price">Price in rupees</label>
              <input
                id="price"
                className="input"
                type="number"
                inputMode="numeric"
                min={1}
                max={maxRupees}
                step={1}
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                aria-invalid={overCap}
                aria-describedby="price-hint"
                required
              />
              <span id="price-hint" className={`hint${overCap ? " " : ""}`} style={overCap ? { color: "var(--color-danger)" } : undefined}>
                {overCap
                  ? `Above the cap. The most you can ask is ₹${maxRupees.toLocaleString("en-IN")}.`
                  : `Up to ₹${maxRupees.toLocaleString("en-IN")}. The contract rejects anything higher.`}
              </span>
            </div>

            {submitError && <Alert tone="error">{submitError}</Alert>}
            <button
              type="submit"
              className="btn btn-primary btn-block"
              disabled={busy || !price || overCap || priceNumber < 1 || (mode === "private" && !buyerBstId)}
            >
              {busy ? "Listing…" : mode === "private" ? "Send offer" : "List for resale"}
            </button>
            <p className="small muted" style={{ marginTop: "var(--space-2)" }}>
              Listing signs a resale authorization with your wallet. The ticket moves only when a buyer pays, through the
              contract&apos;s capped resale function. Payouts to sellers are not automated in this demo.
            </p>
          </form>
        )}
      </div>
    </div>
  );
}
