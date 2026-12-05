import { createContext, useContext } from "react";

/**
 * The signed-in account, as the workspace sees it. Only the cloud tree reads
 * better-auth (`CloudSessionSource`); the local tree keeps the default (no
 * account, not loading), so local mode never asks the auth server for a
 * session.
 */
export type SessionSource = {
  data: { user: { id: string; email?: string | null } } | null | undefined;
  isPending: boolean;
};

const NO_SESSION: SessionSource = { data: null, isPending: false };

export const SessionSourceContext = createContext<SessionSource>(NO_SESSION);

export function useSessionSource(): SessionSource {
  return useContext(SessionSourceContext);
}
