import QtQuick
import Quickshell

// Render the real forms against the installed shell kit. A short viewport
// reproduces the empty-list popup; a taller one must fit the complete form.
ShellRoot {
  id: root
  property int phase: 0
  property int passed: 0
  property int failed: 0
  property int viewportHeight: 300

  function check(label, condition) {
    if (condition) passed++
    else { failed++; console.log("FAIL " + label) }
  }

  function named(item, name) {
    if (item.objectName === name) return item
    for (var i = 0; i < item.children.length; i++) {
      var found = named(item.children[i], name)
      if (found) return found
    }
    return null
  }

  // Stands in for PravahData: records what triage asked for.
  property QtObject stub: QtObject {
    property var goals: [{ id: "g1", text: "Ship it" }]
    property var allTasks: []
    property string today: "2026-12-21"
    property var calls: []
    function addDays(day, n) {
      var d = new Date(day + "T12:00:00")
      d.setDate(d.getDate() + n)
      return Qt.formatDate(d, "yyyy-MM-dd")
    }
    function dayLabel(day) { return day === today ? "Today" : day }
    function newGroupId(kind) { return "grp_" + kind + "_" + calls.length }
    function note(call) { calls = calls.concat([call]); return true }
    function scheduleTask(t, date, group) { return note("schedule " + t.id + " " + date + " " + group) }
    function setPriority(t, priority, group) { return note("priority " + t.id + " " + priority) }
    function removeTask(t, group) { return note("remove " + t.id) }
    function linkTask(t, goalId, group) { return note("link " + t.id + " " + goalId) }
    function undoGroup(group) { return note("undo " + group) }
  }

  function scrollFor(item) {
    if (item.objectName === "editorFormScroll") return item
    for (var i = 0; i < item.children.length; i++) {
      var found = scrollFor(item.children[i])
      if (found) return found
    }
    return null
  }

  FloatingWindow {
    id: window
    visible: true
    implicitWidth: 440
    implicitHeight: 300
    Item {
      width: 440
      height: root.viewportHeight
      PravahEditor { id: task; anchors.fill: parent }
      PravahGoalEditor { id: goal; anchors.fill: parent }
    }
    Item {
      width: 440
      height: triage.implicitHeight
      PravahTriage { id: triage; anchors.fill: parent; store: root.stub }
    }
  }

  Timer {
    interval: 700
    running: true
    repeat: true
    onTriggered: {
      if (root.phase === 0) {
        task.openFor(null, "", [], "")
        goal.openFor(null)
      } else if (root.phase === 1) {
        for (var editor of [task, goal]) {
          root.check("full form preferred height", editor.implicitHeight > root.viewportHeight)
          var scroll = root.scrollFor(editor)
          root.check("short form clips and scrolls", scroll !== null && scroll.clip && scroll.contentHeight > scroll.height)
          if (scroll) scroll.contentItem.contentY = scroll.contentHeight - scroll.height
        }
        task.openFor(null, "", [], "")
        goal.openFor(null)
        for (var reopened of [task, goal]) {
          var reopenedScroll = root.scrollFor(reopened)
          root.check("reopen starts at title", reopenedScroll !== null && reopenedScroll.contentItem.contentY === 0)
        }
        root.viewportHeight = Math.max(task.implicitHeight, goal.implicitHeight) + 40
      } else if (root.phase === 2) {
        for (var expanded of [task, goal]) {
          var expandedScroll = root.scrollFor(expanded)
          root.check("full form fits expanded panel", expandedScroll !== null && expandedScroll.contentHeight <= expandedScroll.height)
        }
        task.error = "A validation message that wraps across several lines. ".repeat(8)
        goal.error = task.error
        root.viewportHeight = 300
      } else if (root.phase === 3) {
        for (var invalid of [task, goal]) {
          var invalidScroll = root.scrollFor(invalid)
          root.check("validation remains scrollable", invalidScroll !== null && invalidScroll.contentHeight > invalidScroll.height && invalid.implicitHeight >= invalidScroll.contentHeight)
        }
        task.visible = false
        goal.visible = false
        triage.openWith([
          { id: "a", title: "Book dentist", tags: [] },
          { id: "", title: "pending", placeholder: true },
          { id: "b", title: "A long inbox title that has to wrap onto a second line on the card", tags: ["home"], priority: "p2" }
        ])
      } else if (root.phase === 4) {
        root.check("triage opens on the first task", triage.visible && triage.mode === "card" && triage.queue.length === 2 && triage.task.id === "a")
        var body = root.named(triage, "triageBody")
        var footer = root.named(triage, "triageFooter")
        root.check("triage footer clears the card", body !== null && footer !== null && footer.y >= body.y + body.height)
        triage.act("p1")
        root.check("priority stays on the card", triage.index === 0 && root.stub.calls[0] === "priority a p1")
        triage.act("today")
        root.check("schedule moves on", triage.index === 1 && root.stub.calls[1].indexOf("schedule a 2026-12-21 grp_triage_") === 0)
        triage.act("undo")
        root.check("undo returns to the task", triage.index === 0 && root.stub.calls[2].indexOf("undo grp_triage_") === 0)
        triage.act("skip")
        triage.act("remove")
        root.check("triage ends on the summary", triage.mode === "summary" && root.stub.calls[3] === "remove b")
        root.check("summary counts the run", triage.summary.prioritized === 1 && triage.summary.removed === 1 && triage.summary.skipped === 1 && triage.summary.scheduled === 0)
        triage.done()
        root.check("done closes triage", !triage.visible)
        console.log("PRAVAH_LAYOUT passed=" + root.passed + " failed=" + root.failed)
        Qt.quit()
      }
      root.phase++
    }
  }
}
