import QtQuick
import QtQuick.Layouts
import qs.Commons
import qs.Commons as Commons
import qs.Ui

// One goal: name, priority/deadline meta, linked-task progress bar, and
// cursor actions (add, edit, remove). Header click expands to the linked
// tasks. The cursor only fades the reserved action slot — it never reflows.
//
// The panel holds `expanded` and the cursor, keyed by id: the Repeater
// rebuilds every card when the data changes, which used to collapse an open
// card on each refresh.
BorderSurface {
  id: card

  property var goal: null
  property var tasks: []
  property string today: ""
  property bool canWrite: true
  property var pendingTaskIds: ({})
  property color fg: Commons.Color.foreground
  property color accent: Commons.Color.accent
  property color urgent: Commons.Color.urgent
  property bool expanded: false
  // The panel cursor: "goal:<id>" puts it on this card's header,
  // "task:<id>" on one of its linked tasks.
  property string cursorKey: ""
  readonly property bool hasCursor: goal !== null && cursorKey === "goal:" + goal.id

  signal editRequested()
  signal removeRequested()
  signal addTaskRequested()
  signal taskToggled(var task)
  signal taskEditRequested(var task)
  signal taskScheduleRequested(var task)
  signal taskUnscheduleRequested(var task)
  signal taskLinkRequested(var task)
  signal taskUnlinkRequested(var task)
  signal taskRemoveRequested(var task)
  signal expandToggled()
  // Pointer moves in scene coordinates, for the panel's cursor.
  signal pointerMoved(real x, real y)
  signal taskPointerMoved(var task, real x, real y)
  // The cursor landed on `item` (the header or a linked task); scroll to it.
  signal revealRequested(Item item)

  readonly property color muted: Qt.rgba(fg.r, fg.g, fg.b, 0.55)
  readonly property color faint: Qt.rgba(fg.r, fg.g, fg.b, 0.08)
  readonly property int completed: goal ? goal.progress.completed : 0
  readonly property int active: goal ? goal.progress.active : 0
  readonly property int total: completed + active
  readonly property real ratio: total > 0 ? Math.min(1, completed / total) : 0
  readonly property color priorityColor: goal ? (goal.priority === "p1" ? urgent : (goal.priority === "p2" ? accent : muted)) : muted
  readonly property int linkedCount: tasks ? tasks.length : 0

  width: parent ? parent.width : 0
  implicitHeight: content.implicitHeight + Style.space(14)
  radius: Style.space(7)
  color: hasCursor ? Style.hoverFillFor(fg, accent) : faint
  borderSpec: hasCursor ? Border.controlSpec("hover-cursor", fg, accent) : Border.none()

  Behavior on color { ColorAnimation { duration: Style.duration(60) } }

  onHasCursorChanged: if (hasCursor) revealRequested(card)
  Component.onCompleted: if (hasCursor) revealRequested(card)

  // Over a linked task the row reports the move itself, so the card stays
  // quiet there and the two never fight over the cursor.
  HoverHandler {
    id: hover
    onPointChanged: {
      if (!hovered) return
      if (taskList.visible && point.position.y >= content.y + taskList.y) return
      card.pointerMoved(point.scenePosition.x, point.scenePosition.y)
    }
  }

  ColumnLayout {
    id: content

    anchors.fill: parent
    anchors.margins: Style.space(7)
    spacing: Style.space(4)

    RowLayout {
      Layout.fillWidth: true
      spacing: Style.space(6)

      Item {
        Layout.fillWidth: true
        implicitHeight: Math.max(headerTitle.implicitHeight, Style.space(24))

        Row {
          anchors.fill: parent
          spacing: Style.space(5)

          PlainText {
            anchors.verticalCenter: parent.verticalCenter
            text: card.expanded ? "󰅀" : "󰅂"
            color: card.muted
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
          }

          PlainText {
            id: headerTitle

            width: parent.width - Style.space(20)
            anchors.verticalCenter: parent.verticalCenter
            text: card.goal ? card.goal.text : ""
            color: card.fg
            font.family: Style.font.family
            font.pixelSize: Style.font.bodySmall
            font.bold: true
            elide: Text.ElideRight
          }
        }

        MouseArea {
          anchors.fill: parent
          hoverEnabled: true
          cursorShape: Qt.PointingHandCursor
          onClicked: card.expandToggled()
        }
      }

      // Reserved slot: constant geometry, hover only fades the buttons in.
      Row {
        Layout.alignment: Qt.AlignVCenter
        spacing: Style.space(2)
        opacity: card.hasCursor ? 1 : 0
        enabled: card.canWrite

        Behavior on opacity { NumberAnimation { duration: Style.duration(110); easing.type: Easing.OutCubic } }

        Button {
          anchors.verticalCenter: parent.verticalCenter
          width: Style.space(24)
          height: Style.space(24)
          horizontalPadding: 0
          verticalPadding: 0
          text: "+"
          tooltipText: "Add a task to this goal"
          fontSize: Style.font.bodySmall
          focusable: false
          onClicked: card.addTaskRequested()
        }

        Button {
          anchors.verticalCenter: parent.verticalCenter
          width: Style.space(24)
          height: Style.space(24)
          horizontalPadding: 0
          verticalPadding: 0
          iconText: "󰏫"
          tooltipText: "Edit goal"
          fontSize: Style.font.bodySmall
          focusable: false
          onClicked: card.editRequested()
        }

        Button {
          anchors.verticalCenter: parent.verticalCenter
          width: Style.space(24)
          height: Style.space(24)
          horizontalPadding: 0
          verticalPadding: 0
          iconText: "󰆴"
          tooltipText: "Remove goal"
          fontSize: Style.font.bodySmall
          focusable: false
          onClicked: card.removeRequested()
        }
      }
    }

    Row {
      spacing: Style.space(7)
      visible: card.goal && (card.goal.priority !== "" || card.goal.deadline !== "")

      PlainText {
        anchors.verticalCenter: parent.verticalCenter
        visible: card.goal && card.goal.priority !== ""
        text: card.goal ? card.goal.priority.toUpperCase() : ""
        color: card.priorityColor
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
        font.bold: true
      }

      PlainText {
        anchors.verticalCenter: parent.verticalCenter
        visible: card.goal && card.goal.deadline !== ""
        text: card.goal ? "due " + Qt.formatDate(new Date(card.goal.deadline + "T12:00:00"), "d MMM yyyy") : ""
        color: card.muted
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
      }
    }

    Item {
      Layout.fillWidth: true
      height: Style.space(4)
      visible: card.total > 0

      Rectangle {
        anchors.fill: parent
        radius: Style.space(2)
        color: Qt.rgba(card.fg.r, card.fg.g, card.fg.b, 0.12)
      }

      Rectangle {
        anchors.left: parent.left
        anchors.top: parent.top
        anchors.bottom: parent.bottom
        width: parent.width * card.ratio
        radius: Style.space(2)
        color: card.accent
        Behavior on width { NumberAnimation { duration: Style.duration(160); easing.type: Easing.OutCubic } }
      }
    }

    PlainText {
      Layout.fillWidth: true
      visible: card.total > 0
      text: card.completed + "/" + card.total + " tasks done · " + card.active + " active"
      color: card.muted
      font.family: Style.font.family
      font.pixelSize: Style.font.caption
    }

    PlainText {
      Layout.fillWidth: true
      visible: card.total === 0
      text: "No linked tasks yet"
      color: card.muted
      font.family: Style.font.family
      font.pixelSize: Style.font.caption
    }

    Column {
      id: taskList

      Layout.fillWidth: true
      visible: card.expanded && card.linkedCount > 0
      spacing: Style.space(4)

      Repeater {
        model: card.expanded ? card.tasks : []

        delegate: PravahTaskRow {
          id: linkedRow

          required property var modelData

          task: modelData
          hasCursor: modelData.id !== "" && card.cursorKey === "task:" + modelData.id
          today: card.today
          pending: card.pendingTaskIds[modelData.id] === true
          canWrite: card.canWrite
          fg: card.fg
          accent: card.accent
          urgent: card.urgent
          width: parent.width
          onToggled: card.taskToggled(modelData)
          onEditRequested: card.taskEditRequested(modelData)
          onScheduleRequested: card.taskScheduleRequested(modelData)
          onUnscheduleRequested: card.taskUnscheduleRequested(modelData)
          onLinkRequested: card.taskLinkRequested(modelData)
          onUnlinkRequested: card.taskUnlinkRequested(modelData)
          onRemoveRequested: card.taskRemoveRequested(modelData)
          onPointerMoved: function(x, y) { card.taskPointerMoved(modelData, x, y) }
          onCursorArrived: card.revealRequested(linkedRow)
        }
      }
    }
  }
}
