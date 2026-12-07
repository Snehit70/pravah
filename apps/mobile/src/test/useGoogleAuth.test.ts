/** @vitest-environment happy-dom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const googleHasPlayServicesMock = vi.fn();
const googleSignInMock = vi.fn();
const googleSignOutMock = vi.fn();
const authSignInSocialMock = vi.fn();
const authSignOutMock = vi.fn();
const toastMock = vi.fn();
const hapticErrorMock = vi.fn();
const loggerInfoMock = vi.fn();
const loggerWarnMock = vi.fn();
const loggerErrorMock = vi.fn();

vi.mock("@react-native-google-signin/google-signin", () => ({
  GoogleSignin: {
    configure: vi.fn(),
    hasPlayServices: (...a: unknown[]) => googleHasPlayServicesMock(...a),
    signIn: (...a: unknown[]) => googleSignInMock(...a),
    signOut: (...a: unknown[]) => googleSignOutMock(...a),
  },
}));
vi.mock("../lib/auth-client", () => ({
  authClient: {
    signIn: { social: (...a: unknown[]) => authSignInSocialMock(...a) },
    signOut: (...a: unknown[]) => authSignOutMock(...a),
  },
}));
vi.mock("../lib/haptic", () => ({ haptic: { warning: vi.fn(), error: () => hapticErrorMock() } }));
vi.mock("../lib/logger", () => ({
  classifyError: () => "network",
  createActionId: () => "auth-test-action",
  mobileLogger: {
    info: (...a: unknown[]) => loggerInfoMock(...a),
    warn: (...a: unknown[]) => loggerWarnMock(...a),
    error: (...a: unknown[]) => loggerErrorMock(...a),
    debug: vi.fn(),
  },
}));

import { useGoogleAuth } from "../hooks/useGoogleAuth";

describe("useGoogleAuth", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    googleHasPlayServicesMock.mockResolvedValue(undefined);
    googleSignInMock.mockResolvedValue({ type: "success", data: { idToken: "id-token" } });
    googleSignOutMock.mockResolvedValue(undefined);
    authSignInSocialMock.mockResolvedValue({ data: { redirect: false }, error: null });
    authSignOutMock.mockResolvedValue(undefined);
  });

  const renderAuth = () =>
    renderHook(() => useGoogleAuth({ googleWebClientId: "web-client-id", googleIosClientId: "ios-client-id", showToast: toastMock }));

  it("logs success on valid Google ID token and resets signing-in state", async () => {
    const { result } = renderAuth();
    await waitFor(() => expect(result.current.canGoogleSignIn).toBe(true));
    await act(async () => { await result.current.handleGoogleSignIn(); });
    expect(authSignInSocialMock).toHaveBeenCalledWith(expect.objectContaining({ provider: "google", idToken: { token: "id-token" } }));
    expect(loggerInfoMock).toHaveBeenCalledWith("login_success", expect.anything());
    expect(result.current.isSigningIn).toBe(false);
  });

  it("surfaces rejected sign-in message or HTTP status fallback without logging success", async () => {
    authSignInSocialMock.mockResolvedValueOnce({ data: null, error: { status: 404, code: "PROVIDER_NOT_FOUND", message: "Provider not found" } });
    const { result } = renderAuth();
    await waitFor(() => expect(result.current.canGoogleSignIn).toBe(true));
    await act(async () => { await result.current.handleGoogleSignIn(); });
    expect(toastMock).toHaveBeenCalledWith({ kind: "error", message: "Sign-in rejected: Provider not found" });
    expect(hapticErrorMock).toHaveBeenCalled();
    expect(loggerInfoMock).not.toHaveBeenCalledWith("login_success", expect.anything());

    authSignInSocialMock.mockResolvedValueOnce({ data: null, error: { status: 503, statusText: "" } });
    await act(async () => { await result.current.handleGoogleSignIn(); });
    expect(toastMock).toHaveBeenLastCalledWith({ kind: "error", message: "Sign-in rejected: HTTP 503" });
  });

  it("retries sign-out to completion and blocks sign-in while signing out", async () => {
    authSignOutMock.mockRejectedValueOnce(new Error("n1")).mockRejectedValueOnce(new Error("n2")).mockResolvedValueOnce(undefined);
    const { result } = renderAuth();
    await act(async () => { await result.current.handleSignOut(); });
    expect(authSignOutMock).toHaveBeenCalledTimes(3);
    expect(loggerWarnMock).toHaveBeenCalled();
    expect(loggerInfoMock).toHaveBeenCalledWith("signout_succeeded", expect.objectContaining({ attempt: 3 }));

    let resolveOut!: () => void;
    authSignOutMock.mockImplementationOnce(() => new Promise<void>((r) => { resolveOut = r; }));
    let pendingOut!: Promise<void>;
    await act(async () => { pendingOut = result.current.handleSignOut(); await Promise.resolve(); });
    expect(result.current.isSigningOut).toBe(true);
    await act(async () => { await result.current.handleGoogleSignIn(); });
    expect(authSignInSocialMock).not.toHaveBeenCalled();
    resolveOut();
    await pendingOut;
  });
});
