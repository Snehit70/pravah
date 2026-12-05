# PRD: Mobile Local Mode (Local-First by Default, Cloud by Approval)

Status: v1. Council-reviewed by Codex gpt-6.2-sol (high) and Claude Opus 5.5 (high) over two rounds. Both gave the verdict "approve with changes", and the changes are folded in below.
Scope: `apps/mobile/`, plus the server changes the access gate needs. Web gets one addition, the pending screen in §9. CLI and extension: no changes beyond the gate.

## Problem Statement

Every mobile user reads and writes through Convex: tasks, goals, goal links, goal progress, image collections, Google accounts, the Gmail review queue, the import ledger and the overdue-reflow ledger. Convex usage is the cost that stops Pravah from scaling. The owner wants to hand the app to more people without each new user adding load to the database.

## Solution

The mobile app gets two data modes.

- **Local mode, the default for new users.** All planning data lives on the device in SQLite. The user needs no account. Nothing they do writes to Convex.
- **Cloud mode, by approval.** It works exactly as the app does today. A local user who wants it signs in and requests access. The owner approves them by hand. The device then uploads its data once and switches to cloud mode.

**Benchmark:** the currently deployed app. Cloud mode must not regress. Local mode keeps every feature and workflow except the agent features, which stay visible but locked.

## User Decisions (locked by the owner)

1. **Mobile only.** Web stays cloud-only.
2. **Login screen:** "Continue with Google" stays, and a second button under it opens the app in local mode. Local mode never asks for sign-in.
3. **Cloud is for the agent experience.** Local users lose only the agent features: automation credentials, the CLI, and external agents that use the HTTP API. They keep everything else.
4. **Locked features are not removed.** They render blurred or darkened, with a "Sync to unlock" call to action.
5. **Request flow:** Settings → Account → "Request sync". It requires a Google sign-in and writes a pending request.
6. **Approval is by hand.** A boolean on the `users` row, false by default. The owner flips it in the Convex dashboard. There is no admin UI.
7. **Gmail scan, Calendar import and task images stay available in local mode.** Images stay on the device.
8. **No regressions.** An existing user who updates the app notices no change.

## Council Rulings

| Question | Ruling | Why |
|---|---|---|
| Storage engine | **SQLite (`expo-sqlite`)** | Android AsyncStorage has about a 6 MB total cap and a roughly 2 MB per-value read limit. The widget's headless task and the app both write, so writes need transactions. Timeline windows need indexed range queries. Both models agreed. |
| Approved users | **One-time upload, then today's cloud mode** | Two-way sync would mean re-implementing `writeServer` triggers, reflow ledgers and image claims on the client. Both models agreed. |
| Gmail/Calendar in local mode | **On-device (Option B): the Google Sign-In SDK plus direct Google API calls. One linked account in local mode.** | The SDK is already in the binary (`useGoogleAuth.ts:44-48`). On Android, `addScopes` + `getTokens()` mints `gmail.readonly`/`calendar.readonly` tokens with no client secret. The scan and import heuristics are already pure (`gmailScanModel.ts`, `calendarImportModel.ts`). The broker alternative (Codex) keeps multi-account, but it puts an open refresh endpoint on Convex, and rate-limiting that endpoint needs database writes. That brings back the cost this PRD removes. **The owner must confirm one thing: local mode supports one Google account, and linking several stays a cloud feature (see Open Decision).** |
| Gate timing | **Stage the fields early. Enforce last.** | Enforcing early locks out fresh installs of the current APK, which have no local button, and every new web sign-up. Both models agreed after cross-review. |
| Gate scope | **All clients, enforced at the owner level** | The server cannot tell which client created an account. A mobile-only gate would let the same Google identity reach the cloud through the web. |
| Native carrier | **Ship `expo-sqlite` early in a carrier APK, with its plugin config settled** | The runtime is an injected `native-N` string checked against a native fingerprint (`app.config.ts:10-15,199`). Once the carrier is installed, later slices ship OTA, which matches the OTA-safe preference. `minimumRuntime` is bumped only at enforcement, once the full entry path exists. |

## Open Decision (owner)

**Multi-account Google linking in local mode.** The deployed app lets a signed-in user link several Google accounts. With the on-device design, a local user can link exactly one Google account. Choices:

