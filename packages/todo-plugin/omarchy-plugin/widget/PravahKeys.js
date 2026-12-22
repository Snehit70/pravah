.pragma library

// Keyboard rules for the Pravah panel, kept free of QML items so the tests
// can drive them directly. The panel maps a key press to an action name
// here and then decides what the action means for the row under the cursor.

// The action for a key press while the list has the keyboard, or "" to let
// the key through. Ctrl, Alt and Super chords are never claimed. `mirrored`
// swaps Left/Right and h/l for right-to-left languages.
function actionFor(key, text, modifiers, mirrored) {
  if (modifiers & (Qt.ControlModifier | Qt.AltModifier | Qt.MetaModifier)) return ""
  var shift = (modifiers & Qt.ShiftModifier) !== 0

  if (key === Qt.Key_Escape) return "back"
  if (key === Qt.Key_Backtab || (key === Qt.Key_Tab && shift)) return "tabPrev"
  if (key === Qt.Key_Tab) return "tabNext"
  if (key === Qt.Key_Down || text === "j") return "down"
  if (key === Qt.Key_Up || text === "k") return "up"
  if (key === Qt.Key_PageDown) return "pageDown"
  if (key === Qt.Key_PageUp) return "pageUp"
  if (key === Qt.Key_Home || text === "g") return "first"
  if (key === Qt.Key_End || text === "G") return "last"

  var right = key === Qt.Key_Right || text === "l"
  var left = key === Qt.Key_Left || text === "h"
  if (right) return mirrored ? "tabPrev" : "tabNext"
  if (left) return mirrored ? "tabNext" : "tabPrev"

  if (key === Qt.Key_Return || key === Qt.Key_Enter) return "activate"
  if (key === Qt.Key_Space) return "toggle"
  // Omarchy panels delete with x or Delete.
  if (key === Qt.Key_Delete || text === "x") return "remove"

  switch (text) {
  case "e": return "edit"
  case "t": return "today"
  case "m": return "tomorrow"
  case "w": return "nextWeek"
  case "i": return "inbox"
  case "d": return "pickDate"
  case "u": return "undo"
  case "/": return "search"
  case "n":
  case "a": return "new"
  case "o": return "overdue"
  case "c": return "completed"
  case "r": return "refresh"
  case "?": return "help"
  case "T": return "triage"
  case "O": return "moveOverdue"
  case "1": return "tab1"
  case "2": return "tab2"
  case "3": return "tab3"
  case "4": return "tab4"
  }
  return ""
}

// Actions that work on the row under the cursor. With the cursor hidden, the
// first of these only shows it, so a stray key never acts on a row the user
// cannot see.
function needsCursor(action) {
  return ["down", "up", "pageDown", "pageUp", "first", "last", "activate", "toggle", "remove",
    "edit", "today", "tomorrow", "nextWeek", "inbox", "pickDate"].indexOf(action) !== -1
}

// The rows the cursor can stop on, top to bottom, as the tab draws them:
// { key, kind, task | goal }. Kinds are "task", "goal", "overdue" and
// "completed" (the two Today section headers). A task Pravah has not
// confirmed yet has no id to act on, so the cursor skips it.
//
// `v` holds the filtered lists: overdue, today, completed, inbox,
// upcomingGroups ([{ tasks }]), goals, goalTasks ({ goalId: [task] }), the
// overdueExpanded / completedExpanded / showCompleted flags, and
// expandedGoals ({ goalId: true }).
function navItems(tab, v) {
  var out = []
  function addTasks(list) {
    for (var i = 0; list && i < list.length; i++) {
      var task = list[i]
      if (task && task.id && task.placeholder !== true) out.push({ key: "task:" + task.id, kind: "task", task: task })
    }
  }
  if (tab === "today") {
    if (v.overdue && v.overdue.length > 0) {
      out.push({ key: "hdr:overdue", kind: "overdue" })
      if (v.overdueExpanded) addTasks(v.overdue)
    }
    addTasks(v.today)
    if (v.showCompleted && v.completed && v.completed.length > 0) {
      out.push({ key: "hdr:completed", kind: "completed" })
      if (v.completedExpanded) addTasks(v.completed)
    }
  } else if (tab === "inbox") {
    addTasks(v.inbox)
  } else if (tab === "upcoming") {
    for (var g = 0; v.upcomingGroups && g < v.upcomingGroups.length; g++) addTasks(v.upcomingGroups[g].tasks)
  } else if (tab === "goals") {
    for (var k = 0; v.goals && k < v.goals.length; k++) {
      var goal = v.goals[k]
      if (!goal || !goal.id) continue
      out.push({ key: "goal:" + goal.id, kind: "goal", goal: goal })
      if (v.expandedGoals && v.expandedGoals[goal.id] === true) addTasks(v.goalTasks ? v.goalTasks[goal.id] : [])
    }
  }
  return out
}

