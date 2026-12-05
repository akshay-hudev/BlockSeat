// Public runtime configuration from GET /config (demo mode, Razorpay key, chain details).
import { useEffect, useState } from "react";
import api from "../services/api";

let cache;

export function useAppConfig() {
  const [config, setConfig] = useState(cache || null);
  useEffect(() => {
    if (cache) return undefined;
    let active = true;
    api
      .get("/config")
      .then(({ data }) => {
        cache = data;
        if (active) setConfig(data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  return config;
}

export function explorerTxUrl(config, hash) {
  return config?.explorerUrl && hash ? `${config.explorerUrl.replace(/\/+$/, "")}/tx/${hash}` : null;
}
