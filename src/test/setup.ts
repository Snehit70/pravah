import "@testing-library/jest-dom/vitest";
import { vi } from "vitest";

// Handler unit contexts use small DB doubles. Real transactional progress
// triggers are covered independently by goalProgressIntegration.test.ts.
vi.mock("../../convex/writeServer", async () => import("../../convex/_generated/server"));

// Node 25+ defines a non-functional globalThis.localStorage getter unless
// --localstorage-file is passed; provide a clean in-memory Storage in DOM tests.
if (typeof window !== "undefined" && !globalThis.localStorage) {
  const store = new Map<string, string>();
  const storage: Storage = {
    get length() { return store.size; },
    clear() { store.clear(); },
    getItem(k: string) { return store.get(k) ?? null; },
    key(i: number) { return [...store.keys()][i] ?? null; },
    removeItem(k: string) { store.delete(k); },
    setItem(k: string, v: string) { store.set(k, String(v)); },
  };
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true, writable: true });
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true, writable: true });
}

(globalThis as { __DEV__?: boolean }).__DEV__ = false;
