import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "PravahKeys.js" as KeyMap

// Inbox triage: one task at a time, one key per decision. The queue is the
// Inbox as it stood when triage opened, so tasks leaving the Inbox as they
// are scheduled never shift the count under the user.
//
// Every write gets its own operation group, so `u` undoes exactly the last
// decision, whether its write already ran or is still queued. On finish or
// quit the card turns into a summary of the run.
Item {
  id: root

  property var store: null
  property color fg: Commons.Color.foreground
  property color accent: Commons.Color.accent
  property color urgent: Commons.Color.urgent

  // The panel opens the date picker over the card and hands the date back
  // through applyDate().
  signal dateRequested(var task)
  // `lastGroup` is the operation group of the run's last write (or ""), so
  // the panel's own Undo can take over from the card's.
  signal finished(string lastGroup)

  property var queue: []
  property int index: 0
  // [{ kind, taskId, title, index, group, note }], newest last.
  property var history: []
  // "card", "goal" (picking a goal for the task) or "summary".
  property string mode: "card"
  property string note: ""
  property bool noteError: false
  property string goalQuery: ""
  property int goalIndex: 0

  readonly property color muted: Qt.rgba(fg.r, fg.g, fg.b, 0.58)
  readonly property color faint: Qt.rgba(fg.r, fg.g, fg.b, 0.08)
  readonly property var snapshot: index >= 0 && index < queue.length ? queue[index] : null
  // The live copy, so a priority or goal set here shows on the card at once.
  readonly property var task: snapshot ? (liveTask(snapshot.id) || snapshot) : null
  readonly property var summary: KeyMap.triageSummary(history)
  readonly property int notReached: Math.max(0, queue.length - index)
  readonly property var goalMatches: {
    var goals = store ? store.goals : []
    var q = goalQuery.trim().toLowerCase()
    var out = []
    for (var i = 0; i < goals.length; i++) {
      if (!goals[i] || !goals[i].id) continue
      if (q === "" || goals[i].text.toLowerCase().indexOf(q) !== -1) out.push(goals[i])
    }
    return out
  }

  implicitHeight: body.implicitHeight + footer.height + Style.space(30)
  visible: false
  focus: visible

  function liveTask(id) {
    var all = store ? store.allTasks : []
    for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i]
    return null
  }

  function openWith(tasks) {
    var list = []
    for (var i = 0; tasks && i < tasks.length; i++)
      if (tasks[i] && tasks[i].id && tasks[i].placeholder !== true) list.push(tasks[i])
    queue = list
    index = 0
    history = []
    note = ""
    noteError = false
    mode = list.length > 0 ? "card" : "summary"
    visible = true
    takeFocus()
  }

  function close() { visible = false }

  function takeFocus() {
    if (mode === "goal") goalInput.forceActiveFocus()
    else root.forceActiveFocus()
  }

  // Quit: straight out when nothing was decided, otherwise via the summary.
  function quit() {
    if (history.length === 0) done()
    else mode = "summary"
  }

  function done() {
    var group = ""
    for (var i = history.length - 1; i >= 0 && group === ""; i--) group = history[i].group || ""
    visible = false
    finished(group)
  }

  function say(text, isError) {
    note = text
    noteError = isError === true
  }

  function showError(message) { say(message, true) }

  function record(kind, t, group, text) {
    history = history.concat([{ kind: kind, taskId: t.id, title: t.title, index: index, group: group, note: text }])
    say(text, false)
  }

  function advance() {
    index += 1
    if (index >= queue.length) mode = "summary"
  }

  function act(action) {
    if (action === "quit") { quit(); return }
    if (action === "undo") { undo(); return }
    var t = task
    if (!t || !store) return
    switch (action) {
    case "today": schedule(t, store.today); return
    case "tomorrow": schedule(t, store.addDays(store.today, 1)); return
    case "nextWeek": schedule(t, KeyMap.nextWeek(store.today)); return
    case "pickDate": dateRequested(t); return
    case "p1":
    case "p2":
    case "p3": prioritize(t, action); return
    case "p0": prioritize(t, ""); return
    case "goal": openGoals(); return
    case "remove": remove(t); return
    case "skip":
      record("skip", t, "", "Skipped")
      advance()
      return
    }
  }

  function applyDate(date) {
    if (task && date !== "") schedule(task, date)
    takeFocus()
  }

  function schedule(t, date) {
    if (date === "") return
    var group = store.newGroupId("triage")
    if (!store.scheduleTask(t, date, group)) return
    var label = store.dayLabel(date)
    record("schedule", t, group, "Scheduled for " + (date === store.today || date === store.addDays(store.today, 1) ? label.toLowerCase() : label))
    advance()
  }

  function prioritize(t, priority) {
    if ((t.priority || "") === priority) return
    var group = store.newGroupId("triage")
    if (!store.setPriority(t, priority, group)) return
    record("priority", t, group, priority === "" ? "Priority cleared" : "Priority " + priority.toUpperCase())
  }

  function remove(t) {
    var group = store.newGroupId("triage")
    if (!store.removeTask(t, group)) return
    record("remove", t, group, "Removed “" + t.title + "”")
    advance()
  }

  function link(goal) {
    var t = task
    mode = "card"
    takeFocus()
    if (!t || !goal) return
    if (t.goal && t.goal.id === goal.id) return
    var group = store.newGroupId("triage")
    if (!store.linkTask(t, goal.id, group)) return
    record("link", t, group, "Linked to ◇ " + goal.text)
  }

  function openGoals() {
    if (!store || store.goals.length === 0) { say("No goals yet", false); return }
    goalQuery = ""
    goalInput.text = ""
    goalIndex = 0
    mode = "goal"
    takeFocus()
  }

  function undo() {
    if (history.length === 0) { say("Nothing to undo", false); return }
    var last = history[history.length - 1]
    history = history.slice(0, history.length - 1)
    if (last.group) store.undoGroup(last.group)
    index = last.index
    mode = "card"
    takeFocus()
    say("Undid: " + last.note, false)
  }

  Keys.onPressed: function(event) {
    if ([Qt.Key_Shift, Qt.Key_Control, Qt.Key_Alt, Qt.Key_Meta, Qt.Key_Super_L, Qt.Key_Super_R].indexOf(event.key) !== -1) return
    event.accepted = true
    if (root.mode === "summary") {
      if (event.text === "u" && root.history.length > 0) root.undo()
      else if (event.key === Qt.Key_Escape || event.key === Qt.Key_Return || event.key === Qt.Key_Enter || event.key === Qt.Key_Space) root.done()
      return
    }
    var action = KeyMap.triageActionFor(event.key, event.text, event.modifiers)
    if (action !== "") root.act(action)
  }

  Rectangle {
    anchors.fill: parent
    color: Commons.Color.popups.background

    MouseArea { anchors.fill: parent; onClicked: root.takeFocus() }
  }

  Column {
    id: body
    objectName: "triageBody"

    anchors.left: parent.left
    anchors.right: parent.right
    anchors.top: parent.top
    anchors.margins: Style.space(10)
    spacing: Style.space(10)

    // --- header: title, counter, progress through the queue
    Item {
      width: parent.width
      height: Math.max(titleText.implicitHeight, counterText.implicitHeight)

      PlainText {
        id: titleText

        anchors.left: parent.left
        anchors.verticalCenter: parent.verticalCenter
        text: root.mode === "summary" ? "Triage summary" : "Triage Inbox"
        color: root.fg
        font.family: Style.font.family
        font.pixelSize: Style.font.bodySmall
        font.bold: true
      }

      PlainText {
        id: counterText

        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        visible: root.mode !== "summary" && root.queue.length > 0
        text: (root.index + 1) + " of " + root.queue.length
        color: root.muted
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
      }
    }

    Rectangle {
      width: parent.width
      height: 2
      radius: 1
      color: root.faint

      Rectangle {
        width: root.queue.length > 0 ? parent.width * Math.min(1, root.index / root.queue.length) : 0
        height: parent.height
        radius: 1
        color: root.accent

        Behavior on width { NumberAnimation { duration: Style.duration(160); easing.type: Easing.OutCubic } }
      }
    }

    // --- the task
    BorderSurface {
      visible: root.mode !== "summary" && root.task !== null
      width: parent.width
      height: taskCol.implicitHeight + Style.space(20)
      radius: Style.space(8)
      color: root.faint

      Column {
        id: taskCol

        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: Style.space(10)
        spacing: Style.space(6)

        PlainText {
          width: parent.width
          text: root.task ? root.task.title : ""
          color: root.fg
          wrapMode: Text.Wrap
          maximumLineCount: 3
          elide: Text.ElideRight
          font.family: Style.font.family
          font.pixelSize: Style.font.body
          font.bold: true
        }

        PlainText {
          width: parent.width
          visible: text !== ""
          text: root.task ? (root.task.description || "") : ""
          color: root.muted
          wrapMode: Text.Wrap
          maximumLineCount: 2
          elide: Text.ElideRight
          font.family: Style.font.family
          font.pixelSize: Style.font.caption
        }

        PlainText {
          width: parent.width
          visible: text !== ""
          text: {
            var t = root.task
            if (!t) return ""
            var parts = []
            if (t.priority) parts.push(t.priority.toUpperCase())
            if (t.tags && t.tags.length > 0) parts.push(t.tags.map(function(tag) { return "@" + tag }).join(" "))
            if (t.estimatedMinutes > 0) parts.push("~" + t.estimatedMinutes + "m")
            if (t.goal) parts.push("◇ " + t.goal.text)
            return parts.join("  ·  ")
          }
          color: root.task && root.task.priority === "p1" ? root.urgent : root.muted
          elide: Text.ElideRight
          font.family: Style.font.family
          font.pixelSize: Style.font.caption
        }
      }
    }

    // --- decisions (card mode)
    Column {
      visible: root.mode === "card" && root.task !== null
      width: parent.width
      spacing: Style.space(6)

      Flow {
        width: parent.width
        spacing: Style.space(4)

        Button { text: "t  Today"; fontSize: Style.font.caption; focusable: false; onClicked: root.act("today") }
        Button { text: "m  Tomorrow"; fontSize: Style.font.caption; focusable: false; onClicked: root.act("tomorrow") }
        Button { text: "w  Next week"; fontSize: Style.font.caption; focusable: false; onClicked: root.act("nextWeek") }
        Button { text: "d  Date…"; fontSize: Style.font.caption; focusable: false; onClicked: root.act("pickDate") }
      }

      Flow {
        width: parent.width
        spacing: Style.space(4)

        Repeater {
          model: ["p1", "p2", "p3"]

          delegate: Button {
            required property string modelData

            text: modelData.charAt(1) + "  " + modelData.toUpperCase()
            fontSize: Style.font.caption
            focusable: false
            selected: root.task !== null && root.task.priority === modelData
            onClicked: root.act(modelData)
          }
        }

        Button { text: "g  Goal…"; fontSize: Style.font.caption; focusable: false; onClicked: root.act("goal") }
        Button { text: "x  Remove"; fontSize: Style.font.caption; focusable: false; onClicked: root.act("remove") }
        Button { text: "s  Skip"; fontSize: Style.font.caption; focusable: false; onClicked: root.act("skip") }
      }
    }

    // --- goal picker (goal mode)
    Column {
      visible: root.mode === "goal"
      width: parent.width
      spacing: Style.space(4)

      TextField {
        id: goalInput

        width: parent.width
        placeholderText: "Find a goal…  (↑ ↓ to choose, Enter to link, Esc to go back)"
        font.pixelSize: Style.font.bodySmall
        verticalPadding: Style.space(4)
        onTextChanged: { root.goalQuery = text; root.goalIndex = 0 }
        Keys.onUpPressed: root.goalIndex = Math.max(0, root.goalIndex - 1)
        Keys.onDownPressed: root.goalIndex = Math.max(0, Math.min(Math.min(root.goalMatches.length, 6) - 1, root.goalIndex + 1))
        Keys.onReturnPressed: root.link(root.goalMatches[root.goalIndex])
        Keys.onEnterPressed: root.link(root.goalMatches[root.goalIndex])
        Keys.onEscapePressed: { root.mode = "card"; root.takeFocus() }
      }

      Repeater {
        model: root.goalMatches.slice(0, 6)

        delegate: BorderSurface {
          required property var modelData
          required property int index

          readonly property bool hasCursor: index === root.goalIndex

          width: parent.width
          height: goalText.implicitHeight + Style.space(10)
          radius: Style.space(6)
          color: hasCursor ? Style.hoverFillFor(root.fg, root.accent) : "transparent"
          borderSpec: hasCursor ? Border.controlSpec("hover-cursor", root.fg, root.accent) : Border.none()

          PlainText {
            id: goalText

            anchors.left: parent.left
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            anchors.leftMargin: Style.space(8)
            anchors.rightMargin: Style.space(8)
            text: "◇ " + modelData.text
            color: root.fg
            elide: Text.ElideRight
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
          }

          MouseArea {
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onEntered: root.goalIndex = index
            onClicked: root.link(modelData)
          }
        }
      }

      PlainText {
        visible: root.goalMatches.length === 0
        text: "No goal matches “" + root.goalQuery + "”"
        color: root.muted
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
      }
    }

    // --- summary
    Column {
      visible: root.mode === "summary"
      width: parent.width
      spacing: Style.space(6)

      PlainText {
        width: parent.width
        text: root.queue.length === 0 ? "Inbox zero — nothing to triage."
          : root.notReached === 0 ? "Went through all " + root.queue.length + "."
          : "Stopped at " + root.index + " of " + root.queue.length + "."
        color: root.fg
        font.family: Style.font.family
        font.pixelSize: Style.font.bodySmall
      }

      PlainText {
        width: parent.width
        visible: root.queue.length > 0
        text: KeyMap.summaryText(root.summary)
        color: root.accent
        wrapMode: Text.Wrap
        font.family: Style.font.family
        font.pixelSize: Style.font.bodySmall
        font.bold: true
      }

      PlainText {
        width: parent.width
        visible: root.notReached > 0
        text: root.notReached + " not reached yet — they stay in the Inbox."
        color: root.muted
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
      }
    }
  }

  // --- footer: last decision, undo, done. Pinned to the bottom, so the card
  // reads as a dialog when the panel is taller than the triage content.
  Item {
    id: footer
    objectName: "triageFooter"

    anchors.left: parent.left
    anchors.right: parent.right
    anchors.bottom: parent.bottom
    anchors.margins: Style.space(10)
    height: Math.max(noteText.implicitHeight, footerButtons.implicitHeight)

    PlainText {
      id: noteText

      anchors.left: parent.left
      anchors.right: footerButtons.left
      anchors.rightMargin: Style.space(8)
      anchors.verticalCenter: parent.verticalCenter
      text: root.note
      color: root.noteError ? root.urgent : root.muted
      elide: Text.ElideRight
      font.family: Style.font.family
      font.pixelSize: Style.font.caption
    }

    Row {
      id: footerButtons

      anchors.right: parent.right
      anchors.verticalCenter: parent.verticalCenter
      spacing: Style.space(4)

      Button {
        text: "u  Undo"
        fontSize: Style.font.caption
        focusable: false
        enabled: root.history.length > 0
        onClicked: root.undo()
      }

      Button {
        text: root.mode === "summary" ? "Enter  Done" : "Esc  Finish"
        fontSize: Style.font.caption
        focusable: false
        onClicked: root.mode === "summary" ? root.done() : root.quit()
      }
    }
  }
}
