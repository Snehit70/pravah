import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "PravahKeys.js" as KeyMap

// Pravah for Omarchy — a full front-end for the Pravah CLI living in the
// bar. Tabs mirror the CLI's views (Today, Inbox, Upcoming, Goals);
// every mutation goes through PravahData's write queue, shows at once, and
// offers Undo from the operation receipt.
//
// The panel runs from the keyboard: the list holds the keyboard when the
// panel opens, one cursor moves with j/k or the pointer, and single keys act
// on the row under it (PravahKeys.js has the map, `?` shows it). The
// `capture` IPC opens straight into quick-add for adding a task from
// anywhere.
BarWidget {
  id: root
  moduleName: "raja.pravah-todo"

  // ----------------------------------------------------------- settings ---
  readonly property int pollSec: Math.max(10, Number(setting("pollIntervalSec", 300)) || 300)
  // Where the capture shortcut lands: a task typed on Today is due today, one
  // typed on the Inbox has no date.
  readonly property string captureTab: String(setting("captureTab", "today")) === "inbox" ? "inbox" : "today"
  readonly property bool showCompleted: String(setting("showCompleted", "On")).toLowerCase() !== "off"
  // "watch" reads the snapshot `pravah watch` maintains instead of polling the
  // HTTP API. Writes stay on HTTP either way.
  readonly property string transport: String(setting("transport", "watch")) === "watch" ? "watch" : "cli"

  // -------------------------------------------------------------- state ---
  property bool panelOpen: false
  property string activeTab: "today"
  property string searchText: ""
  property var priorityFilter: []
  property string tagFilter: ""
  property bool overdueExpanded: false
  property bool completedExpanded: false
  property var confirmAction: null
  // What `u` undoes: one operation, or a whole operation group (Move all
  // overdue to today, the last triage decision). At most one is set.
  property string lastOperationId: ""
  property string lastUndoGroup: ""
  // The group of a running "move all overdue to today", whose toast waits
  // until every write of it has run.
  property string moveGroup: ""

  // The cursor. `cursorKey` names the row ("task:<id>", "goal:<id>",
  // "hdr:overdue", "hdr:completed") and `cursorIndex` where it sat, so the
  // row that takes its place gets the cursor when it leaves the list.
  property string cursorKey: ""
  property int cursorIndex: 0
  // Hidden until the first move key or pointer move, so opening the panel
  // with a click shows no stray highlight.
  property bool cursorShown: false
  // A pointer-led move never scrolls the list; a keyboard-led one does.
  property bool cursorFromPointer: false
  property var lastPointer: null
  // Open goal cards by id. The card cannot hold this itself, because the
  // Repeater rebuilds every card when the data changes.
  property var expandedGoals: ({})
  // Set by the capture shortcut: Esc in quick-add then closes the panel
  // rather than stepping back to the list.
  property bool captureMode: false
  property bool helpOpen: false

  onPanelOpenChanged: {
    if (panelOpen) return
    captureMode = false
    helpOpen = false
    cursorShown = false
    lastPointer = null
    toast.dismiss()
    editor.close()
    goalEditor.close()
    schedulePicker.targetTask = null
    schedulePicker.forTriage = false
    schedulePicker.close()
    confirmOverlay.opened = false
    confirmAction = null
    triage.close()
  }

  PravahData { id: store; transport: root.transport }

  // ---------------------------------------------------------------- ipc ---
  IpcHandler {
    target: "raja.pravah-todo"

    function open(): void { root.openPanel(true) }

    function close(): void { root.panelOpen = false }

    function toggle(): void {
      if (root.panelOpen) root.panelOpen = false
      else root.openPanel(true)
    }

    // Opens the panel on the capture tab (Today unless set to the Inbox) with
    // quick-add focused, for adding a task from anywhere. Enter adds and keeps the field for the next one; Esc
    // closes.
    function capture(): void { root.openCapture() }

    function refresh(): string {
      store.refresh(true)
      return "ok"
    }
  }

  // ------------------------------------------------------------ palette ---
  readonly property color fg: root.bar ? root.bar.barForeground : Commons.Color.foreground
  readonly property color muted: Qt.rgba(fg.r, fg.g, fg.b, 0.58)
  readonly property color faint: Qt.rgba(fg.r, fg.g, fg.b, 0.09)
  // The theme accent. The bar API has no accent of its own, and its `urgent`
  // is the theme's alert colour, which made a healthy Pravah look broken.
  readonly property color accent: Commons.Color.accent
  readonly property color urgent: Commons.Color.urgent

  // -------------------------------------------------------------- tabs ----
  readonly property var tabList: [
    { id: "today", label: "Today", count: store.todayTasks.length },
    { id: "inbox", label: "Inbox", count: store.inboxTasks.length },
    { id: "upcoming", label: "Upcoming", count: store.upcomingTasks.length },
    { id: "goals", label: "Goals", count: store.goals.length }
  ]

  readonly property bool isTaskTab: activeTab === "today" || activeTab === "inbox" || activeTab === "upcoming"

  // ------------------------------------------------------------- filters ---
  function filtered(list) {
    var out = []
    for (var i = 0; i < list.length; i++)
      if (store.passesFilters(list[i], searchText, priorityFilter, tagFilter)) out.push(list[i])
    return out
  }

  readonly property var fOverdue: filtered(store.overdueTasks)
  readonly property var fToday: filtered(store.todayTasks)
  readonly property var fInbox: filtered(store.inboxTasks)
  readonly property var fUpcoming: filtered(store.upcomingTasks)
  readonly property var fCompletedToday: filtered(store.completedToday)

  readonly property var visibleUpcomingGroups: {
    var out = []
    for (var i = 0; i < store.upcomingGroups.length; i++) {
      var group = store.upcomingGroups[i]
      var tasks = []
      for (var k = 0; k < group.tasks.length; k++)
        if (store.passesFilters(group.tasks[k], searchText, priorityFilter, tagFilter)) tasks.push(group.tasks[k])
      if (tasks.length > 0) out.push({ date: group.date, label: group.label, tasks: tasks })
    }
    return out
  }

  // Linked tasks per goal id, built in one pass and only while the Goals tab
  // shows them.
  readonly property var goalTasks: {
    var out = {}
    if (activeTab !== "goals") return out
    var all = store.allTasks || []
    for (var i = 0; i < all.length; i++) {
      var t = all[i]
      if (!t || !t.goal || !t.goal.id || t.status === "cancelled") continue
      if (!out[t.goal.id]) out[t.goal.id] = []
      out[t.goal.id].push(t)
    }
    for (var id in out) out[id].sort(store.byDue)
    return out
  }

  readonly property var tagOptions: {
    var out = [{ value: "", label: "Tag…" }]
    for (var i = 0; i < store.allTags.length; i++) out.push({ value: store.allTags[i], label: "@" + store.allTags[i] })
    return out
  }

  // ------------------------------------------------------------ cursor ---
  readonly property var navItems: KeyMap.navItems(activeTab, {
    overdue: fOverdue,
    overdueExpanded: overdueExpanded,
    today: fToday,
    completed: fCompletedToday,
    completedExpanded: completedExpanded,
    showCompleted: showCompleted,
    inbox: fInbox,
    upcomingGroups: visibleUpcomingGroups,
    goals: store.goals,
    goalTasks: goalTasks,
    expandedGoals: expandedGoals
  })
  readonly property var navKeys: navItems.map(function(item) { return item.key })
  readonly property string currentKey: cursorShown ? cursorKey : ""

  onNavKeysChanged: syncCursor()
  onActiveTabChanged: resetCursor()
  onSearchTextChanged: resetCursor()
  onPriorityFilterChanged: resetCursor()
  onTagFilterChanged: resetCursor()

  // Keep the cursor on its row, or on the row that took its place.
  function syncCursor() {
    var at = KeyMap.resolveCursor(navKeys, cursorKey, cursorIndex)
    if (cursorKey !== at.key) cursorKey = at.key
    if (at.index !== -1 && cursorIndex !== at.index) cursorIndex = at.index
  }

  function resetCursor() {
    // The new first row must scroll into view even if the pointer moved last.
    cursorFromPointer = false
    cursorKey = ""
    cursorIndex = 0
    syncCursor()
  }

  function cursorItem() {
    var i = navKeys.indexOf(cursorKey)
    return i === -1 ? null : navItems[i]
  }

  function moveCursor(index) {
    var i = KeyMap.step(navKeys.length, index, 0)
    if (i === -1) return
    cursorIndex = i
    cursorKey = navKeys[i]
    cursorShown = true
  }

  // Rows report pointer moves in scene coordinates. A row that slides under
  // a still pointer (a list change, a keyboard scroll) reports the same spot,
  // so only a real move takes the cursor. Small jitter accumulates against
  // the last accepted spot, like Omarchy's PointerMoveGate.
  function pointerAt(key, x, y) {
    var last = lastPointer
    if (last && Math.abs(x - last.x) <= 1 && Math.abs(y - last.y) <= 1) return
    lastPointer = { x: x, y: y }
    if (!last) return
    var i = navKeys.indexOf(key)
    if (i === -1) return
    cursorFromPointer = true
    cursorKey = key
    cursorIndex = i
    cursorShown = true
  }

  property Item revealTarget: null

  // Scroll a row the keyboard moved to into view, once the list has laid out.
  function reveal(item) {
    if (cursorFromPointer || !item) return
    revealTarget = item
    revealTimer.restart()
  }

  function scrollTo(item) {
    var flick = scrollViewport.contentItem
    if (!item || !tabLoader.item || !flick || flick.contentY === undefined) return
    var top = item.mapToItem(tabLoader.item, 0, 0).y
    var bottom = top + item.height
    var pad = Style.space(4)
    var view = scrollViewport.height
    var maxY = Math.max(0, scrollViewport.contentHeight - view)
    // An item taller than the view (an expanded goal) lines up by its top,
    // so its header stays in sight.
    if (top - pad < flick.contentY || item.height + pad * 2 > view) flick.contentY = Math.min(maxY, Math.max(0, top - pad))
    else if (bottom + pad > flick.contentY + view) flick.contentY = Math.min(maxY, bottom + pad - view)
  }

  Timer {
    id: revealTimer
    interval: 16
    onTriggered: root.scrollTo(root.revealTarget)
  }

  // ------------------------------------------------------------- focus ---
  // `fromKeyboard` (the shortcut) shows the cursor at once; a click leaves it
  // hidden until the first move key or pointer move.
  function openPanel(fromKeyboard) {
    captureMode = false
    cursorShown = fromKeyboard
    resetCursor()
    if (panelOpen) focusList(false)
    else panelOpen = true
    store.refresh(true)
  }

  function openCapture() {
    captureMode = true
    activeTab = captureTab
    if (panelOpen) Qt.callLater(focusQuick)
    else panelOpen = true
    store.refresh(true)
  }

  function focusList(showCursor) {
    if (showCursor && navKeys.length > 0) cursorShown = true
    keyCatcher.forceActiveFocus()
  }

  // Dialogs sit above the triage card (the date picker opens from it).
  readonly property bool dialogOpen: editor.visible || goalEditor.visible || schedulePicker.visible
    || confirmOverlay.opened || helpOpen
  readonly property bool overlayOpen: dialogOpen || triage.visible

  // An overlay that closes leaves the keyboard with nothing; hand it back to
  // the triage card if that is still open, otherwise to the list.
  function restoreFocus() {
    if (!panelOpen) return
    Qt.callLater(function() {
      if (!root.panelOpen || root.dialogOpen) return
      if (triage.visible) triage.takeFocus()
      else keyCatcher.forceActiveFocus()
    })
  }

  // ------------------------------------------------------------- keys -----
  function handleKey(event) {
    var action = KeyMap.actionFor(event.key, event.text, event.modifiers, Commons.I18n.rightToLeft)
    if (action === "") return false
    runAction(action)
    return true
  }

  // Whether a task can take a write: Pravah has confirmed it and the
  // credential can write.
  function actable(task) {
    return task && task.id && task.placeholder !== true && store.canWrite
  }

  // Run a write on the cursor's task, then keep the cursor at the same place
  // in the list, so the row that slides into the gap is next.
  function advanceAfter(write) {
    cursorKey = ""
    write()
    syncCursor()
  }

  function scheduleCursor(date) {
    var item = cursorItem()
    if (!item || item.kind !== "task" || !actable(item.task) || date === "") return
    if (item.task.deadline === date) return
    advanceAfter(function() { store.scheduleTask(item.task, date) })
  }

  function expandItem(item) {
    if (item.kind === "overdue") overdueExpanded = !overdueExpanded
    else if (item.kind === "completed") completedExpanded = !completedExpanded
    else if (item.kind === "goal") toggleGoal(item.goal.id)
  }

  function toggleGoal(id) {
    var next = {}
    for (var key in expandedGoals) if (key !== id) next[key] = true
    if (expandedGoals[id] !== true) next[id] = true
    expandedGoals = next
  }

  function stepTab(delta) {
    var at = 0
    for (var i = 0; i < tabList.length; i++) if (tabList[i].id === activeTab) at = i
    activeTab = tabList[(at + delta + tabList.length) % tabList.length].id
  }

  function pageRows() { return Math.max(1, Math.floor(scrollViewport.height / Style.space(44))) }

  function runAction(action) {
    cursorFromPointer = false
    // A hidden cursor only shows on the first row key, so a stray key never
    // acts on a row the user cannot see.
    if (KeyMap.needsCursor(action) && !cursorShown) {
      if (navKeys.length > 0) {
        cursorShown = true
        syncCursor()
      }
      return
    }
    var item = cursorItem()
    var task = item && item.kind === "task" ? item.task : null
    switch (action) {
    case "back":
      if (searchInput.text !== "") searchInput.text = ""
      else panelOpen = false
      return
    case "down": moveCursor(cursorIndex + 1); return
    case "up": moveCursor(cursorIndex - 1); return
    case "pageDown": moveCursor(cursorIndex + pageRows()); return
    case "pageUp": moveCursor(cursorIndex - pageRows()); return
    case "first": moveCursor(0); return
    case "last": moveCursor(navKeys.length - 1); return
    case "tabNext": stepTab(1); return
    case "tabPrev": stepTab(-1); return
    case "tab1": activeTab = tabList[0].id; return
    case "tab2": activeTab = tabList[1].id; return
    case "tab3": activeTab = tabList[2].id; return
    case "tab4": activeTab = tabList[3].id; return
    case "toggle":
      if (task) { if (actable(task)) advanceAfter(function() { store.toggleTask(task) }) }
      else if (item) expandItem(item)
      return
    case "activate":
      if (task) { if (actable(task)) openEditor(task) }
      else if (item) expandItem(item)
      return
    case "edit":
      if (task && actable(task)) openEditor(task)
      else if (item && item.kind === "goal" && store.canWrite) goalEditor.openFor(item.goal)
      return
    case "remove":
      if (task && actable(task)) confirmRemoveTask(task)
      else if (item && item.kind === "goal" && store.canWrite) confirmRemoveGoal(item.goal)
      return
    case "today": scheduleCursor(store.today); return
    case "tomorrow": scheduleCursor(store.addDays(store.today, 1)); return
    case "nextWeek": scheduleCursor(KeyMap.nextWeek(store.today)); return
    case "inbox":
      if (task && actable(task) && task.deadline !== "") advanceAfter(function() { store.unscheduleTask(task) })
      return
    case "pickDate":
      if (task && actable(task)) openSchedulePicker(task)
      return
    case "undo":
      if (lastOperationId === "" && lastUndoGroup === "") toast.show("Nothing to undo", false)
      else undoLast()
      return
    case "triage": openTriage(); return
    case "moveOverdue": moveOverdueToToday(); return
    case "search":
      if (isTaskTab) searchInput.forceActiveFocus()
      return
    case "new":
      if (!store.canWrite) return
      if (isTaskTab) focusQuick()
      else goalEditor.openFor(null)
      return
    case "overdue":
      if (activeTab !== "today") { activeTab = "today"; overdueExpanded = true }
      else overdueExpanded = !overdueExpanded
      return
    case "completed":
      if (!showCompleted) return
      if (activeTab !== "today") { activeTab = "today"; completedExpanded = true }
      else completedExpanded = !completedExpanded
      return
    case "refresh": store.refresh(true); return
    case "help": helpOpen = true; return
    }
  }

  // -------------------------------------------------------- interactions ---
  function toggleTask(task) { store.toggleTask(task) }

  function unscheduleTask(task) { store.unscheduleTask(task) }

  function openSchedulePicker(task) {
    schedulePicker.targetTask = task
    schedulePicker.openFor(task.deadline)
  }

  function openEditor(task, presetGoalId) {
    editor.openFor(task, task ? "" : (activeTab === "today" ? store.today : ""), store.goals, presetGoalId || "")
  }

  function unlinkTask(task) { store.unlinkTask(task) }

  function confirmRemoveTask(task) {
    askConfirm("Remove “" + task.title + "”? It stays recoverable via Undo.", function() {
      store.removeTask(task)
    })
  }

  function confirmRemoveGoal(goal) {
    askConfirm("Remove goal “" + goal.text + "”? Its tasks stay, the goal goes away.", function() {
      store.submitWrite(store.goalRemoveArgv(goal), "Removing goal…")
    })
  }

  function askConfirm(message, onConfirm) {
    confirmAction = { onConfirm: onConfirm }
    confirmOverlay.message = message
    confirmOverlay.selectedIndex = 0
    confirmOverlay.opened = true
  }

  function setUndo(operationId, group) {
    lastOperationId = operationId || ""
    lastUndoGroup = lastOperationId === "" ? (group || "") : ""
  }

  function undoLast() {
    if (lastUndoGroup !== "") {
      if (store.undoGroup(lastUndoGroup)) setUndo("", "")
      return
    }
    if (lastOperationId === "") return
    if (store.undoOperation(lastOperationId)) setUndo("", "")
  }

  // Every overdue task the list shows onto today, as one change: one toast,
  // and one `u` puts them all back.
  function moveOverdueToToday() {
    if (!store.canWrite || moveGroup !== "") return
    var tasks = []
    for (var i = 0; i < fOverdue.length; i++) if (actable(fOverdue[i])) tasks.push(fOverdue[i])
    if (tasks.length === 0) { toast.show("Nothing overdue", false); return }
    var group = ""
    advanceAfter(function() { group = store.scheduleTasks(tasks, store.today) })
    if (group !== "") moveGroup = group
  }

  // Triage the Inbox as the list shows it, so a search or a tag filter
  // narrows what gets triaged.
  function openTriage() {
    if (!store.canWrite) return
    if (activeTab !== "inbox") activeTab = "inbox"
    var tasks = []
    for (var i = 0; i < fInbox.length; i++) if (actable(fInbox[i])) tasks.push(fInbox[i])
    if (tasks.length === 0) { toast.show("Inbox is empty — nothing to triage", false); return }
    helpOpen = false
    triage.openWith(tasks)
  }

  function messageFor(envelope) {
    var action = envelope && envelope.data && envelope.data.action ? String(envelope.data.action) : ""
    if (action === "tasks.add") return "Task added"
    if (action === "tasks.edit") return "Task updated"
    if (action === "tasks.complete") return "Task completed"
    if (action === "tasks.reopen") return "Task reopened"
    if (action === "tasks.schedule") return "Task rescheduled"
    if (action === "tasks.unschedule") return "Task moved to Inbox"
    if (action === "tasks.link") return "Task linked to goal"
    if (action === "tasks.unlink") return "Task unlinked from goal"
    if (action === "tasks.remove") return "Task removed"
    if (action === "goals.add") return "Goal created"
    if (action === "goals.edit") return "Goal updated"
    if (action === "goals.remove") return "Goal removed"
    if (action === "operations.undo") return "Change undone"
    return "Done"
  }

  // What quick-add will make of the text so far, for the chips under it.
  readonly property var quickParsed: store.parseQuickAdd(quickInput.text)
  readonly property var quickChips: {
    var p = quickParsed
    if (!p) return []
    var out = []
    if (p.deadline) out.push({ text: store.dayLabel(p.deadline), tone: "accent" })
    if (p.time) out.push({ text: p.time, tone: "muted" })
    if (p.priority) out.push({ text: p.priority.toUpperCase(), tone: p.priority === "p1" ? "urgent" : (p.priority === "p2" ? "accent" : "muted") })
    for (var i = 0; i < p.tags.length; i++) out.push({ text: "@" + p.tags[i], tone: "muted" })
    if (p.estimatedMinutes > 0) out.push({ text: "~" + (p.estimatedMinutes >= 60 && p.estimatedMinutes % 60 === 0 ? (p.estimatedMinutes / 60) + "h" : p.estimatedMinutes + "m"), tone: "muted" })
    return out
  }

  function quickAdd() {
    var parsed = store.parseQuickAdd(quickInput.text)
    if (!parsed || parsed.title.trim() === "") return
    // A typed date wins over the tab's default, so "Call bank fri" from the
    // Inbox capture lands on Friday.
    var fields = {
      title: parsed.title,
      description: "",
      deadline: parsed.deadline !== "" ? parsed.deadline : (activeTab === "today" ? store.today : ""),
      time: parsed.time,
      priority: parsed.priority,
      tags: parsed.tags,
      estimatedMinutes: parsed.estimatedMinutes
    }
    // The task shows at once as a placeholder, so the field clears for the
    // next one while this write is still running.
    if (!store.addTask(fields, "")) return
    quickInput.text = ""
  }

  function focusQuick() { quickInput.forceActiveFocus() }

  readonly property string subtitleText: {
    if (store.lastError !== "") return store.lastError
    if (store.healthChecked && !store.healthy) return store.healthMessage
    if (store.healthChecked && store.authenticated && !store.canWrite) return "Read-only credential — actions disabled"
    if (!store.initialized) return store.syncing ? "Syncing…" : "Loading today…"
    if (store.syncing) return "Syncing…"
    var parts = []
    if (dayTotal > 0) parts.push(dayDone + " of " + dayTotal + " done today")
    else parts.push("Nothing planned today")
    if (store.overdueTasks.length > 0) parts.push(store.overdueTasks.length + " overdue")
    // The Inbox count is on its tab; the line is about the day.
    return parts.join(" · ")
  }

  // Today's progress: what was completed today against that plus what is
  // still open for today.
  readonly property int dayDone: store.completedToday.length
  readonly property int dayTotal: store.completedToday.length + store.todayTasks.length

  function tooltipText() {
    if (!store.healthChecked) return "Checking Pravah…"
    if (!store.healthy || !store.authenticated) return store.healthMessage !== "" ? store.healthMessage : "Pravah is unavailable"
    if (store.lastError !== "") return "Pravah is keeping the last good list\n" + store.lastError
    if (!store.initialized) return "Loading today's tasks"
    var n = store.todayTasks.length
    var text = n === 0 ? "Nothing left today" : n + (n === 1 ? " task left today" : " tasks left today")
    if (store.overdueTasks.length > 0) text += "\n" + store.overdueTasks.length + " overdue"
    return text
  }

  // ------------------------------------------------------------ bar icon ---
  implicitWidth: barButton.implicitWidth
  implicitHeight: barButton.implicitHeight

  BarIconButton {
    id: barButton

    anchors.centerIn: parent
    bar: root.bar
    tooltipText: root.tooltipText()
    active: panelOpen
    iconComponent: Component {
      Item {
        readonly property color ink: barButton.active ? barButton.activeColor : barButton.foreground
        Column {
          anchors.centerIn: parent
          spacing: 3
          Repeater {
            model: 3
            Row {
              spacing: 3
              Rectangle { width: 4; height: 4; radius: 1; color: "transparent"; border.width: 1; border.color: ink }
              Rectangle { width: 10; height: 2; radius: 1; color: ink; anchors.verticalCenter: parent.verticalCenter }
            }
          }
        }
        Rectangle {
          visible: store.initialized && store.todayTasks.length > 0
          width: 11; height: 11; radius: 6
          anchors.right: parent.right; anchors.top: parent.top
          color: store.overdueTasks.length > 0 ? root.urgent : root.accent
          PlainText { anchors.centerIn: parent; text: store.todayTasks.length > 9 ? "9+" : String(store.todayTasks.length); color: Commons.Color.background; font.pixelSize: 7; font.bold: true }
        }
      }
    }
    onPressed: function(button) {
      if (button === Qt.RightButton) { store.refresh(true); return }
      if (panelOpen) panelOpen = false
      else root.openPanel(false)
    }
  }

  // ------------------------------------------------------------- panel ----
  KeyboardPanel {
    id: popup

    anchorItem: barButton
    bar: root.bar
    owner: root
    open: root.panelOpen
    focusTarget: root.captureMode ? quickInput : keyCatcher
    contentWidth: fittedContentWidth(470)
    // An overlay can be taller than the list beneath it, especially when empty.
    contentHeight: fittedContentHeight(Math.max(
      contentCol.implicitHeight + Style.space(16),
      editor.visible ? editor.implicitHeight : 0,
      goalEditor.visible ? goalEditor.implicitHeight : 0,
      root.helpOpen ? keyHelp.implicitHeight : 0,
      triage.visible ? triage.implicitHeight : 0
    ), Style.space(640))
    function close() { root.panelOpen = false }

    Column {
      id: contentCol

      anchors.fill: parent
      anchors.margins: Style.space(8)
      spacing: Style.space(8)

      // --- header
      RowLayout {
        id: headerRow

        width: parent.width
        spacing: Style.space(7)

        Rectangle {
          id: healthDot

          Layout.alignment: Qt.AlignVCenter
          width: Style.space(8)
          height: Style.space(8)
          radius: Style.space(4)
          color: !store.healthChecked ? root.muted
            : (!store.healthy || !store.authenticated) ? root.urgent
            : (store.canWrite ? root.accent : root.muted)

          MouseArea {
            id: dotHover

            anchors.fill: parent
            anchors.margins: -Style.space(6)
            hoverEnabled: true
            acceptedButtons: Qt.NoButton
          }

          ToolTip {
            id: dotTooltip

            visible: dotHover.containsMouse
            text: !store.healthChecked ? "Checking Pravah…"
              : (!store.healthy || !store.authenticated) ? (store.healthMessage !== "" ? store.healthMessage : "Pravah is unavailable")
              : (store.canWrite ? "Pravah is healthy" : "Pravah is reachable, credential is read-only")
            delay: 300
            padding: 0
            background: BorderSurface { color: Commons.Color.tooltip.background; borderSpec: Border.flat(Commons.Color.tooltip.border, Style.normalBorderWidth); radius: 0 }
            contentItem: PlainText {
              text: dotTooltip.text
              color: Commons.Color.tooltip.text
              font.family: Style.font.family
              font.pixelSize: Style.font.bodySmall
              leftPadding: Style.space(8)
              rightPadding: Style.space(8)
              topPadding: Style.space(5)
              bottomPadding: Style.space(5)
            }
          }
        }

        Column {
          Layout.fillWidth: true
          spacing: 1

          PlainText { text: "Pravah"; color: root.fg; font.family: Style.font.family; font.pixelSize: Style.font.title; font.bold: true }
          PlainText {
            width: parent.width
            text: root.subtitleText
            color: root.muted
            elide: Text.ElideRight
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
          }
        }

        Button {
          text: "?"
          tooltipText: "Keyboard shortcuts (?)"
          focusable: false
          onClicked: root.helpOpen = true
        }

        Button {
          iconText: "󰑐"
          iconSpinning: store.syncing
          tooltipText: "Refresh"
          focusable: false
          enabled: !store.syncing
          onClicked: store.refresh(true)
        }

        Button {
          iconText: "󰅚"
          tooltipText: "Close"
          focusable: false
          onClicked: root.panelOpen = false
        }
      }

      // The separator doubles as today's progress.
      Rectangle {
        width: parent.width
        height: 2
        radius: 1
        color: root.faint

        Rectangle {
          width: root.dayTotal > 0 ? parent.width * root.dayDone / root.dayTotal : 0
          height: parent.height
          radius: 1
          color: root.accent

          Behavior on width { NumberAnimation { duration: Style.duration(180); easing.type: Easing.OutCubic } }
        }
      }

      // --- tabs
      PravahTabs {
        id: tabsRow

        width: parent.width
        activeTab: root.activeTab
        tabs: root.tabList
        onTabSelected: function(id) { root.activeTab = id }
      }

      // --- toolbar (task tabs)
      RowLayout {
        id: toolbarRow

        width: parent.width
        spacing: Style.space(5)
        visible: root.isTaskTab

        TextField {
          id: searchInput

          Layout.fillWidth: true
          placeholderText: "Search tasks…"
          selectByMouse: true
          font.pixelSize: Style.font.bodySmall
          verticalPadding: Style.space(4)
          onTextChanged: root.searchText = text
          // Enter or Down keeps the filter and goes back to the list; Esc
          // clears it first.
          onAccepted: root.focusList(true)
          Keys.onDownPressed: root.focusList(true)
          Keys.onEscapePressed: { text = ""; root.focusList(false) }
        }

        Repeater {
          model: ["p1", "p2", "p3"]

          delegate: Button {
            required property string modelData

            text: modelData.toUpperCase()
            fontSize: Style.font.caption
            focusable: false
            selected: root.priorityFilter.indexOf(modelData) !== -1
            onClicked: {
              var next = []
              for (var i = 0; i < root.priorityFilter.length; i++) next.push(root.priorityFilter[i])
              var at = next.indexOf(modelData)
              if (at === -1) next.push(modelData)
              else next.splice(at, 1)
              root.priorityFilter = next
            }
          }
        }

        Dropdown {
          id: tagDropdown

          Layout.preferredWidth: Style.space(108)
          showLabel: false
          options: root.tagOptions
          value: root.tagFilter
          onChanged: function(value) { root.tagFilter = value }
        }
      }

      // --- tab content
      ScrollView {
        id: scrollViewport

        width: parent.width
        height: Math.min(tabLoader.item ? tabLoader.item.implicitHeight : 0, Style.space(380))
        contentWidth: availableWidth
        contentHeight: tabLoader.item ? tabLoader.item.implicitHeight : 0
        clip: true

        Loader {
          id: tabLoader

          width: scrollViewport.availableWidth
          sourceComponent: root.activeTab === "today" ? todayComp
            : root.activeTab === "inbox" ? inboxComp
            : root.activeTab === "upcoming" ? upcomingComp
            : goalsComp
        }
      }

      PravahToast {
        id: toast

        width: parent.width
        fg: root.fg
        accent: root.accent
        urgent: root.urgent
        onUndoRequested: root.undoLast()
      }

      // --- footer
      RowLayout {
        id: footerRow

        width: parent.width
        spacing: Style.space(7)
        visible: root.isTaskTab

        TextField {
          id: quickInput

          Layout.fillWidth: true
          placeholderText: root.activeTab === "today"
            ? "Add a task for today — try: Draft spec !p1 @work ~30m"
            : (root.activeTab === "inbox" ? "Capture to Inbox… (end with fri, tomorrow, +3d to schedule)" : "Add a task… (end with a date: fri, +3d)")
          enabled: store.canWrite
          selectByMouse: true
          onAccepted: root.quickAdd()
          Keys.onEscapePressed: {
            if (root.captureMode) root.panelOpen = false
            else root.focusList(false)
          }
        }

        Button {
          text: "Add"
          enabled: store.canWrite && quickInput.text.trim() !== ""
          focusable: false
          onClicked: root.quickAdd()
        }

        Button {
          iconText: "󰇙"
          tooltipText: "Open the full form (description, tags, estimate…)"
          enabled: store.canWrite
          focusable: false
          onClicked: root.openEditor(null)
        }
      }

      // What quick-add parsed, before Enter commits it.
      Flow {
        id: quickChipRow

        width: parent.width
        spacing: Style.space(4)
        visible: root.isTaskTab && root.quickChips.length > 0

        Repeater {
          model: root.quickChips

          delegate: Rectangle {
            required property var modelData

            readonly property color tone: modelData.tone === "urgent" ? root.urgent : (modelData.tone === "accent" ? root.accent : root.muted)

            width: chipText.implicitWidth + Style.space(12)
            height: chipText.implicitHeight + Style.space(4)
            radius: Style.space(4)
            color: Qt.rgba(tone.r, tone.g, tone.b, 0.16)

            PlainText {
              id: chipText

              anchors.centerIn: parent
              text: modelData.text
              color: parent.tone
              font.family: Style.font.family
              font.pixelSize: Style.font.caption
              font.bold: true
            }
          }
        }
      }

      RowLayout {
        id: goalFooter

        width: parent.width
        spacing: Style.space(7)
        visible: root.activeTab === "goals"

        PlainText {
          Layout.fillWidth: true
          text: store.goals.length === 0 ? "No goals yet — give your tasks a why." : "Progress counts every linked task."
          color: root.muted
          elide: Text.ElideRight
          font.family: Style.font.family
          font.pixelSize: Style.font.caption
        }

        Button {
          text: "New goal"
          enabled: store.canWrite
          focusable: false
          onClicked: goalEditor.openFor(null)
        }
      }
    }

    // Holds the keyboard while the list is in charge. It sits outside the
    // text fields, so typing in them never reaches the key map.
    Item {
      id: keyCatcher

      Keys.onPressed: function(event) { if (root.handleKey(event)) event.accepted = true }
    }

    // ------------------------------------------------------- overlays ---
    PravahEditor {
      id: editor

      anchors.fill: parent
      z: 30
      fg: root.fg
      accent: root.accent
      urgent: root.urgent
      goals: store.goals

      onSaveRequested: function(fields) {
        editor.close()
        if (editingTask) store.editTask(editingTask, fields)
        else store.addTask(fields, "")
      }
      onCanceled: editor.close()
      onVisibleChanged: if (!visible) root.restoreFocus()
    }

    PravahGoalEditor {
      id: goalEditor

      anchors.fill: parent
      z: 30
      fg: root.fg
      accent: root.accent

      onSaveRequested: function(fields) {
        goalEditor.close()
        // goalEditArgv is just the base argv when nothing changed; submitting
        // that would be a no-op write, so skip it like the task editor does.
        if (editingGoal) {
          var argv = store.goalEditArgv(editingGoal, fields)
          if (argv.length > 5) store.submitWrite(argv, "Saving goal…")
        }
        else store.submitWrite(store.goalAddArgv(fields), "Creating goal…")
      }
      onCanceled: goalEditor.close()
      onVisibleChanged: if (!visible) root.restoreFocus()
    }

    PravahDatePicker {
      id: schedulePicker

      anchors.fill: parent
      z: 35
      fg: root.fg
      accent: root.accent
      today: store.today
      property var targetTask: null
      // Opened from the triage card, which schedules and moves on itself.
      property bool forTriage: false

      onPicked: function(date) {
        var fromTriage = forTriage
        if (!fromTriage && targetTask && date !== "") store.scheduleTask(targetTask, date)
        targetTask = null
        forTriage = false
        schedulePicker.close()
        if (fromTriage) triage.applyDate(date)
      }
      onCanceled: { targetTask = null; forTriage = false; schedulePicker.close() }
      onVisibleChanged: if (!visible) root.restoreFocus()
    }

    PravahTriage {
      id: triage

      anchors.fill: parent
      z: 33
      store: store
      fg: root.fg
      accent: root.accent
      urgent: root.urgent

      onDateRequested: function(task) {
        schedulePicker.targetTask = null
        schedulePicker.forTriage = true
        schedulePicker.openFor(task.deadline)
      }
      // The panel's `u` takes over from the card's: it undoes the last
      // triage decision.
      onFinished: function(lastGroup) { if (lastGroup !== "") root.setUndo("", lastGroup) }
      onVisibleChanged: if (!visible) root.restoreFocus()
    }

    ConfirmDialog {
      id: confirmOverlay

      anchors.fill: parent
      z: 40
      background: Commons.Color.popups.background
      foreground: root.fg
      scrim: Qt.rgba(Commons.Color.background.r, Commons.Color.background.g, Commons.Color.background.b, 0.75)
      selectedText: root.fg
      cancelText: "Keep"
      confirmText: "Remove"
      focus: opened
      Keys.onPressed: function(event) { if (handleKey(event)) event.accepted = true }
      onConfirmed: {
        opened = false
        var action = root.confirmAction
        root.confirmAction = null
        if (action && action.onConfirm) action.onConfirm()
      }
      onCanceled: { opened = false; root.confirmAction = null }
      onOpenedChanged: if (!opened) root.restoreFocus()
    }

    PravahKeyHelp {
      id: keyHelp

      anchors.fill: parent
      z: 38
      fg: root.fg
      accent: root.accent
      visible: root.helpOpen
      onCloseRequested: root.helpOpen = false
      onVisibleChanged: if (!visible) root.restoreFocus()
    }
  }

  // --------------------------------------------------- shared delegates ---
  Component {
    id: taskDelegate

    PravahTaskRow {
      id: taskRow

      required property var modelData

      task: modelData
      hasCursor: modelData.id !== "" && root.currentKey === "task:" + modelData.id
      today: store.today
      pending: store.pendingTaskIds[modelData.id] === true
      canWrite: store.canWrite
      fg: root.fg
      accent: root.accent
      urgent: root.urgent
      width: parent ? parent.width : 0
      onToggled: root.toggleTask(modelData)
      onEditRequested: root.openEditor(modelData)
      onScheduleRequested: root.openSchedulePicker(modelData)
      onUnscheduleRequested: root.unscheduleTask(modelData)
      onLinkRequested: root.openEditor(modelData)
      onUnlinkRequested: root.unlinkTask(modelData)
      onRemoveRequested: root.confirmRemoveTask(modelData)
      onPointerMoved: function(x, y) { root.pointerAt("task:" + modelData.id, x, y) }
      onCursorArrived: root.reveal(taskRow)
    }
  }

  Component {
    id: sectionLabel

    PlainText {
      required property string modelData

      text: modelData
      color: root.muted
      font.family: Style.font.family
      font.pixelSize: Style.font.caption
      font.bold: true
    }
  }

  Component {
    id: todayComp

    Column {
      width: tabLoader.width
      spacing: Style.space(4)

      // Overdue stays collapsed until expanded — today's list stays calm.
      BorderSurface {
        id: overdueHeader

        readonly property bool hasCursor: root.currentKey === "hdr:overdue"

        visible: root.fOverdue.length > 0
        width: parent.width
        height: Style.space(24)
        radius: Style.space(6)
        color: hasCursor ? Style.hoverFillFor(root.fg, root.accent) : "transparent"
        borderSpec: hasCursor ? Border.controlSpec("hover-cursor", root.fg, root.accent) : Border.none()
        onHasCursorChanged: if (hasCursor) root.reveal(overdueHeader)

        Behavior on color { ColorAnimation { duration: Style.duration(60) } }

        Row {
          anchors.fill: parent
          anchors.leftMargin: Style.space(5)
          spacing: Style.space(5)

          PlainText {
            anchors.verticalCenter: parent.verticalCenter
            text: root.overdueExpanded ? "󰅀" : "󰅂"
            color: root.urgent
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
          }

          PlainText {
            anchors.verticalCenter: parent.verticalCenter
            text: "Overdue · " + root.fOverdue.length
            color: root.urgent
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
            font.bold: true
          }

          PlainText {
            anchors.verticalCenter: parent.verticalCenter
            text: root.overdueExpanded ? "" : "click to expand"
            color: root.muted
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
          }
        }

        MouseArea {
          id: overdueHeaderMouse

          anchors.fill: parent
          hoverEnabled: true
          cursorShape: Qt.PointingHandCursor
          onClicked: root.overdueExpanded = !root.overdueExpanded
          onPositionChanged: function(mouse) {
            var p = mapToItem(null, mouse.x, mouse.y)
            root.pointerAt("hdr:overdue", p.x, p.y)
          }
        }

        Button {
          anchors.right: parent.right
          anchors.rightMargin: Style.space(2)
          anchors.verticalCenter: parent.verticalCenter
          text: "Move all to today"
          tooltipText: "Reschedule every overdue task for today (O) — one Undo puts them back"
          fontSize: Style.font.caption
          verticalPadding: Style.space(1)
          focusable: false
          enabled: store.canWrite && root.moveGroup === ""
          onClicked: root.moveOverdueToToday()
        }
      }

      Repeater { model: root.overdueExpanded ? root.fOverdue : []; delegate: taskDelegate }

      PlainText {
        visible: root.overdueExpanded && root.fOverdue.length > 0 && (root.fToday.length > 0 || root.fCompletedToday.length > 0)
        text: "Today · " + root.fToday.length
        color: root.muted
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
        font.bold: true
      }

      Repeater { model: root.fToday; delegate: taskDelegate }

      BorderSurface {
        id: completedHeader

        readonly property bool hasCursor: root.currentKey === "hdr:completed"

        visible: root.showCompleted && root.fCompletedToday.length > 0
        width: parent.width
        height: Style.space(24)
        radius: Style.space(6)
        color: hasCursor ? Style.hoverFillFor(root.fg, root.accent) : "transparent"
        borderSpec: hasCursor ? Border.controlSpec("hover-cursor", root.fg, root.accent) : Border.none()
        onHasCursorChanged: if (hasCursor) root.reveal(completedHeader)

        Behavior on color { ColorAnimation { duration: Style.duration(60) } }

        Row {
          anchors.fill: parent
          anchors.leftMargin: Style.space(5)
          spacing: Style.space(5)

          PlainText {
            anchors.verticalCenter: parent.verticalCenter
            text: root.completedExpanded ? "󰅀" : "󰅂"
            color: root.muted
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
          }

          PlainText {
            anchors.verticalCenter: parent.verticalCenter
            text: "Completed · " + root.fCompletedToday.length
            color: root.muted
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
            font.bold: true
          }

          PlainText {
            anchors.verticalCenter: parent.verticalCenter
            text: root.completedExpanded ? "" : "click to expand"
            color: root.muted
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
          }
        }

        MouseArea {
          id: completedHeaderMouse

          anchors.fill: parent
          hoverEnabled: true
          cursorShape: Qt.PointingHandCursor
          onClicked: root.completedExpanded = !root.completedExpanded
          onPositionChanged: function(mouse) {
            var p = mapToItem(null, mouse.x, mouse.y)
            root.pointerAt("hdr:completed", p.x, p.y)
          }
        }
      }

      Repeater { model: root.showCompleted && root.completedExpanded ? root.fCompletedToday : []; delegate: taskDelegate }

      Item {
        visible: root.fToday.length === 0 && (!root.showCompleted || root.fCompletedToday.length === 0)
        width: tabLoader.width
        height: Style.space(92)

        Column {
          anchors.centerIn: parent
          spacing: Style.space(7)

          PlainText { anchors.horizontalCenter: parent.horizontalCenter; text: "✓"; color: root.muted; font.pixelSize: 25 }
          PlainText { anchors.horizontalCenter: parent.horizontalCenter; text: root.fOverdue.length > 0 ? "Nothing scheduled for right now" : "Nothing left for today"; color: root.fg; font.family: Style.font.family; font.pixelSize: Style.font.bodySmall }
          PlainText { anchors.horizontalCenter: parent.horizontalCenter; text: root.fOverdue.length > 0 ? "Expand Overdue above to work through delayed tasks." : "Capture something below, or pull from the Inbox tab."; color: root.muted; font.family: Style.font.family; font.pixelSize: Style.font.caption }
        }
      }
    }
  }

  Component {
    id: inboxComp

    Column {
      width: tabLoader.width
      spacing: Style.space(4)

      Item {
        visible: root.fInbox.length > 0
        width: parent.width
        height: triageButton.implicitHeight

        PlainText {
          anchors.left: parent.left
          anchors.leftMargin: Style.space(5)
          anchors.verticalCenter: parent.verticalCenter
          text: root.fInbox.length === 1 ? "1 task waiting" : root.fInbox.length + " tasks waiting"
          color: root.muted
          font.family: Style.font.family
          font.pixelSize: Style.font.caption
          font.bold: true
        }

        Button {
          id: triageButton

          anchors.right: parent.right
          anchors.rightMargin: Style.space(2)
          anchors.verticalCenter: parent.verticalCenter
          text: "Triage one by one"
          tooltipText: "Decide each Inbox task with one key (T)"
          fontSize: Style.font.caption
          verticalPadding: Style.space(1)
          focusable: false
          enabled: store.canWrite
          onClicked: root.openTriage()
        }
      }

      Repeater { model: root.fInbox; delegate: taskDelegate }

      Item {
        visible: root.fInbox.length === 0
        width: tabLoader.width
        height: Style.space(92)

        Column {
          anchors.centerIn: parent
          spacing: Style.space(7)

          PlainText { anchors.horizontalCenter: parent.horizontalCenter; text: "◍"; color: root.muted; font.pixelSize: 22 }
          PlainText { anchors.horizontalCenter: parent.horizontalCenter; text: "Inbox zero"; color: root.fg; font.family: Style.font.family; font.pixelSize: Style.font.bodySmall }
          PlainText { anchors.horizontalCenter: parent.horizontalCenter; text: "Capture freely below — triage later."; color: root.muted; font.family: Style.font.family; font.pixelSize: Style.font.caption }
        }
      }
    }
  }

  Component {
    id: upcomingComp

    Column {
      width: tabLoader.width
      spacing: Style.space(4)

      Repeater {
        model: root.visibleUpcomingGroups

        delegate: Column {
          required property var modelData

          width: parent.width
          spacing: Style.space(4)

          PlainText {
            text: modelData.label + " · " + modelData.tasks.length
            color: root.muted
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
            font.bold: true
          }

          Repeater { model: modelData.tasks; delegate: taskDelegate }
        }
      }

      Item {
        visible: root.visibleUpcomingGroups.length === 0
        width: tabLoader.width
        height: Style.space(92)

        Column {
          anchors.centerIn: parent
          spacing: Style.space(7)

          PlainText { anchors.horizontalCenter: parent.horizontalCenter; text: "→"; color: root.muted; font.pixelSize: 22 }
          PlainText { anchors.horizontalCenter: parent.horizontalCenter; text: "Nothing scheduled in the next 14 days"; color: root.fg; font.family: Style.font.family; font.pixelSize: Style.font.bodySmall }
          PlainText { anchors.horizontalCenter: parent.horizontalCenter; text: "Use a row's ⋯ menu → Change date to plan ahead."; color: root.muted; font.family: Style.font.family; font.pixelSize: Style.font.caption }
        }
      }
    }
  }

  Component {
    id: goalsComp

    Column {
      width: tabLoader.width
      spacing: Style.space(4)

      Repeater {
        model: store.goals

        delegate: PravahGoalCard {
          required property var modelData

          goal: modelData
          tasks: root.goalTasks[modelData.id] || []
          expanded: root.expandedGoals[modelData.id] === true
          cursorKey: root.currentKey
          today: store.today
          canWrite: store.canWrite
          pendingTaskIds: store.pendingTaskIds
          fg: root.fg
          accent: root.accent
          urgent: root.urgent
          width: parent.width
          onEditRequested: goalEditor.openFor(modelData)
          onRemoveRequested: root.confirmRemoveGoal(modelData)
          onAddTaskRequested: root.openEditor(null, modelData.id)
          onTaskToggled: function(task) { root.toggleTask(task) }
          onTaskEditRequested: function(task) { root.openEditor(task) }
          onTaskScheduleRequested: function(task) { root.openSchedulePicker(task) }
          onTaskUnscheduleRequested: function(task) { root.unscheduleTask(task) }
          onTaskLinkRequested: function(task) { root.openEditor(task) }
          onTaskUnlinkRequested: function(task) { root.unlinkTask(task) }
          onTaskRemoveRequested: function(task) { root.confirmRemoveTask(task) }
          onExpandToggled: root.toggleGoal(modelData.id)
          onPointerMoved: function(x, y) { root.pointerAt("goal:" + modelData.id, x, y) }
          onTaskPointerMoved: function(task, x, y) { root.pointerAt("task:" + task.id, x, y) }
          onRevealRequested: function(item) { root.reveal(item) }
        }
      }

      Item {
        visible: store.goals.length === 0
        width: tabLoader.width
        height: Style.space(92)

        Column {
          anchors.centerIn: parent
          spacing: Style.space(7)

          PlainText { anchors.horizontalCenter: parent.horizontalCenter; text: "◇"; color: root.muted; font.pixelSize: 22 }
          PlainText { anchors.horizontalCenter: parent.horizontalCenter; text: "No goals yet"; color: root.fg; font.family: Style.font.family; font.pixelSize: Style.font.bodySmall }
        }
      }
    }
  }

  // ------------------------------------------------------------- wiring ---
  Connections {
    target: store

    function onWriteSucceeded(envelope, group) {
      // A grouped write reports once, when its whole group has run.
      if (group !== "") return
      var op = envelope && envelope.data ? envelope.data.operation : null
      setUndo(op && op.undoAvailable === true ? String(op.operationId) : "", "")
      toast.show(messageFor(envelope), lastOperationId !== "")
    }

    function onWriteFailed(message, group) {
      if (triage.visible) { triage.showError(message); return }
      setUndo("", "")
      toast.showError(message)
    }

    function onGroupSettled(group, succeeded, failed) {
      if (group !== moveGroup) return
      moveGroup = ""
      setUndo("", succeeded > 0 ? group : "")
      var text = failed === 0
        ? (succeeded === 1 ? "Moved 1 task to today" : "Moved " + succeeded + " tasks to today")
        : "Moved " + succeeded + " of " + (succeeded + failed) + " to today"
      toast.show(text, succeeded > 0)
    }
  }

  Timer {
    interval: root.pollSec * 1000
    // In watch mode the snapshot FileView pushes updates, so there is nothing
    // to poll for. A still-running timer would only cost a wasted tick that
    // `refresh` then drops.
    running: root.transport !== "watch"
    repeat: true
    onTriggered: store.refresh()
  }

  Component.onCompleted: {
    var tab = String(setting("defaultTab", "today"))
    var valid = ["today", "inbox", "upcoming", "goals"]
    activeTab = valid.indexOf(tab) !== -1 ? tab : "today"
  }
}
