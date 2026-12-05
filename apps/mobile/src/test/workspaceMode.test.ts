/** @vitest-environment happy-dom */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const storage = new Map<string, string>();
let pendingRead: ((value: string | null) => void) | null = null;
const getItem = vi.fn(async (key: string) => storage.get(key) ?? null);

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: (key: string) => getItem(key),
    setItem: vi.fn(async (key: string, value: string) => {
      storage.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      storage.delete(key);
    }),
  },
}));

import {
  loadWorkspaceMode,
  resetWorkspaceMode,
  resetWorkspaceModeForTests,
  setWorkspaceMode,
  useWorkspaceMode,
  WORKSPACE_MODE_KEY,
} from "../lib/workspaceMode";

beforeEach(() => {
  storage.clear();
  getItem.mockClear();
  pendingRead = null;
  resetWorkspaceModeForTests();
});

describe("workspace mode", () => {
  it("reads nothing stored as not chosen, and reads the disk once", async () => {
    expect(await loadWorkspaceMode()).toBeNull();
    expect(await loadWorkspaceMode()).toBeNull();
    expect(getItem).toHaveBeenCalledTimes(1);
  });

  it("ignores values it does not recognise", async () => {
    storage.set(WORKSPACE_MODE_KEY, "hybrid");
    expect(await loadWorkspaceMode()).toBeNull();
  });

  it("stores the choice and survives a restart", async () => {
    await setWorkspaceMode("local");
    expect(storage.get(WORKSPACE_MODE_KEY)).toBe("local");
    resetWorkspaceModeForTests();
    expect(await loadWorkspaceMode()).toBe("local");
  });

  it("clears the stored choice when set to null", async () => {
    await setWorkspaceMode("cloud");
    await setWorkspaceMode(null);
    expect(storage.has(WORKSPACE_MODE_KEY)).toBe(false);
  });

  it("keeps a choice made while the first read is in flight", async () => {
    storage.set(WORKSPACE_MODE_KEY, "cloud");
    getItem.mockImplementationOnce(
      () => new Promise<string | null>((resolve) => (pendingRead = resolve)),
    );
    const loading = loadWorkspaceMode();
    await setWorkspaceMode("local");
    pendingRead?.("cloud");
    expect(await loading).toBe("local");
  });

  it("forgets the in-memory choice without writing after a wipe", async () => {
    await setWorkspaceMode("local");
    // The Danger Zone wipe removes every pravah_ key itself.
    storage.clear();
    resetWorkspaceMode();
    expect(await loadWorkspaceMode()).toBeNull();
    expect(storage.has(WORKSPACE_MODE_KEY)).toBe(false);
  });

  it("reports undefined until loaded, then follows changes", async () => {
    const { result } = renderHook(() => useWorkspaceMode());
    expect(result.current).toBeUndefined();
    await act(async () => {
      await loadWorkspaceMode();
    });
    expect(result.current).toBeNull();
    await act(async () => {
      await setWorkspaceMode("local");
    });
    expect(result.current).toBe("local");
  });
});
