"""Known stereo PCM through the MEDIA path. Used only on the isolated test rig."""
import sys
import wave
from pathlib import Path
import numpy as np

# 997 Hz left, 1499 Hz right, sample peak -14.99 dBFS, RMS -18.00 dBFS.
t = np.arange(48000)[:, None] / 48000
amp = 32768 * 2**0.5 * 10**(-18 / 20)
frame = np.rint(amp * np.sin(2 * np.pi * t * [997, 1499])).astype('<i2')
with wave.open(str(Path(sys.argv[1]) / 'tone.wav'), 'wb') as f:
    f.setparams((2, 2, 48000, 0, 'NONE', 'not compressed'))
    f.writeframes(frame.tobytes() * 34)
