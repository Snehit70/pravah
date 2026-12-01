import { createContext, useContext, useMemo, type ReactNode } from "react";
import { authClient } from "./auth-client";

/**
 * The signed-in account, as the workspace sees it. Only the cloud tree reads
 * better-auth; the local tree keeps the default (no account, not loading), so
 * local mode never asks the auth server for a session.
 */
export type SessionSource = {
  data: { user: { id: string; email?: string | null } } | null | undefined;
  isPending: boolean;
};

const NO_SESSION: SessionSource = { data: null, isPending: false };

const SessionSourceContext = createContext<SessionSource>(NO_SESSION);

export function CloudSessionSource({ children }: { children: ReactNode }) {
  const { data, isPending } = authClient.useSession();
  const value = useMemo(() => ({ data, isPending }), [data, isPending]);
  return <SessionSourceContext.Provider value={value}>{children}</SessionSourceContext.Provider>;
}

export function useSessionSource(): SessionSource {
  return useContext(SessionSourceContext);
}
