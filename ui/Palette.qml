import QtQuick
import qs.Commons
import qs.Commons as Commons

// Every colour the game draws with, mixed from the theme's palette so the
// board recolours with the desktop and stays legible on a light theme and a
// dark one. Nothing else in the plugin names a colour.
QtObject {
  readonly property color bg: Commons.Color.background
  readonly property color ink: Commons.Color.foreground
  readonly property color accent: Commons.Color.accent
  readonly property color error: Commons.Color.urgent
  // The what-if ink. A theme whose warning is its accent would hide it.
  readonly property color branch: Commons.Color.warning

  readonly property bool dark: Util.luminance(bg) < 0.4

  // The page the board is drawn on, a shade off the window.
  readonly property color page: Util.mix(bg, ink, dark ? 0.045 : 0.035)
  readonly property color rule: Util.mix(bg, ink, 0.16)      // hairlines
  readonly property color quiet: Util.mix(bg, ink, 0.56)     // secondary text
  readonly property color pencil: Util.mix(bg, ink, 0.40)    // blocks, previews
  readonly property color dot: Util.mix(bg, ink, 0.24)       // the lattice

  // An island that has its number fills with a wash of the accent.
  readonly property color wash: Util.mix(page, accent, dark ? 0.34 : 0.26)
  readonly property color washRing: Util.mix(ink, accent, 0.55)
  readonly property color metNumber: Util.mix(ink, wash, 0.30)

  // The sea that comes in on a win: three tones of the accent.
  readonly property var sea: [
    accent,
    Util.mix(accent, ink, 0.22),
    Util.mix(accent, bg, 0.30)
  ]
  readonly property real seaAlpha: dark ? 0.15 : 0.20
}
