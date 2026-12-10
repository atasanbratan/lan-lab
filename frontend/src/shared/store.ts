import { useSyncExternalStore } from "react";

/** Minimal global store: `set` merges, components subscribe with a selector. */
export function createStore<T extends object>(initial: T) {
  let state = initial;
  const subs = new Set<() => void>();
  const get = () => state;
  const set = (patch: Partial<T> | ((s: T) => Partial<T>)) => {
    const p = typeof patch === "function" ? patch(state) : patch;
    state = { ...state, ...p };
    subs.forEach((f) => f());
  };
  const subscribe = (f: () => void) => {
    subs.add(f);
    return () => subs.delete(f);
  };
  function use<R>(sel: (s: T) => R): R {
    return useSyncExternalStore(subscribe, () => sel(state));
  }
  return { get, set, subscribe, use };
}
