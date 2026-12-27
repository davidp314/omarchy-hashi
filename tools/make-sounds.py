#!/usr/bin/env python3
"""Synthesises the game's three sounds into sounds/*.wav.

    tools/make-sounds.py

Nothing is sampled: each is a few decaying sine partials, so the files are
tiny, original, and can be remade or retuned here. Quiet on purpose.

  bridge.wav  a soft pen tick, for a bridge
  block.wav   the same, lower and duller, for a "no bridge" mark
  win.wav     a rising figure, for the last bridge
"""

import math
import struct
import wave
from pathlib import Path

RATE = 44100
OUT = Path(__file__).resolve().parent.parent / "sounds"


def tone(freq, seconds, decay, partials=((1, 1.0),), attack=0.004):
    """A sine with overtones, a short linear attack and an exponential decay."""
    out = []
    for i in range(int(RATE * seconds)):
        t = i / RATE
        env = min(1.0, t / attack) * math.exp(-t * decay)
        out.append(env * sum(a * math.sin(2 * math.pi * freq * k * t) for k, a in partials))
    return out


def mix(length, *placed):
    """Lay (start_seconds, samples) pairs into one buffer."""
    out = [0.0] * int(RATE * length)
    for start, samples in placed:
        at = int(RATE * start)
        for i, v in enumerate(samples):
            if at + i < len(out):
                out[at + i] += v
    return out


def write(name, samples, level):
    peak = max(abs(v) for v in samples) or 1.0
    # A few milliseconds of fade so the file never ends on a click.
    tail = int(RATE * 0.01)
    for i in range(tail):
        samples[-1 - i] *= i / tail
    with wave.open(str(OUT / name), "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(RATE)
        f.writeframes(b"".join(struct.pack("<h", int(32767 * level * v / peak)) for v in samples))


OUT.mkdir(exist_ok=True)
write("bridge.wav", tone(1320, 0.09, 55, ((1, 1.0), (2.01, 0.35), (3.2, 0.12))), 0.55)
write("block.wav", tone(620, 0.10, 48, ((1, 1.0), (1.5, 0.3))), 0.5)
soft = ((1, 1.0), (2, 0.28), (3, 0.08))
write("win.wav", mix(1.5,
                     (0.00, tone(523.25, 0.9, 5.0, soft, 0.01)),
                     (0.13, tone(659.25, 0.9, 5.0, soft, 0.01)),
                     (0.26, tone(783.99, 0.9, 5.0, soft, 0.01)),
                     (0.40, tone(1046.5, 1.1, 3.6, soft, 0.01))), 0.6)
print("sounds/: bridge.wav block.wav win.wav")
