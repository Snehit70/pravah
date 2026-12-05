import AsyncStorage from "@react-native-async-storage/async-storage";
import { createContext, useContext, useSyncExternalStore } from "react";

/**
 * Where this install keeps its workspace.
 *
 * - `local`: on the device, in SQLite. No account, nothing sent to Convex.
 * - `cloud`: in Convex, behind a Google sign-in.
 * - `null`: not chosen yet. The sign-in screen offers both.
 *
 * Installs from before local mode stored nothing; a cached sign-in means
 * they were already in the cloud, so they stay there.
 *
 * The `pravah_` prefix keeps the choice inside the Danger Zone wipe, which
 * returns the install to the sign-in screen.
 */
export type WorkspaceMode = "local" | "cloud";

export const WORKSPACE_MODE_KEY = "pravah_workspace_mode_v1";

type State = { loaded: false } | { loaded: true; mode: WorkspaceMode | null };

let state: State = { loaded: false };
let loading: Promise<WorkspaceMode | null> | null = null;
const listeners = new Set<() => void>();

function emit(next: State) {
  state = next;
  for (const listener of [...listeners]) listener();
}

function parse(value: string | null): WorkspaceMode | null {
  return value === "local" || value === "cloud" ? value : null;
}

/** Reads the stored choice once per JS runtime. Never rejects. */
export function loadWorkspaceMode(): Promise<WorkspaceMode | null> {
  if (state.loaded) return Promise.resolve(state.mode);
  loading ??= AsyncStorage.getItem(WORKSPACE_MODE_KEY)
    .catch(() => null)
    .then((value) => {
      // A choice made while the read was in flight wins.
      if (!state.loaded) emit({ loaded: true, mode: parse(value) });
      return state.loaded ? state.mode : null;
    });
  return loading;
}

/** Records the choice. The in-memory value changes first, so the UI never waits on disk. */
export async function setWorkspaceMode(mode: WorkspaceMode | null): Promise<void> {
  emit({ loaded: true, mode });
  if (mode) await AsyncStorage.setItem(WORKSPACE_MODE_KEY, mode);
  else await AsyncStorage.removeItem(WORKSPACE_MODE_KEY);
}

/**
 * Forgets the in-memory choice after the Danger Zone wipe removed the stored
 * key, without writing anything back.
 */
export function resetWorkspaceMode() {
  emit({ loaded: true, mode: null });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function snapshot() {
  return state;
}

/** `undefined` until the stored choice has been read. */
export function useWorkspaceMode(): WorkspaceMode | null | undefined {
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  return current.loaded ? current.mode : undefined;
}

/**
 * The workspace the mounted tree runs on. The tree remounts when it changes,
 * so a component can choose hooks by it and keep their order fixed.
 */
export type ActiveWorkspace = { mode: "cloud" } | { mode: "local"; ownerId: string };

export const ActiveWorkspaceContext = createContext<ActiveWorkspace>({ mode: "cloud" });

export function useActiveWorkspace(): ActiveWorkspace {
  return useContext(ActiveWorkspaceContext);
}

/** True when cloud-only features (the agent, automation, more Google accounts) can run. */
export function useCloudFeatures(): boolean {
  return useActiveWorkspace().mode === "cloud";
}

/** Test seam: forget everything loaded in this runtime. */
export function resetWorkspaceModeForTests() {
  state = { loaded: false };
  loading = null;
}
