import { useEffect, useRef } from "react";
import { Linking } from "react-native";
import { parseGoogleLinkReturn } from "../lib/googleLink";
import { haptic } from "../lib/haptic";

type ShowToast = (next: { kind: "error" | "info"; message: string }) => void;

/** Shows a toast when the browser hands control back after linking a Google
 *  account (`pravah://sync/linked?status=…`). The account list itself is a
 *  reactive query, so it already reflects the result. */
export function useGoogleLinkReturn(showToast: ShowToast): void {
  const showToastRef = useRef(showToast);
  useEffect(() => {
    showToastRef.current = showToast;
  }, [showToast]);

  useEffect(() => {
    let cancelled = false;
    const handle = (url: string | null) => {
      const result = parseGoogleLinkReturn(url);
      if (!result || cancelled) return;
      if (result.status === "ok") {
        haptic.success();
        showToastRef.current({ kind: "info", message: "Google account linked." });
      } else {
        showToastRef.current({
          kind: "error",
          message: "Google linking didn't finish. Try again from Settings → Sync.",
        });
      }
    };
    Linking.getInitialURL()
      .then(handle)
      .catch(() => undefined);
    const subscription = Linking.addEventListener("url", ({ url }) => handle(url));
    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, []);
}
