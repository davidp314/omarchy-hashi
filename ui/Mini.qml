import QtQuick

// A saved puzzle as a little chart: its islands, without their numbers (which
// would be illegible at this size), in their places.
Item {
  id: root

  // The puzzle as logic/session.mjs packs it.
  property var puzzle: null
  property color ink: "white"
  property color paper: "black"

  readonly property int rows: puzzle ? puzzle.grid.rows : 1
  readonly property int cols: puzzle ? puzzle.grid.cols : 1
  // One lattice step, leaving half a step of margin all round.
  readonly property real step: Math.min(width / cols, height / rows)
  readonly property real dot: Math.max(3, step * 0.62)

  Repeater {
    model: root.puzzle ? root.puzzle.islands : []

    Rectangle {
      required property var modelData

      x: (root.width - root.cols * root.step) / 2 + (modelData.c + 0.5) * root.step - width / 2
      y: (root.height - root.rows * root.step) / 2 + (modelData.r + 0.5) * root.step - height / 2
      width: root.dot
      height: width
      radius: width / 2
      color: root.paper
      border.width: Math.max(1, width * 0.17)
      border.color: root.ink
      antialiasing: true
    }
  }
}
