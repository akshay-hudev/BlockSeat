// Shared HTTP client. The API base URL comes from VITE_API_BASE_URL; a production build without
// it fails loudly instead of silently calling localhost.
import axios from "axios";

const configured = import.meta.env.VITE_API_BASE_URL;
if (!configured && import.meta.env.PROD) {
  throw new Error("VITE_API_BASE_URL must be set for production builds");
}
const baseURL = (configured || "http://localhost:5000").replace(/\/+$/, "");

const api = axios.create({ baseURL, timeout: 30000 });

api.interceptors.request.use((config) => {
  const token = localStorage.getItem("blockseat_token");
  if (token && !config.headers.Authorization) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401 && localStorage.getItem("blockseat_token")) {
      window.dispatchEvent(new Event("blockseat-session-expired"));
    }
    return Promise.reject(error);
  }
);

/** Human-readable message from the API's standard error body. */
export function errorMessage(error, fallback = "Something went wrong. Please try again.") {
  const body = error?.response?.data?.error;
  if (body?.code === "VALIDATION_FAILED" && Array.isArray(body.details) && body.details[0]) {
    return body.details[0].message;
  }
  if (body?.message) return body.message;
  if (error?.code === "ECONNABORTED" || error?.message === "Network Error") {
    return "Could not reach the BlockSeat API. Check your connection and try again.";
  }
  return error?.message || fallback;
}

export const errorCode = (error) => error?.response?.data?.error?.code || null;

export default api;
