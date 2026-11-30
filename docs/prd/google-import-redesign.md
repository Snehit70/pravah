## Problem Statement

Settings → Sync on mobile ties Google import to the Google account the user signs in to Pravah with. Only one account can feed Pravah, and its calendar access comes from the login token. The old calendar sync can pull far more events than anyone wants as tasks. It imports without a preview. Its endpoints accept any caller's access token. Gmail has a review queue but nothing reads mail.

## Solution

Treat Google as a source the user imports from by hand, not a sync.

- The Pravah login stays as it is. Users link any number of Google accounts as separate sources.
- Data flows one way: Google → Pravah. Nothing is written back.
- Each source turns items into task candidates: a title, a deadline when there is one, otherwise Inbox. The user previews the candidates, picks some, and confirms. Confirmed candidates become normal tasks.
- Calendar: "Import today" and "Import next 7 days". Never the whole timeline.
- Gmail: "Scan last 7 days of mail". Keyword and header heuristics surface actionable or deadline mail for review.
- Imported tasks are never updated afterwards. Updating changed events is future work.

## Decisions

- **Linking uses server-side web OAuth**, not the native sign-in SDK. An authenticated action mints a single-use `state`. Only its SHA-256 hash is stored, with a 10-minute lifetime. The client opens Google's consent page in the system browser. Google redirects to `GET /google/link/callback` on the Convex site, which exchanges the code with PKCE and the client secret.
- **Refresh tokens are encrypted** with AES-256-GCM under `GOOGLE_TOKEN_ENC_KEY` (32 bytes, base64, Convex env). Access tokens are minted inside actions and never stored or sent to clients. When Google answers `invalid_grant`, the account switches to `needs_reconnect` and its token is cleared.
- **The OAuth app is published "In production", unverified.** In Testing mode, refresh tokens expire after 7 days. Users see Google's unverified-app warning once per link, and the app is capped at 100 users.
- **The calendar preview is ephemeral.** Confirming records each imported or dismissed event in `importLedger`. Dismissed events come back in a collapsed "Skipped before" group, deselected.
- **Dedupe key per account:** `<googleSub>:<calendarId>:<eventId>`. Legacy mappings from the old sync (a bare `eventId` for primary calendars, `calendarId:eventId` for others) are checked too. iCalUID plus the start instant only collapses duplicate rows across accounts in the preview.
- **Everything is included**, recurring and declined events too. Declined events, events that have ended, and events that started before the window begin deselected. Cancelled events, working-location entries, and birthdays are left out.
- **Gmail uses heuristics, not an LLM.** Restricted-scope mail is subject to Google's Limited Use rules, and untrusted mail is a prompt-injection channel. Candidates go to the existing `reviewQueue` and are deduped per thread.
- **The client sends its IANA timezone and local date.** Convex runs in UTC.

## Data Model

- `googleAccounts`: owner, `googleSub`, email, `encRefreshToken?`, `grantedScopes`, `status` (`active` | `needs_reconnect`), `calendarIds` (default `["primary"]`), last import and scan times, `lastError?`. Indexes: `by_owner`, `by_owner_sub`.
- `googleLinkSessions`: owner, `stateHash`, `codeVerifier`, `requestedScopes`, `returnTo` (`mobile` | `web`), `expiresAt`, `usedAt?`. Indexes: `by_state_hash`, `by_owner`. Starting a new link deletes that owner's expired and used sessions, so no cron is needed.
- `importLedger` (added with calendar import): owner, provider, `googleAccountId`, `externalKey`, `groupKey?`, decision (`imported` | `dismissed`), `taskId?`, `externalUpdatedAt?`, `decidedAt`.
- `externalTaskMappings` becomes read-only legacy dedupe data. Legacy gcal tasks stay untouched.

## Event Mapping

- Timed event: `deadline` is the local start date and `time` is the local start `HH:MM`.
- All-day event: `deadline` is the start date, with no time.
- Multi-day event: one task. If it started before the window, `deadline` is the window start and the row shows "Started {date}".
- Description: location, meeting link, a link to the event in Google Calendar, then the event description with HTML stripped and cut to 1,500 characters.

## Gmail Heuristics

- Query: `in:inbox newer_than:7d -from:me`, with no category filters, because course and mailing-list mail (Forums, Promotions) carries real deadlines. At most 100 messages and 100 threads per account. Only the latest message of each thread is read, with quoted text stripped.
- Rule A: any real date between today and 60 days out. A date next to a deadline signal (`due`, `deadline`, `by`, `rsvp`, `expires`, `payment`, `invoice`, `renew`, `action required`, and similar) wins over other dates. Numeric dates are read day-first (`05/12` is 5 December). Loose matches without a day, month, or weekday (for example "the Week" in "Week 8") are ignored.
- Rule B (goes to Inbox): an explicit request such as "please confirm".
- Nothing is dropped for being bulk mail. Bulk mail is labelled "From a mailing list" in the reasons so the user decides in review. Add filters later only where they clearly help.
- Stored per candidate: the title (subject with Re:/Fwd: stripped), the deadline, the sender, a link to the thread, a snippet of up to 300 characters, and the reasons it matched. Full bodies are not stored.

## Rollout

Backend changes stay additive until every client runs the new mobile UI. Convex deploys reach every client at once; OTA updates arrive later.

1. Linked Google accounts with server OAuth (backend).
2. Mobile: manage linked accounts.
3. Calendar import preview and confirm (backend).
4. Mobile: import today and next 7 days. Remove the old Sync UI and the login calendar scope. The web section becomes a read-only list of linked accounts. Old import actions throw an "update Pravah" error, and the old HTTP route returns 410.
5. Gmail scan.
6. Delete the legacy import code once every device runs the PR 4 update.

## Setup

- Web OAuth client: add `https://<deployment>.convex.site/google/link/callback` as an authorized redirect URI for dev and prod.
- Enable the Google Calendar API and the Gmail API.
- Consent screen scopes: `openid`, `email`, `calendar.readonly`, `gmail.readonly`. Publishing status: In production.
- Set `GOOGLE_TOKEN_ENC_KEY` on dev and prod. Changing the key orphans every stored token, and each account then needs reconnecting.
- Optional: `MOBILE_APP_SCHEME` (default `pravah://`).

## Out of Scope

Updating changed events, writing to Google, LLM classification, scheduled background import, other providers, migrating legacy gcal tasks, Gmail time-of-day extraction.
