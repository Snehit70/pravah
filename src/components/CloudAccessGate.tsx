import { useState, type ReactNode } from "react";
import { useMutation, useQuery } from "../lib/data";
import { api } from "../../convex/_generated/api";
import { authClient } from "../lib/auth-client";
import { Button } from "./Button";
import { LoadingSkeleton } from "./LoadingSkeleton";

/**
 * Holds the workspace back until the server says this account may use it.
 * While the gate is off (`enforced: false`) everyone passes. Once it is on,
 * an account without cloud access sees this screen instead of a workspace
 * whose every query fails. The state is a live query, so approval lets the
 * user in without a reload.
 */
export function CloudAccessGate({ children }: { children: ReactNode }) {
  const access = useQuery(api.users.getAccessState, {});
  if (access === undefined) return <LoadingSkeleton />;
  if (!access.enforced || access.state === "approved") return <>{children}</>;
  return <AccessPending requested={access.state === "pending"} />;
}

function AccessPending({ requested }: { requested: boolean }) {
  const requestCloudAccess = useMutation(api.users.requestCloudAccess);
  const [busy, setBusy] = useState<"request" | "signOut" | null>(null);
  const [failed, setFailed] = useState(false);

  const run = async (action: "request" | "signOut") => {
    setBusy(action);
    setFailed(false);
    try {
      if (action === "request") await requestCloudAccess({});
      else await authClient.signOut();
    } catch (error) {
      console.error(`Access ${action} failed`, error);
      setFailed(true);
    } finally {
      setBusy(null);
    }
  };

  return (
    <main className="flex min-h-dvh items-center justify-center bg-canvas px-6">
      <section className="w-full max-w-sm" aria-labelledby="access-pending-title">
        <h1 id="access-pending-title" className="text-lg font-semibold text-ink">
          {requested ? "Access pending" : "Cloud access needed"}
        </h1>
        <p className="mt-2 text-sm text-ink-soft">
          {requested
            ? "Your request is in. This page opens your workspace as soon as it is approved."
            : "Pravah's cloud workspace is invite-only for now. Ask for access and this page opens your workspace once it is approved."}
        </p>
        <p className="mt-2 text-sm text-ink-soft">
          The Android app works without an account, with everything kept on your phone.
        </p>
        {failed && (
          <p role="alert" className="mt-3 text-sm text-error">
            That didn't go through. Try again.
          </p>
        )}
        <div className="mt-6 flex gap-2">
          {!requested && (
            <Button size="lg" disabled={busy !== null} onClick={() => void run("request")}>
              {busy === "request" ? "Asking…" : "Ask for access"}
            </Button>
          )}
          <Button
            size="lg"
            variant={requested ? "primary" : "secondary"}
            disabled={busy !== null}
            onClick={() => void run("signOut")}
          >
            {busy === "signOut" ? "Signing out…" : "Sign out"}
          </Button>
        </div>
      </section>
    </main>
  );
}
