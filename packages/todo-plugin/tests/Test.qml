import QtQuick
import Quickshell
import Quickshell.Io
import "PravahKeys.js" as KeyMap

// Headless contract tests for PravahData.qml. Instantiates the real data
// layer against fake-pravah and asserts horizons, argv, envelope parsing,
// token parsing, filters, and the write queue: dry-run only for edits and
// removals, coalescing, optimistic patches, and rollback on failure.
ShellRoot {
  id: root

  property int passed: 0
  property int failed: 0
  property var failures: []
  property int phase: 0
  property bool finished: false
  property var cliRawTasks: null
  property int queuedSuccesses: 0

  PravahData {
    id: store
    cli: Quickshell.shellDir + "/pravah"
  }

  // Second data layer pinned to the watch transport, so the snapshot parsing
  // and the no-HTTP-fallback rule are covered without a live `pravah watch`.
  PravahData {
    id: watchStore
    cli: Quickshell.shellDir + "/pravah"
    transport: "watch"
  }

  Process {
    id: logCat
    command: ["cat", String(Quickshell.env("PRAVAH_FAKE_LOG") || "")]
    stdout: StdioCollector { id: logStdout; waitForEnd: true }
    onExited: function() { root.inspectWriteLog(String(logStdout.text)) }
  }

  FileView {
    id: resultFile
    path: Quickshell.env("PRAVAH_TEST_RESULT") || ""
    preload: false
    watchChanges: false
  }

  function eq(name, actual, expected) {
    var a = String(actual)
    var e = String(expected)
    if (a === e) {
      passed += 1
      return true
    }
    failed += 1
    failures.push(name + ": got " + a + " expected " + e)
    return false
  }

  function ok(name, cond) {
    if (cond) {
      passed += 1
      return true
    }
    failed += 1
    failures.push(name)
    return false
  }

  function ids(list) {
    var out = []
    for (var i = 0; i < list.length; i++) out.push(list[i].id)
    return out.join(",")
  }

  function argvEq(name, actual, expected) {
    eq(name, JSON.stringify(actual), JSON.stringify(expected))
  }

  function taskIn(list, id) {
    for (var i = 0; i < list.length; i++)
      if (list[i].id === id) return list[i]
    return null
  }

  // The panel's key map and cursor rules (PravahKeys.js).
  function runKeyTests() {
    var none = 0
    eq("key j", KeyMap.actionFor(Qt.Key_J, "j", none, false), "down")
    eq("key k", KeyMap.actionFor(Qt.Key_K, "k", none, false), "up")
    eq("key down arrow", KeyMap.actionFor(Qt.Key_Down, "", none, false), "down")
    eq("key up arrow", KeyMap.actionFor(Qt.Key_Up, "", none, false), "up")
    eq("key g", KeyMap.actionFor(Qt.Key_G, "g", none, false), "first")
    eq("key G", KeyMap.actionFor(Qt.Key_G, "G", Qt.ShiftModifier, false), "last")
    eq("key esc", KeyMap.actionFor(Qt.Key_Escape, "", none, false), "back")
    eq("key space", KeyMap.actionFor(Qt.Key_Space, " ", none, false), "toggle")
    eq("key enter", KeyMap.actionFor(Qt.Key_Return, "\r", none, false), "activate")
    eq("key keypad enter", KeyMap.actionFor(Qt.Key_Enter, "\r", Qt.KeypadModifier, false), "activate")
    eq("key e", KeyMap.actionFor(Qt.Key_E, "e", none, false), "edit")
    eq("key x", KeyMap.actionFor(Qt.Key_X, "x", none, false), "remove")
    eq("key delete", KeyMap.actionFor(Qt.Key_Delete, "", none, false), "remove")
    eq("key t", KeyMap.actionFor(Qt.Key_T, "t", none, false), "today")
    eq("key m", KeyMap.actionFor(Qt.Key_M, "m", none, false), "tomorrow")
    eq("key w", KeyMap.actionFor(Qt.Key_W, "w", none, false), "nextWeek")
    eq("key i", KeyMap.actionFor(Qt.Key_I, "i", none, false), "inbox")
    eq("key d", KeyMap.actionFor(Qt.Key_D, "d", none, false), "pickDate")
    eq("key u", KeyMap.actionFor(Qt.Key_U, "u", none, false), "undo")
    eq("key slash", KeyMap.actionFor(Qt.Key_Slash, "/", none, false), "search")
    eq("key question", KeyMap.actionFor(Qt.Key_Question, "?", Qt.ShiftModifier, false), "help")
    eq("key n", KeyMap.actionFor(Qt.Key_N, "n", none, false), "new")
    eq("key 3", KeyMap.actionFor(Qt.Key_3, "3", none, false), "tab3")
    eq("key tab", KeyMap.actionFor(Qt.Key_Tab, "\t", none, false), "tabNext")
    eq("key backtab", KeyMap.actionFor(Qt.Key_Backtab, "", Qt.ShiftModifier, false), "tabPrev")
    eq("key l", KeyMap.actionFor(Qt.Key_L, "l", none, false), "tabNext")
    eq("key h", KeyMap.actionFor(Qt.Key_H, "h", none, false), "tabPrev")
    eq("key right mirrored", KeyMap.actionFor(Qt.Key_Right, "", none, true), "tabPrev")
    eq("key ctrl chord free", KeyMap.actionFor(Qt.Key_J, "j", Qt.ControlModifier, false), "")
    eq("key alt chord free", KeyMap.actionFor(Qt.Key_T, "t", Qt.AltModifier, false), "")
    eq("key unbound", KeyMap.actionFor(Qt.Key_Z, "z", none, false), "")

    ok("cursor key needs cursor", KeyMap.needsCursor("toggle"))
    ok("undo needs no cursor", !KeyMap.needsCursor("undo"))
    ok("help needs no cursor", !KeyMap.needsCursor("help"))

    argvEq("resolve keeps row", KeyMap.resolveCursor(["a", "b", "c"], "c", 0), { key: "c", index: 2 })
    argvEq("resolve takes the gap", KeyMap.resolveCursor(["a", "c"], "b", 1), { key: "c", index: 1 })
    argvEq("resolve clamps end", KeyMap.resolveCursor(["a", "b"], "z", 5), { key: "b", index: 1 })
    argvEq("resolve empty", KeyMap.resolveCursor([], "a", 0), { key: "", index: -1 })
    eq("step clamps top", KeyMap.step(3, 0, -1), 0)
    eq("step clamps bottom", KeyMap.step(3, 2, 5), 2)
    eq("step empty", KeyMap.step(0, 0, 1), -1)

    eq("next week from monday", KeyMap.nextWeek("2026-12-21"), "2026-12-28")
    eq("next week from wednesday", KeyMap.nextWeek("2026-12-23"), "2026-12-28")
    eq("next week from sunday", KeyMap.nextWeek("2026-12-27"), "2026-12-28")
    eq("next week across year", KeyMap.nextWeek("2026-12-31"), "2027-01-04")
    eq("next week malformed", KeyMap.nextWeek("soon"), "")

    function keysOf(items) { return items.map(function(item) { return item.key }).join(",") }
    var od = [{ id: "o1" }]
    var td = [{ id: "a" }, { id: "", placeholder: true }, { id: "b" }]
    var dn = [{ id: "d1" }]
    eq("nav today collapsed", keysOf(KeyMap.navItems("today", {
      overdue: od, today: td, completed: dn, showCompleted: true
    })), "hdr:overdue,task:a,task:b,hdr:completed")
    eq("nav today expanded", keysOf(KeyMap.navItems("today", {
      overdue: od, overdueExpanded: true, today: td, completed: dn, completedExpanded: true, showCompleted: true
    })), "hdr:overdue,task:o1,task:a,task:b,hdr:completed,task:d1")
    eq("nav today hides completed", keysOf(KeyMap.navItems("today", {
      overdue: [], today: td, completed: dn, completedExpanded: true, showCompleted: false
    })), "task:a,task:b")
    eq("nav upcoming groups", keysOf(KeyMap.navItems("upcoming", {
      upcomingGroups: [{ tasks: [{ id: "u1" }] }, { tasks: [{ id: "u2" }, { id: "u3" }] }]
    })), "task:u1,task:u2,task:u3")
    eq("nav goals", keysOf(KeyMap.navItems("goals", {
      goals: [{ id: "g1" }, { id: "g2" }],
      goalTasks: { g1: [{ id: "x" }], g2: [{ id: "y" }] },
      expandedGoals: { g2: true }
    })), "goal:g1,goal:g2,task:y")
    eq("nav inbox", keysOf(KeyMap.navItems("inbox", { inbox: [{ id: "i1" }] })), "task:i1")

    eq("key T triage", KeyMap.actionFor(Qt.Key_T, "T", Qt.ShiftModifier, false), "triage")
    eq("key O move overdue", KeyMap.actionFor(Qt.Key_O, "O", Qt.ShiftModifier, false), "moveOverdue")
    ok("triage needs no cursor", !KeyMap.needsCursor("triage"))
    ok("move overdue needs no cursor", !KeyMap.needsCursor("moveOverdue"))

    eq("triage t", KeyMap.triageActionFor(Qt.Key_T, "t", none), "today")
    eq("triage m", KeyMap.triageActionFor(Qt.Key_M, "m", none), "tomorrow")
    eq("triage w", KeyMap.triageActionFor(Qt.Key_W, "w", none), "nextWeek")
    eq("triage d", KeyMap.triageActionFor(Qt.Key_D, "d", none), "pickDate")
    eq("triage 1", KeyMap.triageActionFor(Qt.Key_1, "1", none), "p1")
    eq("triage 3", KeyMap.triageActionFor(Qt.Key_3, "3", none), "p3")
    eq("triage 0", KeyMap.triageActionFor(Qt.Key_0, "0", none), "p0")
    eq("triage g", KeyMap.triageActionFor(Qt.Key_G, "g", none), "goal")
    eq("triage x", KeyMap.triageActionFor(Qt.Key_X, "x", none), "remove")
    eq("triage delete", KeyMap.triageActionFor(Qt.Key_Delete, "", none), "remove")
    eq("triage s", KeyMap.triageActionFor(Qt.Key_S, "s", none), "skip")
    eq("triage u", KeyMap.triageActionFor(Qt.Key_U, "u", none), "undo")
    eq("triage esc", KeyMap.triageActionFor(Qt.Key_Escape, "", none), "quit")
    eq("triage ctrl chord free", KeyMap.triageActionFor(Qt.Key_T, "t", Qt.ControlModifier), "")
    eq("triage unbound", KeyMap.triageActionFor(Qt.Key_Z, "z", none), "")

    var run = [
      { kind: "schedule", taskId: "a" },
      { kind: "priority", taskId: "b" },
      { kind: "priority", taskId: "b" },
      { kind: "link", taskId: "b" },
      { kind: "schedule", taskId: "b" },
      { kind: "remove", taskId: "c" },
      { kind: "skip", taskId: "d" }
    ]
    argvEq("triage summary", KeyMap.triageSummary(run), { scheduled: 2, removed: 1, skipped: 1, prioritized: 1, linked: 1 })
    eq("triage summary text", KeyMap.summaryText(KeyMap.triageSummary(run)),
      "2 scheduled · 1 prioritized · 1 linked · 1 removed · 1 skipped")
    eq("triage summary empty", KeyMap.summaryText(KeyMap.triageSummary([])), "No changes")
  }

  function runSyncTests() {
    runKeyTests()
    ok("parseEnvelope object", store.parseEnvelope('{"ok":true,"data":{"n":1}}').ok === true)
    ok("parseEnvelope trash", store.parseEnvelope("not-json") === null)
    ok("parseEnvelope empty", store.parseEnvelope("") === null)
    eq("commandError envelope", store.commandError('{"ok":false,"error":{"message":"nope"}}', "", "fb"), "nope")
    eq("commandError stdout", store.commandError("raw-out", "", "fb"), "raw-out")
    eq("commandError fallback", store.commandError("", "", "fb"), "fb")

    eq("addDays", store.addDays("2026-09-04", 1), "2026-09-05")
    eq("addDays month", store.addDays("2026-01-31", 1), "2026-02-01")
    eq("dayLabel today", store.dayLabel(store.today), "Today")
    eq("dayLabel tomorrow", store.dayLabel(store.addDays(store.today, 1)), "Tomorrow")

    var fromId = store.normalizeTask({ id: "t1", title: "A", status: "inbox" })
    eq("norm id", fromId.id, "t1")
    eq("norm inbox", fromId.status, "inbox")

    var fromUnderscore = store.normalizeTask({ _id: "t2", title: "B", deadline: "2026-09-04" })
    eq("norm _id", fromUnderscore.id, "t2")
    eq("norm timeline from deadline", fromUnderscore.status, "timeline")
    eq("norm deadline", fromUnderscore.deadline, "2026-09-04")

    var fromScheduled = store.normalizeTask({ id: "t3", title: "C", scheduledDate: "2026-09-05" })
    eq("norm scheduledDate", fromScheduled.deadline, "2026-09-05")
    eq("norm timeline from scheduledDate", fromScheduled.status, "timeline")

    ok("norm null no title", store.normalizeTask({ id: "x" }) === null)
    ok("norm null no id", store.normalizeTask({ title: "x" }) === null)

    var completed = store.normalizeTask({ id: "t4", title: "D", completedAt: 1 })
    eq("norm completedAt", completed.status, "completed")
    eq("norm completedAt kept", completed.completedAt, 1)
    var cancelled = store.normalizeTask({ id: "t5", title: "E", cancelledAt: 1 })
    eq("norm cancelledAt", cancelled.status, "cancelled")

    var messy = store.normalizeTask({
      id: "t6",
      title: "F",
      status: "inbox",
      deadline: "nope",
      time: "9:30",
      priority: "p9",
      tags: ["ok", "", 12],
      estimatedMinutes: "30"
    })
    eq("norm bad date", messy.deadline, "")
    eq("norm bad time", messy.time, "")
    eq("norm bad priority", messy.priority, "")
    eq("norm tags", messy.tags.join(","), "ok")
    eq("norm bad estimate", messy.estimatedMinutes, 0)

    var timed = store.normalizeTask({ id: "t7", title: "G", status: "timeline", deadline: "2026-09-04", time: "09:30", priority: "p2", estimatedMinutes: 45, tags: ["home"] })
    eq("norm time", timed.time, "09:30")
    eq("norm p2", timed.priority, "p2")
    eq("norm estimate", timed.estimatedMinutes, 45)

    ok("norm goal null", store.normalizeGoal({ id: "g" }) === null)
    var goal = store.normalizeGoal({
      id: "g1",
      text: "Ship",
      activeTasks: [{ id: "t1", title: "A", status: "inbox" }, { title: "drop" }],
      progress: { completed: 1 }
    })
    eq("norm goal text", goal.text, "Ship")
    eq("norm goal progress active default", goal.progress.active, 0)
    eq("norm goal progress completed", goal.progress.completed, 1)
    eq("norm goal linked", goal.activeTasks.length, 1)

    ok("norm op null", store.normalizeOperation({ status: "applied" }) === null)
    var op = store.normalizeOperation({ operationId: "op1", undoAvailable: "yes" })
    eq("norm op undo strict", op.undoAvailable, false)
    var op2 = store.normalizeOperation({ operationId: "op2", undoAvailable: true, operation: "tasks.add" })
    eq("norm op undo true", op2.undoAvailable, true)

    var empty = store.parseQuickAdd("  ")
    ok("qa empty", empty === null)
    var plain = store.parseQuickAdd("Draft spec")
    eq("qa plain title", plain.title, "Draft spec")
    eq("qa plain pri", plain.priority, "")
    var mixed = store.parseQuickAdd("Fix leak !P1 @home @work ~30m 9:30")
    eq("qa mixed title", mixed.title, "Fix leak")
    eq("qa mixed pri", mixed.priority, "p1")
    eq("qa mixed tags", mixed.tags.join(","), "home,work")
    eq("qa mixed est", mixed.estimatedMinutes, 30)
    eq("qa mixed time", mixed.time, "09:30")
    var hours = store.parseQuickAdd("Deep work ~2h")
    eq("qa hours", hours.estimatedMinutes, 120)
    var mins = store.parseQuickAdd("Ping ~15min")
    eq("qa min suffix", mins.estimatedMinutes, 15)
    var onlyTok = store.parseQuickAdd("!p2")
    eq("qa tokens-only title", onlyTok.title, "!p2")
    eq("qa tokens-only pri", onlyTok.priority, "p2")
    var late = store.parseQuickAdd("Call 23:59")
    eq("qa 23:59", late.time, "23:59")

    // Dates count only at the end of the text. 2026-12-21 is a Monday.
    var mon = "2026-12-21"
    var mid = store.parseQuickAdd("Prepare monday standup", mon)
    eq("qa mid weekday stays title", mid.title, "Prepare monday standup")
    eq("qa mid weekday no date", mid.deadline, "")
    var withTime = store.parseQuickAdd("Standup notes monday 9:30", mon)
    eq("qa weekday + time title", withTime.title, "Standup notes")
    eq("qa same weekday is next week", withTime.deadline, "2026-12-28")
    eq("qa weekday + time time", withTime.time, "09:30")
    eq("qa fri", store.parseQuickAdd("Call bank fri", mon).deadline, "2026-12-25")
    eq("qa fri title", store.parseQuickAdd("Call bank fri", mon).title, "Call bank")
    eq("qa FRI any case", store.parseQuickAdd("Call bank FRI", mon).deadline, "2026-12-25")
    eq("qa today", store.parseQuickAdd("Pay rent today", mon).deadline, mon)
    eq("qa tomorrow", store.parseQuickAdd("Pay rent tomorrow", mon).deadline, "2026-12-22")
    eq("qa tmr", store.parseQuickAdd("Pay rent tmr", mon).deadline, "2026-12-22")
    eq("qa +3d", store.parseQuickAdd("Follow up +3d", mon).deadline, "2026-12-24")
    eq("qa +2w across year", store.parseQuickAdd("Follow up +2w", mon).deadline, "2027-01-04")
    var nextWeek = store.parseQuickAdd("Ship next week @work", mon)
    eq("qa next week", nextWeek.deadline, "2026-12-28")
    eq("qa next week title", nextWeek.title, "Ship")
    eq("qa next week tag", nextWeek.tags.join(","), "work")
    var bareNext = store.parseQuickAdd("Plan next", mon)
    eq("qa bare next no date", bareNext.deadline, "")
    eq("qa bare next title", bareNext.title, "Plan next")
    var twoDates = store.parseQuickAdd("Call fri today", mon)
    eq("qa last date wins", twoDates.deadline, mon)
    eq("qa earlier date stays title", twoDates.title, "Call fri")
    eq("qa iso date", store.parseQuickAdd("Renew 2026-12-31", mon).deadline, "2026-12-31")
    var badIso = store.parseQuickAdd("Renew 2026-02-30", mon)
    eq("qa invalid iso no date", badIso.deadline, "")
    eq("qa invalid iso title", badIso.title, "Renew 2026-02-30")
    var allMods = store.parseQuickAdd("Gym !p2 tomorrow @health ~1h", mon)
    eq("qa date among modifiers", allMods.deadline, "2026-12-22")
    eq("qa date among modifiers title", allMods.title, "Gym")
    eq("qa date among modifiers pri", allMods.priority, "p2")
    eq("qa no date words", store.parseQuickAdd("Draft spec", mon).deadline, "")

    var t = { title: "Draft spec", description: "Widget coverage", tags: ["work"], priority: "p1" }
    ok("filter search hit", store.passesFilters(t, "widget", [], "") === true)
    ok("filter search miss", store.passesFilters(t, "banana", [], "") === false)
    ok("filter pri hit", store.passesFilters(t, "", ["p1"], "") === true)
    ok("filter pri miss", store.passesFilters(t, "", ["p2"], "") === false)
    ok("filter tag hit", store.passesFilters(t, "", [], "work") === true)
    ok("filter tag miss", store.passesFilters(t, "", [], "home") === false)

    var add = store.taskAddArgv({
      title: "Draft spec",
      description: "notes",
      deadline: "2026-09-04",
      time: "09:30",
      priority: "p1",
      tags: ["work", "home"],
      estimatedMinutes: 30
    }, "")
    argvEq("taskAdd", add, [store.cli, "tasks", "add", "--json", "--deadline", "2026-09-04", "--time", "09:30", "--priority", "p1", "--tags", "work,home", "--estimated-minutes", "30", "--description", "notes", "--", "Draft spec"])

    var addDefault = store.taskAddArgv({ title: "Inbox me", description: "", deadline: "", time: "", priority: "", tags: [], estimatedMinutes: 0 }, "2026-09-04")
    argvEq("taskAdd default deadline", addDefault, [store.cli, "tasks", "add", "--json", "--deadline", "2026-09-04", "--", "Inbox me"])

    var task = { id: "t1", title: "Old", description: "", deadline: "2026-09-04", time: "09:00", priority: "p1", tags: ["x"], estimatedMinutes: 30 }
    var editDesc = store.taskEditArgv(task, { title: "Old", description: "notes", deadline: "2026-09-04", time: "09:00", priority: "p1", tags: ["x"], estimatedMinutes: 30 })
    argvEq("taskEdit description", editDesc, [store.cli, "tasks", "edit", "t1", "--json", "--description", "notes"])

    var editClear = store.taskEditArgv(task, { title: "Old", description: "", deadline: "", time: "", priority: "", tags: [], estimatedMinutes: 0 })
    argvEq("taskEdit clear", editClear, [store.cli, "tasks", "edit", "t1", "--json", "--deadline", "clear", "--time", "clear", "--priority", "clear", "--tags", "clear", "--estimated-minutes", "clear"])

    var addGoal = store.taskAddArgv({ title: "Goal task", description: "", deadline: "", time: "", priority: "", tags: [], estimatedMinutes: 0, goalId: "g_ship" }, "")
    argvEq("taskAdd goal", addGoal, [store.cli, "tasks", "add", "--json", "--goal", "g_ship", "--", "Goal task"])

    var editLink = store.taskEditArgv({ id: "t1", title: "Old", description: "", deadline: "", time: "", priority: "", tags: [], estimatedMinutes: 0, goal: null }, { title: "Old", description: "", deadline: "", time: "", priority: "", tags: [], estimatedMinutes: 0, goalId: "g_ship" })
    argvEq("taskEdit link", editLink, [store.cli, "tasks", "edit", "t1", "--json", "--goal", "g_ship"])

    var editUnlink = store.taskEditArgv({ id: "t1", title: "Old", description: "", deadline: "", time: "", priority: "", tags: [], estimatedMinutes: 0, goal: { id: "g_ship" } }, { title: "Old", description: "", deadline: "", time: "", priority: "", tags: [], estimatedMinutes: 0, goalId: "" })
    argvEq("taskEdit unlink", editUnlink, [store.cli, "tasks", "edit", "t1", "--json", "--goal", "clear"])

    argvEq("link", store.taskLinkArgv(task, "g_ship"), [store.cli, "tasks", "link", "t1", "--json", "--goal", "g_ship"])
    argvEq("unlink", store.taskUnlinkArgv(task), [store.cli, "tasks", "unlink", "t1", "--json"])

    argvEq("complete", store.taskCompleteArgv(task), [store.cli, "tasks", "complete", "t1", "--json"])
    argvEq("reopen", store.taskReopenArgv(task), [store.cli, "tasks", "reopen", "t1", "--json"])
    argvEq("schedule", store.taskScheduleArgv(task, "2026-09-05"), [store.cli, "tasks", "schedule", "t1", "--json", "--date", "2026-09-05"])
    argvEq("unschedule", store.taskUnscheduleArgv(task), [store.cli, "tasks", "unschedule", "t1", "--json"])
    argvEq("remove", store.taskRemoveArgv(task), [store.cli, "tasks", "remove", "t1", "--json", "--confirm"])

    var goalAdd = store.goalAddArgv({ title: "Ship", description: "why", deadline: "2026-09-11", priority: "p1" })
    argvEq("goalAdd", goalAdd, [store.cli, "goals", "add", "--json", "--deadline", "2026-09-11", "--priority", "p1", "--description", "why", "--", "Ship"])
    var goal = { id: "g1", text: "Ship", description: "why", deadline: "2026-09-11", priority: "p1" }
    var goalEdit = store.goalEditArgv(goal, { title: "Ship", description: "new why", deadline: "2026-09-11", priority: "p1" })
    argvEq("goalEdit description", goalEdit, [store.cli, "goals", "edit", "g1", "--json", "--description", "new why"])
    var goalClear = store.goalEditArgv(goal, { title: "Ship", description: "", deadline: "", priority: "" })
    argvEq("goalEdit clear", goalClear, [store.cli, "goals", "edit", "g1", "--json", "--description", "clear", "--deadline", "clear", "--priority", "clear"])
    var goalNoChange = store.goalEditArgv(goal, { title: "Ship", description: "why", deadline: "2026-09-11", priority: "p1" })
    argvEq("goalEdit no-change stays base argv", goalNoChange, [store.cli, "goals", "edit", "g1", "--json"])
    var goalRenameIgnored = store.goalEditArgv(goal, { title: "Renamed", description: "why", deadline: "2026-09-11", priority: "p1" })
    argvEq("goalEdit ignores title", goalRenameIgnored, [store.cli, "goals", "edit", "g1", "--json"])
    argvEq("goalRemove", store.goalRemoveArgv({ id: "g1" }), [store.cli, "goals", "remove", "g1", "--json", "--confirm"])
    argvEq("undo", store.undoArgv({ operationId: "op1" }), [store.cli, "operations", "undo", "op1", "--json"])
    argvEq("undo group", store.undoGroupArgv("grp_1"), [store.cli, "operations", "undo", "--group", "grp_1", "--json"])
    ok("no dry-run: undo group", store.needsDryRun(store.undoGroupArgv("grp_1")) === false)
    ok("group id prefix", store.newGroupId("move").indexOf("grp_omarchy_move_") === 0)
    ok("group ids differ", store.newGroupId("triage") !== store.newGroupId("triage"))
    argvEq("withWriteFlags group", store.withWriteFlags(store.taskScheduleArgv(task, "2026-09-05"),
      ["--operation-group-id", "grp_1", "--idempotency-key", "k1"]), [
      store.cli, "tasks", "schedule", "t1", "--json", "--date", "2026-09-05",
      "--operation-group-id", "grp_1", "--idempotency-key", "k1"
    ])
    ok("setPriority unchanged writes nothing", store.setPriority({ id: "t1", priority: "p1" }, "p1", "") === false)
    eq("scheduleTasks nothing to move", store.scheduleTasks([{ id: "t1", deadline: "2026-09-05" }, { id: "", placeholder: true }], "2026-09-05"), "")

    // An unchanged goal editor must not submit a no-op write.
    var goalBefore = { id: "g1", text: "Ship", description: "why", deadline: "2026-09-11", priority: "p1" }
    eq("goalEdit noop", store.goalEditArgv(goalBefore, { title: "Ship", description: "why", deadline: "2026-09-11", priority: "p1" }).length, 5)
    ok("goalEdit changed", store.goalEditArgv(goalBefore, { title: "Ship", description: "new", deadline: "2026-09-11", priority: "p1" }).length > 5)

    var writeFlags = ["--dry-run", "--idempotency-key", "omarchy-widget-test"]
    argvEq("withWriteFlags add before --", store.withWriteFlags(addDefault, writeFlags), [
      store.cli, "tasks", "add", "--json", "--deadline", "2026-09-04",
      "--dry-run", "--idempotency-key", "omarchy-widget-test",
      "--", "Inbox me"
    ])
    argvEq("withWriteFlags goalAdd before --", store.withWriteFlags(goalAdd, writeFlags), [
      store.cli, "goals", "add", "--json", "--deadline", "2026-09-11", "--priority", "p1", "--description", "why",
      "--dry-run", "--idempotency-key", "omarchy-widget-test",
      "--", "Ship"
    ])
    argvEq("withWriteFlags complete append", store.withWriteFlags(store.taskCompleteArgv(task), writeFlags), [
      store.cli, "tasks", "complete", "t1", "--json",
      "--dry-run", "--idempotency-key", "omarchy-widget-test"
    ])

    // Only edits and removals pay for a preview round trip.
    ok("no dry-run: complete", store.needsDryRun(store.taskCompleteArgv(task)) === false)
    ok("no dry-run: reopen", store.needsDryRun(store.taskReopenArgv(task)) === false)
    ok("no dry-run: add", store.needsDryRun(addDefault) === false)
    ok("no dry-run: schedule", store.needsDryRun(store.taskScheduleArgv(task, "2026-09-05")) === false)
    ok("no dry-run: unlink", store.needsDryRun(store.taskUnlinkArgv(task)) === false)
    ok("no dry-run: goal add", store.needsDryRun(goalAdd) === false)
    ok("no dry-run: undo", store.needsDryRun(store.undoArgv({ operationId: "op1" })) === false)
    ok("dry-run: task edit", store.needsDryRun(editDesc) === true)
    ok("dry-run: task remove", store.needsDryRun(store.taskRemoveArgv(task)) === true)
    ok("dry-run: goal edit", store.needsDryRun(goalEdit) === true)
    ok("dry-run: goal remove", store.needsDryRun(store.goalRemoveArgv({ id: "g1" })) === true)

    // An unchanged task form writes nothing.
    ok("editTask no-op writes nothing", store.editTask(task, { title: "Old", description: "", deadline: "2026-09-04", time: "09:00", priority: "p1", tags: ["x"], estimatedMinutes: 30 }) === false)
    eq("editTask no-op queues nothing", store.queuedWrites, 0)

    eq("created id from operation", store.createdTaskId({ data: { target: { id: "pending" }, operation: { targetId: "t9" } } }), "t9")
    eq("created id ignores pending target", store.createdTaskId({ data: { target: { id: "pending" } } }), "")
    eq("created id from target", store.createdTaskId({ data: { target: { id: "t8" } } }), "t8")
  }

  function runHorizonTests() {
    eq("health checked", store.healthChecked, true)
    eq("healthy", store.healthy, true)
    eq("authenticated", store.authenticated, true)
    eq("canWrite", store.canWrite, true)
    eq("initialized", store.initialized, true)
    eq("lastError", store.lastError, "")

    eq("overdue ids", ids(store.overdueTasks), "t_overdue")
    eq("today ids", ids(store.todayTasks), "t_today_p1,t_today_p3")
    eq("upcoming ids", ids(store.upcomingTasks), "t_tomorrow,t_week")
    eq("inbox ids", ids(store.inboxTasks), "t_inbox")
    eq("completed today ids", ids(store.completedToday), "t_done")
    eq("upcoming group count", store.upcomingGroups.length, 2)
    eq("allTags", store.allTags.join(","), "home,work")

    var stitched = null
    for (var i = 0; i < store.allTasks.length; i++)
      if (store.allTasks[i].id === "t_today_p1") stitched = store.allTasks[i]
    ok("goal stitched", stitched && stitched.goal && stitched.goal.id === "g_ship")
    eq("goals loaded", store.goals.length, 1)
    eq("goal linked", store.goals[0].activeTasks.length, 1)

    var farVisible = false
    for (var k = 0; k < store.upcomingTasks.length; k++)
      if (store.upcomingTasks[k].id === "t_far") farVisible = true
    ok("far future excluded from upcoming", farVisible === false)
  }

  function finish() {
    if (finished) return
    finished = true
    var line = "PRAVAH_QTEST passed=" + passed + " failed=" + failed
    if (failures.length > 0) line += "\n" + failures.join("\n")
    console.log(line)
    if (resultFile.path && resultFile.path !== "") {
      resultFile.setText(line + "\n")
    } else {
      Qt.quit()
    }
  }

  Connections {
    target: resultFile
    function onSaved() { Qt.quit() }
    function onSaveFailed(error) {
      console.log("PRAVAH_QTEST result write failed")
      Qt.quit()
    }
  }

  Connections {
    target: store
    function onWriteSucceeded(envelope) {
      if (phase === 3) {
        ok("write envelope ok", envelope && envelope.ok === true)
        eq("write action", envelope.data.action, "tasks.complete")
        eq("write operation", envelope.data.operation.operationId, "op_test_1")
        eq("writeBusy after the only write", store.writeBusy, false)
        eq("pending cleared after write", store.pendingTaskIds["t_today_p1"] === true, false)
        // The stub does not persist writes, so the refreshed list would still
        // say "timeline"; the patch holds until Pravah shows the change.
        eq("optimistic patch survives success", taskIn(store.allTasks, "t_today_p1").status, "completed")
        phase = 31
        logCat.running = true
        return
      }
      if (phase === 32) {
        queuedSuccesses += 1
        if (queuedSuccesses === 1) {
          eq("queue runs schedule first", envelope.data.action, "tasks.schedule")
          eq("one write still queued", store.queuedWrites, 1)
          return
        }
        eq("queue runs add second", envelope.data.action, "tasks.add")
        eq("queue drained", store.queuedWrites, 0)
        var settled = null
        for (var i = 0; i < store._overlay.length; i++)
          if (store._overlay[i].insert) settled = store._overlay[i]
        ok("placeholder learns the created id", settled !== null && settled.realId === "t_new")
        phase = 33
        logCat.running = true
      }
    }
    function onWriteFailed(message) {
      if (phase !== 4) return
      eq("fail message", message, "stub refused remove")
      eq("writeBusy after fail", store.writeBusy, false)
      ok("failed remove rolls back", taskIn(store.inboxTasks, "t_inbox") !== null)
      eq("pending cleared after fail", store.pendingTaskIds["t_inbox"] === true, false)
      phase = 41
      logCat.running = true
    }
  }

  Timer {
    id: boot
    interval: 40
    running: true
    repeat: true
    onTriggered: {
      if (phase === 0) {
        Quickshell.watchFiles = false
        try {
          root.runSyncTests()
        } catch (e) {
          root.ok("runSyncTests threw: " + e, false)
          boot.stop()
          root.finish()
          return
        }
        phase = 1
        return
      }
      if (phase === 1) {
        if (!store.initialized || !store.healthChecked || !store.canWrite) return
        if (store.syncing) return
        try {
          root.runHorizonTests()
        } catch (e) {
          root.ok("runHorizonTests threw: " + e, false)
          boot.stop()
          root.finish()
          return
        }
        ok("blocked write without canWrite", (function() {
          store.canWrite = false
          var blocked = store.submitWrite(store.taskCompleteArgv({ id: "t_today_p1" }), "no")
          store.canWrite = true
          return blocked === false
        })())
        cliRawTasks = store._rawTasks
        phase = 3
        var started = store.completeTask(taskIn(store.allTasks, "t_today_p1"))
        ok("write accepted", started === true)
        // Optimistic: the list changes before the CLI answers.
        eq("complete shows at once", taskIn(store.allTasks, "t_today_p1").status, "completed")
        ok("complete leaves today at once", taskIn(store.todayTasks, "t_today_p1") === null)
        ok("complete counts as done today", taskIn(store.completedToday, "t_today_p1") !== null)
        eq("completing task is pending", store.pendingTaskIds["t_today_p1"], true)
        eq("writeBusy while writing", store.writeBusy, true)
        return
      }
      if (phase === 6) {
        // The watch store must resolve its snapshot path and load it without
        // ever issuing a `tasks list` or `goals list` read.
        if (!watchStore.snapshotResolved || watchStore.snapshotPath === "") return
        if (!watchStore.initialized) return
        if (watchStore.syncing) return
        try {
          root.runWatchTests()
        } catch (e) {
          root.ok("runWatchTests threw: " + e, false)
          boot.stop()
          root.finish()
          return
        }
        boot.stop()
        root.finish()
        return
      }
    }
  }

  // Watch transport: the snapshot is the only read source, and a snapshot that
  // stops advancing is surfaced rather than papered over.
  function runWatchTests() {
    eq("watch path resolved from the CLI", watchStore.snapshotPath, Quickshell.env("PRAVAH_FAKE_SNAPSHOT") || "")
    eq("watch tasks loaded", watchStore.allTasks.length, 2)
    eq("watch goals loaded", watchStore.goals.length, 1)
    eq("watch snapshot day adopted", watchStore.today, "2026-05-04")
    eq("watch no error", watchStore.lastError, "")
    eq("watch snapshot not stale", watchStore.snapshotStale, false)

    var overdue = 0
    for (var i = 0; i < watchStore.overdueTasks.length; i++) overdue += 1
    eq("watch overdue horizon", overdue, 1)
    var inbox = 0
    for (var j = 0; j < watchStore.inboxTasks.length; j++) inbox += 1
    eq("watch inbox horizon", inbox, 1)

    // Goal stitching: the snapshot goal carries counters, not embedded tasks,
    // so the widget rebuilds activeTasks from each task's goalId.
    var goal = watchStore.goals[0]
    eq("watch goal progress completed", goal.progress.completed, 2)
    eq("watch goal progress active", goal.progress.active, 1)
    eq("watch goal linked task count", goal.activeTasks.length, 1)

    // Canonical backend shape: `_id` with no `status`, lifecycle carried by
    // timestamps and dates, plus the editor fields the snapshot must carry.
    var noon = new Date(2026, 4, 4, 12, 0, 0).getTime()
    watchStore.applySnapshotText(JSON.stringify({
      version: 1, generatedAt: Date.now(), day: "2026-05-04",
      counts: {},
      tasks: [
        { _id: "c_board", title: "Canon board", deadline: "2026-05-04", description: "d", tags: ["h"], estimatedMinutes: 20, goalId: "g9" },
        { _id: "c_done", title: "Canon done", deadline: "2026-04-01", completedAt: noon, description: "did", tags: ["w"], estimatedMinutes: 5, goalId: "g9" }
      ],
      goals: [{ id: "g9", text: "Canon goal", description: "why", linkedTasks: 1, completedTasks: 1 }]
    }))
    eq("watch canonical board kept", watchStore.todayTasks.length, 1)
    var canon = null
    for (var m = 0; m < watchStore.allTasks.length; m++)
      if (watchStore.allTasks[m].id === "c_board") canon = watchStore.allTasks[m]
    ok("watch canonical task found", canon !== null)
    eq("watch canonical description", canon.description, "d")
    eq("watch canonical tags", canon.tags.join(","), "h")
    eq("watch canonical estimate", canon.estimatedMinutes, 20)
    // The completion counts by completedAt day, not by deadline.
    eq("watch canonical completed", watchStore.completedToday.length, 1)
    eq("watch canonical completed id", watchStore.completedToday[0].id, "c_done")
    eq("watch canonical goal description", watchStore.goals[0].description, "why")

    // The daemon rewrites the file every minute with a new generatedAt. Equal
    // content must not replace the lists, or every view rebuilds for nothing.
    var canonTasks = watchStore._rawTasks
    var canonGoals = watchStore.goals
    watchStore.applySnapshotText(JSON.stringify({
      version: 1, generatedAt: Date.now() + 1, day: "2026-05-04",
      counts: {},
      tasks: [
        { _id: "c_board", title: "Canon board", deadline: "2026-05-04", description: "d", tags: ["h"], estimatedMinutes: 20, goalId: "g9" },
        { _id: "c_done", title: "Canon done", deadline: "2026-04-01", completedAt: noon, description: "did", tags: ["w"], estimatedMinutes: 5, goalId: "g9" }
      ],
      goals: [{ id: "g9", text: "Canon goal", description: "why", linkedTasks: 1, completedTasks: 1 }]
    }))
    ok("heartbeat keeps the task list", watchStore._rawTasks === canonTasks)
    ok("heartbeat keeps the goal list", watchStore.goals === canonGoals)

    // A real change replaces the lists, and the next heartbeat keeps the new ones.
    var canonSnapshot = function(at, boardTitle) {
      return JSON.stringify({
        version: 1, generatedAt: at, day: "2026-05-04",
        counts: {},
        tasks: [
          { _id: "c_board", title: boardTitle, deadline: "2026-05-04", description: "d", tags: ["h"], estimatedMinutes: 20, goalId: "g9" },
          { _id: "c_done", title: "Canon done", deadline: "2026-04-01", completedAt: noon, description: "did", tags: ["w"], estimatedMinutes: 5, goalId: "g9" }
        ],
        goals: [{ id: "g9", text: "Canon goal", description: "why", linkedTasks: 1, completedTasks: 1 }]
      })
    }
    watchStore.applySnapshotText(canonSnapshot(Date.now() + 2, "Canon board renamed"))
    ok("real change replaces the task list", watchStore._rawTasks !== canonTasks)
    eq("real change shows the new title", watchStore.todayTasks[0].title, "Canon board renamed")
    var renamedTasks = watchStore._rawTasks
    watchStore.applySnapshotText(canonSnapshot(Date.now() + 3, "Canon board renamed"))
    ok("heartbeat after a change keeps the new list", watchStore._rawTasks === renamedTasks)
    // A CLI read that replaced the lists makes the same snapshot apply again.
    watchStore._setTasks([])
    eq("cli read emptied the list", watchStore._rawTasks.length, 0)
    watchStore.applySnapshotText(canonSnapshot(Date.now() + 4, "Canon board renamed"))
    eq("snapshot reapplies after a cli read", watchStore._rawTasks.length, 2)

    // Writes reach Pravah in queue order, so a snapshot that shows a later
    // patch to a task retires earlier patches to the same fields. Complete
    // then reopen, both settled, with the task open again: nothing may stay.
    var settledAt = Date.now() - 1000
    var settledPatch = function(jobId, patch, at) {
      return { jobId: jobId, taskId: "c_board", patch: patch, hide: false, insert: null, settledAt: at, realId: "", operationId: "op_" + jobId }
    }
    eq("board task starts open", taskIn(watchStore.allTasks, "c_board").status, "timeline")
    watchStore._overlay = [
      settledPatch(901, { status: "completed", completedAt: settledAt }, settledAt),
      settledPatch(902, { status: "timeline", completedAt: 0 }, settledAt + 10)
    ]
    watchStore._pruneOverlay()
    eq("shown reopen retires the earlier complete", watchStore._overlay.length, 0)
    eq("reopened task shows open", taskIn(watchStore.allTasks, "c_board").status, "timeline")
    // A later patch retires only the fields it set; the rest still wait.
    watchStore._overlay = [
      settledPatch(903, { deadline: "2026-05-09", status: "timeline" }, settledAt),
      settledPatch(904, { status: "timeline" }, settledAt + 10)
    ]
    watchStore._pruneOverlay()
    eq("unshown field keeps its patch", watchStore._overlay.length, 1)
    argvEq("kept patch drops the shown field", watchStore._overlay[0].patch, { deadline: "2026-05-09" })
    eq("kept patch still shows", taskIn(watchStore.allTasks, "c_board").deadline, "2026-05-09")
    watchStore._overlay = []

    // A degraded snapshot surfaces the failing query instead of looking current.
    watchStore.applySnapshotText(JSON.stringify({
      version: 1, generatedAt: Date.now(), day: "2026-05-04",
      counts: {}, tasks: [], goals: [], errors: ["goals:list"]
    }))
    eq("watch error flagged stale", watchStore.snapshotStale, true)
    ok("watch error names the query", watchStore.lastError.indexOf("goals:list") !== -1)
    // Recovery clears it.
    watchStore.applySnapshotText(JSON.stringify({
      version: 1, generatedAt: Date.now(), day: "2026-05-04",
      counts: {}, tasks: [], goals: []
    }))
    eq("watch error cleared", watchStore.lastError, "")
    eq("watch stale cleared", watchStore.snapshotStale, false)

    // A manual refresh in watch mode rereads the file without HTTP reads.
    var readsBefore = watchStore._readQueue.length
    watchStore.refresh(true)
    eq("watch manual refresh syncing", watchStore.syncing, true)
    ok("watch manual refresh spawns no HTTP read", watchStore._readQueue.length === readsBefore)

    // A stale snapshot must be reported, not silently accepted.
    watchStore.applySnapshotText(JSON.stringify({
      version: 1, generatedAt: Date.now() - 3600000, day: "2026-05-04",
      counts: {}, tasks: [], goals: []
    }))
    eq("stale snapshot flagged", watchStore.snapshotStale, true)
    ok("stale snapshot reports an error", watchStore.lastError !== "")

    // An unreadable snapshot is a hard error, not a silent empty board.
    watchStore.applySnapshotText("{not json")
    ok("malformed snapshot reports an error", watchStore.lastError !== "")

    // The point of the watch transport: no HTTP reads at all.
    ok("watch store never spawned a read", watchStore._readQueue.length === 0)
  }

  function writeLines(log, needle) {
    var lines = []
    var raw = String(log || "").split("\n")
    for (var i = 0; i < raw.length; i++)
      if (raw[i].indexOf(needle) !== -1) lines.push(raw[i])
    return lines
  }

  function idempotencyKey(line) {
    var part = String(line || "").split("--idempotency-key ")[1]
    return part ? part.split(" ")[0] : ""
  }

  function flagsBeforeSentinel(line, expectDryRun) {
    var idx = String(line || "").indexOf(" -- ")
    if (idx === -1) return false
    var before = line.slice(0, idx)
    var after = line.slice(idx + 4)
    if (after.indexOf("__pravah_private_input_target__") === -1) return false
    if (String(line || "").indexOf("Widget add repro") !== -1) return false
    if (before.indexOf("--idempotency-key") === -1) return false
    if (before.indexOf("--private-input-stdin") === -1) return false
    if (expectDryRun && before.indexOf("--dry-run") === -1) return false
    if (!expectDryRun && before.indexOf("--dry-run") !== -1) return false
    if (after.indexOf("--dry-run") !== -1) return false
    if (after.indexOf("--idempotency-key") !== -1) return false
    return true
  }

  function inspectWriteLog(log) {
    if (phase === 31) {
      var lines = writeLines(log, "tasks complete")
      eq("complete is one call", lines.length, 1)
      if (lines.length === 1) {
        ok("complete has no dry-run", lines[0].indexOf("--dry-run") === -1)
        ok("complete has an idempotency key", idempotencyKey(lines[0]).indexOf("omarchy-widget-") === 0)
      } else {
        failures.push("write log was: " + String(log || "").replace(/\n/g, " | "))
      }

      phase = 32
      // The schedule starts at once; the rest wait behind it.
      ok("schedule accepted", store.scheduleTask(taskIn(store.allTasks, "t_tomorrow"), store.addDays(store.today, 2)) === true)
      eq("reschedule shows at once", taskIn(store.allTasks, "t_tomorrow").deadline, store.addDays(store.today, 2))

      // Complete then un-complete while queued: the pair cancels out and
      // never reaches the CLI.
      ok("queued complete accepted", store.completeTask(taskIn(store.allTasks, "t_today_p3")) === true)
      eq("queued complete shows at once", taskIn(store.allTasks, "t_today_p3").status, "completed")
      eq("queued task is pending", store.pendingTaskIds["t_today_p3"], true)
      ok("toggle back accepted", store.toggleTask(taskIn(store.allTasks, "t_today_p3")) === true)
      eq("toggle back restores status", taskIn(store.allTasks, "t_today_p3").status, "timeline")
      eq("cancelled pair is not pending", store.pendingTaskIds["t_today_p3"] === true, false)
      eq("cancelled pair leaves one write", store.queuedWrites, 1)

      var added = store.addTask({
        title: "Widget add repro",
        description: "",
        deadline: "2026-09-04",
        time: "",
        priority: "",
        tags: [],
        estimatedMinutes: 0
      }, "")
      ok("add accepted while busy", added === true)
      eq("add queued behind schedule", store.queuedWrites, 2)
      var placeholder = null
      for (var p = 0; p < store.allTasks.length; p++)
        if (store.allTasks[p].placeholder === true) placeholder = store.allTasks[p]
      ok("add shows a placeholder at once", placeholder !== null && placeholder.title === "Widget add repro")
      ok("placeholder has a local id", placeholder !== null && placeholder.id.indexOf("pending-") === 0)
      ok("placeholder cannot be toggled", placeholder !== null && store.toggleTask(placeholder) === false)
      return
    }
    if (phase === 33) {
      var scheduleLines = writeLines(log, "tasks schedule")
      var addLines = writeLines(log, "tasks add")
      eq("schedule is one call", scheduleLines.length, 1)
      eq("add is one call", addLines.length, 1)
      eq("cancelled complete never ran", writeLines(log, "tasks complete t_today_p3").length, 0)
      eq("cancelled reopen never ran", writeLines(log, "tasks reopen").length, 0)
      var raw = String(log || "")
      ok("queue keeps order", raw.indexOf("tasks schedule") !== -1 && raw.indexOf("tasks schedule") < raw.indexOf("tasks add"))
      if (addLines.length === 1) {
        ok("add has no dry-run", addLines[0].indexOf("--dry-run") === -1)
        ok("add keeps text out of argv", flagsBeforeSentinel(addLines[0], false))
      } else {
        failures.push("add write log was: " + raw.replace(/\n/g, " | "))
      }

      phase = 4
      var failStarted = store.removeTask(taskIn(store.allTasks, "t_inbox"))
      ok("failing write accepted", failStarted === true)
      ok("remove hides at once", taskIn(store.inboxTasks, "t_inbox") === null)
      return
    }
    if (phase === 41) {
      var removeLines = writeLines(log, "tasks remove")
      eq("remove previews then applies", removeLines.length, 2)
      if (removeLines.length === 2) {
        ok("remove dry-run first", removeLines[0].indexOf("--dry-run") !== -1)
        ok("remove apply has no dry-run", removeLines[1].indexOf("--dry-run") === -1)
        var key0 = idempotencyKey(removeLines[0])
        ok("remove shared idempotency key", key0 !== "" && key0 === idempotencyKey(removeLines[1]))
      }
      // CLI rereads returned the same data, so the list was left alone.
      ok("cli refresh keeps the same task array", store._rawTasks === cliRawTasks)
      // The complete from phase 3 is still held (the stub never shows it), so
      // undoing it must drop the patch rather than wait out the timeout.
      ok("undo accepted", store.undoOperation("op_test_1") === true)
      eq("undo drops the held patch", taskIn(store.allTasks, "t_today_p1").status, "timeline")
      phase = 6
    }
  }

  Timer {
    interval: 12000
    running: true
    repeat: false
    onTriggered: {
      if (root.finished) return
      root.ok("timed out waiting for CLI stub", false)
      root.finish()
    }
  }
}