// Where the cursor sits after the list changed: on the same row if it is
// still there, otherwise on whatever row took its place, so completing or
// moving a task leaves the cursor on the next one.
function resolveCursor(keys, key, index) {
  if (!keys || keys.length === 0) return { key: "", index: -1 }
  var at = key !== "" ? keys.indexOf(key) : -1
  if (at !== -1) return { key: key, index: at }
  var i = Math.max(0, Math.min(index, keys.length - 1))
  return { key: keys[i], index: i }
}

// The index `delta` rows away, held inside the list.
function step(count, index, delta) {
  if (count <= 0) return -1
  return Math.max(0, Math.min(count - 1, index + delta))
}

// The Monday after `isoDay` (a Monday goes to the following one), as
// YYYY-MM-DD, or "" for a malformed day.
function nextWeek(isoDay) {
  var d = new Date(String(isoDay) + "T12:00:00")
  if (isNaN(d.getTime())) return ""
  var ahead = (8 - d.getDay()) % 7
  d.setDate(d.getDate() + (ahead === 0 ? 7 : ahead))
  var mm = d.getMonth() + 1
  var dd = d.getDate()
  return d.getFullYear() + "-" + (mm < 10 ? "0" : "") + mm + "-" + (dd < 10 ? "0" : "") + dd
}

// The action for a key press on the triage card, or "". One key per
// decision: t/m/w and d schedule, x removes and s skips (each moves on);
// 1/2/3 set the priority, 0 clears it, and g links a goal (those stay on the
// card, so a task can take a priority and a date).
function triageActionFor(key, text, modifiers) {
  if (modifiers & (Qt.ControlModifier | Qt.AltModifier | Qt.MetaModifier)) return ""
  if (key === Qt.Key_Escape) return "quit"
  if (key === Qt.Key_Delete) return "remove"
  switch (text) {
  case "t": return "today"
  case "m": return "tomorrow"
  case "w": return "nextWeek"
  case "d": return "pickDate"
  case "1": return "p1"
  case "2": return "p2"
  case "3": return "p3"
  case "0": return "p0"
  case "g": return "goal"
  case "x": return "remove"
  case "s": return "skip"
  case "u": return "undo"
  }
  return ""
}

// What a triage run did, from its decision history: [{ kind, taskId }]
// where kind is "schedule", "remove", "skip", "priority" or "link". A task
// given a priority twice counts once.
function triageSummary(history) {
  var out = { scheduled: 0, removed: 0, skipped: 0, prioritized: 0, linked: 0 }
  var seenPriority = {}
  var seenLink = {}
  for (var i = 0; history && i < history.length; i++) {
    var h = history[i]
    if (h.kind === "schedule") out.scheduled += 1
    else if (h.kind === "remove") out.removed += 1
    else if (h.kind === "skip") out.skipped += 1
    else if (h.kind === "priority" && !seenPriority[h.taskId]) { seenPriority[h.taskId] = true; out.prioritized += 1 }
    else if (h.kind === "link" && !seenLink[h.taskId]) { seenLink[h.taskId] = true; out.linked += 1 }
  }
  return out
}

// The summary as one line: "3 scheduled · 1 removed · 2 skipped", leaving
// out what did not happen, or "No changes".
function summaryText(s) {
  var parts = []
  if (s.scheduled > 0) parts.push(s.scheduled + " scheduled")
  if (s.prioritized > 0) parts.push(s.prioritized + " prioritized")
  if (s.linked > 0) parts.push(s.linked + " linked")
  if (s.removed > 0) parts.push(s.removed + " removed")
  if (s.skipped > 0) parts.push(s.skipped + " skipped")
  return parts.length > 0 ? parts.join(" · ") : "No changes"
}
