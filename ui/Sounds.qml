import QtQuick
import QtMultimedia

// The game's three sounds (tools/make-sounds.py makes them). Game.qml loads
// this only while sound is switched on, so with it off, which is how the game
// starts, nothing here exists and no audio stream is opened.
Item {
  id: root

  function play(name) {
    var effect = name === "bridge" ? bridge : name === "block" ? block : name === "win" ? win : null
    if (effect && effect.status === SoundEffect.Ready) effect.play()
  }

  SoundEffect { id: bridge; source: Qt.resolvedUrl("../sounds/bridge.wav"); volume: 0.5 }
  SoundEffect { id: block; source: Qt.resolvedUrl("../sounds/block.wav"); volume: 0.5 }
  SoundEffect { id: win; source: Qt.resolvedUrl("../sounds/win.wav"); volume: 0.55 }
}
