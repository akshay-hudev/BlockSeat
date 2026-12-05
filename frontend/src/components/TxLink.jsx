import React from "react";
import { explorerTxUrl, useAppConfig } from "../hooks/useAppConfig";
import { shortHash } from "../lib/format";

export default function TxLink({ hash, label = "Transaction" }) {
  const config = useAppConfig();
  if (!hash) return null;
  const url = explorerTxUrl(config, hash);
  return url ? (
    <a href={url} target="_blank" rel="noreferrer" className="mono small">
      {label}: {shortHash(hash)}
      <span className="sr-only"> (opens block explorer in a new tab)</span>
    </a>
  ) : (
    <span className="mono small muted" title={hash}>
      {label}: {shortHash(hash)}
    </span>
  );
}
