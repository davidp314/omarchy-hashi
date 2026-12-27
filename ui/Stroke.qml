import QtQuick

// One straight stroke along a span: a bridge, a preview, a block's guide line
// or a highlighter band. Every bridge is horizontal or vertical, so a stroke
// is a rectangle (or a row of them when it is dashed) and stays crisp at any
// size. The parent's origin is the span's start; `offset` is across the span.
Item {
  id: root

  property bool horizontal: true
  property real length: 0
  property real offset: 0
  property real thickness: 2
  property color color: "white"
  property bool rounded: true
  property bool dashed: false
  property real dash: 6
  property real gap: 4

  x: horizontal ? 0 : offset - thickness / 2
  y: horizontal ? offset - thickness / 2 : 0
  width: horizontal ? length : thickness
  height: horizontal ? thickness : length

  Rectangle {
    visible: !root.dashed
    anchors.fill: parent
    radius: root.rounded ? root.thickness / 2 : 0
    color: root.color
    antialiasing: true
  }

  Repeater {
    id: dashes

    // Whole dashes only, spread so the first and last touch the ends.
    readonly property int fit: Math.max(1, Math.floor((root.length + root.gap) / (root.dash + root.gap)))
    readonly property real pitch: fit > 1 ? (root.length - root.dash) / (fit - 1) : 0

    model: root.dashed && root.length > 0 ? fit : 0

    Rectangle {
      required property int index

      x: root.horizontal ? index * dashes.pitch : 0
      y: root.horizontal ? 0 : index * dashes.pitch
      width: root.horizontal ? Math.min(root.dash, root.length) : root.thickness
      height: root.horizontal ? root.thickness : Math.min(root.dash, root.length)
      radius: root.rounded ? root.thickness / 2 : 0
      color: root.color
      antialiasing: true
    }
  }
}