- **(Recommended)** One account in local mode. Multi-account linking becomes a "Sync to unlock" feature. Zero server cost.
- A stateless OAuth broker on Convex: multi-account in local mode, at the cost of function calls on every token refresh and an endpoint that needs abuse protection.

## Codebase Facts (verified by the council)

- **15 non-test mobile files use Convex.** The largest is `App.tsx` (2,326 lines). It wires about 40 hooks: overdue reflow preview/apply/undo (`:472-473,643`), `goalProgress.list/prepare` (`:297-301`), paginated `goals.listTasks` (`:304`), `bulkCreateTasks`/`undoBulkCreateTasks` (`:1027-1028`), and the image pipeline and budget (`:351,442-453`). The rest are hooks (`useTaskQueries`, `useTaskMutations`, `useGoalMutations`, `useConvexGoalsSync`, `useWorkspaceState`, `useMobileRelease`), the widget (`useHomeWidget`, `widgetRemote.ts`), components (`Kairo`, `SettingsSheet`, `GoogleAccountsSection`, `CalendarImportSheet`, `GmailReviewSection`) and the provider (`convex.tsx`). **The seam is mostly an `App.tsx` refactor.**
- **Server-side behavior that local mode must reproduce:**
  - `writeServer.ts:9-33` triggers maintain `goalProgress`/`goalProgressContributions` and the `watchTasks` projection on every task or goal-link write. Locally, goal progress is a pure derivation. The watch projection serves the CLI only, so it is not needed locally.
  - Overdue reflow is user-triggered, not a cron. It does a preview with an expiry, an apply, and an undo of the latest operation only, all backed by `overdueReflowOperations` (`overdueReflow.ts:504,573,586,709-731`).
  - Soft delete: a 30-minute recovery cutoff (`tasks.ts:1253`) that does not depend on the purge cadence. Restore keeps lane positions (`tasks.ts:195`). Legacy lifecycle interpretation is in `taskLifecycle.ts:27`.
  - Intake undo keeps tasks that have images. Otherwise it deletes links, ledger rows and tasks, and reopens approved Gmail items (`intake.ts:172`).
- **The real crons** (`crons.ts`): cancelled-task purge every 72h, automation idempotency purge every 1h, image provider usage every 6h, stale image uploads every 15m. Locally, the only one that matters is the purge, and it runs when the app opens.
- **Session gates in `App.tsx` that local mode hits:** progress (`:297`), overdue preview (`:643`), goal sync (`:648`) and reminders (`:671`) are all gated on `Boolean(session)`. `App.tsx:796-799` **clears the workspace snapshot whenever there is no settled session.**
- **Existing offline layer for cloud mode:** `useRetryQueue` and `useWorkspaceSnapshot` (`App.tsx:365,949`). Local mode bypasses both.
- **`Id<"tasks">` is assumed throughout:** Kairo (`:569-571`), `RetryPayload` (`useRetryQueue.ts:6-39`) and `MobileTask`.
- **Widget headless path:** `widgetRemote.ts:68-71` returns `"auth"` without a session hint, and `widgetModel.ts:458` then shows "Sign in again to sync".
- **Goals** already have an AsyncStorage store (`goalsStorage.ts`, key `pravah_long_term_goals_v1`, not owner-scoped). `useConvexGoalsSync` uploads the local cache when the server list is empty, so a pending session that enters cloud mode early would fire this.
- **Google today** is server-side web OAuth with a client secret. Link-session rows are written at `googleAccounts.ts:135-141` and consumed at `:468`. Refresh tokens are stored encrypted. The scan writes `reviewQueue`. Calendar confirm writes `importLedger`.
- **`claimLegacyData` (`users.ts:57-86`)** runs `.collect()` over six full tables for every new user. It also hands every unowned legacy row to whoever calls it first. **This is a cost bug and a security bug on exactly the path this PRD opens.**
- **Auth helpers bypassed:** `tasks.ts:947` (`completeTaskFromWidget`) and `automation.ts:181` read identity directly. The bearer-credential HTTP path (`automationHttpAuth.ts`) has no identity at all.

## Architecture

