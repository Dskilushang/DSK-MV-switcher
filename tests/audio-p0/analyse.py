"""Identify recordings in real REC files, not via meters or a track count."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

import numpy as np


INPUT, OUT = map(Path, sys.argv[1:])
SESSION = json.loads((OUT / 'session.json').read_text())


def pcm(path):
    data = subprocess.check_output([os.getenv('FFMPEG', 'ffmpeg'), '-nostdin', '-v', 'error',
                                    '-xerror', '-i', path, '-map', '0:a:0', '-ar', '48000',
                                    '-ac', '2', '-f', 'f32le', '-'])
    return np.frombuffer(data, '<f4').reshape(-1, 2).astype(float)


def luma(path):
    # The 4:3 source is drawn onto the entire 16:9 PGM canvas. Compare at a
    # common size. Keep every decoded frame (no FPS conversion or duplication).
    data = subprocess.check_output([os.getenv('FFMPEG', 'ffmpeg'), '-nostdin', '-v', 'error',
                                    '-xerror', '-i', path, '-map', '0:v:0', '-vsync', '0',
                                    '-vf', 'scale=96:54,format=gray', '-f', 'rawvideo', '-'])
    frames = np.frombuffer(data, 'u1').reshape(-1, 96 * 54).astype(float)
    frames -= frames.mean(axis=1, keepdims=True)
    return frames / np.maximum(1e-6, np.linalg.norm(frames, axis=1, keepdims=True))


def match_film(path):
    # A valid VP9 track, a moving clock, or the right soundtrack does not
    # prove that CUT actually sent the picture from the MP4 to the recording.
    scores = luma(path) @ luma(INPUT / 'friday.mp4').T
    best = scores.max(axis=1)
    found = best >= 0.90
    return {'frames': len(best), 'matched': int(found.sum()),
            'distinct': len(np.unique(scores.argmax(axis=1)[found])),
            'median': round(float(np.median(best)), 4) if len(best) else None}


def db(x):
    return np.round(20 * np.log10(np.maximum(x, 1e-8)), 2).tolist()


def rms(x):
    return db(np.sqrt(np.mean(x ** 2, axis=0)))


def reduce_rate(x):
    # Six-sample means for matching only. Levels and clipping use the full PCM.
    return x[:len(x) // 6 * 6].reshape(-1, 6, 2).mean(axis=1)


def match(rec, source, *, sink=False):
    """Search the reference independently of start time. Never scale the PCM."""
    # 250 ms for REC. The host sink runs on a different clock with QEMU drift;
    # use shorter (80 ms) windows AND demand a sequence of consistent delays.
    width = 640 if sink else 2000  # 8 kHz
    nfft = 1 << (len(source) + width).bit_length()
    spectrum = np.fft.rfft(source, n=nfft)
    cumulative = np.cumsum(np.r_[0., source ** 2])
    energy = cumulative[width:] - cumulative[:-width]
    # Ignore reference silence (< −80 dBFS RMS), including the quiet tail of
    # the orchestra: subtracting nearly equal cumulative energies is unstable.
    power_floor = width * 1e-8
    norms = np.sqrt(np.where(energy > power_floor, energy, np.inf))
    rho, gains, delays = [], [], []
    # Real output includes the monitor fader and Android device attenuation.
    # Keep quiet output windows down to -100 dBFS, never match reference silence.
    block_floor = width * 1e-10 if sink else power_floor
    for i in range(800, len(rec) - width - 800, width):
        block = rec[i:i + width]
        if block @ block < block_floor:
            rho.append(0.)
            continue
        cross = np.fft.irfft(spectrum * np.conj(np.fft.rfft(block, n=nfft)), n=nfft)[:len(energy)]
        scores = cross / (norms * np.linalg.norm(block))
        index = int(scores.argmax())
        rho.append(scores[index])
        if sink and scores[index] >= 0.6:
            delays.append(index - i)
        if scores[index] >= 0.7:
            gains.append(db(np.linalg.norm(block) / norms[index]))
    if not rho or max(rho) > 1.00001:
        raise ValueError('Pas de fenêtre exploitable ou corrélation hors limites')
    result = {'median': round(float(np.median(rho)), 3), 'best': round(float(max(rho)), 3),
              'gainDb': round(float(np.median(gains)), 2) if gains else None}
    if sink:
        # Count only peaks whose source position advances with playback
        # (range of offsets <= 150 ms). One isolated coincidence cannot pass.
        result['windows'] = len(rho)
        result['aligned'] = max((sum(d <= x <= d + 1200 for x in delays) for d in delays), default=0)
    return result


speech = reduce_rate(pcm(INPUT / 'speech.wav'))[:, 0]
strings = reduce_rate(pcm(INPUT / 'strings.ogg'))
video = reduce_rate(pcm(INPUT / 'friday.mp4'))
results, failures = {}, []


def check(condition, message):
    if not condition:
        failures.append(message)


def measure_output(name, rec=None):
    """The separate QEMU playback sink, never the one feeding the microphone."""
    label = name if rec is not None else name + '-live'
    path = OUT / f'{label}.raw'
    raw = np.fromfile(path, dtype='<i2').reshape(-1, 2) / 32768.
    if len(raw) < 2 * 48000:
        raise ValueError(f'{label}: sortie système trop courte')
    # Keep the untrimmed files and levels. Exclude only start/stop edges from
    # recognition (first 500 ms and last 250 ms, same for OFF and ON).
    centre = raw[24000:-12000]
    level = rms(centre)
    result = {'sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
              'seconds': round(len(raw) / 48000, 3), 'rms': rms(raw), 'centre': level,
              'peak': db(abs(raw).max(axis=0))}
    if name == 'monitor-off':
        check(max(level) < -95, f'{label}: signal malgré OFF ({level})')
        return result
    check(min(level) > -90, f'{label}: sortie silencieuse ({level})')
    output = reduce_rate(centre)

    def identify(side, source):
        return match(output[:, side], source, sink=True)

    def recognised(score):
        return score['best'] > 0.7 and score['aligned'] >= 3

    if rec is not None:
        result['pgm'] = [identify(i, rec[:, i]) for i in range(2)]
        check(all(map(recognised, result['pgm'])), f'{label}: sortie différente du REC L/R')
    if name in ['cam1', 'mix', 'stereo']:
        voice = [identify(i, speech) for i in range(2)]
        result['voice'] = voice
        check(recognised(voice[0]) and (name == 'stereo' or recognised(voice[1])),
              f'{label}: voix absente de la sortie')
    if name != 'cam1':
        # Each take restarts the player. No search over distant movements of
        # the orchestra to find unrelated, high-scoring notes.
        ref = video if name == 'video' else strings[:12 * 8000]
        music = [identify(i, ref.sum(axis=1) if name == 'stereo' else ref[:, i]) for i in range(2)]
        result['media'] = music
        check(recognised(music[1]) and (name == 'stereo' or recognised(music[0])),
              f'{label}: MEDIA absent de la sortie')
    if name == 'stereo':
        check(voice[0]['aligned'] > voice[1]['aligned'] and music[1]['aligned'] > music[0]['aligned'],
              'Sortie Android : séparation L/R non confirmée')
    return result


for name in ['cam1', 'video', 'audio', 'monitor-on', 'monitor-off', 'master50', 'mix', 'stereo']:
    path = OUT / f'{name}.webm'
    meta = json.loads(subprocess.check_output([os.getenv('FFPROBE', 'ffprobe'), '-v', 'error',
        '-show_entries', 'stream=codec_type,codec_name,channels,sample_rate:packet=stream_index,pts_time',
        '-of', 'json', path]))
    streams = meta['streams']
    audio, = [i for i, s in enumerate(streams) if s['codec_type'] == 'audio']
    check(len(streams) == 2 and streams[1 - audio]['codec_type'] == 'video', f'{name}: vidéo')
    track = streams[audio]
    check((track['codec_name'], track['channels'], track['sample_rate']) == ('opus', 2, '48000'), f'{name}: piste')
    times = [float(p['pts_time']) for p in meta['packets'] if p['stream_index'] == audio]
    pcm48 = pcm(path)
    check(len(pcm48) > 48000 and np.isfinite(pcm48).all(), f'{name}: PCM')
    gaps = np.diff(times)
    check(gaps.min() > 0, f'{name}: horodatage audio')
    result = {'sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
              'seconds': round(len(pcm48) / 48000, 3), 'rms': rms(pcm48),
              'peak': db(np.abs(pcm48).max(axis=0)), 'fullScale': int(np.sum(abs(pcm48) >= 1)),
              'audioPackets': len(times), 'duplicatePts': int(np.sum(gaps == 0)),
              'reversedPts': int(np.sum(gaps < 0)), 'minPacketGapMs': round(gaps.min() * 1000, 2),
              'maxPacketGapMs': round(gaps.max() * 1000, 2)}
    check(not result['fullScale'], f'{name}: pleine échelle')
    if name == 'video':
        film = match_film(path)
        result['film'] = film
        check(film['distinct'] >= 4 and film['matched'] >= 0.8 * film['frames'],
              'video: images du MP4 non confirmées dans REC')
    rec = reduce_rate(pcm48)
    if name in ['cam1', 'mix', 'stereo']:
        result['voice'] = match(rec[:, 0], speech)
        check(result['voice']['best'] > (0.5 if name == 'mix' else 0.65), f'{name}: voix non identifiée')
        if name == 'cam1':
            check(result['voice']['median'] > 0.55, 'CAM 1 : voix intermittente ou absente')
    if name == 'stereo':
        result['musicRight'] = match(rec[:, 1], strings.sum(axis=1))
        result['opposite'] = [match(rec[:, 1], speech)['median'], match(rec[:, 0], strings.sum(axis=1))['median']]
        check(result['voice']['median'] > result['opposite'][0] + 0.25, 'PAN voix à gauche non confirmé')
        check(result['musicRight']['median'] > max(0.7, result['opposite'][1] + 0.25), 'PAN orchestre à droite non confirmé')
    elif name != 'cam1':
        ref = video if name == 'video' else strings
        matches = [match(rec[:, i], ref[:, i]) for i in range(2)]
        result['media'] = matches
        check(min(m['median'] for m in matches) > (0.45 if name == 'mix' else 0.7), f'{name}: MEDIA non identifié')
        if name != 'mix':
            gain = -6.02 if name == 'master50' else 0
            check(all(m['gainDb'] is not None and abs(m['gainDb'] - gain) < 1 for m in matches), f'{name}: gain')
    if SESSION['mode'] == 'emulator':
        # Read the original MediaRecorder counters independently of the final
        # FFprobe check above. Neither a correction nor its absence implies success.
        clock = SESSION['recordings'][name].get('opusClock') or {}
        result['opusClock'] = clock
        check(clock.get('bypass') is False and clock.get('packets') == len(times), f'{name}: inventaire Opus')
        check(0 <= clock.get('maxShiftMs', -1) <= 30, f'{name}: décalage Opus absent ou excessif')
        result['sink'] = measure_output(name, rec)
        if name in ['cam1', 'audio', 'mix']:
            result['live'] = measure_output(name)
    print(f'::notice title=PCM {name}::{json.dumps(result)}', flush=True)
    results[name] = result

report = {'mode': SESSION['mode'], 'build': SESSION['build'], 'measurements': results, 'failures': failures}
(OUT / 'measurements.json').write_text(json.dumps(report, indent=2, ensure_ascii=False) + '\n')
if failures:
    print('::error title=Contrôles non validés::' + '; '.join(failures), flush=True)
    raise SystemExit(1)
