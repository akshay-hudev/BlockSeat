import React from "react";
import { Link } from "react-router-dom";
import api from "../services/api";
import { useApi } from "../hooks/useApi";
import { capPercent, dateTime, rupees } from "../lib/format";
import { EmptyState, ErrorState } from "../components/StateViews";

export default function Home() {
  const { data, error, loading, reload } = useApi(() => api.get("/events").then((r) => r.data.events));

  return (
    <>
      <section className="hero">
        <h1>Tickets that follow the rules on-chain</h1>
        <p>
          Every BlockSeat ticket is an NFT on Polygon. The contract caps resale prices at a limit the organizer sets, keeps
          concession seats non-transferable, and burns each ticket when it is scanned at the gate.
        </p>
        <ul className="feature-list">
          <li>
            <strong>Capped resale</strong>
            Resale only happens through the contract, which rejects any price above the event&apos;s cap.
          </li>
          <li>
            <strong>Non-transferable seats</strong>
            Concession seats cannot be resold or transferred, by the app or directly on-chain.
          </li>
          <li>
            <strong>Rotating entry codes</strong>
            Your QR code is re-signed by the server every 30 seconds, so screenshots stop working.
          </li>
          <li>
            <strong>One entry per ticket</strong>
            Gate staff burn the token on entry; a second scan is refused.
          </li>
        </ul>
      </section>

      <h2>Upcoming events</h2>
      {loading && (
        <div className="grid" aria-busy="true" aria-label="Loading events">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton" />
          ))}
        </div>
      )}
      {error && <ErrorState message={error} onRetry={reload} />}
      {data && data.length === 0 && (
        <EmptyState title="No events yet">An organizer has not scheduled any events. Check back soon.</EmptyState>
      )}
      {data && data.length > 0 && (
        <div className="grid">
          {data.map((event) => (
            <article key={event.eventId} className="card event-card">
              <div className="row-between">
                <span className="badge">{event.eventId}</span>
                {event.onSale ? <span className="badge badge-success">On sale</span> : <span className="badge">Not on sale</span>}
              </div>
              <h3>{event.name}</h3>
              <div className="event-meta">
                <span>{dateTime(event.date)}</span>
                <span>{event.venue}</span>
              </div>
              <dl className="stat-row">
                <div className="stat">
                  <dt>From</dt>
                  <dd>{rupees(event.minPrice)}</dd>
                </div>
                <div className="stat">
                  <dt>Seats left</dt>
                  <dd>{event.availableSeats}</dd>
                </div>
                <div className="stat">
                  <dt>Resale cap</dt>
                  <dd>{event.resale.open ? capPercent(event.resale.capBps) : "Closed"}</dd>
                </div>
              </dl>
              <Link to={`/events/${event.eventId}`} className="btn btn-primary">
                View seats<span className="sr-only"> for {event.name}</span>
              </Link>
            </article>
          ))}
        </div>
      )}
    </>
  );
}