### 1. Data-access seam
A `PravahStore` interface (`apps/mobile/src/store`): tasks, goals, goal links, goal progress, image collections, review queue, import ledger, reflow operations, all with subscribe semantics.
- The Convex function references are the contract. Call sites use `useStoreQuery(api.tasks.getTimeline, args)`, `useStoreMutation`, `useStoreAction`, `useStorePaginatedQuery` and `useStoreClient`. A store answers each reference with the same argument and result types, so call sites never branch on the mode. A function a store does not implement is cloud-only.
- The store is selected once before the workspace tree mounts (`selectStore`). Switching stores remounts that tree, so hook order never changes.
- An ESLint rule bans the raw `convex/react` data hooks in mobile code outside `src/store`. Account bootstrap (`useWorkspaceState`) and the release channel (`useMobileRelease`) stay on Convex.
- `ConvexStore` wraps today's calls unchanged, including the `"skip"` timing, the retry queue and the snapshot.
- `LocalStore` answers the same references by running the server functions themselves on the device (§2), so query shapes (inbox, near and later timeline, completed history, completed today, paginated goal tasks) and mutation semantics (bulk capture with undo, reflow preview/apply/undo, soft delete with the 30-minute undo, restore) match by construction.
- IDs: local documents get `<table>_<random>` IDs, so `normalizeId` can still tell tables apart. `Id<"tasks">` is a branded string at runtime, so local IDs carry the same brand and no mobile type changes. The upload remaps them to server IDs (§5).

### 2. The server functions run on the device
*Revised during implementation (slice 4). The council asked for pure domain modules extracted from `tasks.ts` and shared with `LocalStore`. The build runs the registered Convex functions instead, which leaves the web, CLI and HTTP code untouched.*

Every Convex registration keeps its handler as `_handler`. `LocalRuntime` (`apps/mobile/src/store/local/`) looks a function reference up by name (`tasks:addTask`) in a fixed module list (`localModules.ts`: `tasks`, `goals`, `goalProgress`, `overdueReflow`, plus the image modules from slice 7 and the Google modules from slice 8) and calls that handler with a ctx backed by `LocalDatabase`:
- `db`: get, insert, patch, replace, delete and `normalizeId`, in both the `(id)` and `(table, id)` forms, plus indexed queries with ranges, `order`, `filter`, `take`, `first`, `unique`, `collect` and cursor `paginate`. Ordering follows Convex: index fields, then `_creationTime`, then `_id`, compared with Convex's own `compareValues`. Index definitions come from `convex/schema.ts`.
- `auth.getUserIdentity()` returns a device identity, so `requireTokenIdentifier` works unchanged.
- `scheduler.runAfter`/`runAt` run local functions after the commit, in their own transaction. Server-only follow-ups (image provider cleanup) are dropped.
- `runQuery`/`runMutation` share the caller's transaction, as in Convex.

Mutations run one at a time and commit atomically; a handler that throws leaves nothing behind. Queries queue behind running mutations, so they read a consistent state. Arguments and results cross as Convex values (`undefined` fields drop, an `undefined` result arrives as `null`). The `writeServer` triggers (goal progress, watch projection) run too, because `customMutation` wraps `ctx.db` before the handler sees it.

A function outside the module list, with no local override, is cloud-only and rejects with `CloudOnlyError`. Gmail, Calendar and images get local overrides in slices 7 and 8. A module joins the list only when its whole import graph is free of Node APIs, network calls and server environment variables.

Parity tests (`src/test/localRuntimeParity.test.ts`) run the same scripts through `convex-test` and the local runtime and compare the outputs after normalizing IDs and timestamps: task lifecycle, inbox batches, goals with progress and pagination, reflow preview/apply/undo, plus raw `ctx.db` semantics. A server change that the device would run differently fails CI.

### 3. SQLite
WAL mode. A single migration owner; the headless widget task waits for migrations and retries on busy. **Migrations are forward-compatible.** An OTA rollback (`mobile-rollback.yml`) republishes an older bundle against a newer schema, so the older bundle must be able to open it or refuse cleanly. The Danger Zone reset (`dataReset.ts:47`) also deletes the database file and the local image directory.

As built (slice 5, `sqlitePersistence.ts`):
- One file, `pravah-local.db`, with a `documents (id, table_name, body)` table holding each document as Convex JSON, and a `meta` table. New fields need no migration.
- `PRAGMA user_version` records the layout. A bundle that finds a newer layout refuses to open it (`LocalDataTooNewError`) instead of writing to it.
- `meta.device_id` is created with the database. Local documents belong to `local|<device_id>`, so a reset gives a new owner.
- Every commit is written in one SQLite transaction **before** it reaches memory. A failed write fails the mutation and changes nothing.
- On open, every document loads into memory and `tasks.purgeExpiredCancelledTasks` (a 72h cron in the cloud) runs once.
- Live queries (`localQueryCache.ts`) re-run only when a commit touches a table they read, and keep the previous result object when nothing changed, so unchanged screens do not re-render. Paginated queries grow one query from the start instead of stitching pages.

