// Session state in localStorage, exposed to React through useSyncExternalStore.
import { useSyncExternalStore } from "react";

const KEY = "blockseat_session";
const TOKEN_KEY = "blockseat_token";
const CHANGE = "blockseat-auth-change";
const EMPTY = { token: "", bstId: "", walletAddress: "", roles: [] };

let cached = read();

function read() {
  try {
    const session = JSON.parse(localStorage.getItem(KEY) || "null");
    return session?.token ? session : EMPTY;
  } catch {
    return EMPTY;
  }
}

function subscribe(callback) {
  const onChange = () => {
    cached = read();
    callback();
  };
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGE, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE, onChange);
  };
}

export function useAuth() {
  const session = useSyncExternalStore(subscribe, () => cached);
  return { ...session, isAuthed: Boolean(session.token), hasRole: (role) => session.roles?.includes(role) };
}

export function signIn({ token, user }) {
  localStorage.setItem(KEY, JSON.stringify({ token, bstId: user.bstId, walletAddress: user.walletAddress, roles: user.roles }));
  localStorage.setItem(TOKEN_KEY, token);
  window.dispatchEvent(new Event(CHANGE));
}

export function updateRoles(roles) {
  const session = read();
  if (!session.token) return;
  localStorage.setItem(KEY, JSON.stringify({ ...session, roles }));
  window.dispatchEvent(new Event(CHANGE));
}

export function signOut() {
  localStorage.removeItem(KEY);
  localStorage.removeItem(TOKEN_KEY);
  window.dispatchEvent(new Event(CHANGE));
}
