import QtQuick
import Quickshell.Io

// Data layer for the Pravah widget. Owns every `pravah` CLI interaction:
// a serialized read queue, a serialized write queue, envelope parsing,
// optimistic task patches, and the normalized task/goal/operation state the
// UI binds to.
//
// Contract notes:
// - Every command is run with --json and the v2 envelope is required:
//   successful exit, `ok: true`, payload under `data`, errors under
//   `error.message`.
// - Writes queue and run one at a time, so a click made while another write
//   is running is applied after it instead of being dropped. Queued writes
//   that share a coalesce key (one task's status, date, or goal link)
//   collapse: a newer one replaces an older one that has not started, and a
//   toggle that undoes a queued toggle cancels both.
// - Edits and removals preview with --dry-run first and only then apply the
//   exact same argv with a shared --idempotency-key. Reversible writes
//   (add, complete, reopen, schedule, link, undo) skip the preview and apply
//   directly, still with an idempotency key, which saves a process spawn and
//   a network round trip per click. Each new user submission mints a fresh
//   key, so retrying after an ambiguous apply result is not deduplicated.
// - Task writes patch `allTasks` at once (optimistic). A patch stays until
//   the snapshot shows the change, or 20s after the write succeeds, and is
//   dropped at once if the write fails.
// - A read that returns the same tasks or goals as last time does not
//   reassign them. A watch snapshot whose text differs only in its
//   `generatedAt` heartbeat (rewritten every 60s) is not even normalized, so
//   an idle minute recomputes no list; a CLI read compares the parsed lists.
// - Horizon rules mirror the CLI's own: active = inbox|timeline,
//   overdue = timeline deadline < today, upcoming = today < deadline
//   <= today + 14, sorted by date, then time, then priority, then title.
// - transport: "cli" runs the read commands over HTTP as before. "watch"
//   reads the snapshot `pravah watch` maintains, so reads cost no network
//   and no process spawn. In watch mode a missing or stale snapshot is
//   reported, never silently replaced by an HTTP poll: falling back would
//   hide a dead `pravah watch` behind plausible-looking data. The daemon
//   heartbeats `generatedAt` while idle; the widget rechecks freshness on
//   every load/change, on a 30s timer, and on manual refresh.
// - Writes always run over HTTP in both transports.
QtObject {
  id: root

  property string cli: "pravah"
  // Overridden by the bar widget from the `transport` setting. The default here
  // stays "cli" so a bare PravahData (as used in tests) does not require a
  // running `pravah watch` daemon.
  property string transport: "cli"

  // ------------------------------------------------------------- state ---
  property var goals: []
  property var operations: []
  property string today: Qt.formatDate(new Date(), "yyyy-MM-dd")
  property bool initialized: false
  property bool syncing: false
  property string lastError: ""
  property string lastSyncAt: ""

  // ------------------------------------------------------------- health ---
  property bool healthChecked: false
  property bool healthy: false
  property bool authenticated: false
  property bool canWrite: false
  property string healthMessage: ""

  // ------------------------------------------------------------- writes ---
  // True while a write runs or waits in the queue. Input is not gated on it:
  // new writes queue behind the running one.
  property bool writeBusy: false
  property string writeLabel: ""
  property string lastWriteError: ""
  // Writes running or queued, including the running one.
  property int queuedWrites: 0
  // Task ids with a write running or queued, as an id → true map.
  property var pendingTaskIds: ({})

  // `group` is the operation group the write belonged to, or "".
  signal writeSucceeded(var envelope, string group)
  signal writeFailed(string message, string group)
  // Every write of a group has run or been dropped. Not sent for a group
  // that was undone first.
  signal groupSettled(string group, int succeeded, int failed)

  // Raw tasks as returned by `tasks list --all`; `allTasks` is the same
  // list with each task's goal stitched in from the goal summaries and the
  // optimistic patches applied.
  property var _rawTasks: []
  property string _tasksSig: ""
  property string _goalsSig: ""
  // Last applied watch snapshot text without its `generatedAt` heartbeat.
  // Cleared when a CLI read replaces the lists, so the next snapshot applies.
  property string _snapshotBody: ""
  property var _writeQueue: []
  property int _jobSeq: 0
  // Per operation group: { ok, failed } while its writes run, and the groups
  // with at least one write that reached Pravah (only those need an undo).
  property var _groupStats: ({})
  property var _landedGroups: ({})
  property bool _refreshAfterWrites: false
  // Optimistic patches: { jobId, group, taskId, patch | hide | insert, settledAt, realId, operationId }.
  property var _overlay: []
  property int _pendingReads: 0
  property bool _refreshQueued: false
  property bool _queuedForce: false
  property double _lastSuccessMs: 0
  property double _lastFailMs: 0
  property int _failCount: 0
  property var _readQueue: []
  property var _activeRead: null
  property var _write: null

  readonly property bool watching: transport === "watch"
  // Resolved from `pravah watch --path` so the XDG rules stay in one place.
  property string snapshotPath: ""
  property bool snapshotResolved: false
  property bool snapshotStale: false

  readonly property var allTasks: {
    var byTask = {}
    for (var g = 0; g < goals.length; g++) {
      var linked = goals[g].activeTasks || []
      for (var k = 0; k < linked.length; k++) {
        if (linked[k] && linked[k].id) byTask[linked[k].id] = goals[g]
      }
    }
    var patches = {}
    var hidden = {}
    var inserts = []
    for (var o = 0; o < _overlay.length; o++) {
      var entry = _overlay[o]
      if (entry.insert) inserts.push(entry)
      else if (entry.hide) hidden[entry.taskId] = true
      else if (entry.patch) {
        if (!patches[entry.taskId]) patches[entry.taskId] = []
        patches[entry.taskId].push(entry.patch)
      }
    }
    var out = []
    var rawIds = {}
    for (var i = 0; i < _rawTasks.length; i++) {
      var t = _rawTasks[i]
      rawIds[t.id] = true
      if (hidden[t.id]) continue
      var copy = {}
      for (var key in t) copy[key] = t[key]
      var goal = byTask[t.id]
      copy.goal = goal ? { id: goal.id, text: goal.text } : null
      var list = patches[t.id]
      for (var p = 0; list && p < list.length; p++)
        for (var field in list[p]) copy[field] = list[p][field]
      out.push(copy)
    }
    // A placeholder gives way as soon as the real task is in the list.
    for (var n = 0; n < inserts.length; n++) {
      if (inserts[n].realId !== "" && rawIds[inserts[n].realId]) continue
      var placeholder = {}
      for (var pk in inserts[n].insert) placeholder[pk] = inserts[n].insert[pk]
      out.push(placeholder)
    }
    return out
  }

  function priorityRank(p) { return p === "p1" ? 0 : p === "p2" ? 1 : 2 }

  function byDue(a, b) {
    var da = (a.deadline || "9999") + " " + (a.time || "99:99")
    var db = (b.deadline || "9999") + " " + (b.time || "99:99")
    if (da !== db) return da < db ? -1 : 1
    var pa = priorityRank(a.priority), pb = priorityRank(b.priority)
    if (pa !== pb) return pa - pb
    return a.title < b.title ? -1 : (a.title > b.title ? 1 : 0)
  }

  readonly property var activeTasks: {
    var out = []
    for (var i = 0; i < allTasks.length; i++) {
      var s = allTasks[i].status
      if (s === "inbox" || s === "timeline") out.push(allTasks[i])
    }
    return out
  }

  readonly property var overdueTasks: {
    var out = []
    for (var i = 0; i < activeTasks.length; i++)
      if (activeTasks[i].deadline && activeTasks[i].deadline < today) out.push(activeTasks[i])
    out.sort(byDue)
    return out
  }

  readonly property var todayTasks: {
    var out = []
    for (var i = 0; i < activeTasks.length; i++)
      if (activeTasks[i].deadline === today) out.push(activeTasks[i])
    out.sort(byDue)
    return out
  }

  readonly property var upcomingEnd: addDays(today, 14)

  readonly property var upcomingTasks: {
    var out = []
    for (var i = 0; i < activeTasks.length; i++) {
      var d = activeTasks[i].deadline
      if (d && d > today && d <= upcomingEnd) out.push(activeTasks[i])
    }
    out.sort(byDue)
    return out
  }

  readonly property var inboxTasks: {
    var out = []
    for (var i = 0; i < activeTasks.length; i++)
      if (activeTasks[i].status === "inbox") out.push(activeTasks[i])
    out.sort(byDue)
    return out
  }

  readonly property var completedToday: {
    var out = []
    for (var i = 0; i < allTasks.length; i++) {
      if (allTasks[i].status !== "completed") continue
      // Completion is determined by completedAt; fall back to the deadline
      // for records that predate the timestamp.
      if (allTasks[i].completedAt) {
        if (snapshotDay(allTasks[i].completedAt) === today) out.push(allTasks[i])
      } else if (allTasks[i].deadline === today) out.push(allTasks[i])
    }
    out.sort(byDue)
    return out
  }

  readonly property var allTags: {
    var seen = {}
    var out = []
    for (var i = 0; i < activeTasks.length; i++) {
      var tags = activeTasks[i].tags
      for (var k = 0; tags && k < tags.length; k++) {
        if (!seen[tags[k]]) { seen[tags[k]] = true; out.push(tags[k]) }
      }
    }
    out.sort()
    return out
  }

  readonly property var upcomingGroups: {
    var groups = []
    var byDate = {}
    for (var i = 0; i < upcomingTasks.length; i++) {
      var d = upcomingTasks[i].deadline
      if (!byDate[d]) {
        byDate[d] = { date: d, label: dayLabel(d), tasks: [] }
        groups.push(byDate[d])
      }
      byDate[d].tasks.push(upcomingTasks[i])
    }
    return groups
  }

  // ------------------------------------------------------------ helpers ---
  function addDays(dateStr, n) {
    var d = new Date(dateStr + "T12:00:00")
    if (isNaN(d.getTime())) return dateStr
    d.setDate(d.getDate() + n)
    return Qt.formatDate(d, "yyyy-MM-dd")
  }

  function dayLabel(dateStr) {
    if (dateStr === today) return "Today"
    if (dateStr === addDays(today, 1)) return "Tomorrow"
    var d = new Date(dateStr + "T12:00:00")
    return isNaN(d.getTime()) ? dateStr : Qt.formatDate(d, "ddd d MMM")
  }

  function parseEnvelope(out) {
    try { return JSON.parse(String(out || "").trim()) }
    catch (e) { return null }
  }

  function commandError(out, err, fallback) {
    var env = parseEnvelope(out)
    if (env && env.error && env.error.message) return String(env.error.message).slice(0, 240)
    var raw = String(err || out || "").trim()
    return (raw.slice(0, 240)) || fallback
  }

  function readDate(value) {
    return (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) ? value : ""
  }

  // Local day of a millisecond timestamp, for matching completedAt against
  // `today`. Returns "" for anything that is not a timestamp.
  function snapshotDay(ms) {
    if (typeof ms !== "number" || !isFinite(ms) || ms <= 0) return ""
    return Qt.formatDate(new Date(ms), "yyyy-MM-dd")
  }

  function readTime(value) {
    return (typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)) ? value : ""
  }

  // Quick-add tokens: Fix leak !p1 @home ~30m 9:30 fri → fields + title.
  // Priority, tags, estimate and time count anywhere. A date counts only in
  // the run of tokens that ends the text, so "Prepare monday standup" keeps
  // its Monday in the title while "Standup notes monday 9:30" is scheduled.
  // Unknown tokens stay in the title. If every token is consumed, the
  // original string is kept as the title so "!p1" still captures.
  // `day` stands in for today (tests pass a fixed one).
  function parseQuickAdd(raw, day) {
    var text = String(raw || "").trim()
    if (text === "") return null
    var base = readDate(day) || today
    var fields = { title: "", priority: "", tags: [], estimatedMinutes: 0, time: "", deadline: "" }
    var tokens = text.split(/\s+/)

    var start = tokens.length
    while (start > 0) {
      var prev = tokens[start - 1]
      if (_modifierToken(prev) || quickDate(prev, base) !== "") { start -= 1; continue }
      if (start >= 2 && /^week$/i.test(prev) && /^next$/i.test(tokens[start - 2])) { start -= 2; continue }
      break
    }
    // The last date in that run wins; an earlier one stays in the title.
    var dateAt = -1
    var dateLen = 0
    for (var j = start; j < tokens.length; j++) {
      var when = quickDate(tokens[j], base)
      if (when === "" && j + 1 < tokens.length && /^next$/i.test(tokens[j]) && /^week$/i.test(tokens[j + 1])) {
        when = weekdayAfter(base, 1)
        if (when !== "") { fields.deadline = when; dateAt = j; dateLen = 2; j += 1 }
        continue
      }
      if (when !== "") { fields.deadline = when; dateAt = j; dateLen = 1 }
    }

    var kept = []
    for (var i = 0; i < tokens.length; i++) {
      if (dateAt !== -1 && i >= dateAt && i < dateAt + dateLen) continue
      var tok = tokens[i]
      var m
      if ((m = tok.match(/^![pP]([1-3])$/))) { fields.priority = "p" + m[1]; continue }
      if ((m = tok.match(/^@([^\s,]+)$/))) { fields.tags.push(m[1]); continue }
      if ((m = tok.match(/^~(\d+)(m|min|h)?$/i))) {
        fields.estimatedMinutes = parseInt(m[1], 10) * ((m[2] && m[2].toLowerCase() === "h") ? 60 : 1)
        continue
      }
      if ((m = tok.match(/^([01]?\d|2[0-3]):([0-5]\d)$/))) {
        fields.time = (m[1].length === 1 ? "0" + m[1] : m[1]) + ":" + m[2]
        continue
      }
      kept.push(tok)
    }
    var title = kept.join(" ")
    fields.title = title === "" ? text : title
    return fields
  }

  function _modifierToken(tok) {
    return /^![pP][1-3]$/.test(tok) || /^@[^\s,]+$/.test(tok) || /^~\d+(m|min|h)?$/i.test(tok)
      || /^([01]?\d|2[0-3]):[0-5]\d$/.test(tok)
  }

  readonly property var _weekdayNames: ({
    sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3,
    thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6
  })

  // One quick-add date word as YYYY-MM-DD, or "": today, tomorrow (tmr,
  // tmrw), a weekday (the next one after `base`, so "fri" on a Friday is a
  // week out), +3d / +2w, or a YYYY-MM-DD date.
  function quickDate(tok, base) {
    var t = String(tok || "").toLowerCase()
    if (t === "today") return base
    if (t === "tomorrow" || t === "tmr" || t === "tmrw") return addDays(base, 1)
    if (_weekdayNames.hasOwnProperty(t)) return weekdayAfter(base, _weekdayNames[t])
    var m = t.match(/^\+(\d{1,3})([dw])$/)
    if (m) return addDays(base, parseInt(m[1], 10) * (m[2] === "w" ? 7 : 1))
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) {
      var d = new Date(t + "T12:00:00")
      if (!isNaN(d.getTime()) && Qt.formatDate(d, "yyyy-MM-dd") === t) return t
    }
    return ""
  }

  // The next `weekday` (0 = Sunday) after `isoDay`, never `isoDay` itself.
  function weekdayAfter(isoDay, weekday) {
    var d = new Date(String(isoDay) + "T12:00:00")
    if (isNaN(d.getTime())) return ""
    var ahead = (weekday - d.getDay() + 7) % 7
    d.setDate(d.getDate() + (ahead === 0 ? 7 : ahead))
    return Qt.formatDate(d, "yyyy-MM-dd")
  }

  function passesFilters(t, searchText, priorityFilter, tagFilter) {
    var q = String(searchText || "").toLowerCase()
    if (q !== "") {
      var hay = (t.title + " " + (t.description || "") + " " + (t.tags || []).join(" ")).toLowerCase()
      if (hay.indexOf(q) === -1) return false
    }
    if (priorityFilter && priorityFilter.length > 0 && priorityFilter.indexOf(t.priority) === -1) return false
    if (tagFilter && tagFilter !== "" && (!t.tags || t.tags.indexOf(tagFilter) === -1)) return false
    return true
  }

  function normalizeTask(t) {
    if (!t || typeof t !== "object") return null
    var id = typeof t._id === "string" ? t._id : (typeof t.id === "string" ? t.id : "")
    if (id === "" || typeof t.title !== "string") return null
    var status = String(t.status || "")
    if (status !== "completed" && status !== "cancelled" && status !== "inbox" && status !== "timeline") {
      if (t.cancelledAt) status = "cancelled"
      else if (t.completedAt) status = "completed"
      else status = (readDate(t.deadline) || readDate(t.scheduledDate)) ? "timeline" : "inbox"
    }
    var tags = []
    if (Array.isArray(t.tags))
      for (var i = 0; i < t.tags.length; i++)
        if (typeof t.tags[i] === "string" && t.tags[i] !== "") tags.push(t.tags[i])
    return {
      id: id,
      title: t.title,
      description: typeof t.description === "string" ? t.description : "",
      status: status,
      deadline: readDate(t.deadline) || readDate(t.scheduledDate),
      time: readTime(t.time),
      priority: (t.priority === "p1" || t.priority === "p2" || t.priority === "p3") ? t.priority : "",
      tags: tags,
      estimatedMinutes: typeof t.estimatedMinutes === "number" ? t.estimatedMinutes : 0,
      // Millisecond timestamp; 0 means absent. Drives the Completed section.
      completedAt: typeof t.completedAt === "number" && isFinite(t.completedAt) ? t.completedAt : 0,
      // Only the watch snapshot carries this; `tasks list` leaves it empty and
      // the goal is stitched from `goals list` as before.
      goalId: typeof t.goalId === "string" ? t.goalId : "",
      goal: null
    }
  }

  function normalizeGoal(g) {
    if (!g || typeof g !== "object") return null
    if (typeof g.id !== "string" || typeof g.text !== "string") return null
    var linked = []
    if (Array.isArray(g.activeTasks))
      for (var i = 0; i < g.activeTasks.length; i++) {
        var t = normalizeTask(g.activeTasks[i])
        if (t) linked.push(t)
      }
    return {
      id: g.id,
      text: g.text,
      description: typeof g.description === "string" ? g.description : "",
      deadline: readDate(g.deadline),
      priority: (g.priority === "p1" || g.priority === "p2" || g.priority === "p3") ? g.priority : "",
      progress: g.progress && typeof g.progress === "object" ? {
        completed: typeof g.progress.completed === "number" ? g.progress.completed : 0,
        active: typeof g.progress.active === "number" ? g.progress.active : 0
      } : { completed: 0, active: 0 },
      activeTasks: linked
    }
  }

  function normalizeOperation(o) {
    if (!o || typeof o !== "object" || typeof o.operationId !== "string") return null
    return {
      operationId: o.operationId,
      operationGroupId: typeof o.operationGroupId === "string" ? o.operationGroupId : "",
      operation: typeof o.operation === "string" ? o.operation : "",
      status: typeof o.status === "string" ? o.status : "",
      targetType: typeof o.targetType === "string" ? o.targetType : "",
      targetId: typeof o.targetId === "string" ? o.targetId : "",
      undoAvailable: o.undoAvailable === true,
      undoExpiresAt: typeof o.undoExpiresAt === "string" ? o.undoExpiresAt : ""
    }
  }

  // ---------------------------------------------------------- read queue ---
  property Process readProc: Process {
    id: readProc
    stdout: StdioCollector { id: readStdout; waitForEnd: true }
    stderr: StdioCollector { id: readStderr; waitForEnd: true }
    onExited: function(exitCode) { root.finishRead(exitCode, readStdout.text, readStderr.text) }
  }

  function enqueueRead(argv, handler) {
    _readQueue.push({ argv: argv, handler: handler })
    runNextRead()
  }

  function runNextRead() {
    if (_activeRead || _readQueue.length === 0) return
    _activeRead = _readQueue.shift()
    readProc.command = _activeRead.argv
    readProc.running = true
  }

  function finishRead(exitCode, out, err) {
    var job = _activeRead
    _activeRead = null
    if (job && job.handler) job.handler(exitCode, out, err)
    runNextRead()
  }

  // ------------------------------------------------------------- refresh ---
  // Background ticks use refresh() and can be skipped when the last good
  // snapshot is under a minute old or a failure backoff is active.
  // User-initiated paths (open, manual refresh, write receipt) pass
  // force=true so the panel still feels instant. A date rollover always
  // refreshes so the badge never sticks on yesterday.
  function backoffMs() {
    if (_failCount <= 0) return 0
    var shift = _failCount > 4 ? 4 : _failCount
    var wait = 300000 * Math.pow(2, shift - 1)
    return wait > 1800000 ? 1800000 : wait
  }

  function refresh(force) {
    var nowDate = Qt.formatDate(new Date(), "yyyy-MM-dd")
    var dateChanged = (nowDate !== today)
    today = nowDate
    // In watch mode the FileView pushes updates and the poll timer stays off;
    // a manual refresh rereads the file and reports watcher health instead of
    // polling HTTP.
    if (watching) {
      if (force === true || dateChanged) refreshWatch()
      else checkWatchFreshness()
      return
    }
    if (force !== true && !dateChanged) {
      var now = Date.now()
      if (_lastSuccessMs > 0 && now - _lastSuccessMs < 60000) return
      if (_failCount > 0 && now - _lastFailMs < backoffMs()) return
    }
    if (_pendingReads > 0) { _refreshQueued = true; _queuedForce = _queuedForce || force === true || dateChanged; return }
    _pendingReads = 2
    syncing = true
    enqueueRead([cli, "tasks", "list", "--all", "--json"], handleTasks)
    enqueueRead([cli, "goals", "list", "--json"], handleGoals)
  }

  function finishRefreshBatch() {
    _pendingReads -= 1
    if (_pendingReads > 0) return
    _pendingReads = 0
    syncing = false
    if (lastError === "") {
      initialized = true
      lastSyncAt = Qt.formatTime(new Date(), "HH:mm")
      _lastSuccessMs = Date.now()
      _failCount = 0
    } else {
      _lastFailMs = Date.now()
      _failCount += 1
    }
    if (_refreshQueued) { _refreshQueued = false; var queuedForce = _queuedForce; _queuedForce = false; refresh(queuedForce) }
  }

  function handleTasks(exitCode, out, err) {
    if (exitCode !== 0) lastError = commandError(out, err, "Pravah could not load tasks")
    else {
      var env = parseEnvelope(out)
      if (!env || !env.ok) lastError = env && env.error && env.error.message ? env.error.message : "Pravah returned an unreadable response"
      else {
        lastError = ""
        var list = env.data && Array.isArray(env.data.tasks) ? env.data.tasks : []
        var norm = []
        for (var i = 0; i < list.length; i++) {
          var t = normalizeTask(list[i])
          if (t) norm.push(t)
        }
        if (_setTasks(norm)) _pruneOverlay()
      }
    }
    finishRefreshBatch()
  }

  // CLI reads assign only when the content changed. Reassigning an equal
  // list would recompute every derived list and every binding that reads
  // them. Returns whether anything changed.
  function _setTasks(norm) {
    var sig = JSON.stringify(norm)
    if (sig === _tasksSig) return false
    _tasksSig = sig
    _snapshotBody = ""
    _rawTasks = norm
    return true
  }

  function _setGoals(norm) {
    var sig = JSON.stringify(norm)
    if (sig === _goalsSig) return false
    _goalsSig = sig
    _snapshotBody = ""
    goals = norm
    return true
  }

  function handleGoals(exitCode, out, err) {
    if (exitCode !== 0) { /* goals failures don't block the task lists */ }
    else {
      var env = parseEnvelope(out)
      if (env && env.ok) {
        var list = env.data && Array.isArray(env.data.goals) ? env.data.goals : []
        var norm = []
        for (var i = 0; i < list.length; i++) {
          var g = normalizeGoal(list[i])
          if (g) norm.push(g)
        }
        if (_setGoals(norm)) _pruneOverlay()
      }
    }
    finishRefreshBatch()
  }

  // ----------------------------------------------------- watch transport ---
  // The snapshot is written by `pravah watch` with a temp-file + rename, so a
  // FileView read never observes a half-written file. The one-time `watch
  // --path` call keeps the XDG resolution rules in the CLI rather than
  // duplicating them here.
  //
  // FileView must live in a property: QtObject has no default property, so a
  // bare FileView child fails the whole component with "Cannot assign to
  // non-existent default property" before any transport is even selected.
  // FileView also caches its content: onFileChanged must reload() and the
  // parse must happen in onLoaded, otherwise updates reread stale text.
  property FileView snapshotView: FileView {
    id: snapshotView
    path: root.snapshotPath
    watchChanges: true
    blockLoading: false
    onLoaded: function() { root.applySnapshotText(snapshotView.text()) }
    onFileChanged: function() { snapshotView.reload() }
    onLoadFailed: function() {
      root.syncing = false
      root.snapshotStale = false
      root.lastError = "pravah watch is not publishing a snapshot — start it with `pravah watch`"
    }
  }

  // The daemon heartbeats `generatedAt` every minute while idle, so a file
  // whose timestamp stops advancing means the daemon died. Checked on every
  // load/change and on a small timer, because a healthy idle socket would
  // otherwise look identical to a dead one.
  property double _lastSnapshotMs: 0
  property Timer watchFreshTimer: Timer {
    interval: 30000
    running: root.watching
    repeat: true
    onTriggered: root.checkWatchFreshness()
  }

  function checkWatchFreshness() {
    if (!watching || !snapshotResolved) return
    if (_lastSnapshotMs <= 0) {
      if (snapshotPath !== "") {
        snapshotStale = true
        if (lastError === "") lastError = "pravah watch is not publishing a snapshot — start it with `pravah watch`"
      }
      return
    }
    var stale = (Date.now() - _lastSnapshotMs) > 600000
    snapshotStale = stale
    if (stale) lastError = "pravah watch stopped updating — restart it with `pravah watch`"
    else if (lastError === "pravah watch stopped updating — restart it with `pravah watch`") lastError = ""
  }

  // Manual refresh in watch mode: reread the file and surface watcher health.
  // Never falls back to HTTP polling — that would hide a dead `pravah watch`
  // behind plausible-looking data.
  function refreshWatch() {
    if (!snapshotResolved) resolveSnapshotPathFromCli()
    if (snapshotPath === "") {
      if (snapshotResolved) lastError = "Pravah reported an empty watch snapshot path"
      return
    }
    syncing = true
    snapshotView.reload()
    checkWatchFreshness()
  }

  function resolveSnapshotPathFromCli() {
    if (!watching || snapshotResolved) return
    enqueueRead([cli, "watch", "--path"], function(exitCode, out, err) {
      if (exitCode !== 0) {
        snapshotResolved = true
        lastError = "Pravah could not resolve the watch snapshot path"
        return
      }
      var path = String(out).trim()
      snapshotResolved = true
      if (path === "") lastError = "Pravah reported an empty watch snapshot path"
      else snapshotPath = path
    })
  }

  function applySnapshotText(raw) {
    var text = String(raw)
    var snap = null
    try { snap = JSON.parse(text) } catch (e) { snap = null }
    if (!snap || typeof snap !== "object" || snap.version !== 1) {
      lastError = "pravah watch wrote an unreadable snapshot"
      return
    }
    // The daemon rewrites the file every minute with only `generatedAt`
    // changed. Compare the text without it: equal text means equal data, so
    // the lists keep their references and nothing derived from them
    // recomputes. A string compare is much cheaper than signing the parsed
    // lists, which made every real change slower.
    var body = text.replace(/"generatedAt"\s*:\s*[-+0-9.eE]+/, "")
    if (body !== _snapshotBody) {
      _applySnapshotLists(snap)
      _snapshotBody = body
    }
    if (typeof snap.day === "string" && snap.day !== "") today = snap.day
    lastError = ""
    initialized = true
    syncing = false
    lastSyncAt = Qt.formatTime(new Date(), "HH:mm")
    _lastSuccessMs = Date.now()
    _failCount = 0
    _lastSnapshotMs = typeof snap.generatedAt === "number" ? snap.generatedAt : Date.now()
    // A snapshot that stopped advancing means the daemon died. Say so rather
    // than showing data that looks current.
    checkWatchFreshness()
    // A degraded snapshot carries the last complete data plus the failing
    // queries. Surface it even when the timestamp is fresh — the heartbeat
    // stops advancing while any source is failing, so age alone would lag.
    var snapErrors = []
    if (Array.isArray(snap.errors))
      for (var e = 0; e < snap.errors.length; e++)
        if (typeof snap.errors[e] === "string" && snap.errors[e] !== "") snapErrors.push(snap.errors[e])
    if (snapErrors.length > 0) {
      snapshotStale = true
      lastError = "pravah watch subscription failed: " + snapErrors.join(", ")
    }
  }

  // Normalizes a snapshot's tasks and goals and assigns them. Only called
  // when the snapshot text changed beyond its heartbeat.
  function _applySnapshotLists(snap) {
    var tasks = Array.isArray(snap.tasks) ? snap.tasks : []
    var normTasks = []
    for (var i = 0; i < tasks.length; i++) {
      var t = normalizeTask(tasks[i])
      if (t) normTasks.push(t)
    }
    // Snapshot goals carry counters rather than embedded tasks, so link them
    // back here for the same goal-stitching the HTTP path gets from
    // `goals list`.
    var byGoal = {}
    for (var k = 0; k < normTasks.length; k++) {
      var gid = normTasks[k].goalId
      if (gid === "" || gid === undefined) continue
      if (!byGoal[gid]) byGoal[gid] = []
      byGoal[gid].push(normTasks[k])
    }
    var snapGoals = Array.isArray(snap.goals) ? snap.goals : []
    var normGoals = []
    for (var g = 0; g < snapGoals.length; g++) {
      var raw_ = snapGoals[g]
      if (!raw_ || typeof raw_.id !== "string" || typeof raw_.text !== "string") continue
      var linked = byGoal[raw_.id] ? byGoal[raw_.id] : []
      normGoals.push({
        id: raw_.id,
        text: raw_.text,
        description: typeof raw_.description === "string" ? raw_.description : "",
        deadline: readDate(raw_.deadline),
        priority: (raw_.priority === "p1" || raw_.priority === "p2" || raw_.priority === "p3") ? raw_.priority : "",
        progress: {
          completed: typeof raw_.completedTasks === "number" ? raw_.completedTasks : 0,
          active: typeof raw_.linkedTasks === "number" ? raw_.linkedTasks : 0
        },
        activeTasks: linked
      })
    }
    // The CLI-read signatures no longer describe these lists.
    _tasksSig = ""
    _goalsSig = ""
    _rawTasks = normTasks
    goals = normGoals
    _pruneOverlay()
  }

  function loadOperations() {
    enqueueRead([cli, "operations", "list", "--limit", "30", "--json"], function(exitCode, out, err) {
      if (exitCode !== 0) return
      var env = parseEnvelope(out)
      if (!env || !env.ok) return
      var list = env.data && Array.isArray(env.data.operations) ? env.data.operations : []
      var norm = []
      for (var i = 0; i < list.length; i++) {
        var o = normalizeOperation(list[i])
        if (o) norm.push(o)
      }
      operations = norm
    })
  }

  function checkHealth() {
    enqueueRead([cli, "doctor", "--json"], function(exitCode, out, err) {
      healthChecked = true
      if (exitCode !== 0) {
        healthy = false
        healthMessage = "pravah CLI is not available — install it with `bun install --global pravah`"
        return
      }
      var env = parseEnvelope(out)
      if (!env || !env.ok) {
        healthy = false
        healthMessage = env && env.error && env.error.message ? env.error.message : "Pravah doctor failed"
        return
      }
      healthy = env.data && env.data.healthy === true
      var fail = ""
      var checks = env.data && Array.isArray(env.data.checks) ? env.data.checks : []
      for (var i = 0; i < checks.length; i++)
        if (!checks[i].ok && fail === "") fail = checks[i].name + " — " + checks[i].remedy
      healthMessage = healthy ? "" : (fail || "Pravah doctor reported problems")
    })
    enqueueRead([cli, "auth", "status", "--json"], function(exitCode, out, err) {
      if (exitCode !== 0) { authenticated = false; canWrite = false; return }
      var env = parseEnvelope(out)
      if (!env || !env.ok) { authenticated = false; canWrite = false; return }
      var d = env.data || {}
      authenticated = d.authenticated === true
      var scopes = Array.isArray(d.scopes) ? d.scopes : []
      canWrite = scopes.indexOf("tasks:write") !== -1
      if (authenticated && healthy) healthMessage = ""
    })
  }

  // -------------------------------------------------------------- writes ---
  property Process writeProc: Process {
    id: writeProc
    stdinEnabled: true
    stdout: StdioCollector { id: writeStdout; waitForEnd: true }
    stderr: StdioCollector { id: writeStderr; waitForEnd: true }
    onStarted: {
      if (root._write && root._write.privateInput)
        write(JSON.stringify(root._write.privateInput) + "\n")
    }
    onExited: function(exitCode) { root.finishWrite(exitCode, writeStdout.text, writeStderr.text) }
  }

  // Insert extra flags before `--` so they are not extra positionals
  // after the title. tasks add / goals add end with `--` + title.
  function withWriteFlags(baseArgv, extra) {
    var argv = baseArgv || []
    var flags = extra || []
    var cut = -1
    for (var i = 0; i < argv.length; i++) {
      if (argv[i] === "--") { cut = i; break }
    }
    if (cut === -1) return argv.concat(flags)
    return argv.slice(0, cut).concat(flags).concat(argv.slice(cut))
  }

  // Text values cross the process boundary over stdin instead of argv, where
  // other local users can read them while the CLI is running.
  function extractPrivateInput(baseArgv) {
    var argv = baseArgv.slice(0)
    var command = argv.length > 2 ? argv[1] + " " + argv[2] : ""
    var privateInput = {}
    var privateOptions = {}
    var adding = command === "tasks add" || command === "goals add"
    var optionNames = []

    if (command === "tasks add") optionNames = ["description", "tags", "goal"]
    else if (command === "tasks edit") optionNames = ["title", "description", "tags", "goal"]
    else if (command === "goals add" || command === "goals edit") optionNames = ["description"]

    if (adding) {
      var separator = argv.indexOf("--")
      if (separator >= 0 && separator + 1 < argv.length) {
        privateInput.target = argv[separator + 1]
        argv[separator + 1] = "__pravah_private_input_target__"
      }
    }

    for (var i = 0; i < optionNames.length; i++) {
      var flagIndex = argv.indexOf("--" + optionNames[i])
      if (flagIndex >= 0 && flagIndex + 1 < argv.length) {
        privateOptions[optionNames[i]] = argv[flagIndex + 1]
        argv.splice(flagIndex, 2)
      }
    }

    if (Object.keys(privateOptions).length > 0) privateInput.options = privateOptions
    var hasPrivateInput = adding || Object.keys(privateOptions).length > 0
    if (hasPrivateInput) argv = withWriteFlags(argv, ["--private-input-stdin"])
    return { argv: argv, input: hasPrivateInput ? privateInput : null }
  }

  // Only edits and removals are previewed: they can change several fields or
  // delete data. Everything else is a one-click reversible change.
  function needsDryRun(baseArgv) {
    var command = baseArgv && baseArgv.length > 2 ? baseArgv[1] + " " + baseArgv[2] : ""
    return command === "tasks edit" || command === "tasks remove"
      || command === "goals edit" || command === "goals remove"
  }

  // baseArgv must include --json but no --dry-run/--idempotency-key.
  // opts (all optional):
  //   taskId    marks that task pending while the write runs or waits
  //   coalesce  key shared by writes that supersede each other
  //   toggle    a queued write with the same key is this one's inverse, so
  //             both are dropped
  //   overlay   optimistic patch: { taskId, patch } | { taskId, hide: true }
  //             | { insert: task }
  //   group     operation group id, so one undo reverts every write in it
  // Returns false only when the credential lacks tasks:write.
  function submitWrite(baseArgv, label, opts) {
    if (!canWrite) return false
    var o = opts || {}
    var group = o.group ? String(o.group) : ""
    lastWriteError = ""
    var supersededGroup = ""
    if (o.coalesce) {
      for (var i = _writeQueue.length - 1; i >= 0; i--) {
        if (_writeQueue[i].coalesce !== o.coalesce) continue
        var superseded = _writeQueue.splice(i, 1)[0]
        _dropOverlay(superseded.id)
        supersededGroup = superseded.group
        if (o.toggle) {
          _syncWriteState()
          _settleGroup(supersededGroup)
          return true
        }
        break
      }
    }
    var key = "omarchy-widget-" + Date.now() + "-" + Math.floor(Math.random() * 1000000)
    var privateWrite = extractPrivateInput(baseArgv)
    var flags = group !== "" ? ["--operation-group-id", group, "--idempotency-key", key] : ["--idempotency-key", key]
    _jobSeq += 1
    var job = {
      id: _jobSeq,
      label: label,
      argv: withWriteFlags(privateWrite.argv, flags),
      dryArgv: needsDryRun(baseArgv) ? withWriteFlags(privateWrite.argv, ["--dry-run"].concat(flags)) : null,
      privateInput: privateWrite.input,
      taskId: o.taskId || "",
      coalesce: o.coalesce || "",
      group: group,
      applying: false
    }
    if (group !== "" && !_groupStats[group]) _groupStats[group] = { ok: 0, failed: 0 }
    _writeQueue.push(job)
    if (o.overlay) _addOverlay(job.id, o.overlay, group)
    _syncWriteState()
    if (supersededGroup !== group) _settleGroup(supersededGroup)
    runNextWrite()
    return true
  }

  // Sends groupSettled once no write of `group` is running or queued.
  function _settleGroup(group) {
    if (!group) return
    if (_write && _write.group === group) return
    for (var i = 0; i < _writeQueue.length; i++)
      if (_writeQueue[i].group === group) return
    var stats = _groupStats[group]
    if (!stats) return
    delete _groupStats[group]
    groupSettled(group, stats.ok, stats.failed)
  }

  function _countGroup(group, field) {
    if (group && _groupStats[group]) _groupStats[group][field] += 1
  }

  function runNextWrite() {
    if (_write || _writeQueue.length === 0) return
    _write = _writeQueue.shift()
    writeLabel = _write.label
    _write.applying = _write.dryArgv === null
    writeProc.command = _write.applying ? _write.argv : _write.dryArgv
    writeProc.running = true
  }

  function finishWrite(exitCode, out, err) {
    var job = _write
    if (!job) return
    if (exitCode !== 0) { failWrite(commandError(out, err, "Pravah could not complete the change")); return }
    var env = parseEnvelope(out)
    if (!env) { failWrite("Pravah returned an unreadable response"); return }
    if (!env.ok) { failWrite(env.error && env.error.message ? env.error.message : "Pravah could not complete the change"); return }
    if (!job.applying) {
      job.applying = true
      writeProc.command = job.argv
      writeProc.running = true
      return
    }
    _write = null
    lastWriteError = ""
    _refreshAfterWrites = true
    _settleOverlay(job.id, env)
    _syncWriteState()
    if (job.group) {
      _landedGroups[job.group] = true
      _countGroup(job.group, "ok")
    }
    writeSucceeded(env, job.group || "")
    _settleGroup(job.group)
    _continueWrites()
  }

  function failWrite(message) {
    var job = _write
    _write = null
    var groups = []
    if (job) {
      _dropOverlay(job.id)
      if (job.group) { _countGroup(job.group, "failed"); groups.push(job.group) }
      // Writes queued behind this one for the same target assumed it would
      // land; applying them now would act on state that never existed.
      if (job.coalesce) {
        for (var i = _writeQueue.length - 1; i >= 0; i--) {
          if (_writeQueue[i].coalesce !== job.coalesce) continue
          var dropped = _writeQueue.splice(i, 1)[0]
          _dropOverlay(dropped.id)
          if (dropped.group) { _countGroup(dropped.group, "failed"); groups.push(dropped.group) }
        }
      }
    }
    lastWriteError = String(message || "Pravah command failed").slice(0, 240)
    _syncWriteState()
    writeFailed(lastWriteError, job && job.group ? job.group : "")
    for (var g = 0; g < groups.length; g++) _settleGroup(groups[g])
    _continueWrites()
  }

  // Next queued write, or one refresh once the queue drains. The CLI
  // transport rereads over HTTP, so refreshing per write would multiply
  // reads during a burst; the watch transport rereads only the local file.
  function _continueWrites() {
    runNextWrite()
    if (_write || _writeQueue.length > 0) return
    if (!_refreshAfterWrites) return
    _refreshAfterWrites = false
    refresh(true)
  }

  function _syncWriteState() {
    var ids = {}
    if (_write && _write.taskId) ids[_write.taskId] = true
    for (var i = 0; i < _writeQueue.length; i++)
      if (_writeQueue[i].taskId) ids[_writeQueue[i].taskId] = true
    pendingTaskIds = ids
    queuedWrites = _writeQueue.length + (_write ? 1 : 0)
    writeBusy = queuedWrites > 0
    if (!_write) writeLabel = ""
  }

  // ------------------------------------------------------ optimistic UI ---
  property Timer overlayTimer: Timer {
    interval: 2000
    repeat: true
    running: root._overlay.length > 0
    onTriggered: root._pruneOverlay()
  }

  function _addOverlay(jobId, spec, group) {
    var entry = { jobId: jobId, group: group || "", taskId: spec.taskId || "", patch: spec.patch || null, hide: spec.hide === true, insert: null, settledAt: 0, realId: "", operationId: "" }
    if (spec.insert) {
      entry.insert = spec.insert
      entry.insert.id = "pending-" + jobId
      entry.taskId = entry.insert.id
    }
    var next = _overlay.slice(0)
    next.push(entry)
    _overlay = next
  }

  function _dropOverlay(jobId) {
    var next = []
    for (var i = 0; i < _overlay.length; i++)
      if (_overlay[i].jobId !== jobId) next.push(_overlay[i])
    if (next.length !== _overlay.length) _overlay = next
  }

  function _settleOverlay(jobId, env) {
    var next = []
    var changed = false
    for (var i = 0; i < _overlay.length; i++) {
      var entry = _overlay[i]
      if (entry.jobId === jobId && entry.settledAt === 0) {
        var copy = {}
        for (var key in entry) copy[key] = entry[key]
        copy.settledAt = Date.now()
        copy.operationId = env && env.data && env.data.operation && env.data.operation.operationId ? String(env.data.operation.operationId) : ""
        if (copy.insert) copy.realId = createdTaskId(env)
        next.push(copy)
        changed = true
      } else next.push(entry)
    }
    if (!changed) return
    _overlay = next
    _pruneOverlay()
  }

  // The id of the task a `tasks add` receipt created, or "" when the receipt
  // does not carry one (the placeholder then times out instead).
  function createdTaskId(env) {
    var data = env && env.data ? env.data : {}
    if (data.operation && typeof data.operation.targetId === "string" && data.operation.targetId !== "") return data.operation.targetId
    if (data.target && typeof data.target.id === "string" && data.target.id !== "" && data.target.id !== "pending") return data.target.id
    return ""
  }

  // Drop patches whose write succeeded and whose change the snapshot now
  // shows, or that have waited 20s for it. Writes reach Pravah in queue
  // order, so once the snapshot shows a later patch to a task, earlier
  // patches no longer own the fields it set. Without that, a complete then
  // a reopen would leave the complete behind when the snapshot shows only
  // the reopen.
  function _pruneOverlay() {
    if (_overlay.length === 0) return
    var now = Date.now()
    var shown = {}
    var next = []
    var changed = false
    for (var i = _overlay.length - 1; i >= 0; i--) {
      var entry = _overlay[i]
      if (entry.settledAt === 0) {
        next.unshift(entry)
        continue
      }
      if (entry.patch) {
        var covered = shown[entry.taskId] || {}
        var rest = null
        var trimmed = false
        for (var field in entry.patch) {
          if (covered[field]) {
            trimmed = true
            continue
          }
          if (!rest) rest = {}
          rest[field] = entry.patch[field]
        }
        if (!rest) {
          changed = true
          continue
        }
        if (trimmed) {
          var copy = {}
          for (var key in entry) copy[key] = entry[key]
          copy.patch = rest
          entry = copy
          changed = true
        }
      }
      if (now - entry.settledAt > 20000) {
        changed = true
        continue
      }
      if (_overlayReflected(entry)) {
        if (entry.patch) {
          if (!shown[entry.taskId]) shown[entry.taskId] = {}
          for (var f in entry.patch) shown[entry.taskId][f] = true
        }
        changed = true
        continue
      }
      next.unshift(entry)
    }
    if (changed) _overlay = next
  }

  function _rawTask(id) {
    if (id === "") return null
    for (var i = 0; i < _rawTasks.length; i++)
      if (_rawTasks[i].id === id) return _rawTasks[i]
    return null
  }

  function _rawGoalId(task) {
    if (task.goalId) return task.goalId
    for (var g = 0; g < goals.length; g++) {
      var linked = goals[g].activeTasks || []
      for (var k = 0; k < linked.length; k++)
        if (linked[k] && linked[k].id === task.id) return goals[g].id
    }
    return ""
  }

  function _overlayReflected(entry) {
    if (entry.insert) return entry.realId !== "" && _rawTask(entry.realId) !== null
    var raw = _rawTask(entry.taskId)
    if (entry.hide) return raw === null
    // The task is gone, so there is nothing left to patch.
    if (!raw) return true
    for (var field in entry.patch) {
      var want = entry.patch[field]
      // The server stamps its own completion time.
      if (field === "completedAt") continue
      if (field === "goal") {
        if ((want ? want.id : "") !== _rawGoalId(raw)) return false
      } else if (field === "tags") {
        if ((want || []).join(",") !== (raw.tags || []).join(",")) return false
      } else if (raw[field] !== want) return false
    }
    return true
  }

  function goalRef(goalId) {
    if (!goalId) return null
    for (var g = 0; g < goals.length; g++)
      if (goals[g].id === goalId) return { id: goals[g].id, text: goals[g].text }
    return null
  }

  function isActive(task) { return task.status === "inbox" || task.status === "timeline" }

  // ------------------------------------------------------- task actions ---
  // Each builds the argv, queues the write, and patches the list at once.
  function completeTask(task) {
    return submitWrite(taskCompleteArgv(task), "Completing task…", {
      taskId: task.id, coalesce: "status:" + task.id, toggle: true,
      overlay: { taskId: task.id, patch: { status: "completed", completedAt: Date.now() } }
    })
  }

  function reopenTask(task) {
    return submitWrite(taskReopenArgv(task), "Reopening task…", {
      taskId: task.id, coalesce: "status:" + task.id, toggle: true,
      overlay: { taskId: task.id, patch: { status: task.deadline ? "timeline" : "inbox", completedAt: 0 } }
    })
  }

  function toggleTask(task) {
    if (!task || task.placeholder) return false
    return task.status === "completed" ? reopenTask(task) : completeTask(task)
  }

  // `group` (optional) files the write under an operation group.
  function scheduleTask(task, date, group) {
    var patch = { deadline: date }
    if (isActive(task)) patch.status = "timeline"
    return submitWrite(taskScheduleArgv(task, date), "Rescheduling task…", {
      taskId: task.id, coalesce: "date:" + task.id, group: group || "",
      overlay: { taskId: task.id, patch: patch }
    })
  }

  // Schedules every task onto `date` as one operation group, so a single
  // undo puts them all back. Returns the group id, or "" when nothing was
  // queued.
  function scheduleTasks(tasks, date) {
    var group = newGroupId("move")
    var queued = 0
    for (var i = 0; tasks && i < tasks.length; i++) {
      var task = tasks[i]
      if (!task || !task.id || task.placeholder === true || task.deadline === date) continue
      if (scheduleTask(task, date, group)) queued += 1
    }
    return queued > 0 ? group : ""
  }

  function newGroupId(kind) {
    return "grp_omarchy_" + kind + "_" + Date.now() + "_" + Math.floor(Math.random() * 1000000)
  }

  function linkTask(task, goalId, group) {
    return submitWrite(taskLinkArgv(task, goalId), "Linking task…", {
      taskId: task.id, coalesce: "goal:" + task.id, group: group || "",
      overlay: { taskId: task.id, patch: { goal: goalRef(goalId) } }
    })
  }

  // `priority` is "p1" | "p2" | "p3" | "". This is a task edit, so it takes
  // the dry-run round trip like any other edit.
  function setPriority(task, priority, group) {
    if ((task.priority || "") === priority) return false
    var argv = [cli, "tasks", "edit", task.id, "--json", "--priority", priority === "" ? "clear" : priority]
    return submitWrite(argv, "Setting priority…", {
      taskId: task.id, coalesce: "priority:" + task.id, group: group || "",
      overlay: { taskId: task.id, patch: { priority: priority } }
    })
  }

  function unscheduleTask(task) {
    var patch = { deadline: "" }
    if (isActive(task)) patch.status = "inbox"
    return submitWrite(taskUnscheduleArgv(task), "Moving task to Inbox…", {
      taskId: task.id, coalesce: "date:" + task.id,
      overlay: { taskId: task.id, patch: patch }
    })
  }

  function unlinkTask(task) {
    return submitWrite(taskUnlinkArgv(task), "Unlinking task…", {
      taskId: task.id, coalesce: "goal:" + task.id,
      overlay: { taskId: task.id, patch: { goal: null } }
    })
  }

  function removeTask(task, group) {
    return submitWrite(taskRemoveArgv(task), "Removing task…", {
      taskId: task.id, group: group || "",
      overlay: { taskId: task.id, hide: true }
    })
  }

  function addTask(f, defaultDeadline) {
    var deadline = f.deadline || defaultDeadline || ""
    var placeholder = {
      id: "",
      title: f.title,
      description: f.description || "",
      status: deadline !== "" ? "timeline" : "inbox",
      deadline: deadline,
      time: f.time || "",
      priority: f.priority || "",
      tags: f.tags ? f.tags.slice(0) : [],
      estimatedMinutes: f.estimatedMinutes > 0 ? Math.round(f.estimatedMinutes) : 0,
      completedAt: 0,
      goalId: f.goalId || "",
      goal: goalRef(f.goalId),
      placeholder: true
    }
    return submitWrite(taskAddArgv(f, defaultDeadline), "Adding task…", { overlay: { insert: placeholder } })
  }

  // Returns false without writing when the form changed nothing.
  function editTask(task, f) {
    var argv = taskEditArgv(task, f)
    if (argv.length <= 5) return false
    var patch = {}
    var deadlineNow = f.deadline || ""
    var timeNow = deadlineNow === "" ? "" : (f.time || "")
    if (f.title !== task.title) patch.title = f.title
    if (f.description !== (task.description || "")) patch.description = f.description
    if (deadlineNow !== (task.deadline || "")) {
      patch.deadline = deadlineNow
      if (isActive(task)) patch.status = deadlineNow === "" ? "inbox" : "timeline"
    }
    if (timeNow !== (task.time || "")) patch.time = timeNow
    if (f.priority !== (task.priority || "")) patch.priority = f.priority
    var tagsNow = f.tags ? f.tags : []
    if (tagsNow.join(",") !== (task.tags || []).join(",")) patch.tags = tagsNow.slice(0)
    var estNow = f.estimatedMinutes > 0 ? Math.round(f.estimatedMinutes) : 0
    if (estNow !== (task.estimatedMinutes || 0)) patch.estimatedMinutes = estNow
    var goalNow = f.goalId || ""
    if (goalNow !== ((task.goal && task.goal.id) || "")) patch.goal = goalRef(goalNow)
    return submitWrite(argv, "Saving task…", {
      taskId: task.id,
      overlay: { taskId: task.id, patch: patch }
    })
  }

  // A patch still waiting for the snapshot would hide the undo, so it goes
  // first and the list falls back to what Pravah reports.
  function undoOperation(operationId) {
    if (!operationId || !canWrite) return false
    var next = []
    for (var i = 0; i < _overlay.length; i++)
      if (_overlay[i].operationId !== operationId) next.push(_overlay[i])
    if (next.length !== _overlay.length) _overlay = next
    return submitWrite(undoArgv({ operationId: operationId }), "Undoing…")
  }

  // Undo every write in a group. Writes of it still waiting in the queue are
  // dropped instead, since they never reached Pravah; only a group with a
  // write that ran (or is running) needs the undo command.
  function undoGroup(group) {
    if (!group || !canWrite) return false
    var kept = []
    for (var i = 0; i < _writeQueue.length; i++) {
      if (_writeQueue[i].group === group) _dropOverlay(_writeQueue[i].id)
      else kept.push(_writeQueue[i])
    }
    _writeQueue = kept
    var next = []
    for (var k = 0; k < _overlay.length; k++)
      if (_overlay[k].group !== group) next.push(_overlay[k])
    if (next.length !== _overlay.length) _overlay = next
    // An undone group reports nothing more.
    delete _groupStats[group]
    _syncWriteState()
    var reached = (_write && _write.group === group) || _landedGroups[group] === true
    if (!reached) return true
    return submitWrite(undoGroupArgv(group), "Undoing…")
  }

  // --------------------------------------------------------- argv builders ---
  // Field object: { title, description, deadline, time, priority, tags, estimatedMinutes, goalId }
  // where "" means "unset", tags is an array, and goalId "" means "no
  // change" (add) while taskEditArgv diffs it against the task's link.
  function taskAddArgv(f, defaultDeadline) {
    var argv = [cli, "tasks", "add", "--json"]
    var deadline = f.deadline || defaultDeadline || ""
    if (deadline !== "") argv = argv.concat(["--deadline", deadline])
    if (f.time) argv = argv.concat(["--time", f.time])
    if (f.priority) argv = argv.concat(["--priority", f.priority])
    if (f.tags && f.tags.length > 0) argv = argv.concat(["--tags", f.tags.join(",")])
    if (f.estimatedMinutes > 0) argv = argv.concat(["--estimated-minutes", String(Math.round(f.estimatedMinutes))])
    if (f.description) argv = argv.concat(["--description", f.description])
    if (f.goalId) argv = argv.concat(["--goal", f.goalId])
    return argv.concat(["--", f.title])
  }

  function taskEditArgv(task, f) {
    var argv = [cli, "tasks", "edit", task.id, "--json"]
    var deadlineNow = f.deadline || ""
    var timeNow = deadlineNow === "" ? "" : (f.time || "")
    if (f.title !== task.title) argv = argv.concat(["--title", f.title])
    if (f.description !== (task.description || ""))
      argv = argv.concat(["--description", f.description === "" ? "clear" : f.description])
    if (deadlineNow !== (task.deadline || ""))
      argv = argv.concat(["--deadline", deadlineNow === "" ? "clear" : deadlineNow])
    if (timeNow !== (task.time || ""))
      argv = argv.concat(["--time", timeNow === "" ? "clear" : timeNow])
    if (f.priority !== (task.priority || ""))
      argv = argv.concat(["--priority", f.priority === "" ? "clear" : f.priority])
    var tagsNow = f.tags ? f.tags.join(",") : ""
    if (tagsNow !== (task.tags || []).join(","))
      argv = argv.concat(["--tags", tagsNow === "" ? "clear" : tagsNow])
    var estNow = f.estimatedMinutes > 0 ? Math.round(f.estimatedMinutes) : 0
    if (estNow !== (task.estimatedMinutes || 0))
      argv = argv.concat(["--estimated-minutes", estNow === 0 ? "clear" : String(estNow)])
    var goalNow = f.goalId || ""
    var goalBefore = (task.goal && task.goal.id) || ""
    if (goalNow !== goalBefore)
      argv = argv.concat(["--goal", goalNow === "" ? "clear" : goalNow])
    return argv
  }

  function taskLinkArgv(task, goalId) { return [cli, "tasks", "link", task.id, "--json", "--goal", goalId] }
  function taskUnlinkArgv(task) { return [cli, "tasks", "unlink", task.id, "--json"] }

  function taskCompleteArgv(task) { return [cli, "tasks", "complete", task.id, "--json"] }
  function taskReopenArgv(task) { return [cli, "tasks", "reopen", task.id, "--json"] }
  function taskScheduleArgv(task, date) { return [cli, "tasks", "schedule", task.id, "--json", "--date", date] }
  function taskUnscheduleArgv(task) { return [cli, "tasks", "unschedule", task.id, "--json"] }
  function taskRemoveArgv(task) { return [cli, "tasks", "remove", task.id, "--json", "--confirm"] }

  function goalAddArgv(f) {
    var argv = [cli, "goals", "add", "--json"]
    if (f.deadline) argv = argv.concat(["--deadline", f.deadline])
    if (f.priority) argv = argv.concat(["--priority", f.priority])
    if (f.description) argv = argv.concat(["--description", f.description])
    return argv.concat(["--", f.title])
  }

  function goalEditArgv(goal, f) {
    var argv = [cli, "goals", "edit", goal.id, "--json"]
    if ((f.description || "") !== (goal.description || ""))
      argv = argv.concat(["--description", f.description ? f.description : "clear"])
    if ((f.deadline || "") !== (goal.deadline || ""))
      argv = argv.concat(["--deadline", f.deadline ? f.deadline : "clear"])
    if ((f.priority || "") !== (goal.priority || ""))
      argv = argv.concat(["--priority", f.priority ? f.priority : "clear"])
    return argv
  }

  function goalRemoveArgv(goal) { return [cli, "goals", "remove", goal.id, "--json", "--confirm"] }

  function undoArgv(operation) { return [cli, "operations", "undo", operation.operationId, "--json"] }
  function undoGroupArgv(group) { return [cli, "operations", "undo", "--group", group, "--json"] }

  Component.onCompleted: {
    checkHealth()
    if (watching) resolveSnapshotPathFromCli()
    else refresh()
  }
}