### 4. Mode, auth and boot
- `pravah_mode` (`local` | `cloud`) is stored separately from the auth session hint.
- Boot: a cached session hint with `mode != local` → cloud, exactly as today. `mode == local` → local. Otherwise → the login screen.
- Login screen: "Continue with Google" (unchanged) and "Use without an account".
- **Reinstall guard:** the local button's confirmation says "Already have a Pravah account? Sign in instead", so a cloud user who lost their session doesn't land in an empty local workspace thinking their data is gone.
- Local mode never mounts session-gated cloud effects. The snapshot clear at `App.tsx:796` does not run in local mode or on a mode switch.

As built (slice 6):
- The key is `pravah_workspace_mode_v1` (`workspaceMode.ts`). Nothing stored means cloud, so installs from before local mode stay where they are; a cloud session records `cloud` on first launch.
- `WorkspaceModeGate` (`App.tsx`) mounts the cloud tree under `ConvexClientProvider`, or opens the local workspace and mounts the tree with **no** Convex provider: no socket, no auth session fetch. Changing mode remounts the whole tree.
- `localWorkspace.ts` keeps one open workspace per JS runtime, shared by the app and the widget's headless task, so two runtimes never hold competing copies of one SQLite file. The dev-only `withCloudFallback` from slice 5 is gone.
- The session comes from a context (`sessionSource.tsx`) that only the cloud tree provides; local mode gets a `local` session owned by `local|<deviceId>`.
- Cloud-only queries are skipped in local mode: images and the image budget, Google accounts, automation credentials, release control (`useMobileRelease`). Local mode gets no release notes or minimum-runtime gate; OTA checks still run.
- Settings: CLI and Sync are dimmed in the list and blurred behind "Sync to unlock"; Account shows "On this device". Danger Zone deletes the database file and returns to the sign-in screen.
- The widget completes tasks through the local runtime when the mode is `local`.
- "Use without an account" first shipped behind `__DEV__` or `EXPO_PUBLIC_PRAVAH_LOCAL_MODE=1`. Slice 14 removed the flag, so every build shows it.

### 5. Request → approve → upload
- Settings → Account → "Request sync" → Google sign-in (better-auth) → `users.requestCloudAccess`. **Pending users do not run `users.store`/`claimLegacyData` or any cloud data subscription.**
- The pending state shows in Account. The app stays fully local. `getAccessState` is polled **only when the app comes to the foreground**, with backoff.
- Sign-out while pending cancels nothing on the server. It returns the app to plain local mode. Signing out of the Google SDK must not drop the Gmail grant if it is the same account; if it is a different account, ask first.
- On approval: freeze local writes behind a progress modal. Upload in batches through a **raw-import mutation** that keeps `createdAt`, `updatedAt`, `completedAt` and `position`, runs through `writeServer` so the triggers fire, is idempotent on `clientId`, and is sized for trigger fan-out. Cancelled tasks are dropped.
- A persisted ID map (`clientId` → `_id`) is remapped in `goalLinks.taskId`, scheduled notification payloads, widget snapshot and pending entries, Kairo chat history (`kairoChatStorage.ts`), and image references.
- Gmail-derived task descriptions (sender, link, snippet) upload as ordinary task fields. The local import ledger and review queue are dropped. Dedupe after cutover starts fresh once the user re-links Google through the cloud flow.
- Images upload after the task data through the existing pipeline, best effort and within the budget. Local files are kept until each upload is confirmed.
- **Merging into a non-empty cloud account** (the user signed in on web earlier): the upload appends. It never deletes cloud data.
- After cutover, the SQLite file is kept read-only for one release as a rollback net, then deleted.

