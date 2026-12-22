import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui

// The panel's keys, shown over the list by `?` or the header's ? button.
// Any key, or a click, closes it.
Item {
  id: root

  property color fg: Commons.Color.foreground
  property color accent: Commons.Color.accent

  signal closeRequested()

  readonly property color muted: Qt.rgba(fg.r, fg.g, fg.b, 0.58)
  readonly property real keyWidth: Style.space(84)

  // Grouped as the work goes: move, act, plan, find.
  readonly property var groups: [
    [
      ["j  k", "Move down / up"],
      ["g  G", "First / last row"],
      ["1–4  h  l", "Switch tab"]
    ],
    [
      ["Space", "Complete or reopen"],
      ["Enter  e", "Edit"],
      ["x", "Remove"],
      ["u", "Undo"]
    ],
    [
      ["t  m  w", "Today / tomorrow / next Monday"],
      ["i", "Move to Inbox"],
      ["d", "Pick a date"],
      ["O", "Move all overdue to today"],
      ["T", "Triage the Inbox"]
    ],
    [
      ["n", "New task (goal on Goals)"],
      ["/", "Search"],
      ["o  c", "Show overdue / completed"],
      ["r", "Refresh"],
      ["Esc", "Back, then close"]
    ]
  ]

  implicitHeight: card.height + Style.space(24)

  visible: false
  focus: visible
  Keys.onPressed: function(event) {
    event.accepted = true
    // A bare modifier is half of a chord, not a key to close on.
    if ([Qt.Key_Shift, Qt.Key_Control, Qt.Key_Alt, Qt.Key_Meta, Qt.Key_Super_L, Qt.Key_Super_R].indexOf(event.key) !== -1) return
    root.closeRequested()
  }

  Rectangle {
    anchors.fill: parent
    color: Qt.rgba(Commons.Color.background.r, Commons.Color.background.g, Commons.Color.background.b, 0.72)

    MouseArea { anchors.fill: parent; onClicked: root.closeRequested() }
  }

  BorderSurface {
    id: card

    anchors.centerIn: parent
    width: Math.min(parent.width - Style.space(24), Style.space(340))
    height: content.implicitHeight + Style.space(24)
    color: Commons.Color.popups.background
    borderSpec: Border.flat(Commons.Color.popups.border, Style.normalBorderWidth)
    radius: Style.cornerRadius

    MouseArea { anchors.fill: parent; onClicked: root.closeRequested() }

    Column {
      id: content

      anchors.centerIn: parent
      width: parent.width - Style.space(24)
      spacing: Style.space(10)

      PlainText {
        text: "Keyboard"
        color: root.fg
        font.family: Style.font.family
        font.pixelSize: Style.font.bodySmall
        font.bold: true
      }

      Repeater {
        model: root.groups

        delegate: Column {
          required property var modelData

          width: content.width
          spacing: Style.space(4)

          Repeater {
            model: modelData

            delegate: Row {
              required property var modelData

              spacing: Style.space(8)

              PlainText {
                width: root.keyWidth
                text: modelData[0]
                color: root.accent
                font.family: Style.font.family
                font.pixelSize: Style.font.caption
                font.bold: true
              }

              PlainText {
                width: content.width - root.keyWidth - Style.space(8)
                text: modelData[1]
                color: root.fg
                elide: Text.ElideRight
                font.family: Style.font.family
                font.pixelSize: Style.font.caption
              }
            }
          }
        }
      }

      PlainText {
        width: parent.width
        text: "Press any key to close"
        color: root.muted
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
      }
    }
  }
}
