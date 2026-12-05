// Organizer and admin tools: schedule events, change an event's resale policy, grant staff roles.
import React, { useState } from "react";
import api, { errorMessage } from "../services/api";
import { useAuth } from "../services/auth";
import { useApi } from "../hooks/useApi";
import { Alert, ErrorState, Loading } from "../components/StateViews";
import { capPercent } from "../lib/format";

function useSubmit() {
  const [state, setState] = useState({ busy: false, error: "", success: "" });
  const run = async (fn, success) => {
    setState({ busy: true, error: "", success: "" });
    try {
      await fn();
      setState({ busy: false, error: "", success });
      return true;
    } catch (error) {
      setState({ busy: false, error: errorMessage(error), success: "" });
      return false;
    }
  };
  return [state, run];
}

function Feedback({ state }) {
  return (
    <>
      {state.error && <Alert tone="error">{state.error}</Alert>}
      {state.success && <Alert tone="success">{state.success}</Alert>}
    </>
  );
}

function CreateEvent({ onCreated }) {
  const [form, setForm] = useState({ eventId: "", name: "", date: "", capPercent: 110, maxPerWallet: 4 });
  const [state, run] = useSubmit();
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });

  return (
    <form
      className="card"
      onSubmit={async (e) => {
        e.preventDefault();
        const ok = await run(
          () =>
            api.post("/admin/events", {
              eventId: form.eventId,
              name: form.name,
              date: new Date(form.date).toISOString(),
              resaleCapBps: Math.round(Number(form.capPercent) * 100),
              maxPerWallet: Number(form.maxPerWallet),
            }),
          "Event created in the database and registered on-chain."
        );
        if (ok) onCreated();
      }}
    >
      <h2>Schedule an event</h2>
      <p className="small muted">Creates 96 seats from the stadium template and registers the event with the contract.</p>
      <div className="field">
        <label htmlFor="ev-id">Event ID</label>
        <input id="ev-id" className="input" value={form.eventId} onChange={set("eventId")} placeholder="Match-004" required />
      </div>
      <div className="field">
        <label htmlFor="ev-name">Name</label>
        <input id="ev-name" className="input" value={form.name} onChange={set("name")} required />
      </div>
      <div className="field">
        <label htmlFor="ev-date">Date and time</label>
        <input id="ev-date" className="input" type="datetime-local" value={form.date} onChange={set("date")} required />
      </div>
      <div className="field">
        <label htmlFor="ev-cap">Resale cap (% of face value)</label>
        <input id="ev-cap" className="input" type="number" min={100} max={200} step={0.5} value={form.capPercent} onChange={set("capPercent")} />
        <span className="hint">Between 100% and 200%; the contract enforces these bounds.</span>
      </div>
      <div className="field">
        <label htmlFor="ev-max">Tickets per person</label>
        <input id="ev-max" className="input" type="number" min={1} max={10} value={form.maxPerWallet} onChange={set("maxPerWallet")} />
      </div>
      <Feedback state={state} />
      <button type="submit" className="btn btn-primary" disabled={state.busy}>
        {state.busy ? "Creating… (waits for the transaction)" : "Create event"}
      </button>
    </form>
  );
}

function ResalePolicy({ events, onSaved }) {
  const [eventId, setEventId] = useState("");
  const current = events.find((e) => e.eventId === eventId);
  const [cap, setCap] = useState("");
  const [open, setOpen] = useState(true);
  const [state, run] = useSubmit();

  return (
    <form
      className="card"
      onSubmit={async (e) => {
        e.preventDefault();
        const ok = await run(
          () => api.patch(`/events/${eventId}/resale-policy`, { resaleCapBps: Math.round(Number(cap) * 100), resaleOpen: open }),
          "Resale policy updated on-chain."
        );
        if (ok) onSaved();
      }}
    >
      <h2>Resale policy</h2>
      <p className="small muted">Only the event&apos;s organizer (or an admin) can change it. The new cap applies to every later resale.</p>
      <div className="field">
        <label htmlFor="rp-event">Event</label>
        <select
          id="rp-event"
          className="input"
          value={eventId}
          onChange={(e) => {
            const next = events.find((ev) => ev.eventId === e.target.value);
            setEventId(e.target.value);
            if (next) {
              setCap(next.resale.capBps / 100);
              setOpen(next.resale.open);
            }
          }}
          required
        >
          <option value="">Choose an event</option>
          {events.map((ev) => (
            <option key={ev.eventId} value={ev.eventId}>
              {ev.eventId}: {ev.name}
            </option>
          ))}
        </select>
      </div>
      {current && (
        <>
          <p className="small">
            Current: cap {capPercent(current.resale.capBps)}, resale {current.resale.open ? "open" : "closed"}.
          </p>
          <div className="field">
            <label htmlFor="rp-cap">New cap (% of face value)</label>
            <input id="rp-cap" className="input" type="number" min={100} max={200} step={0.5} value={cap} onChange={(e) => setCap(e.target.value)} />
          </div>
          <label className="checkbox field">
            <input type="checkbox" checked={open} onChange={(e) => setOpen(e.target.checked)} /> Resale open
          </label>
        </>
      )}
      <Feedback state={state} />
      <button type="submit" className="btn btn-primary" disabled={!current || state.busy}>
        Save policy
      </button>
    </form>
  );
}

function Roles() {
  const [bstId, setBstId] = useState("");
  const [role, setRole] = useState("gate");
  const [state, run] = useSubmit();
  const submit = (grant) => run(() => api.post("/admin/roles", { bstId: bstId.trim().toUpperCase(), role, grant }), grant ? "Role granted." : "Role revoked.");

  return (
    <form className="card" onSubmit={(e) => e.preventDefault()}>
      <h2>Staff roles</h2>
      <p className="small muted">Gate staff can scan tickets. Organizers manage the resale policy of events that list them.</p>
      <div className="field">
        <label htmlFor="role-user">BST ID</label>
        <input id="role-user" className="input mono" placeholder="BST-2026-00002" value={bstId} onChange={(e) => setBstId(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="role-name">Role</label>
        <select id="role-name" className="input" value={role} onChange={(e) => setRole(e.target.value)}>
          <option value="gate">Gate staff</option>
          <option value="organizer">Organizer</option>
          <option value="admin">Admin</option>
        </select>
      </div>
      <Feedback state={state} />
      <div className="row">
        <button type="button" className="btn btn-primary" disabled={!bstId || state.busy} onClick={() => submit(true)}>
          Grant
        </button>
        <button type="button" className="btn btn-danger" disabled={!bstId || state.busy} onClick={() => submit(false)}>
          Revoke
        </button>
      </div>
    </form>
  );
}

export default function Admin() {
  const { hasRole } = useAuth();
  const events = useApi(() => api.get("/events").then((r) => r.data.events));
  const isAdmin = hasRole("admin");

  if (!isAdmin && !hasRole("organizer")) {
    return <Alert tone="warning">This area is for organizers and admins.</Alert>;
  }

  return (
    <>
      <div className="page-header">
        <h1>Organizer tools</h1>
        <p>Every change here is also written to the ticket contract, so these actions wait for a blockchain transaction.</p>
      </div>
      <div className="grid grid-start">
        {isAdmin && <CreateEvent onCreated={events.reload} />}
        {events.loading && <Loading />}
        {events.error && <ErrorState message={events.error} onRetry={events.reload} />}
        {events.data && <ResalePolicy events={events.data} onSaved={events.reload} />}
        {isAdmin && <Roles />}
      </div>
    </>
  );
}
