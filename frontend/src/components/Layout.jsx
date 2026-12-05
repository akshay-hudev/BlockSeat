import React, { useEffect } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import BrandLogo from "./BrandLogo";
import { signOut, useAuth } from "../services/auth";
import { useAppConfig } from "../hooks/useAppConfig";

export default function Layout({ children }) {
  const { isAuthed, bstId, hasRole } = useAuth();
  const config = useAppConfig();
  const navigate = useNavigate();

  useEffect(() => {
    const onExpired = () => {
      signOut();
      navigate("/login", { state: { message: "Your session expired. Sign in again." } });
    };
    window.addEventListener("blockseat-session-expired", onExpired);
    return () => window.removeEventListener("blockseat-session-expired", onExpired);
  }, [navigate]);

  return (
    <div className="app-shell">
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      {config?.otpDemoMode && (
        <div className="demo-banner" role="note">
          Demo mode: SMS is disabled and login codes are shown on screen, so phone numbers are not verified. Payments use
          Razorpay test mode.
        </div>
      )}
      <header className="site-header">
        <div className="container">
          <Link to="/" className="brand">
            <BrandLogo alt="" />
            BlockSeat
          </Link>
          <nav className="nav" aria-label="Main">
            <NavLink to="/" end>
              Events
            </NavLink>
            {isAuthed && <NavLink to="/tickets">My tickets</NavLink>}
            <NavLink to="/verify">Verify a ticket</NavLink>
            {isAuthed && hasRole("gate") && <NavLink to="/gate">Gate scanner</NavLink>}
            {isAuthed && (hasRole("admin") || hasRole("organizer")) && <NavLink to="/admin">Organizer</NavLink>}
            {isAuthed ? (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  signOut();
                  navigate("/");
                }}
                aria-label={`Sign out ${bstId}`}
              >
                Sign out
              </button>
            ) : (
              <NavLink to="/login">Sign in</NavLink>
            )}
          </nav>
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        <div className="container">{children}</div>
      </main>
      <footer className="site-footer">
        <div className="container row-between">
          <span>BlockSeat: tickets as NFTs with an on-chain resale cap.</span>
          {config?.contractAddress && (
            <span className="mono" title="Ticket contract address">
              Contract {config.contractAddress.slice(0, 10)}… on chain {config.chainId}
            </span>
          )}
        </div>
      </footer>
    </div>
  );
}
