import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "ui"
import "engine/engine.mjs" as Engine
import "engine/hint.mjs" as Hints
import "engine/ids.mjs" as Ids
import "logic/session.mjs" as Session
import "logic/view.mjs" as View

// The game: one session, the chart it is played on, and everything round it.
// Panel.qml gives it a window and a file; nothing here knows about either, so
// tests/ can run it with no shell at all.
//
// The rules live in engine/ (generated from the Hashi web app) and the moves
// in logic/session.mjs. This file turns keys and clicks into those moves and
// keeps what is shown in step: `session` is replaced, never changed in place,
// and every replacement goes through commit().
FocusScope {
  id: root

  // Set once the saved game (or the lack of one) has been read.
  property bool ready: false

  property var session: null
  property var board: null
  property var view: null

  // What New puzzle will make, and the number each size and difficulty has
  // got to: "no. 6" is the same puzzle on every machine.
  property int nextRows: 9
  property int nextCols: 9
  property string nextDifficulty: "medium"
  property var seeds: ({})

  // The hint or mistake on show, and how many presses in: 1 where, 2 why.
  property var hint: null
  property int hintStage: 0
  property bool checking: false
  property int rewindBy: 0

  // The line under the board. A key into i18n/, or "text" for the engine's
  // own sentence in noteText (the hints, which are English only).
  property string noteKey: ""
  property string noteText: ""
  property var noteArgs: []
  property bool noteAlert: false

  property int cursor: -1
  property bool armed: false
  // The sheet over the board: "new", "keys" or none. `shownSheet` is the last
  // one opened, which stays drawn while it fades out.
  property string sheet: ""
  property string shownSheet: "new"
  onSheetChanged: if (sheet !== "") shownSheet = sheet
  property bool dealing: false
  property int request: 0
  property var sea: []

  readonly property var sizes: [5, 7, 9, 11, 13, 16, 20]
  readonly property var difficulties: Ids.offeredDifficulties({ rows: nextRows, cols: nextCols })
  readonly property bool solved: !!session && session.solved
  readonly property bool branching: !!session && session.branch !== null
  readonly property bool playable: !!session && !solved && !dealing && sheet === ""

  // The game changed in a way worth writing down.
  signal changed()

  // For tools/look.sh, which aims a mouse at the board.
  readonly property alias chart: chart

  Palette { id: pal }
  Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  // ------------------------------------------------------------- the note

  function say(key, args, alert) {
    noteKey = key || ""
    noteArgs = args || []
    noteText = ""
    noteAlert = alert === true
  }

  function sayText(text, alert) {
    noteKey = "text"
    noteText = String(text || "")
    noteArgs = []
    noteAlert = alert === true
  }

  function clearHint() {
    hint = null
    hintStage = 0
    checking = false
    rewindBy = 0
  }

  // ------------------------------------------------------------ the moves

  // Every change to the game ends here.
  function commit(next, note) {
    var wasSolved = solved
    session = next
    view = View.derive(board, next)
    clearHint()
    armed = false
    if (next.solved && !wasSolved) {
      var origin = next.last >= 0 ? View.spanMid(board, next.last) : { x: board.bounds.w / 2, y: board.bounds.h / 2 }
      sea = View.seaPatches(board, next.puzzle.id, origin)
      say("note.solved")
    } else {
      if (!next.solved) sea = []
      if (note) say(note)
      else if (next.branch) say("note.branch")
      else say("")
    }
    changed()
  }

  function cycle(span) {
    if (!playable || span < 0) return
    var next = Engine.cycleBridge(board, session.state, span)
    if (next === session.state) {
      chart.refuse(span)
      say("note.refused", [], true)
      return
    }
    commit(Session.moved(session, board, next, span))
  }

  function block(span) {
    if (!playable || span < 0) return
    commit(Session.moved(session, board, Engine.toggleBlock(board, session.state, span), span))
  }

  function undo() {
    if (!session || dealing) return
    var next = Session.undo(session)
    if (next) commit(next)
  }

  function redo() {
    if (!session || dealing) return
    var next = Session.redo(session, board)
    if (next) commit(next)
  }

  function startOver() {
    if (!playable || branching) return
    var next = Session.startOver(session, board)
    if (next) commit(next)
  }

  function branchOrKeep() {
    if (!playable) return
    var next = branching ? Session.keepBranch(session) : Session.openBranch(session)
    if (next) commit(next, branching ? "note.kept" : "")
  }

  function abandon() {
    if (!playable || !branching) return
    var next = Session.abandonBranch(session)
    if (next) commit(next, "note.abandoned")
  }

  // ------------------------------------------------------- hint and check

  function findHint(mistakesOnly) {
    var find = mistakesOnly ? Hints.mistake : Hints.hint
    return find(board, session.puzzle, session.state, Session.historyOf(session), { branch: session.branch })
  }

  function showHint(found, stage) {
    hint = found
    hintStage = stage
    rewindBy = stage >= 2 ? Session.rewindSteps(found, session.undo.length) : 0
    if (stage === 1) say("note.look")
    else sayText(Hints.hintText(found, board), found.kind === "mistake")
  }

  // Three presses: where to look, why, then the move as one undoable step.
  function pressHint() {
    if (!playable) return
    if (!hint || checking || hintStage === 0) {
      var found = findHint(false)
      if (!found) return
      checking = false
      showHint(found, 1)
      return
    }
    var stage = Session.nextHintStage(hintStage, hint)
    if (stage === 2) {
      showHint(hint, 2)
      return
    }
    if (stage === 3) {
      var placed = Session.applyHint(board, session.state, hint)
      var next = Session.moved(session, board, placed.state, placed.last)
      if (next) commit(next)
      else clearHint()
    }
  }

  // Two presses: is anything wrong, then where.
  function pressCheck() {
    if (!playable) return
    var found = findHint(true)
    if (!found) {
      clearHint()
      say("note.clean")
      return
    }
    if (checking) {
      showHint(found, 2)
      return
    }
    clearHint()
    checking = true
    say("note.wrong", [], true)
  }

  function rewind() {
    if (!playable || rewindBy < 1) return
    var next = Session.rewind(session, rewindBy)
    if (next) commit(next)
  }

  // ---------------------------------------------------------- new puzzles

  function seedKey(rows, cols, difficulty) {
    return rows + "x" + cols + ":" + difficulty
  }

  function nextSeed() {
    var seed = seeds[seedKey(nextRows, nextCols, nextDifficulty)]
    return seed >= 1 ? seed : 1
  }

  function deal() {
    if (dealing) return
    sheet = ""
    dealing = true
    request++
    clearHint()
    say("note.dealing")
    worker.sendMessage({
      request: request,
      grid: { rows: nextRows, cols: nextCols },
      difficulty: nextDifficulty,
      seed: nextSeed(),
    })
  }

  function dealt(message) {
    if (!message || message.request !== request) return
    dealing = false
    var got = message.ok ? Session.unpackPuzzle(message.puzzle) : null
    if (!got) {
      if (message.error) console.warn("hashi: generate failed:", message.error)
      say("note.failed", [], true)
      return
    }
    var used = Object.assign({}, seeds)
    used[seedKey(nextRows, nextCols, nextDifficulty)] = got.puzzle.seed + 1
    seeds = used
    take(Session.newSession(got.puzzle, got.board), got.board)
    if (got.puzzle.gradedAs !== got.puzzle.difficulty) {
      say("note.graded", [strings.t("difficulty." + got.puzzle.difficulty), strings.t("difficulty." + got.puzzle.gradedAs)])
    }
    changed()
  }

  // Put a session on the board, new or read back from disk.
  function take(next, nextBoard) {
    clearHint()
    cursor = -1
    armed = false
    sea = []
    board = nextBoard
    view = View.derive(nextBoard, next)
    session = next
    if (next.solved) sea = View.seaPatches(nextBoard, next.puzzle.id, { x: nextBoard.bounds.w / 2, y: nextBoard.bounds.h / 2 })
    say(next.solved ? "note.solved" : next.branch ? "note.branch" : "")
  }

  function setSize(size) {
    nextRows = size
    nextCols = size
    if (difficulties.indexOf(nextDifficulty) === -1) nextDifficulty = difficulties[difficulties.length - 1]
  }

  function stepSize(by) {
    var at = sizes.indexOf(nextRows)
    if (at === -1) at = sizes.indexOf(9)
    setSize(sizes[Math.max(0, Math.min(sizes.length - 1, at + by))])
  }

  function stepDifficulty(by) {
    var at = Math.max(0, difficulties.indexOf(nextDifficulty))
    nextDifficulty = difficulties[Math.max(0, Math.min(difficulties.length - 1, at + by))]
  }

  // -------------------------------------------------- to the file and back

  function snapshot() {
    return JSON.stringify({
      v: 1,
      next: { rows: nextRows, cols: nextCols, difficulty: nextDifficulty },
      seeds: seeds,
      current: session ? Session.packSession(session) : null,
    })
  }

  // Read a saved game. The file is checked before it is believed, and an
  // unreadable one is simply a first run: a puzzle is dealt.
  function restore(text) {
    var saved = null
    try {
      if (typeof text === "string" && text.length > 0 && text.length < 8000000) saved = JSON.parse(text)
    } catch (e) {
      saved = null
    }
    if (saved && typeof saved === "object") {
      var next = saved.next
      if (next && sizes.indexOf(next.rows) !== -1 && next.cols === next.rows) {
        nextRows = next.rows
        nextCols = next.cols
        if (difficulties.indexOf(next.difficulty) !== -1) nextDifficulty = next.difficulty
      }
      var counted = ({})
      var names = saved.seeds && typeof saved.seeds === "object" ? Object.keys(saved.seeds).slice(0, 200) : []
      for (var i = 0; i < names.length; i++) {
        var seed = saved.seeds[names[i]]
        if (/^\d{1,2}x\d{1,2}:[a-z]{4,6}$/.test(names[i]) && Number.isSafeInteger(seed) && seed >= 1) counted[names[i]] = seed
      }
      seeds = counted
      var got = Session.unpackSession(saved.current)
      if (got) take(got.session, got.board)
    }
    ready = true
    if (!session) deal()
  }

  WorkerScript {
    id: worker
    source: "engine/gen-worker.mjs"
    onMessage: function(message) { root.dealt(message) }
  }

  // ------------------------------------------------------------- the keys

  function towards(direction) {
    if (!board) return
    if (cursor < 0 || cursor >= board.islands.length) {
      cursor = View.centreIsland(board)
      armed = false
      return
    }
    var span = board.islandDirs[cursor][direction]
    if (armed) {
      armed = false
      if (span >= 0) block(span)
      return
    }
    if (span >= 0) cursor = View.otherEnd(board, span, cursor)
  }

  function bridgeTowards(direction) {
    if (!board || cursor < 0) {
      towards(direction)
      return
    }
    cycle(board.islandDirs[cursor][direction])
  }

  // Every key, here and nowhere else, so a scripted key and a pressed one
  // cannot drift apart. Returns whether the key was used.
  function handleKey(key, shift, ctrl) {
    var direction = key === Qt.Key_Up ? 0 : key === Qt.Key_Right ? 1 : key === Qt.Key_Down ? 2 : key === Qt.Key_Left ? 3 : -1

    if (sheet === "keys") {
      sheet = ""
      return true
    }
    if (sheet === "new") {
      if (key === Qt.Key_Escape || key === Qt.Key_N) sheet = ""
      else if (key === Qt.Key_Return || key === Qt.Key_Enter || key === Qt.Key_Space) deal()
      else if (direction === 1) stepSize(I18n.rightToLeft ? -1 : 1)
      else if (direction === 3) stepSize(I18n.rightToLeft ? 1 : -1)
      else if (direction === 0) stepDifficulty(-1)
      else if (direction === 2) stepDifficulty(1)
      else return false
      return true
    }

    if (direction >= 0) {
      if (!playable) return false
      if (shift) bridgeTowards(direction)
      else towards(direction)
      return true
    }

    switch (key) {
    case Qt.Key_Z:
    case Qt.Key_U:
      if (shift) redo()
      else undo()
      return true
    case Qt.Key_Y:
      redo()
      return true
    case Qt.Key_R:
      if (ctrl) redo()
      else rewind()
      return true
    case Qt.Key_H:
      pressHint()
      return true
    case Qt.Key_C:
      pressCheck()
      return true
    case Qt.Key_B:
      if (shift) abandon()
      else branchOrKeep()
      return true
    case Qt.Key_X:
      if (playable && cursor >= 0) armed = !armed
      return true
    case Qt.Key_N:
      if (!dealing) sheet = "new"
      return true
    case Qt.Key_Question:
    case Qt.Key_Slash:
      sheet = "keys"
      return true
    case Qt.Key_Escape:
      if (armed) armed = false
      else if (hint || checking) { clearHint(); say(branching ? "note.branch" : "") }
      else if (cursor >= 0) cursor = -1
      else return false
      return true
    }
    return false
  }

  focus: true
  Keys.onPressed: function(event) {
    if (root.handleKey(event.key, (event.modifiers & Qt.ShiftModifier) !== 0, (event.modifiers & Qt.ControlModifier) !== 0))
      event.accepted = true
  }

  // ------------------------------------------------------------ the page

  readonly property int gutter: Style.spacing.panelPadding

  Item {
    id: header

    anchors { top: parent.top; left: parent.left; right: parent.right; margins: root.gutter }
    height: Math.max(title.implicitHeight, progress.implicitHeight)

    Row {
      id: heading
      anchors.left: parent.left
      anchors.verticalCenter: parent.verticalCenter
      spacing: Style.spacing.xl

      Label {
        id: title
        anchors.baseline: parent.verticalCenter
        anchors.baselineOffset: Math.round(font.pixelSize * 0.36)
        text: strings.t("title")
        color: pal.ink
        font.pixelSize: Style.font.display
        font.weight: Font.DemiBold
      }

      Label {
        anchors.baseline: title.baseline
        visible: !!root.session
        text: root.session
          ? strings.t("header.puzzle")
              .arg(I18n.formatNumber(root.session.puzzle.grid.rows))
              .arg(I18n.formatNumber(root.session.puzzle.grid.cols))
              .arg(strings.t("difficulty." + root.session.puzzle.gradedAs))
              .arg(I18n.formatNumber(root.session.puzzle.seed))
          : ""
        color: pal.quiet
        font.pixelSize: Style.font.subtitle
      }

      Label {
        anchors.baseline: title.baseline
        visible: root.branching
        text: strings.t("header.branch")
        color: pal.branch
        font.pixelSize: Style.font.subtitle
      }
    }

    Label {
      id: progress
      anchors.right: parent.right
      anchors.baseline: parent.verticalCenter
      anchors.baselineOffset: Math.round(title.font.pixelSize * 0.36)
      // The first thing to go when the window is narrow.
      visible: !!root.view && heading.width + implicitWidth + Style.spacing.huge <= header.width
      text: root.view
        ? strings.tn("header.progress", root.view.total)
            .arg(I18n.formatNumber(root.view.met))
            .arg(I18n.formatNumber(root.view.total))
        : ""
      color: root.solved ? pal.accent : pal.quiet
      font.pixelSize: Style.font.subtitle
    }
  }

  Board {
    id: chart

    anchors {
      top: header.bottom; bottom: note.top; left: parent.left; right: parent.right
      topMargin: root.gutter; bottomMargin: Style.spacing.lg
      leftMargin: root.gutter; rightMargin: root.gutter
    }
    colors: pal
    board: root.board
    position: root.session ? root.session.state : null
    view: root.view
    hint: root.hint
    hintStage: root.hintStage
    cursor: root.cursor
    armed: root.armed
    branching: root.branching
    solved: root.solved
    sea: root.sea
    interactive: root.playable
    opacity: root.dealing ? 0.35 : 1

    Behavior on opacity { NumberAnimation { duration: Style.duration(140); easing.type: Easing.OutCubic } }

    onSpanCycled: function(span) { root.cycle(span) }
    onSpanBlocked: function(span) { root.block(span) }
    onIslandPicked: function(island) {
      root.cursor = root.cursor === island ? -1 : island
      root.armed = false
    }
  }

  // The margin note: one line of what just happened, or the hint's sentence.
  Item {
    id: note

    anchors { bottom: tools.top; left: parent.left; right: parent.right; margins: root.gutter; bottomMargin: Style.spacing.lg }
    // Room for two lines whether or not there are any, so the board does not
    // move when a hint speaks.
    height: Math.max(noteLine.font.pixelSize * 3, noteRow.implicitHeight)

    Row {
      id: noteRow
      anchors.centerIn: parent
      spacing: Style.spacing.xl

      Label {
        id: noteLine
        anchors.verticalCenter: parent.verticalCenter
        width: Math.min(implicitWidth, note.width - (rewindLink.visible ? rewindLink.width + noteRow.spacing : 0))
        text: root.noteKey === "" ? ""
          : root.noteKey === "text" ? root.noteText
          : root.noteArgs.length === 2 ? strings.t(root.noteKey).arg(root.noteArgs[0]).arg(root.noteArgs[1])
          : strings.t(root.noteKey)
        color: root.noteAlert ? pal.error : root.solved ? pal.accent : pal.quiet
        font.pixelSize: Style.font.subtitle
        horizontalAlignment: Text.AlignHCenter
        wrapMode: Text.WordWrap
        maximumLineCount: 2
        elide: Text.ElideRight
      }

      Button {
        id: rewindLink
        anchors.verticalCenter: parent.verticalCenter
        visible: root.rewindBy > 0
        bordered: true
        text: strings.t("note.rewind")
        fontSize: Style.font.bodySmall
        onClicked: root.rewind()
      }
    }
  }

  Flow {
    id: tools

    anchors { bottom: parent.bottom; horizontalCenter: parent.horizontalCenter; bottomMargin: root.gutter }
    spacing: Style.spacing.sm

    // One centred row when there is room. In a narrow window, two rows of
    // about the same length rather than one long and one orphan.
    readonly property real room: root.width - root.gutter * 2
    readonly property real naturalWidth: {
      var sum = 0
      for (var i = 0; i < children.length; i++) if (children[i].visible) sum += children[i].width + spacing
      return Math.max(0, sum - spacing)
    }
    width: naturalWidth <= room ? naturalWidth : Math.min(room, Math.ceil(naturalWidth * 0.58))

    component Tool: Button {
      property bool available: true
      enabled: available
      opacity: available ? 1 : 0.38
      Behavior on opacity { NumberAnimation { duration: Style.duration(120) } }
    }

    Tool {
      text: strings.t("tool.undo")
      tooltipText: strings.t("tip.undo")
      available: !!root.session && root.session.undo.length > 0 && !root.dealing
      onClicked: root.undo()
    }
    Tool {
      text: strings.t("tool.redo")
      tooltipText: strings.t("tip.redo")
      available: !!root.session && root.session.redo.length > 0 && !root.dealing
      onClicked: root.redo()
    }
    Tool {
      text: strings.t("tool.hint")
      tooltipText: strings.t("tip.hint")
      available: root.playable
      active: !!root.hint && !root.checking
      onClicked: root.pressHint()
    }
    Tool {
      text: strings.t("tool.check")
      tooltipText: strings.t("tip.check")
      available: root.playable
      active: root.checking
      onClicked: root.pressCheck()
    }
    Tool {
      text: strings.t(root.branching ? "tool.keep" : "tool.branch")
      tooltipText: strings.t(root.branching ? "tip.keep" : "tip.branch")
      available: root.playable
      foreground: root.branching ? pal.branch : pal.ink
      onClicked: root.branchOrKeep()
    }
    Tool {
      visible: root.branching
      text: strings.t("tool.abandon")
      tooltipText: strings.t("tip.abandon")
      available: root.playable
      foreground: pal.branch
      onClicked: root.abandon()
    }
    Tool {
      visible: !root.branching
      text: strings.t("tool.startOver")
      tooltipText: strings.t("tip.startOver")
      available: root.playable && !!root.session && !Session.isBlank(root.session.state)
      onClicked: root.startOver()
    }
    Tool {
      text: strings.t("tool.keys")
      tooltipText: strings.t("tip.keys")
      onClicked: root.sheet = "keys"
    }
    Tool {
      text: strings.t("tool.new")
      tooltipText: strings.t("tip.new")
      bordered: true
      selected: root.solved
      available: !root.dealing
      onClicked: root.sheet = "new"
    }
  }

  // ---------------------------------------------------------- the sheets

  Rectangle {
    id: scrim

    anchors.fill: parent
    visible: opacity > 0
    opacity: root.sheet !== "" ? 1 : 0
    color: Util.alpha(pal.bg, 0.72)

    Behavior on opacity { NumberAnimation { duration: Style.duration(root.sheet !== "" ? 160 : 110); easing.type: Easing.OutCubic } }

    MouseArea {
      anchors.fill: parent
      hoverEnabled: true
      acceptedButtons: Qt.AllButtons
      onClicked: root.sheet = ""
      onWheel: function(wheel) { wheel.accepted = true }
    }

    Rectangle {
      id: card

      anchors.centerIn: parent
      width: Math.min(parent.width - root.gutter * 2, (root.shownSheet === "keys" ? keysSheet.width : newSheet.implicitWidth) + root.gutter * 3)
      height: (root.shownSheet === "keys" ? keysSheet.implicitHeight : newSheet.implicitHeight) + root.gutter * 3
      radius: Style.cornerRadius
      color: pal.page
      border.width: 1
      border.color: pal.rule
      scale: root.sheet !== "" ? 1 : 0.97

      Behavior on scale {
        NumberAnimation { duration: Style.duration(160); easing.type: Easing.Bezier; easing.bezierCurve: Style.easeOut }
      }

      // Clicks on the card are not clicks on the scrim.
      MouseArea { anchors.fill: parent; acceptedButtons: Qt.AllButtons }

      Column {
        id: newSheet

        anchors.centerIn: parent
        visible: root.shownSheet === "new"
        spacing: Style.spacing.huge

        Label {
          text: strings.t("new.title")
          color: pal.ink
          font.pixelSize: Style.font.heading
          font.weight: Font.DemiBold
        }

        Column {
          spacing: Style.spacing.md

          Label { text: strings.t("new.size"); color: pal.quiet; font.pixelSize: Style.font.bodySmall }

          Row {
            spacing: Style.spacing.sm

            Repeater {
              model: root.sizes

              Button {
                required property int modelData
                text: I18n.formatNumber(modelData)
                bordered: true
                selected: root.nextRows === modelData
                width: Math.max(implicitWidth, Style.space(40))
                onClicked: root.setSize(modelData)
              }
            }
          }
        }

        Column {
          spacing: Style.spacing.md

          Label { text: strings.t("new.difficulty"); color: pal.quiet; font.pixelSize: Style.font.bodySmall }

          Row {
            spacing: Style.spacing.sm

            Repeater {
              model: root.difficulties

              Button {
                required property string modelData
                text: strings.t("difficulty." + modelData)
                bordered: true
                selected: root.nextDifficulty === modelData
                onClicked: root.nextDifficulty = modelData
              }
            }
          }
        }

        Label {
          text: strings.t("header.puzzle")
            .arg(I18n.formatNumber(root.nextRows))
            .arg(I18n.formatNumber(root.nextCols))
            .arg(strings.t("difficulty." + root.nextDifficulty))
            .arg(I18n.formatNumber(root.nextSeed()))
          color: pal.ink
          font.pixelSize: Style.font.subtitle
        }

        Row {
          spacing: Style.spacing.sm

          Button {
            text: strings.t("new.deal")
            bordered: true
            selected: true
            onClicked: root.deal()
          }
          Button {
            text: strings.t("new.cancel")
            onClicked: root.sheet = ""
          }
        }

        Label {
          text: strings.t("new.keys")
          color: pal.quiet
          font.pixelSize: Style.font.caption
        }
      }

      Column {
        id: keysSheet

        anchors.centerIn: parent
        visible: root.shownSheet === "keys"
        width: Math.min(Style.space(470), scrim.width - root.gutter * 5)
        spacing: Style.spacing.huge

        Label {
          text: strings.t("keys.title")
          color: pal.ink
          font.pixelSize: Style.font.heading
          font.weight: Font.DemiBold
        }

        Label {
          width: parent.width
          text: strings.t("keys.rules")
          color: pal.quiet
          wrapMode: Text.WordWrap
          lineHeight: 1.25
        }

        Column {
          width: parent.width
          spacing: Style.spacing.md

          Repeater {
            model: ["mouse.click", "mouse.drag", "mouse.right", "arrows", "shift", "x", "z", "h", "c", "b", "n", "esc"]

            Row {
              id: keyRow

              required property string modelData
              spacing: Style.spacing.xxl

              Label {
                width: Style.space(170)
                text: strings.t("keys." + keyRow.modelData)
                color: pal.ink
              }
              Label {
                width: keysSheet.width - Style.space(170) - keyRow.spacing
                text: strings.t("keys." + keyRow.modelData + ".does")
                color: pal.quiet
                wrapMode: Text.WordWrap
              }
            }
          }
        }
      }
    }
  }
}
