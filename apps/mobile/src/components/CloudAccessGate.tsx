import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api } from "../../../../convex/_generated/api";
import { useConfirm } from "../hooks/useConfirm";
import { useGoogleAuth } from "../hooks/useGoogleAuth";
import { removeWorkspaceSnapshot } from "../hooks/useWorkspaceSnapshot";
import { forgetGoalCaches } from "../lib/goalsStorage";
import { hasCachedAuthSessionHint } from "../lib/auth-client";
import { cloudAccessHintFor, cloudAccessView } from "../lib/cloudAccess";
import { readCloudAccessHint, writeCloudAccessHint } from "../lib/cloudAccessHint";
import { classifyError, mobileLogger } from "../lib/logger";
import { useSessionSource } from "../lib/sessionSourceContext";
import { setWorkspaceMode } from "../lib/workspaceMode";
import { useStoreAuth, useStoreMutation, useStoreQuery } from "../store";
import { clearHomeWidgets } from "../widget/useHomeWidget";
import { BootScreen } from "./BootScreen";

/** How long a fresh sign-in waits for the server's answer before the
 *  workspace opens anyway. */
const CHECK_TIMEOUT_MS = 8_000;

type Busy = "ask" | "phone" | "signOut";

/**
 * Holds the cloud workspace back from an account the server turns away.
 * The workspace's queries throw for such an account, so the access screen
 * has to stand in for the whole workspace, not render inside it. Sits
 * outside the workspace's error boundary: when the answer turns into "no"
 * while the workspace is open, the access screen replaces it, error or not.
 * While the gate is off (`enforced: false`) everyone passes.
 */
export function CloudAccessGate({ children }: { children: ReactNode }) {
  const session = useSessionSource();
  const userId = session.data?.user.id ?? null;
  const { isAuthenticated } = useStoreAuth();
  const access = useStoreQuery(api.users.getAccessState, userId && isAuthenticated ? {} : "skip");

  // A session restored at launch opens the workspace at once, as it always
  // has (it may be offline). One that starts after a sign-in in this run
  // waits for the answer, for a few seconds at most.
  const [restoredAtLaunch] = useState(() => hasCachedAuthSessionHint());
  const [sessionEnded, setSessionEnded] = useState(false);
  const [checkTimedOut, setCheckTimedOut] = useState(false);
  const [previousUserId, setPreviousUserId] = useState(userId);
  if (previousUserId !== userId) {
    setPreviousUserId(userId);
    if (previousUserId && !userId) setSessionEnded(true);
    setCheckTimedOut(false);
  }

  useEffect(() => {
    if (!userId || !access) return;
    writeCloudAccessHint(cloudAccessHintFor(userId, access));
  }, [access, userId]);

  const view = cloudAccessView({
    userId,
    access,
    hint: readCloudAccessHint(),
    signedInThisRun: (!restoredAtLaunch || sessionEnded) && !checkTimedOut,
  });

  const checking = view.kind === "checking";
  useEffect(() => {
    if (!checking) return;
    const timer = setTimeout(() => setCheckTimedOut(true), CHECK_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [checking]);

  const confirm = useConfirm();
  const requestCloudAccess = useStoreMutation(api.users.requestCloudAccess);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { handleSignOut: authSignOut } = useGoogleAuth({
    googleWebClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID,
    googleIosClientId: process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID || undefined,
    showToast: (next) => setNotice(next.message),
  });

  const run = useCallback(
    async (kind: Busy, work: () => Promise<void>) => {
      if (busy) return;
      setBusy(kind);
      setNotice(null);
      try {
        await work();
      } catch (error) {
        mobileLogger.warn("cloud_access_action_failed", { action: kind, errorType: classifyError(error) });
        setNotice("That didn't go through. Try again.");
      } finally {
        setBusy(null);
      }
    },
    [busy],
  );

  // The same clean-up as signing out from Settings. No workspace is
  // mounted here, so it works on storage directly.
  const leave = useCallback(
    async (nextMode: "local" | null) => {
      await removeWorkspaceSnapshot();
      await clearHomeWidgets();
      await forgetGoalCaches();
      await authSignOut();
      await setWorkspaceMode(nextMode);
    },
    [authSignOut],
  );

  const ask = () =>
    void run("ask", async () => {
      await requestCloudAccess({});
      mobileLogger.info("cloud_access_requested", { from: "cloud_gate" });
    });
  const usePhone = () =>
    void run("phone", async () => {
      const accepted = await confirm({
        title: "Use Pravah on this phone?",
        message:
          "This signs you out. Tasks and Goals stay only on this phone. You can ask to sync later from Settings → Account.",
        confirmLabel: "Use on this phone",
      });
      if (!accepted) return;
      mobileLogger.info("workspace_mode_chosen", { mode: "local", from: "cloud_gate" });
      await leave("local");
    });
  const signOut = () => void run("signOut", () => leave(null));

  if (view.kind === "open") return <>{children}</>;
  if (view.kind === "checking") return <BootScreen title="Checking your account…" footnote={null} />;

  const usePhoneAction = { label: "Use on this phone instead", onPress: usePhone };
  const signOutAction = { label: busy === "signOut" ? "Signing out…" : "Sign out", onPress: signOut };
  return view.requested ? (
    <BootScreen
      title="Access pending"
      detail="Your request is in. Pravah opens your workspace as soon as it is approved."
      actionLabel={usePhoneAction.label}
      onActionPress={usePhone}
      secondaryActions={[signOutAction]}
      busy={busy !== null}
      notice={notice}
      footnote={null}
    />
  ) : (
    <BootScreen
      title="Cloud access needed"
      detail="Pravah's cloud is invite-only for now. Ask for access, or keep your tasks on this phone without an account."
      actionLabel={busy === "ask" ? "Asking…" : "Ask for access"}
      onActionPress={ask}
      secondaryActions={[usePhoneAction, signOutAction]}
      busy={busy !== null}
      notice={notice}
      footnote={null}
    />
  );
}
