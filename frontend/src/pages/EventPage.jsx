import React, { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import api from "../services/api";
import { useAuth } from "../services/auth";
import { useApi } from "../hooks/useApi";
import { usePurchase } from "../hooks/usePurchase";
import SeatMap from "../components/SeatMap";
import TxLink from "../components/TxLink";
import { Alert, EmptyState, ErrorState, Loading } from "../components/StateViews";
import { capPercent, dateTime, paise, rupees } from "../lib/format";

function ResaleMarket({ eventId, capBps, onPurchased }) {
  const { isAuthed, bstId } = useAuth();
  const navigate = useNavigate();
  const { data, error, loading, reload } = useApi(
    () => api.get("/resale/listings", { params: { eventId } }).then((r) => r.data.listings),
    [eventId]
  );
  const { status, busy, purchase } = usePurchase();

  async function buy(listing) {
    if (!isAuthed) {
      navigate("/login", { state: { from: `/events/${eventId}` } });
      return;
    }
    const done = await purchase({
      createPath: `/resale/listings/${listing.id}/order`,
      confirmPath: () => `/resale/listings/${listing.id}/confirm`,
      describe: () => `Resale seat ${listing.seat}`,
    });
    reload();
    if (done) onPurchased();
  }

  return (
    <section className="card" aria-labelledby="resale-heading">
      <h2 id="resale-heading">Resale from other fans</h2>
      <p className="small muted">The contract rejects any resale above {capPercent(capBps)} of face value.</p>
      {status.message && <Alert tone={status.phase === "error" ? "error" : "info"}>{status.message}</Alert>}
      {status.phase === "done" && <Alert tone="success">Ticket transferred to you. Find it under My tickets.</Alert>}
      {loading && <Loading label="Loading listings…" />}
      {error && <ErrorState message={error} onRetry={reload} />}
      {data && data.length === 0 && <p className="muted small">No resale listings right now.</p>}
      {data && data.length > 0 && (
        <ul className="list">
          {data.map((listing) => (
            <li key={listing.id} className="row-between">
              <span>
                Seat <strong>{listing.seat}</strong> · {paise(listing.pricePaise)}
              </span>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy || listing.sellerBstId === bstId}
                onClick={() => buy(listing)}
              >
                {listing.sellerBstId === bstId ? "Your listing" : <>Buy<span className="sr-only"> seat {listing.seat}</span></>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function EventPage() {
  const { eventId } = useParams();
  const { isAuthed } = useAuth();
  const navigate = useNavigate();
  const [selected, setSelected] = useState([]);
  const { data, error, loading, reload } = useApi(() => api.get(`/events/${eventId}`).then((r) => r.data), [eventId]);
  const { status, busy, purchase, reset } = usePurchase();

  if (loading && !data) return <Loading label="Loading seat map…" />;
  if (error) return <ErrorState message={error} onRetry={reload} />;

  const { event, seats } = data;
  const chosen = seats.filter((s) => selected.includes(s.seatId));
  const total = chosen.reduce((sum, s) => sum + s.price, 0);
  const order = status.result?.order;

  const toggle = (seatId) => {
    reset();
    setSelected((current) => (current.includes(seatId) ? current.filter((id) => id !== seatId) : [...current, seatId]));
  };

  async function checkout() {
    if (!isAuthed) {
      navigate("/login", { state: { from: `/events/${eventId}` } });
      return;
    }
    const result = await purchase({
      createPath: "/orders",
      createBody: { eventId, seatIds: selected },
      confirmPath: (created) => `/orders/${created.order.orderId}/confirm`,
      describe: () => `${event.name}: ${selected.join(", ")}`,
    });
    if (result) setSelected([]);
    reload();
  }

  return (
    <>
      <div className="page-header">
        <Link to="/" className="small">
          ← All events
        </Link>
        <h1>{event.name}</h1>
        <p>
          {dateTime(event.date)} · {event.venue}
        </p>
        <div className="row">
          <span className="badge">Up to {event.maxPerWallet} tickets per person</span>
          <span className="badge badge-accent">
            Resale cap {capPercent(event.resale.capBps)}
            {event.resale.open ? "" : " (resale closed)"}
          </span>
        </div>
      </div>

      {!event.onSale && <Alert tone="warning">Tickets for this event are not on sale.</Alert>}

      <div className="split">
        <section className="card" aria-labelledby="seatmap-heading">
          <h2 id="seatmap-heading">Choose your seats</h2>
          {seats.length === 0 ? (
            <EmptyState title="No seats">This event has no seats configured.</EmptyState>
          ) : (
            <SeatMap seats={seats} selected={selected} onToggle={toggle} maxSelectable={event.onSale ? event.maxPerWallet : 0} />
          )}
        </section>

        <div className="stack summary">
          <section className="card" aria-labelledby="summary-heading">
            <h2 id="summary-heading">Your selection</h2>
            <div aria-live="polite">
              {chosen.length === 0 ? (
                <p className="muted small">Select seats on the map. Dashed seats are concession seats that cannot be resold.</p>
              ) : (
                <>
                  {chosen.map((seat) => (
                    <div className="summary-line" key={seat.seatId}>
                      <span>
                        {seat.seatId} {!seat.resellable && <span className="badge">Non-transferable</span>}
                      </span>
                      <span>{rupees(seat.price)}</span>
                    </div>
                  ))}
                  <div className="summary-line summary-total">
                    <span>Total</span>
                    <span>{rupees(total)}</span>
                  </div>
                </>
              )}
            </div>
            <button
              type="button"
              className="btn btn-primary btn-block"
              style={{ marginTop: "var(--space-4)" }}
              disabled={chosen.length === 0 || busy || !event.onSale}
              onClick={checkout}
            >
              {busy ? "Working…" : isAuthed ? "Pay with Razorpay (test mode)" : "Sign in to buy"}
            </button>
            <p className="small muted" style={{ marginTop: "var(--space-2)" }}>
              Prices come from the server. Your ticket is minted only after Razorpay confirms the payment.
            </p>
            {status.message && <Alert tone={status.phase === "error" ? "error" : "info"}>{status.message}</Alert>}
            {order && (
              <Alert tone={order.status === "fulfilled" ? "success" : "warning"}>
                {order.status === "fulfilled" && "Your tickets are minted. "}
                {order.status === "failed" && "Payment received; minting is delayed and will be retried. "}
                {order.refundedPaise > 0 && `${paise(order.refundedPaise)} was refunded for seats that could not be issued. `}
                <ul className="list">
                  {order.seats.map((seat) => (
                    <li key={seat.seatId}>
                      {seat.seatId}: {seat.status}
                      {seat.tokenId ? ` (token #${seat.tokenId}) ` : " "}
                      <TxLink hash={seat.txHash} />
                    </li>
                  ))}
                </ul>
                <Link to="/tickets">Go to my tickets</Link>
              </Alert>
            )}
          </section>
          <ResaleMarket eventId={eventId} capBps={event.resale.capBps} onPurchased={reload} />
        </div>
      </div>
    </>
  );
}
