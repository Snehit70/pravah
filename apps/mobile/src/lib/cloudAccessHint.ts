import AsyncStorage from "@react-native-async-storage/async-storage";
import type { CloudAccessHint } from "./cloudAccess";

/** Not secret: only whether the last answer turned this account away. */
const CLOUD_ACCESS_HINT_KEY = "pravah_cloud_access_hint_v1";

let hint: CloudAccessHint | null = null;

function parse(raw: string | null): CloudAccessHint | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<CloudAccessHint>;
    if (typeof parsed.userId === "string" && (parsed.state === "none" || parsed.state === "pending")) {
      return { userId: parsed.userId, state: parsed.state };
    }
  } catch {
    // Unreadable: treat as no hint.
  }
  return null;
}

/** Read once at launch, alongside the auth cache, so the first render of
 *  the cloud tree already knows. Never rejects. */
export const cloudAccessHintReady: Promise<void> = AsyncStorage.getItem(CLOUD_ACCESS_HINT_KEY).then(
  (raw) => {
    hint = parse(raw);
  },
  () => undefined,
);

export function readCloudAccessHint(): CloudAccessHint | null {
  return hint;
}

export function writeCloudAccessHint(next: CloudAccessHint | null) {
  if (hint?.userId === next?.userId && hint?.state === next?.state) return;
  hint = next;
  const write = next
    ? AsyncStorage.setItem(CLOUD_ACCESS_HINT_KEY, JSON.stringify(next))
    : AsyncStorage.removeItem(CLOUD_ACCESS_HINT_KEY);
  void write.catch(() => undefined);
}