**As built (slice 9, the request):**
- `src/lib/syncRequest.ts` holds the request on the device (`pravah_sync_request_v1`, so the Danger Zone wipe removes it): none, pending or approved, with the account's email and the server's request time. `syncRequestCloud.ts` supplies the real sign-in and server calls; tests use fakes.
- "Request sync" signs in through better-auth with the Google SDK's ID token and calls `requestCloudAccess` over a one-off `ConvexHttpClient`. Local mode still mounts no Convex provider, so nothing runs `users.store` and nothing subscribes. If the request fails, the session is signed out at once.
- The sign-in always shows the account picker. If Gmail and Calendar are linked on the phone, the confirm says which account keeps them connected. Signing out of the Google SDK keeps its grants, and the device token source already asks for a reconnect when the phone's account no longer matches (slice 8).
- `getAccessState` runs on launch and when the app returns to the foreground, only while pending, with backoff: 1 minute, doubling, up to 6 hours. "Check now" skips the wait. A failed or offline check counts as a check. A cancel made during a check wins.
- "Cancel request" signs out of Pravah and forgets the request on the device. The server keeps its request time. If the server answers "none", the app does the same.
- The local Danger Zone wipe signs the request's session out before it removes anything, so no session can boot the app into the cloud.
- Approved shows in Account. Starting the upload is slice 10.

**As built (slice 10, upload and cutover):**
- `localImport.importBatch` (writes go through `writeServer`, so goal progress and the watch rows are derived by the triggers) takes goals, tasks and goal links. It requires `cloudAccess === true` (a `ConvexError("cloud_access_required")`, which survives production redaction) and caps each batch at 100 goals, 50 tasks or 100 links.
- Idempotent everywhere: goals skip on `clientId`, tasks on a new `localImports` table (owner + local id → cloud id, which is also the ID map), links when the cloud task already has one. A failed upload resumes by running it again.
- The phone exports through a device-only query override (`localUpload:exportWorkspace`) in one read transaction. Deleted tasks, the Google ledger, review queue and other bookkeeping stay behind. Only each task's newest goal link moves, the same link goal progress counts.
- Tasks keep `createdAt`, `updatedAt`, `completedAt`, `position`, deadline, time, tags and priority. The cloud account becomes the owner. Existing cloud data is never touched.
- "Start sync" (Account, once approved) confirms, signs in again if the request's session ended, shows a full-screen progress screen, uploads, then switches: reminders cancelled (the cloud tree reschedules them), snapshot and widgets cleared, request marked done, mode set to cloud, local workspace closed. The SQLite file stays on the phone as the rollback copy.
- Writes made during the upload by the widget's headless task are not uploaded; they remain in the kept SQLite file.
- Images are slice 11.

**As built (slice 11, images after cutover):**
- The export also lists each moving task's ready images, in display order, with captions. Pending or failed local images, and images on deleted tasks, stay behind.
- At cutover, before the switch, each image is copied out of the image library into a holding folder (the cloud workspace prunes the library to its own images), and a queue (`pravah_image_move_v1`) records the cloud task each belongs to.
- The cloud workspace drains the queue once it is signed in and loaded, and again on each return to the foreground. Each image goes through the same coordinator steps as a photo the user adds (normalize, stage, `addTaskImages` with its caption, upload in the background). The held copy is deleted once the task has claimed the image, since the coordinator keeps its own durable copy until the upload finishes.
- One image at a time, saved after each, so a killed app re-adds at most one image. A task that fails keeps its images for the next run, and gives them up after five failed runs. A task that is full gives them up at once.
- The Danger Zone wipe deletes the holding folder.

### 6. Gmail, Calendar and images in local mode
- `@react-native-google-signin` `signIn` → `addScopes([gmail.readonly | calendar.readonly])` → `getTokens()` before each call. No refresh token is stored. Re-consent and revocation are handled. **No Pravah account is created.**
- The Gmail and Calendar REST fetch code is ported from `gmailScan.ts`/`calendarImport.ts` to the device. The pure models move to a shared package.
- The review queue, import ledger (keyed on the Google `sub`) and intake undo all live in SQLite.
- Images: stored in the app document directory, with collections in SQLite. No budget.

As built (slice 7, `localImageOverrides.ts`):
- The image records run through the server's own `taskImages` mutations on the device, so collections, ordering, captions, removal and recovery behave as they do in the cloud.
- The coordinator is unchanged. Only its provider steps differ. `issueUploadGrant` opens an attempt and returns a grant for `local://task-images`. `uploadLocally` refuses any other grant and moves no bytes. `submitUploadResult` marks the record ready with the size recorded when the image was staged. The coordinator then archives the source into the image library, as it does after a cloud upload.
- `reconcileUploadAttempt` resets an attempt that outlived its call (the app was killed during it). `resolveTaskImage` never returns a URL: the library on the phone is the only copy.
- No budget query, no budget notice and no Cloudinary cleanup. Scheduled follow-ups (attempt expiry, purge after the recovery window) run in process and are lost when the app closes. Reconcile on foreground covers expiry. The library prune drops the bytes of purged images, and leftover records stay small.

