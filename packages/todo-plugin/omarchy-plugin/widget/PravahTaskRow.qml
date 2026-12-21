import QtQuick
import QtQuick.Layouts
import qs.Commons
import qs.Commons as Commons
import qs.Ui

// One task. Left: a completion checkbox (click to complete, click again to
// reopen). Middle: title over a meta line (priority, time, date when it
// differs from today, tags, estimate, goal). Right: an action pair whose
// slot is ALWAYS reserved — the cursor only fades it in via opacity, so
// scrolling the list never triggers reflow or jitter. The ⋯ menu is inline
// so a clipped ScrollView cannot eat it.
//
// The panel keeps one cursor for keyboard and mouse alike, as Omarchy's own
// panels do: the row paints from `hasCursor`, never from hover, and a real
// pointer move over the row asks the panel to put the cursor here.
//
// `pending` means a write for this task is running or queued; the row still
// takes clicks (the queue coalesces them). A `placeholder` task is one the
// widget added and Pravah has not confirmed yet, so it has no id to act on.
BorderSurface {
  id: row

  property var task: null
  property string today: ""
  property bool pending: false
  property bool canWrite: true
  property color fg: Commons.Color.foreground
  property color accent: Commons.Color.accent
  property color urgent: Commons.Color.urgent
  property bool menuOpen: false
  property bool hasCursor: false

  signal toggled()
  signal editRequested()
  signal scheduleRequested()
  signal unscheduleRequested()
  signal linkRequested()
  signal unlinkRequested()
  signal removeRequested()
  // The pointer moved over the row, in scene coordinates. The panel compares
  // positions to tell a real move from rows sliding under a still pointer.
  signal pointerMoved(real x, real y)
  // The cursor landed here, so the panel can scroll the row into view.
  signal cursorArrived()

  readonly property color muted: Qt.rgba(fg.r, fg.g, fg.b, 0.55)
  readonly property color faint: Qt.rgba(fg.r, fg.g, fg.b, 0.08)
  readonly property bool hovered: hover.hovered
  readonly property bool done: task ? task.status === "completed" : false
  readonly property bool placeholder: task ? task.placeholder === true : false
  readonly property bool overdue: task && !done && task.deadline !== "" && task.deadline < today
  readonly property bool showDate: task && task.deadline !== "" && task.deadline !== today
  readonly property bool hasMeta: (task && task.priority !== "") || (task && task.time !== "") || showDate
    || (task && task.tags && task.tags.length > 0) || (task && task.estimatedMinutes > 0) || (task && task.goal)

  width: parent ? parent.width : 0
  implicitHeight: body.implicitHeight + Style.space(12)
  radius: Style.space(7)
  color: hasCursor ? Style.hoverFillFor(fg, accent) : faint
  borderSpec: hasCursor ? Border.controlSpec("hover-cursor", fg, accent) : Border.none()
  opacity: placeholder ? 0.6 : 1

  Behavior on color { ColorAnimation { duration: Style.duration(60) } }

  onHasCursorChanged: if (hasCursor) cursorArrived()
  Component.onCompleted: if (hasCursor) cursorArrived()

  HoverHandler {
    id: hover
    onPointChanged: if (hovered) row.pointerMoved(point.scenePosition.x, point.scenePosition.y)
  }

  function pillColor(p) { return p === "p1" ? urgent : (p === "p2" ? accent : muted) }

  function toggleMenu() { menuOpen = !menuOpen }

  Column {
    id: body

    anchors.left: parent.left
    anchors.right: parent.right
    anchors.top: parent.top
    anchors.margins: Style.space(6)
    spacing: Style.space(4)

    RowLayout {
      width: parent.width
      spacing: Style.space(8)

      Rectangle {
        id: checkbox

        Layout.alignment: Qt.AlignVCenter
        width: Style.space(18)
        height: Style.space(18)
        radius: Style.space(5)
        color: row.done ? Qt.rgba(row.fg.r, row.fg.g, row.fg.b, 0.22) : "transparent"
        border.width: 1
        border.color: row.pending ? row.accent : (row.done ? row.muted : Qt.rgba(row.fg.r, row.fg.g, row.fg.b, 0.45))

        Behavior on color { ColorAnimation { duration: Style.duration(100) } }

        PlainText {
          anchors.centerIn: parent
          text: row.done ? "✓" : ""
          color: row.fg
          font.family: Style.font.family
          font.pixelSize: Style.font.caption
          font.bold: true
        }

        MouseArea {
          anchors.fill: parent
          anchors.margins: -Style.space(3)
          enabled: row.canWrite && !row.placeholder
          cursorShape: Qt.PointingHandCursor
          onClicked: row.toggled()
        }
      }

      Column {
        Layout.fillWidth: true
        Layout.alignment: Qt.AlignVCenter
        spacing: 2

        PlainText {
          width: parent.width
          text: row.task ? row.task.title : ""
          color: row.done ? row.muted : row.fg
          font.family: Style.font.family
          font.pixelSize: Style.font.bodySmall
          font.strikeout: row.done
          elide: Text.ElideRight
          wrapMode: Text.NoWrap
        }

        Row {
          visible: row.hasMeta
          spacing: Style.space(7)

          Rectangle {
            visible: row.task && row.task.priority !== ""
            anchors.verticalCenter: parent.verticalCenter
            width: Style.space(24)
            height: Style.space(14)
            radius: Style.space(4)
            color: Qt.rgba(pillColor(row.task ? row.task.priority : "").r,
                           pillColor(row.task ? row.task.priority : "").g,
                           pillColor(row.task ? row.task.priority : "").b, 0.22)

            PlainText {
              anchors.centerIn: parent
              text: row.task ? row.task.priority.toUpperCase() : ""
              color: pillColor(row.task ? row.task.priority : "")
              font.family: Style.font.family
              font.pixelSize: Style.font.caption
              font.bold: true
            }
          }

          PlainText {
            anchors.verticalCenter: parent.verticalCenter
            visible: row.overdue
            text: row.task ? "overdue " + Qt.formatDate(new Date(row.task.deadline + "T12:00:00"), "d MMM") : ""
            color: row.urgent
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
          }

          PlainText {
            anchors.verticalCenter: parent.verticalCenter
            visible: row.showDate && !row.overdue
            text: row.task ? Qt.formatDate(new Date(row.task.deadline + "T12:00:00"), "d MMM") : ""
            color: row.muted
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
          }

          PlainText {
            anchors.verticalCenter: parent.verticalCenter
            visible: row.task && row.task.time !== ""
            text: row.task ? row.task.time : ""
            color: row.muted
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
          }

          PlainText {
            anchors.verticalCenter: parent.verticalCenter
            visible: row.task && row.task.tags && row.task.tags.length > 0
            text: row.task && row.task.tags ? row.task.tags.map(function(tag) { return "@" + tag }).join(" ") : ""
            color: row.muted
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
          }

          PlainText {
            anchors.verticalCenter: parent.verticalCenter
            visible: row.task && row.task.estimatedMinutes > 0
            text: row.task ? "~" + row.task.estimatedMinutes + "m" : ""
            color: row.muted
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
          }

          PlainText {
            anchors.verticalCenter: parent.verticalCenter
            visible: row.task && row.task.goal
            width: Math.min(implicitWidth + Style.space(6), row.width - Style.space(120))
            text: row.task && row.task.goal ? "◇ " + row.task.goal.text : ""
            color: row.muted
            elide: Text.ElideRight
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
          }
        }
      }

      // Reserved action slot: constant geometry, hover only animates opacity.
      Row {
        id: actions

        Layout.alignment: Qt.AlignVCenter
        spacing: Style.space(2)
        opacity: (row.hasCursor || row.menuOpen) ? 1 : 0
        enabled: row.canWrite && !row.placeholder

        Behavior on opacity { NumberAnimation { duration: Style.duration(110); easing.type: Easing.OutCubic } }

        Button {
          anchors.verticalCenter: parent.verticalCenter
          width: Style.space(24)
          height: Style.space(24)
          horizontalPadding: 0
          verticalPadding: 0
          iconText: "󰏫"
          tooltipText: "Edit task"
          fontSize: Style.font.bodySmall
          focusable: false
          onClicked: row.editRequested()
        }

        Button {
          anchors.verticalCenter: parent.verticalCenter
          width: Style.space(24)
          height: Style.space(24)
          horizontalPadding: 0
          verticalPadding: 0
          iconText: "󰇙"
          tooltipText: "More actions"
          fontSize: Style.font.bodySmall
          focusable: false
          onClicked: row.toggleMenu()
        }
      }
    }

    Rectangle {
      visible: row.menuOpen
      width: parent.width
      implicitHeight: menuCol.implicitHeight + Style.space(8)
      height: implicitHeight
      radius: Style.space(6)
      color: Qt.rgba(row.fg.r, row.fg.g, row.fg.b, 0.06)
      border.width: 1
      border.color: Qt.rgba(row.fg.r, row.fg.g, row.fg.b, 0.12)

      Column {
        id: menuCol

        x: Style.space(4)
        y: Style.space(4)
        width: parent.width - Style.space(8)
        spacing: Style.space(1)

        Button {
          width: parent.width
          text: "Change date…"
          leftAlign: true
          fontSize: Style.font.bodySmall
          focusable: false
          onClicked: { row.menuOpen = false; row.scheduleRequested() }
        }

        Button {
          width: parent.width
          text: "Move to Inbox"
          leftAlign: true
          fontSize: Style.font.bodySmall
          focusable: false
          visible: row.task && row.task.deadline !== ""
          onClicked: { row.menuOpen = false; row.unscheduleRequested() }
        }

        Button {
          width: parent.width
          text: row.task && row.task.goal ? "Change goal…" : "Link to goal…"
          leftAlign: true
          fontSize: Style.font.bodySmall
          focusable: false
          onClicked: { row.menuOpen = false; row.linkRequested() }
        }

        Button {
          width: parent.width
          text: "Unlink from goal"
          leftAlign: true
          fontSize: Style.font.bodySmall
          focusable: false
          visible: row.task && row.task.goal
          onClicked: { row.menuOpen = false; row.unlinkRequested() }
        }

        Button {
          width: parent.width
          text: "Remove"
          leftAlign: true
          fontSize: Style.font.bodySmall
          focusable: false
          onClicked: { row.menuOpen = false; row.removeRequested() }
        }
      }
    }
  }
}
