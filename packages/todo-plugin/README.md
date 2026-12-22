# Pravah Todo for Omarchy

A full front-end for the Pravah CLI living in the Omarchy bar: every v2 CLI
capability in a native panel — no terminal needed for daily planning.

## What it does

**Views** (tabs, with live counts):

- **Today** — tasks scheduled today, with overdue pinned at the top in red
  and a collapsible "Completed" section underneath.
- **Inbox** — unscheduled tasks, with a one-task-at-a-time triage mode
  (see [Planning](#planning)).
- **Upcoming** — the next 14 days grouped by date, like `pravah upcoming`.
- **Goals** — goals with linked-task progress bars, add / edit / remove.

**Actions** (every change shows in the list at once; see [Writes](#writes)):

- Quick capture with tokens: `Draft spec !p1 @work ~30m 9:30 fri` sets
  priority, tags, estimate, time, and date inline. `⋯` opens the full form
  (description, date picker, time, priority, tags, estimate).
- Complete a task from its checkbox; click again to reopen.
- Row menu (`⋯`): change date (mini calendar), move to Inbox, remove
  (with a confirm dialog; removal stays recoverable through Undo).
- Edit any task field, including notes, via ✎.
- Undo the last write from the toast while the operation is still recoverable.
- Search plus priority and tag filters across all task tabs.
- Health dot in the header: `pravah doctor` / `auth status` run once at
  startup; a read-only credential disables actions with a clear message.

The header shows how the day is going ("6 of 9 done today") with a
progress line under it. The bar icon keeps a live badge of today's remaining
tasks and turns red when anything is overdue. The last good list is kept visible when a refresh
fails.

## Writes

- **Shown at once.** Completing, rescheduling, unlinking, removing, editing,
  and adding change the list before the CLI answers. A new task appears as a
  dimmed row until Pravah confirms it. If a write fails, the change is rolled
  back and the error shows in the toast.
- **Queued, never blocked.** Writes run one at a time in the order you made
  them, and the panel keeps taking input while they run. Clicking a checkbox
  twice before the first click is sent cancels both, so nothing reaches
  Pravah.
- **Previewed only where it matters.** Edits and removals run `--dry-run`
  first, because they can change several fields or delete data. One-click
  reversible actions (complete, reopen, schedule, move to Inbox, unlink, add,
  undo) skip the preview, which saves one process and one task lookup per
  click.
- **One reread per burst.** With the `cli` transport the widget rereads tasks
  and goals once, after the queue empties, rather than after every write.

## Requirements

- Omarchy Shell
- Pravah CLI v2.5.5 or later, available on the shell's `PATH`. This release
  supports sending task and goal text over stdin so it is not exposed in process
  arguments. The default `watch` transport also needs `pravah watch --path`.
- An authenticated Pravah credential with `tasks:read`, and `tasks:write`
  for anything beyond viewing

Check local readiness with:

```bash
pravah doctor --json
pravah auth status --json
```

## Install locally

Copy the plugin into Omarchy's user plugin directory (the whole `widget`
folder — the panel is composed of several QML files):

```bash
mkdir -p ~/.config/omarchy/plugins/raja.pravah-todo
cp -r omarchy-plugin/widget ~/.config/omarchy/plugins/raja.pravah-todo/
cp omarchy-plugin/manifest.json ~/.config/omarchy/plugins/raja.pravah-todo/
```

Add the widget to `~/.config/omarchy/shell.json`:

```json
{
  "version": 1,
  "bar": {
    "layout": {
      "right": [
        { "id": "raja.pravah-todo" }
      ]
    }
  }
}
```

Keep the other widgets already present in the `right` array and insert the
Pravah entry where you want its icon to appear.

Then reload local plugins:

```bash
omarchy-shell shell rescanPlugins
```

If Omarchy keeps an older widget instance alive after an upgrade, run
`omarchy restart shell` once.

## Keep the snapshot fresh

The widget defaults to the `watch` transport: `pravah watch` holds a Convex
websocket and publishes a snapshot file, which the widget reads. That replaces
the old `tasks list --all` poll, which re-scanned every task and task-image row
on a timer whether or not anything had changed. Cached query reads are not
charged database bandwidth, so an idle bar costs almost nothing.

Watch mode needs that daemon running. Without it the widget reports an error
rather than quietly falling back to HTTP polling, since stale data behind a
working-looking panel is worse than a visible failure.

Install the bundled user unit:

```bash
cp omarchy-plugin/pravah-watch.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now pravah-watch.service
```

Check it:

```bash
systemctl --user status pravah-watch.service
```

Set `transport` back to `cli` in the plugin settings to poll over HTTP instead.
That path needs no daemon, at the cost of the periodic full read.

Writes always go over HTTP in both transports.

## Controls

- Left click opens or closes the panel; right click refreshes immediately.
- `Today | Inbox | Upcoming | Goals` tabs across the top.
- Type in the quick-add field and press Enter to capture; tokens
  `!p1`, `@tag`, `~30m`, and `9:30` are parsed out of the title, and a date
  at the end schedules it (see [Planning](#planning)).
- Checkbox completes / reopens; ✎ edits; ⋯ opens the row menu.

## Keyboard

The list holds the keyboard when the panel opens. One cursor moves over the
rows, whether you use the keys or the pointer, and single keys act on the
row under it. Press `?` in the panel, or its `?` button, for this list.

| Key | Action |
| --- | --- |
| `j` `k`, `↓` `↑` | Move down / up |
| `g` `G`, `Home` `End` | First / last row |
| `1`–`4`, `h` `l`, `Tab` | Switch tab |
| `Space` | Complete or reopen the task; open or close a section or goal |
| `Enter`, `e` | Edit the task (or goal) |
| `t` `m` `w` | Schedule today / tomorrow / next Monday |
| `i` | Move to Inbox |
| `d` | Pick a date |
| `O` | Move every overdue task to today |
| `T` | Triage the Inbox |
| `x`, `Delete` | Remove (asks first) |
| `u` | Undo the last change |
| `n` | Focus quick-add (new goal on the Goals tab) |
| `/` | Search; `Enter` or `↓` returns to the list, `Esc` clears |
| `o` `c` | Show or hide overdue / completed on Today |
| `r` | Refresh |
| `Esc` | Clear the search, then close the panel |

After a task is completed, rescheduled, or removed, the cursor stays in place,
so the next task moves up under it. Opening the panel with a click shows no
cursor until the first move key or pointer move; opening it with the shortcut
shows it at once.

## Planning

**Triage the Inbox.** `T`, or the Inbox tab's "Triage one by one" button,
shows one Inbox task at a time with a counter ("12 of 111"). Each key decides
it:

| Key | Decision |
| --- | --- |
| `t` `m` `w` | Today / tomorrow / next Monday, then the next task |
| `d` | Pick a date, then the next task |
| `1` `2` `3`, `0` | Set priority P1–P3, or clear it (stays on the task) |
| `g` | Link a goal (stays on the task) |
| `x`, `Delete` | Remove, then the next task |
| `s` | Skip |
| `u` | Undo the last decision |
| `Esc` | Finish |

Priority and goal leave the task on the card, so one task can get a priority
and a date. Removing here doesn't ask first, because `u` brings it back.
Finishing, or reaching the end, shows what the run did ("3 scheduled · 1
prioritized · 2 skipped"); the panel's Undo then takes back the last
decision.

**Move overdue to today.** `O`, or "Move all to today" on the Overdue header,
reschedules every overdue task in one operation group. A single Undo puts them
all back on their old dates.

**Dates in quick-add.** A date word at the end of the text schedules the task:
`today`, `tomorrow` (`tmr`, `tmrw`), a weekday (`fri`, `friday`; the next one,
so `mon` on a Monday is a week out), `+3d`, `+2w`, `next week` (next Monday),
or `2026-12-31`. Only the end counts: `Prepare monday standup` stays a title,
`Standup notes monday 9:30` is scheduled for Monday at 9:30. Chips under the
field show what was understood before you press Enter. A typed date wins over
the tab, so `Call bank fri` captured on the Inbox lands on Friday.

## Keybindings and scripting

The widget registers an IPC target, so the panel can be summoned without
touching the bar icon. On Omarchy's Lua Hyprland config, add to
`~/.config/hypr/bindings.lua`:

```lua
o.bind("SUPER + ALT + T", "Pravah: open tasks", { ipc = "raja.pravah-todo.toggle" })
o.bind("SUPER + ALT + C", "Pravah: capture a task", { ipc = "raja.pravah-todo.capture" })
```

`capture` opens the panel on Today with quick-add focused: type, press Enter,
type the next one, and `Esc` closes the panel. Set `captureTab` to `inbox` to
capture without a date instead.

Available methods: `open`, `close`, `toggle`, `capture`, `refresh`.

## Settings

Configurable through the widget's settings (shell.json entry or the shell's
widget settings UI):

- `transport` — read transport, default `watch` (the snapshot that
  `pravah watch` maintains). Set to `cli` to poll the HTTP API instead.
- `pollIntervalSec` — refresh cadence, default 300 (min 10). Right click still refreshes immediately. Ignored in `watch` transport.
- `defaultTab` — which tab opens on click, default `today`.
- `captureTab` — where the capture shortcut adds tasks, `today` (default) or
  `inbox`. Change it with `omarchy bar set raja.pravah-todo captureTab inbox`.
- `showCompleted` — show the completed section on Today, default `On`.

### Watch transport

With `transport: watch`, the widget reads
`$XDG_RUNTIME_DIR/pravah/snapshot.json` through a `FileView` and repaints when
the file changes. Reads cost no network and no process spawn. The path is
resolved once at startup via `pravah watch --path`, so the XDG fallback rules
stay in the CLI rather than being duplicated in QML. Writes still go over HTTP.

The widget does not fall back to polling when the snapshot is missing or stops
updating. It shows the failure instead, because silently reverting to polling
would hide a dead `pravah watch` behind data that looks current. The daemon
heartbeats the snapshot every minute while idle, and the widget rechecks
freshness on every file change, on a 30s timer, and on manual refresh (right
click, Refresh button, or the `refresh` IPC method).

Run `pravah watch` yourself, or under a supervisor:

```sh
pravah watch
```

Note that the subscription only carries today's completions, so goal progress in
watch transport counts completions within the current day.

## Tests

The data layer has a QML contract suite that runs against a fake `pravah`
stub (v2 envelope only, no network, no live writes):

```bash
bun run todo-plugin:test
```

It needs `quickshell` and a Wayland/X11 display. Machines without the
Omarchy shell kit skip with exit 0.

The suite covers envelope parsing, task/goal/operation normalization,
today/overdue/upcoming/inbox horizons, quick-add tokens and dates, argv
builders (including operation groups and group undo),
filters, health, the watch snapshot (including skipping heartbeat rewrites
with unchanged content), the write queue (which commands preview, queue
order, cancelling toggles, optimistic changes, and rollback on failure), and
the panel's key map, cursor and triage rules in `PravahKeys.js`. A layout
pass renders the editors and the triage card against the installed shell kit
and drives a short triage run.

## Notes

- The widget only ever runs the v2 CLI contract (`tasks list/add/edit/
  complete/reopen/schedule/unschedule/remove`, `goals …`,
  `operations list/undo`, `doctor`, `auth status`). Every write carries an
  `--idempotency-key` and, for triage decisions and bulk moves, an
  `--operation-group-id` that `operations undo --group` reverses; edits and removals preview with `--dry-run` under
  the same key before applying. Each new submission mints a fresh key, so
  a manual retry after an ambiguous result is not deduplicated.
- `auth login` / `auth logout` are intentionally not in the panel —
  credentials should never flow through a GUI surface.