As built (slice 8, `localGoogleOverrides.ts`, `deviceGoogle.ts`):
- *Revised: nothing is ported.* `googleAccounts`, `gmailScan`, `calendarImport`, `intake` and `sync` run unchanged on the device. They already reach Google through `getGoogleAccessToken`. In local mode, `openLocalStore` registers the phone as its token source (`setGoogleAccessTokenSource`), so each call asks the Google Sign-In SDK for an access token instead of refreshing a stored one. The server never registers a source, so its behavior is unchanged.
- Linking: the Sync page signs in on the phone (`connectGoogleOnDevice`: account picker, then `addScopes` for the missing scopes) and records the account through the device-only `localGoogle:linkAccount` mutation. A reconnect reuses the phone's sign-in when it is the linked account. `createLinkUrl` is cloud-only. `unlink` deletes the row and revokes the phone's grant.
- One account per local workspace. The mutation refuses a second Google account (`one_google_account`), and the Sync page shows "More Google accounts: sync to unlock" in place of "Link another account". Settings → Sync is no longer locked in local mode.
- If the phone has since signed in to a different Google account, preview and scan report that account as `reconnect`. Its stored status stays `active`.
- To check on a device: an Android access token from `getTokens()` can be cached past revocation, and a 401 from Gmail or Calendar then reads as an `error`, not a `reconnect`.

### 7. Server access gate
- `users.cloudAccess: optional(boolean)` and `users.cloudAccessRequestedAt: optional(number)`.
- `requestCloudAccess`, `getAccessState` and the auth endpoints are always reachable. Public release endpoints stay public.
- Every owner-scoped function (tasks, goals, images, Google, intake, overdue reflow, automation) checks access through `authHelpers.ts`. The two direct-identity paths (`tasks.ts:947`, `automation.ts:181`) and the bearer-credential path check the owner too.
- **Backfill:** `cloudAccess = true` for every distinct `ownerTokenIdentifier` found in the data tables and in `users`. Sign-ups between the backfill and enforcement are reconciled before the flip.

**As built (slice 12, the gate, off until enforced):**
- `requireTokenIdentifier` checks access when the deployment sets `CLOUD_ACCESS_ENFORCED=true`. Unapproved owners get `ConvexError("cloud_access_required")`. Actions check through `internal.users.hasCloudAccess`. With the variable unset nothing changes, and the phone never has it, so local mode is never gated.
- Ungated: `users.store`, `users.requestCloudAccess`, `users.getAccessState` (which now also returns `enforced`), `auth.getCurrentUser`, the release endpoints, and the admin `x-api-key` HTTP path. The retired calendar actions only throw "moved".
- `localImport.importBatch` requires approval whether or not the gate is on.
- Direct-identity and credential paths: `exchangeBootstrapToken` refuses an unapproved token owner, `resolveAutomationCredential` returns null (HTTP 401), and `completeTaskFromWidget` answers `unauthenticated`.
- `users:backfillCloudAccess` (internal, idempotent) approves every owner with tasks, goals, automation credentials or Google accounts, plus every users row that never asked for access. It adds a users row for owners without one. It leaves alone requesters with no cloud data and rows set to `false` by hand.
- Owner runbook for the flip (after slices 13 and 14 ship, so clients show a pending screen instead of errors):
  1. Deploy (`convex deploy` or a release workflow).
  2. `npx convex run --prod users:backfillCloudAccess` and check the counts.
  3. Run it again right before the flip, to catch sign-ups in between.
  4. `npx convex env set --prod CLOUD_ACCESS_ENFORCED true`. To undo: `npx convex env remove --prod CLOUD_ACCESS_ENFORCED`.

### 8. Local data safety
- An export from Settings (`task-metadata-export.ts` already exists) as JSON.
- Android Auto Backup covers the SQLite file and the image directory. SecureStore keys are excluded, so the Google grant is re-consented after a restore. State this in Settings → Account.

