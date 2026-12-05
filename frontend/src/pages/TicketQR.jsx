// Entry QR: fetches a fresh server-signed token before the current one expires. The browser
// never holds a secret, so it cannot generate codes on its own.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { QRCodeSVG } from "qrcode.react";
import api, { errorCode, errorMessage } from "../services/api";
import { Alert, Loading } from "../components/StateViews";

const REFRESH_MARGIN_SECONDS = 5;

export default function TicketQR() {
  const { tokenId } = useParams();
  const [qr, setQr] = useState(null);
  const [error, setError] = useState("");
  const [used, setUsed] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const timer = useRef(null);

  const refresh = useCallback(async () => {
    clearTimeout(timer.current);
    if (document.visibilityState === "hidden") return;
    try {
      const { data } = await api.post(`/tickets/${tokenId}/qr`);
      setQr(data);
      setSecondsLeft(data.ttlSeconds);
      setError("");
      timer.current = setTimeout(refresh, Math.max(5, data.ttlSeconds - REFRESH_MARGIN_SECONDS) * 1000);
    } catch (err) {
      if (errorCode(err) === "TICKET_USED") setUsed(true);
      setError(errorMessage(err));
      setQr(null);
    }
  }, [tokenId]);

  useEffect(() => {
    refresh();
    const onVisible = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  useEffect(() => {
    if (!qr) return undefined;
    const tick = () => setSecondsLeft(Math.max(0, Math.round((new Date(qr.expiresAt) - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [qr]);

  return (
    <div className="qr-panel stack">
      <Link to="/tickets" className="small">
        ← My tickets
      </Link>
      <h1>Entry code</h1>
      {used && <Alert tone="info">This ticket has been scanned and burned. It cannot be used again.</Alert>}
      {error && !used && (
        <Alert tone="error">
          {error}{" "}
          <button type="button" className="btn btn-secondary" onClick={refresh}>
            Retry
          </button>
        </Alert>
      )}
      {!qr && !error && <Loading label="Generating your code…" />}
      {qr && (
        <>
          <div className="qr-frame">
            <QRCodeSVG value={qr.token} size={260} level="M" title={`Entry QR code for ticket ${tokenId}`} />
          </div>
          <div className="progress" aria-hidden="true">
            <span style={{ width: `${(secondsLeft / qr.ttlSeconds) * 100}%` }} />
          </div>
          <p className="small muted">
            Refreshes automatically. This code expires in {secondsLeft}s, so screenshots stop working.
          </p>
          <p className="small muted">Show this screen at the gate. Staff will scan it once and the ticket is burned on entry.</p>
        </>
      )}
    </div>
  );
}
