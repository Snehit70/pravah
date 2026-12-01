import { useMemo, type ReactNode } from "react";
import { authClient } from "./auth-client";
import { SessionSourceContext } from "./sessionSourceContext";

/** Feeds the better-auth session to the cloud tree. */
export function CloudSessionSource({ children }: { children: ReactNode }) {
  const { data, isPending } = authClient.useSession();
  const value = useMemo(() => ({ data, isPending }), [data, isPending]);
  return <SessionSourceContext.Provider value={value}>{children}</SessionSourceContext.Provider>;
}