### 9. Web pending screen
- Web stays cloud-only, but once the gate is enforced, a signed-in unapproved user sees an "Access pending" screen before any owner query mounts (`AuthenticatedApp.tsx:64`), not error toasts.

As built (slice 13, `CloudAccessGate.tsx`): `App.tsx` puts the gate between sign-in and the workspace. It reads `users.getAccessState` and lets everyone through while `enforced` is false. Once enforced, an account without access sees "Cloud access needed" with "Ask for access" (`requestCloudAccess`) and "Sign out", or "Access pending" after asking. The state is a live query, so approval opens the workspace without a reload. The workspace chunk starts downloading while the check is in flight, so the check adds no wait of its own. Demo mode answers approved.

As built (slice 14, mobile):
- The sign-in screen offers "Use without an account" in every build.
- The cloud tree holds the workspace behind `CloudAccessGate.tsx`, which reads `users.getAccessState`. While `enforced` is false everyone passes. Once enforced, an unapproved account sees a boot screen in place of the workspace: "Cloud access needed" with "Ask for access", "Use on this phone instead" and "Sign out", or "Access pending" with "Use on this phone instead" and "Sign out". "Use on this phone instead" signs out and opens a local workspace. A failed action shows its error on the screen, and the actions stay disabled while one runs.
- The gate sits outside the workspace's error boundary, so a "no" replaces the workspace even after its queries have thrown. A session restored at launch opens at once, as before (it may be offline). The last "no" is kept per account (`cloudAccessHint.ts`), so the next launch shows the access screen straight away. A sign-in made during this run waits up to 8 seconds for the answer. Approval mounts a fresh workspace, which runs its bootstrap.
- Settings is a full-screen modal, so it renders the app toast itself (`AppToast.tsx`).
- "Request sync" asks with the Google account already linked on the phone, through a silent sign-in, so Gmail and Calendar stay connected. With no linked account, or when the phone is signed in to another one, it shows the account picker. To ask with another account, the user unlinks the linked one first.
- A `cloud_access_required` bootstrap error raises no toast, since the boot screen already says why (`cloudAccess.ts`).
- A sync request tells an ended session from an unreachable server (`cloudSession` in `syncRequestCloud.ts`). Offline, nothing signs in or out. When the session ended, "Start sync" and "Check now" sign in again with the account on the request and refuse any other. An automatic check only marks the request signed out, and Account says so.
- Images moved after cutover stage outside the Add Task draft (`prepareBackground`), so an open draft can neither discard nor claim them.
- Sign-out, leaving from the access screen and the cutover clear the Goals and goal-link caches (`forgetGoalCaches`). Otherwise the next workspace imported the old one's Goals, or read links that named local Task ids.
- `automation.markCredentialUsed` checks cloud access like `resolveAutomationCredential`.
- A session must belong to the account on the request. A check or "Start sync" that finds another account's session ends it and treats the request as signed out. Checks run one at a time, so the foreground check that follows Google sign-in waits for "Check now".
- When the upload is turned away because approval was withdrawn, the request goes back to pending and is checked again.
- A moved image is in the manifest before the move queue forgets it, so a restart finishes the upload.
- "Use without an account" clears the Goals caches too: an expired cloud session never signs out, which is where they were cleared. Sign-out clears them after the session ends, so a live query cannot write them back.
- Owner runbook, before the flip in §7: raise `minimumRuntime` to the runtime that carries this slice with the "Mobile minimum runtime" workflow (`.github/workflows/mobile-minimum-runtime.yml`), so older installs update instead of meeting a gated server.

## Feature Matrix (local mode)

