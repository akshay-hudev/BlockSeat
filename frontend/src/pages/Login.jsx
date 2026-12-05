import React, { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import api, { errorMessage } from "../services/api";
import { signIn } from "../services/auth";
import { useAppConfig } from "../hooks/useAppConfig";
import { Alert } from "../components/StateViews";

const TURNSTILE_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY;

function useTurnstile(enabled, containerRef) {
  const [token, setToken] = useState("");
  useEffect(() => {
    if (!enabled || !SITE_KEY || !containerRef.current) return undefined;
    let widgetId;
    const render = () => {
      widgetId = window.turnstile.render(containerRef.current, { sitekey: SITE_KEY, callback: setToken });
    };
    if (window.turnstile) render();
    else {
      const script = document.createElement("script");
      script.src = TURNSTILE_SRC;
      script.async = true;
      script.onload = render;
      document.body.appendChild(script);
    }
    return () => widgetId !== undefined && window.turnstile?.remove(widgetId);
  }, [enabled, containerRef]);
  return token;
}

export default function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  const config = useAppConfig();
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState("phone");
  const [error, setError] = useState("");
  const [info, setInfo] = useState(location.state?.message || "");
  const [demoCode, setDemoCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const captchaRef = useRef(null);
  const captchaToken = useTurnstile(Boolean(config?.captchaEnabled), captchaRef);
  const codeInput = useRef(null);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const id = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [cooldown]);

  useEffect(() => {
    if (step === "code") codeInput.current?.focus();
  }, [step]);

  async function requestCode(event) {
    event?.preventDefault();
    setError("");
    setInfo("");
    setBusy(true);
    try {
      const { data } = await api.post("/auth/otp/request", { phone, ...(captchaToken && { captchaToken }) });
      setStep("code");
      setCooldown(data.resendAfterSeconds);
      setDemoCode(data.demoCode || "");
      setInfo(`We sent a 6-digit code to ${data.phoneHint}. It expires in ${Math.round(data.expiresInSeconds / 60)} minutes.`);
    } catch (err) {
      setError(errorMessage(err));
      const retry = err?.response?.data?.error?.details?.retryAfterSeconds;
      if (retry) setCooldown(retry);
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode(event) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const { data } = await api.post("/auth/otp/verify", { phone, code });
      signIn(data);
      navigate(location.state?.from || "/tickets", { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ maxWidth: 440, margin: "0 auto" }}>
      <div className="page-header">
        <h1>Sign in</h1>
        <p>Use your mobile number. New numbers get an account and a ticket wallet automatically.</p>
      </div>
      <div className="card stack">
        {info && <Alert tone="info">{info}</Alert>}
        {error && <Alert tone="error">{error}</Alert>}

        {step === "phone" ? (
          <form onSubmit={requestCode} noValidate>
            <div className="field">
              <label htmlFor="phone">Mobile number</label>
              <input
                id="phone"
                className="input"
                inputMode="numeric"
                autoComplete="tel-national"
                placeholder="98765 43210"
                maxLength={10}
                value={phone}
                onChange={(e) => setPhone(e.target.value.replace(/\D/g, ""))}
                aria-describedby="phone-hint"
                required
              />
              <span id="phone-hint" className="hint">
                10-digit Indian mobile number
              </span>
            </div>
            {config?.captchaEnabled && <div ref={captchaRef} style={{ marginBottom: "var(--space-4)" }} />}
            <button type="submit" className="btn btn-primary btn-block" disabled={busy || phone.length !== 10 || cooldown > 0}>
              {busy ? "Sending…" : cooldown > 0 ? `Try again in ${cooldown}s` : "Send code"}
            </button>
          </form>
        ) : (
          <form onSubmit={verifyCode} noValidate>
            {demoCode && (
              <Alert tone="warning">
                Demo mode: SMS is disabled, so your code is <strong className="mono">{demoCode}</strong>.
              </Alert>
            )}
            {!demoCode && config?.otpDemoMode && (
              <Alert tone="info">
                Demo mode: staff accounts (admin and gate) never get an on-screen code. The operator reads it from the
                server log.
              </Alert>
            )}
            <div className="field">
              <label htmlFor="code">6-digit code</label>
              <input
                id="code"
                ref={codeInput}
                className="input input-otp"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                aria-invalid={Boolean(error)}
                required
              />
            </div>
            <button type="submit" className="btn btn-primary btn-block" disabled={busy || code.length !== 6}>
              {busy ? "Verifying…" : "Verify and sign in"}
            </button>
            <div className="row-between" style={{ marginTop: "var(--space-3)" }}>
              <button type="button" className="btn btn-ghost" onClick={() => setStep("phone")}>
                Change number
              </button>
              <button type="button" className="btn btn-ghost" onClick={requestCode} disabled={busy || cooldown > 0}>
                {cooldown > 0 ? `Resend in ${cooldown}s` : "Resend code"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
