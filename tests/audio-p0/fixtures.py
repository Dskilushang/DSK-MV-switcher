"""Fetch recordings, not oscillators. Run outside the checkout; see SOURCES.md."""
import hashlib
import os
from pathlib import Path
import subprocess
import sys
from urllib.request import Request, urlopen


OUT = Path(sys.argv[1])
OUT.mkdir(parents=True, exist_ok=True)
LIBROSA = 'librosa/data', 'd151e0470d92f6bd3c8822e0f255e4376bdf6184'
MDN = 'mdn/interactive-examples', '13024db581b08fae11a0ca229497198b9b0534e7'


def fetch(name, repo, path, digest):
    project, revision = repo
    url = f'https://api.github.com/repos/{project}/contents/{path}?ref={revision}'
    target = OUT / name
    if not target.exists():
        request = Request(url, headers={'Accept': 'application/vnd.github.raw+json'})
        with urlopen(request, timeout=40) as response:
            data = response.read(1_000_000)
    else:
        data = target.read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise SystemExit(f'Empreinte incorrecte : {name}')
    target.write_bytes(data)
    print(digest, name)


fetch('speech.ogg', LIBROSA, 'audio/5703-47212-0000.hq.ogg',
      'f09254a0daf4b14b292868d46dc2e3c8e158d19fafff739ad4c3931e2ce7b1b0')
fetch('strings.ogg', LIBROSA, 'audio/Hungarian_Dance_number_5_-_Allegro_in_F_sharp_minor_(string_orchestra).hq.ogg',
      '8e93ff0182a93168b15346c497b164cb49d2a97bf1e987a1149ea579e914532e')
fetch('friday.mp4', MDN, 'live-examples/media/cc0-videos/friday.mp4',
      '339504acdef44f4e50c760e657cf76a8df60f25c91a239682abda56ac1886e90')

# Both virtual microphones consume this mono PCM file. Leave headroom for the mix.
subprocess.run([os.getenv('FFMPEG', 'ffmpeg'), '-nostdin', '-v', 'error', '-y',
                '-i', OUT / 'speech.ogg', '-af', 'volume=0.5', '-ar', '48000', '-ac', '1',
                '-c:a', 'pcm_s16le', OUT / 'speech.wav'], check=True)