| Feature | Local mode |
|---|---|
| Inbox, Timeline, Completed, Goals, Insights, capture (bulk + undo), reorder, soft delete + undo | Full (SQLite) |
| Goal progress | Full (derived locally) |
| Overdue triage / reflow + undo | Full (local op ledger) |
| Reminders / notifications | Full (de-gated from session) |
| Kairo (user API key) | Full (tools target LocalStore) |
| Home widget incl. complete-from-widget | Full (headless reads SQLite) |
| Gmail scan + review, Calendar import + undo | Full, one Google account |
| Task images | Device-only |
| App updates / What's New | Full (public release endpoints) |
| Export, diagnostics, Danger Zone | Full |
| Automation credentials, bootstrap tokens, CLI/agent access | Locked: blurred + "Sync to unlock" |
| Multi-account Google linking | Locked: one account on the phone, more with sync (default taken from the Open Decision's recommendation) |
| Multi-device / web | Not available (stated in Account) |

## Non-Goals
- Web local mode.
- Two-way sync.
- Admin UI for approvals.
- Collaboration / multi-user workspaces.

## Risks to Watch
- **Gmail scope verification.** `gmail.readonly` is a restricted scope. Past 100 users, the unverified OAuth app needs Google verification **plus a paid annual CASA security assessment**. That is a cost decision. In Testing mode, refresh tokens expire after 7 days. This cap applies to local and cloud users alike.
- **Single-user assumption.** CLAUDE.md treats Pravah as single-user. Once others use the app, any global or unindexed public function (for example `claimLegacyData`) needs an audit for cross-user effects before distribution.
- **`App.tsx` refactor regressions.** Subscription `"skip"` timing, retry-queue payloads, snapshot persistence (`:365-367`) and `launchSettled` (`:755`). Not all of these are covered by Maestro.

## Slices (ordered; each ships alone)

1. **Server hygiene.** Restrict `claimLegacyData` to the owner's identity, or retire it. Add `cloudAccess`/`cloudAccessRequestedAt`, `requestCloudAccess` and `getAccessState`. No enforcement.
2. **Carrier APK.** `expo-sqlite` (unused) with its plugin config settled (WAL; no SQLCipher unless decided now). Native release.
3. **Convex-only seam.** `PravahStore` extracted from `App.tsx` and the hooks, with no behavior change. Existing tests and Maestro pass unchanged.
4. **Local runtime.** `LocalDatabase` and `LocalRuntime` run the `tasks`, `goals`, `goalProgress` and `overdueReflow` functions on the device, with parity tests against `convex-test` (§2). Not wired into the app yet.
5. **`LocalStore` behind a dev flag.** Store hooks over the runtime, SQLite persistence for every commit, purge of expired cancelled tasks on open, forward-safe migrations. The flag is `EXPO_PUBLIC_PRAVAH_LOCAL_STORE=1` in a dev build: tasks and goals come from the device, and every function the device cannot run still goes to Convex (`withCloudFallback`). Release builds ignore it. Real local mode (slice 6) has no fallback.
6. **Local boot and de-gating.** The stored mode, the login button with the reinstall guard, the mode gate with no Convex provider in local mode, the widget headless path, the snapshot guard, export, Danger Zone, locked-feature blur. Behind `__DEV__` or `EXPO_PUBLIC_PRAVAH_LOCAL_MODE=1` until slice 14.
7. **Local images.** The image functions run on the device, with local overrides for the four provider actions. Images keep working in local mode with nothing sent anywhere.
8. **Local Gmail/Calendar (on-device).** The Google functions run on the device with the phone's Google sign-in as their token source. One account, linked on the phone; Settings → Sync unlocked in local mode.
9. **Request sync.** Settings → Account in local mode: sign in, request, pending with foreground checks and backoff, cancel, approved. No upload yet.
10. **Upload and cutover.** Raw-import mutation, ID map, resumable batches, switch to the cloud tree.
11. **Images after cutover.** Each local image re-uploads to its task through the cloud image pipeline, in the background, with a held copy until the task claims it.
12. **Server gate.** The access check in every owner-scoped and credential path, behind `CLOUD_ACCESS_ENFORCED` (off), and the backfill.
13. **Web pending screen.**
14. **Mobile and flip.** Mobile pending state in the cloud tree, local mode for new installs, bump `minimumRuntime`, then the owner runs the backfill and flips the gate.

## Acceptance Criteria
- An existing cloud user who updates sees no new screen and no behavior change. Existing tests and Maestro flows pass unchanged.
- A fresh install in local mode uses every non-locked feature in airplane mode. Network exceptions: Gmail/Calendar, Kairo (calls the user's provider) and the release check (a public read).
- **Zero Convex DB writes before "Request sync"**, verified from the Convex logs over a scripted session. After the request, the only writes are better-auth user/session/account rows and the request itself, until approval.
- Request → approve (flipped in the dashboard) → upload reproduces the tasks, goals, links, ordering, completion history and images in the cloud. A retried upload creates no duplicates.
- After enforcement: unapproved users get the pending state (mobile and web) and an access error from every gated function, including the widget, bootstrap and bearer-credential paths. No pre-existing owner is locked out.
