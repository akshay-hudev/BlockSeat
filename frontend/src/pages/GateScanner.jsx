// Gate staff scan the holder's rotating QR code. The API verifies the token, checks the on-chain
// owner and burns the ticket; this page only shows the outcome.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Html5Qrcode } from "html5-qrcode";
import api, { errorCode, errorMessage } from "../services/api";
import { useAuth } from "../services/auth";
import TxLink from "../components/TxLink";
import { Alert } from "../components/StateViews";

const READER_ID = "gate-reader";
const REASONS = {
  TICKET_USED: "Already used: this ticket was admitted before.",
  QR_EXPIRED: "Code expired: ask the holder to refresh their screen.",
  QR_STALE: "Old code: this ticket was resold after the code was generated.",
  QR_INVALID: "Not a BlockSeat ticket.",
  OWNER_MISMATCH: "Ownership mismatch between the app and the blockchain. Send to the help desk.",
  ADMISSION_IN_PROGRESS: "Being admitted at another gate right now.",
};

export default function GateScanner() {
  const { hasRole } = useAuth();
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const [scanning, setScanning] = useState(false);
  const [manual, setManual] = useState("");
  const scanner = useRef(null);
  const lastToken = useRef("");

  const admit = useCallback(async (qrToken) => {
    if (!qrToken || qrToken === lastToken.current) return;
    lastToken.current = qrToken;
    setBusy(true);
    try {
      const { data } = await api.post("/gate/admit", { qrToken });
      setResult({ ok: true, data });
    } catch (error) {
      const code = errorCode(error);
      setResult({ ok: false, message: REASONS[code] || errorMessage(error) });
    } finally {
      setBusy(false);
      setTimeout(() => {
        lastToken.current = "";
      }, 3000);
    }
  }, []);

  const stop = useCallback(async () => {
    if (scanner.current?.isScanning) await scanner.current.stop();
    setScanning(false);
  }, []);

  async function start() {
    setCameraError("");
    try {
      scanner.current ??= new Html5Qrcode(READER_ID);
      await scanner.current.start({ facingMode: "environment" }, { fps: 10, qrbox: 240 }, (text) => admit(text), () => {});
      setScanning(true);
    } catch (error) {
      setCameraError(`Camera unavailable: ${error?.message || error}. Use manual entry below.`);
    }
  }

  useEffect(() => () => {
    stop();
  }, [stop]);

  if (!hasRole("gate")) {
    return <Alert tone="warning">The gate scanner is for gate staff. Ask an admin to grant your account the gate role.</Alert>;
  }

  return (
    <div style={{ maxWidth: 560, margin: "0 auto" }} className="stack">
      <div className="page-header">
        <h1>Gate scanner</h1>
        <p>Scan the holder&apos;s entry QR. A valid ticket is burned on-chain and cannot be scanned again.</p>
      </div>

      <div aria-live="assertive">
        {busy && <Alert tone="info">Checking ticket…</Alert>}
        {result?.ok && (
          <div className="scan-result ok">
            <h2>Admit</h2>
            <p>
              {result.data.eventName} · seat <strong>{result.data.seat}</strong> · token #{result.data.tokenId}
            </p>
            <TxLink hash={result.data.txHash} label="Burn" />
          </div>
        )}
        {result && !result.ok && (
          <div className="scan-result fail">
            <h2>Do not admit</h2>
            <p>{result.message}</p>
          </div>
        )}
      </div>

      <div className="card stack">
        <div id={READER_ID} className="scanner-view" aria-label="Camera preview" />
        {cameraError && <Alert tone="error">{cameraError}</Alert>}
        {scanning ? (
          <button type="button" className="btn btn-secondary btn-block" onClick={stop}>
            Stop camera
          </button>
        ) : (
          <button type="button" className="btn btn-primary btn-block" onClick={start}>
            Start camera
          </button>
        )}
      </div>

      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          admit(manual.trim());
        }}
      >
        <div className="field">
          <label htmlFor="manual-token">Manual entry</label>
          <textarea
            id="manual-token"
            className="input mono"
            rows={3}
            value={manual}
            onChange={(e) => setManual(e.target.value)}
            placeholder="Paste the QR token if the camera cannot read it"
          />
        </div>
        <button type="submit" className="btn btn-secondary" disabled={!manual.trim() || busy}>
          Check ticket
        </button>
      </form>
    </div>
  );
}
