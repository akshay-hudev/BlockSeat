import React, { useState } from "react";
import { Link } from "react-router-dom";
import api, { errorMessage } from "../services/api";
import { useAuth } from "../services/auth";
import { useApi } from "../hooks/useApi";
import { usePurchase } from "../hooks/usePurchase";
import TxLink from "../components/TxLink";
import { Alert, EmptyState, ErrorState, Loading } from "../components/StateViews";
import { capPercent, dateTime, paise } from "../lib/format";

function TicketCard({ ticket }) {
  const status = ticket.isUsed
    ? { label: "Used", tone: "" }
    : ticket.activeListing
      ? { label: ticket.activeListing.buyerBstId ? "Offered" : "Listed for resale", tone: "badge-warning" }
      : { label: "Valid", tone: "badge-success" };

  return (
    <article className="card event-card">
      <div className="row-between">
        <span className={`badge ${status.tone}`}>{status.label}</span>
        <span className="badge">Token #{ticket.tokenId}</span>
      </div>
      <h3>{ticket.eventName}</h3>
      <div className="event-meta">
        {ticket.eventDate && <span>{dateTime(ticket.eventDate)}</span>}
        <span>
          Seat <strong>{ticket.seat}</strong> · face value {paise(ticket.faceValuePaise)}
        </span>
        {ticket.resellable ? (
          ticket.resale && (
            <span>
              Resale cap {capPercent(ticket.resale.capBps)} (max {paise(ticket.resale.maxPricePaise)})
              {ticket.resale.open ? "" : ", resale closed"}
            </span>
          )
        ) : (
          <span>Non-transferable concession seat: cannot be resold.</span>
        )}
        <TxLink hash={ticket.mintTxHash} label="Mint" />
      </div>
      {!ticket.isUsed && (
        <div className="row">
          <Link to={`/tickets/${ticket.tokenId}/qr`} className="btn btn-primary">
            Show entry QR
          </Link>
          {ticket.resellable && !ticket.activeListing && (
            <Link to={`/tickets/${ticket.tokenId}/resell`} className="btn btn-secondary">
              Resell
            </Link>
          )}
          <Link to={`/verify?token=${ticket.tokenId}`} className="btn btn-ghost">
            Verify
          </Link>
        </div>
      )}
    </article>
  );
}

export default function MyTickets() {
  const { bstId, walletAddress } = useAuth();
  const [tab, setTab] = useState("tickets");
  const [actionError, setActionError] = useState("");
  const tickets = useApi(() => api.get("/tickets").then((r) => r.data.tickets));
  const listings = useApi(() => api.get("/resale/listings/mine").then((r) => r.data));
  const { status, busy, purchase } = usePurchase();

  const refresh = () => {
    tickets.reload();
    listings.reload();
  };

  async function cancel(id) {
    setActionError("");
    try {
      await api.delete(`/resale/listings/${id}`);
      refresh();
    } catch (error) {
      setActionError(errorMessage(error));
    }
  }

  async function decline(id) {
    setActionError("");
    try {
      await api.post(`/resale/listings/${id}/decline`);
      refresh();
    } catch (error) {
      setActionError(errorMessage(error));
    }
  }

  async function accept(offer) {
    await purchase({
      createPath: `/resale/listings/${offer.id}/order`,
      confirmPath: () => `/resale/listings/${offer.id}/confirm`,
      describe: () => `Seat ${offer.seat} from ${offer.sellerBstId}`,
    });
    refresh();
  }

  const offers = listings.data?.offers || [];
  const tabs = [
    ["tickets", `Tickets${tickets.data ? ` (${tickets.data.length})` : ""}`],
    ["offers", `Offers to me${offers.length ? ` (${offers.length})` : ""}`],
    ["selling", "My listings"],
  ];

  return (
    <>
      <div className="page-header">
        <h1>My tickets</h1>
        <p>
          Your BST ID is <strong className="mono">{bstId}</strong>. Share it with a friend so they can send you a ticket.
          Tickets are held in your wallet <span className="mono">{walletAddress}</span>.
        </p>
      </div>

      <div className="tabs" role="tablist" aria-label="Ticket views">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            id={`tab-${id}`}
            type="button"
            role="tab"
            className="tab"
            aria-selected={tab === id}
            aria-controls={`panel-${id}`}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {actionError && <Alert tone="error">{actionError}</Alert>}
      {status.message && <Alert tone={status.phase === "error" ? "error" : "info"}>{status.message}</Alert>}

      <div id={`panel-${tab}`} role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {tab === "tickets" && (
          <>
            {tickets.loading && <Loading label="Loading tickets…" />}
            {tickets.error && <ErrorState message={tickets.error} onRetry={tickets.reload} />}
            {tickets.data?.length === 0 && (
              <EmptyState title="No tickets yet" action={<Link className="btn btn-primary" to="/">Browse events</Link>}>
                Tickets you buy or receive will appear here.
              </EmptyState>
            )}
            {tickets.data?.length > 0 && (
              <div className="grid">
                {tickets.data.map((ticket) => (
                  <TicketCard key={ticket.tokenId} ticket={ticket} />
                ))}
              </div>
            )}
          </>
        )}

        {tab === "offers" && (
          <div className="card">
            {listings.loading && <Loading />}
            {listings.error && <ErrorState message={listings.error} onRetry={listings.reload} />}
            {listings.data && offers.length === 0 && <p className="muted">Nobody has offered you a ticket.</p>}
            <ul className="list">
              {offers.map((offer) => (
                <li key={offer.id} className="row-between">
                  <span>
                    {offer.sellerBstId} offers seat <strong>{offer.seat}</strong> ({offer.eventId}) for {paise(offer.pricePaise)}
                  </span>
                  <span className="row">
                    <button type="button" className="btn btn-primary" disabled={busy} onClick={() => accept(offer)}>
                      Pay and accept
                    </button>
                    <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => decline(offer.id)}>
                      Decline
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {tab === "selling" && (
          <div className="card">
            {listings.loading && <Loading />}
            {listings.data?.selling.length === 0 && <p className="muted">You have not listed any tickets.</p>}
            <ul className="list">
              {listings.data?.selling.map((listing) => (
                <li key={listing.id} className="row-between">
                  <span>
                    Seat <strong>{listing.seat}</strong> ({listing.eventId}) · {paise(listing.pricePaise)}
                    {listing.private ? ` · offered to ${listing.buyerBstId}` : " · open market"}{" "}
                    <span className="badge">{listing.status}</span> <TxLink hash={listing.txHash} />
                  </span>
                  {listing.status === "listed" && (
                    <button type="button" className="btn btn-danger" onClick={() => cancel(listing.id)}>
                      Cancel<span className="sr-only"> listing for seat {listing.seat}</span>
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </>
  );
}
