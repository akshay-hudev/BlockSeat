// Loads data for a page with explicit loading, error and reload states.
import { useCallback, useEffect, useState } from "react";
import { errorMessage } from "../services/api";

export function useApi(load, deps = []) {
  const [state, setState] = useState({ data: null, error: null, loading: true });

  const run = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await load();
      setState({ data, error: null, loading: false });
    } catch (error) {
      setState({ data: null, error: errorMessage(error), loading: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    run();
  }, [run]);

  return { ...state, reload: run };
}
