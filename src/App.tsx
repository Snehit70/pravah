import { lazy, Suspense } from "react";
import { Authenticated, AuthLoading, Unauthenticated } from "./lib/data";
import { LoadingSkeleton } from "./components/LoadingSkeleton";
import { Landing } from "./components/Landing";
import { CloudAccessGate } from "./components/CloudAccessGate";

const loadAuthenticatedApp = () => import("./components/AuthenticatedApp");
const AuthenticatedApp = lazy(() =>
  loadAuthenticatedApp().then((module) => ({
    default: module.AuthenticatedApp,
  }))
);

/** Starts the workspace download while the access check is in flight, so
 *  the check adds no wait of its own. */
function PreloadWorkspace() {
  void loadAuthenticatedApp();
  return null;
}

export function App() {
  return (
    <>
      <AuthLoading>
        <LoadingSkeleton />
      </AuthLoading>
      <Unauthenticated>
        <Landing />
      </Unauthenticated>
      <Authenticated>
        <PreloadWorkspace />
        <CloudAccessGate>
          <Suspense fallback={<LoadingSkeleton />}>
            <AuthenticatedApp />
          </Suspense>
        </CloudAccessGate>
      </Authenticated>
    </>
  );
}
