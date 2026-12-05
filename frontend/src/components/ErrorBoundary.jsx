import React from "react";

// After a new deployment, a tab still running the previous build requests code-split chunks that
// no longer exist. Reloading picks up the new build; the timestamp guard prevents a reload loop.
const STALE_CHUNK = /dynamically imported module|Importing a module script failed|Failed to load module script/i;
const RELOAD_KEY = "blockseat:stale-chunk-reload";

function reloadForNewBuild(error) {
  if (!STALE_CHUNK.test(String(error?.message))) return false;
  const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
  if (Date.now() - last < 60_000) return false;
  sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  window.location.reload();
  return true;
}

export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, info) {
    if (reloadForNewBuild(error)) return;
    console.error("Unhandled UI error", error, info);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="empty-state card" role="alert">
        <h2>Something went wrong</h2>
        <p>This page hit an unexpected error. Reloading usually fixes it.</p>
        <button type="button" className="btn btn-primary" onClick={() => window.location.assign("/")}>
          Back to events
        </button>
      </div>
    );
  }
}
