import QtQuick
import QtQuick.Effects
import qs.Commons
import "../logic/view.mjs" as View

// The chart: lattice dots, islands, bridges, blocks, and the marks laid over
// them (the hint's halo, the keyboard cursor, the what-if's second ink, the
// sea on a win). It draws what it is given and reports what the pointer asks
// for; it never changes the game itself. Game.qml owns the session.
//
// Everything is placed in the engine's world units (one lattice step = 100)
// times `unit`, the pixels per world unit that fit the board in this item.
Item {
  id: root

  required property var colors
  property var board: null
  // The engine's state, and View.derive()'s answer for it.
  property var position: null
  property var view: null
  // The hint being shown (engine/hint.mjs), and how far its three presses
  // have got; 0 is none.
  property var hint: null
  property int hintStage: 0
  // The island the keyboard is on, or -1; `armed` is "x was pressed, the
  // next arrow blocks".
  property int cursor: -1
  property bool armed: false
  property bool branching: false
  property bool solved: false
  // View.seaPatches(), or empty until the puzzle is solved.
  property var sea: []
  property bool interactive: true
  // "Show neighbours": pointing at an island (the mouse, a drag, or the
  // keyboard cursor) shows every island it faces.
  property bool neighbours: false
  // "Show mistakes": also ring an island that can no longer reach its number,
  // and every island of a finished group cut off from the rest. An island
  // with too many bridges is ringed whether this is on or not.
  property bool mistakes: false

  // A click on open water; a right click or middle click; a drag out of an
  // island towards a neighbour; a plain click on an island.
  signal spanCycled(int span)
  signal spanBlocked(int span)
  signal islandPicked(int island)

  readonly property real boundsW: board ? board.bounds.w : 1
  readonly property real boundsH: board ? board.bounds.h : 1
  // Capped, so a 5 x 5 on a wide monitor is not a wall of dinner plates.
  readonly property real unit: Math.min(width / boundsW, height / boundsH, Style.spaceReal(0.9))

  // Line weights in pixels, each with a floor so a 20 x 20 in a small window
  // still has ink you can see.
  readonly property real ringWidth: Math.max(1.5, 3 * unit)
  readonly property real bridgeWidth: Math.max(2, 5.5 * unit)
  readonly property real doubleWidth: Math.max(1.6, 4.5 * unit)
  readonly property real doubleGap: Math.max(doubleWidth + 2.5, View.DOUBLE_GAP * unit)
  readonly property real islandRadius: View.ISLAND_R * unit

  // Where the page's corner sits in this item.
  readonly property point origin: Qt.point(page.x, page.y)

  // What the pointer is over or doing.
  property int hoverSpan: -1
  property int hoverIsland: -1
  property int dragIsland: -1
  property int dragSpan: -1
  property int pressSpan: -1

  // The island being pointed at, and what it faces: `near.spans[s]` and
  // `near.islands[i]` are true where another bridge could go, false where
  // none can, and undefined for everything it does not face.
  readonly property int nearIsland: !neighbours || !interactive ? -1
    : dragIsland >= 0 ? dragIsland
    : hoverIsland >= 0 ? hoverIsland
    : cursor
  readonly property var near: {
    var spans = ({})
    var islands = ({})
    if (nearIsland >= 0 && board && position && nearIsland < board.islands.length) {
      var faced = View.neighbours(board, position, nearIsland)
      for (var i = 0; i < faced.length; i++) {
        spans[faced[i].span] = faced[i].open
        islands[faced[i].island] = faced[i].open
      }
    }
    return { spans: spans, islands: islands }
  }

  // The bridges that just refused a move, flashing once.
  property var refusing: []
  property real refusal: 0

  // A move was refused because `span` would cross a bridge: show which.
  function refuse(span) {
    if (!board || !view) return
    var crossing = []
    var list = board.crossings[span]
    for (var i = 0; i < list.length; i++) {
      var other = view.spans[list[i]]
      if (other.ink + other.pencil > 0) crossing.push(list[i])
    }
    refusing = crossing
    refusalFade.restart()
  }

  NumberAnimation {
    id: refusalFade
    target: root
    property: "refusal"
    from: 1
    to: 0
    duration: Style.duration(520)
    easing.type: Easing.OutCubic
    onFinished: root.refusing = []
  }

  onBoardChanged: {
    hoverSpan = -1
    hoverIsland = -1
    dragIsland = -1
    dragSpan = -1
    pressSpan = -1
    refusing = []
  }

  function hintAnchorsSpan(span) {
    return hintStage > 0 && hint && hint.anchor.span === span
  }

  function hintAnchorsIsland(island) {
    return hintStage > 0 && hint && hint.anchor.island === island
  }

  readonly property bool hintIsMistake: !!hint && hint.kind === "mistake"

  Rectangle {
    id: page

    anchors.centerIn: parent
    width: Math.round(root.boundsW * root.unit)
    height: Math.round(root.boundsH * root.unit)
    radius: Style.cornerRadius
    color: root.colors.page
    border.width: 1
    border.color: root.branching ? Util.alpha(root.colors.branch, 0.7) : root.colors.rule
    clip: true

    Behavior on border.color { ColorAnimation { duration: Style.duration(160) } }

    // ------------------------------------------------------------ the sea
    //
    // Soft patches of the accent, pooled where they overlap and blurred into
    // one body of water; with hard edges they read as fish scales.
    Item {
      id: seaLayer

      anchors.fill: parent
      visible: root.sea.length > 0
      layer.enabled: visible
      layer.effect: MultiEffect {
        blurEnabled: true
        blur: 1
        blurMax: Math.max(8, Math.round(56 * root.unit))
      }

      Repeater {
        model: root.sea

        Rectangle {
          id: patch

          required property var modelData
          property real shown: 0

          x: (modelData.x - modelData.r) * root.unit
          y: (modelData.y - modelData.r) * root.unit
          width: modelData.r * 2 * root.unit
          height: width
          radius: width / 2
          color: root.colors.sea[modelData.tone]
          opacity: shown * root.colors.seaAlpha
          scale: 0.6 + 0.4 * shown

          // The water spreads from where the last bridge went down.
          SequentialAnimation {
            running: true
            PauseAnimation { duration: Style.duration(patch.modelData.delay * 900) }
            NumberAnimation {
              target: patch
              property: "shown"
              to: 1
              duration: Style.duration(520)
              easing.type: Easing.OutCubic
            }
          }
        }
      }
    }

    // -------------------------------------------------------- the lattice
    Repeater {
      model: root.board ? root.board.spec.rows * root.board.spec.cols : 0

      Rectangle {
        required property int index
        readonly property int row: Math.floor(index / root.board.spec.cols)
        readonly property int col: index % root.board.spec.cols

        x: (View.MARGIN + col * View.CELL) * root.unit - width / 2
        y: (View.MARGIN + row * View.CELL) * root.unit - height / 2
        width: Math.max(2, 4.5 * root.unit)
        height: width
        radius: width / 2
        color: root.colors.dot
        visible: !root.solved && !!root.view && root.view.covered[index] === 0
      }
    }

    // ---------------------------------------------------------- the spans
    Repeater {
      model: root.board ? root.board.spans.length : 0

      Item {
        id: span

        required property int index
        readonly property var ends: View.spanEnds(root.board, index)
        readonly property bool horizontal: root.board.spans[index].dir === "h"
        readonly property real length: (horizontal ? ends.x2 - ends.x1 : ends.y2 - ends.y1) * root.unit
        readonly property var look: root.view ? root.view.spans[index] : null
        readonly property int ink: look ? look.ink : 0
        readonly property int pencil: look ? look.pencil : 0
        readonly property int total: ink + pencil
        readonly property int block: look ? look.block : 0
        readonly property bool refused: root.refusing.indexOf(index) !== -1
        readonly property color inkColor: refused
          ? Util.mix(root.colors.ink, root.colors.error, root.refusal)
          : root.colors.ink

        x: ends.x1 * root.unit
        y: ends.y1 * root.unit

        // The what-if's first move is bookmarked with a highlighter band.
        Stroke {
          visible: !!span.look && span.look.first
          horizontal: span.horizontal
          length: span.length
          thickness: (span.total === 2 ? root.doubleGap : 0) + root.bridgeWidth * 3.4
          rounded: false
          color: Util.alpha(root.colors.branch, 0.26)
        }

        // The hint's halo along a span.
        Stroke {
          visible: root.hintAnchorsSpan(span.index)
          horizontal: span.horizontal
          length: span.length
          thickness: (span.total === 2 ? root.doubleGap : 0) + Math.max(root.bridgeWidth * 3, 26 * root.unit)
          color: Util.alpha(root.hintIsMistake ? root.colors.error : root.colors.accent, 0.30)
        }

        // Where a click or the drag in hand would put a bridge.
        Stroke {
          visible: root.interactive && span.total === 0
            && (root.dragSpan === span.index || (root.dragIsland < 0 && root.hoverSpan === span.index))
          horizontal: span.horizontal
          length: span.length
          thickness: root.bridgeWidth
          color: Util.alpha(root.colors.pencil, root.dragSpan === span.index ? 0.9 : 0.45)
        }

        // The line of sight to a facing island: dotted pencil, fainter and
        // sparser where no further bridge can go.
        Stroke {
          readonly property var open: root.near.spans[span.index]

          visible: open !== undefined && span.total === 0 && span.block === 0 && root.dragSpan !== span.index
          horizontal: span.horizontal
          length: span.length
          thickness: Math.max(2, 3.4 * root.unit)
          dashed: true
          dash: thickness
          gap: Math.max(4, (open ? 8 : 17) * root.unit)
          color: Util.alpha(root.colors.ink, open ? 0.62 : 0.26)
        }

        // A block: a guide line between the two islands it separates, and an X.
        Stroke {
          visible: span.block > 0 && !root.solved
          horizontal: span.horizontal
          length: span.length
          thickness: Math.max(1, 1.6 * root.unit)
          dashed: true
          dash: Math.max(2, 5 * root.unit)
          gap: Math.max(3, 9 * root.unit)
          color: Util.alpha(span.block === 2 ? root.colors.branch : root.colors.pencil, 0.55)
        }

        Item {
          readonly property var at: View.blockPoint(root.board, span.index)

          visible: span.block > 0 && !root.solved
          x: (at.x - span.ends.x1) * root.unit
          y: (at.y - span.ends.y1) * root.unit

          Repeater {
            model: 2

            Rectangle {
              required property int index

              anchors.centerIn: parent
              width: Math.max(9, 30 * root.unit)
              height: Math.max(1.6, 3.4 * root.unit)
              radius: height / 2
              rotation: index === 0 ? 45 : -45
              color: span.block === 2 ? root.colors.branch : root.colors.pencil
              antialiasing: true
            }
          }
        }

        // The bridges. A stroke is in one ink only: on a span half inside a
        // what-if, the first is ink and the second is dashed pencil.
        Repeater {
          model: 2

          Stroke {
            required property int index
            readonly property bool isPencil: index >= span.ink

            visible: index < span.total
            horizontal: span.horizontal
            length: span.length
            offset: span.total === 2 ? (index === 0 ? -root.doubleGap / 2 : root.doubleGap / 2) : 0
            thickness: span.total === 2 ? root.doubleWidth : root.bridgeWidth
            dashed: isPencil
            rounded: !isPencil
            dash: Math.max(4, 9 * root.unit)
            gap: Math.max(3, 6 * root.unit)
            color: isPencil ? root.colors.branch : span.inkColor
          }
        }
      }
    }

    // -------------------------------------------------------- the islands
    Repeater {
      model: root.board ? root.board.islands.length : 0

      Item {
        id: island

        required property int index
        readonly property var place: root.board.islands[index]
        readonly property var look: root.view ? root.view.islands[index] : null
        readonly property bool met: !!look && look.met
        readonly property bool over: !!look && (look.over || (root.mistakes && look.error))

        x: place.x * root.unit
        y: place.y * root.unit

        // An island with more bridges than its number can never be right.
        Rectangle {
          visible: island.over
          anchors.centerIn: parent
          width: 2 * 38 * root.unit
          height: width
          radius: width / 2
          color: "transparent"
          border.width: Math.max(1.5, 2.4 * root.unit)
          border.color: root.colors.error
          antialiasing: true
        }

        // A facing island that could still take a bridge from the one
        // pointed at.
        Loader {
          anchors.centerIn: parent
          active: root.near.islands[island.index] === true
          sourceComponent: DashRing {
            radius: 37 * root.unit
            thickness: Math.max(1.2, 1.8 * root.unit)
            color: root.colors.pencil
            pattern: [3, 2.4]
          }
        }

        // The hint's halo round an island.
        Rectangle {
          visible: root.hintAnchorsIsland(island.index)
          anchors.centerIn: parent
          width: 2 * 44 * root.unit
          height: width
          radius: width / 2
          color: Util.alpha(root.hintIsMistake ? root.colors.error : root.colors.accent, 0.30)
          antialiasing: true
        }

        Rectangle {
          id: disc

          anchors.centerIn: parent
          width: 2 * root.islandRadius
          height: width
          radius: width / 2
          color: island.met ? root.colors.wash : root.colors.page
          border.width: root.ringWidth
          border.color: island.over ? root.colors.error
            : island.met ? root.colors.washRing
            : root.colors.ink
          antialiasing: true

          Behavior on color { ColorAnimation { duration: Style.duration(160) } }
        }

        // Met is never told by colour alone: it gains a second, thin ring,
        // dashed when only the what-if's bridges make it so.
        Rectangle {
          visible: island.met && !island.look.pencil
          anchors.centerIn: parent
          width: 2 * 23 * root.unit
          height: width
          radius: width / 2
          color: "transparent"
          border.width: Math.max(1, 1.3 * root.unit)
          border.color: root.colors.washRing
          antialiasing: true
        }

        Loader {
          anchors.centerIn: parent
          active: island.met && island.look.pencil
          sourceComponent: DashRing {
            radius: 23 * root.unit
            thickness: Math.max(1.2, 1.7 * root.unit)
            color: root.colors.branch
            pattern: [3, 2.2]
          }
        }

        Text {
          anchors.centerIn: parent
          textFormat: Text.PlainText
          text: island.place.n
          color: island.over ? root.colors.error
            : island.met ? root.colors.metNumber
            : root.colors.ink
          font.family: Style.font.family
          font.pixelSize: Math.max(8, Math.round(33 * root.unit))
          font.weight: Font.DemiBold
        }
      }
    }

    // --------------------------------------------------- the keyboard cursor
    Item {
      visible: root.cursor >= 0 && !!root.board && root.cursor < root.board.islands.length && root.interactive
      x: visible ? root.board.islands[root.cursor].x * root.unit : 0
      y: visible ? root.board.islands[root.cursor].y * root.unit : 0

      DashRing {
        radius: 45 * root.unit
        thickness: Math.max(1.5, 2.2 * root.unit)
        color: root.armed ? root.colors.pencil : root.colors.accent
        pattern: root.armed ? [1, 2] : [4, 2.5]
      }
    }

    // ---------------------------------------------------------- the pointer
    MouseArea {
      id: pointer

      anchors.fill: parent
      enabled: root.interactive && !!root.board
      hoverEnabled: true
      acceptedButtons: Qt.LeftButton | Qt.RightButton | Qt.MiddleButton
      cursorShape: root.hoverSpan >= 0 || root.hoverIsland >= 0 ? Qt.PointingHandCursor : Qt.ArrowCursor

      property real downX: 0
      property real downY: 0
      // A drag out of an island starts this many pixels from where it began.
      readonly property real slop: Style.spaceReal(12)

      // An island's disc takes the pointer before any corridor: at least 44
      // pixels across, never more than half a lattice step.
      function islandUnder(mouse) {
        var radius = Math.min(View.CELL / 2, Math.max(View.ISLAND_R + 4, 22 / root.unit))
        return View.islandAt(root.board, mouse.x / root.unit, mouse.y / root.unit, radius)
      }

      function spanUnder(mouse) {
        return View.spanAt(root.board, root.position, mouse.x / root.unit, mouse.y / root.unit)
      }

      onPressed: function(mouse) {
        downX = mouse.x
        downY = mouse.y
        root.dragIsland = -1
        root.dragSpan = -1
        root.pressSpan = -1
        var island = islandUnder(mouse)
        if (island >= 0) {
          if (mouse.button === Qt.LeftButton) root.dragIsland = island
          return
        }
        root.pressSpan = spanUnder(mouse)
      }

      onPositionChanged: function(mouse) {
        if (pressed && root.dragIsland >= 0) {
          var dx = mouse.x - downX
          var dy = mouse.y - downY
          // Coming back to where it started cancels the drag.
          root.dragSpan = dx * dx + dy * dy < slop * slop
            ? -1
            : root.board.islandDirs[root.dragIsland][View.dragDir(dx, dy)]
          return
        }
        if (pressed) return
        var island = islandUnder(mouse)
        root.hoverIsland = island
        root.hoverSpan = island >= 0 ? -1 : spanUnder(mouse)
      }

      onReleased: function(mouse) {
        var island = root.dragIsland
        var dragged = root.dragSpan
        var pressedSpan = root.pressSpan
        root.dragIsland = -1
        root.dragSpan = -1
        root.pressSpan = -1
        if (island >= 0) {
          if (dragged >= 0) root.spanCycled(dragged)
          else root.islandPicked(island)
          return
        }
        if (pressedSpan < 0) return
        if (mouse.button === Qt.LeftButton) root.spanCycled(pressedSpan)
        else root.spanBlocked(pressedSpan)
      }

      onCanceled: {
        root.dragIsland = -1
        root.dragSpan = -1
        root.pressSpan = -1
      }

      onExited: {
        root.hoverSpan = -1
        root.hoverIsland = -1
      }
    }
  }
}
