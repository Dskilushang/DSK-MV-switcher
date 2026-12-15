"""First-pass check: actual system samples vs log, before, during and after REC."""
from pathlib import Path
import hashlib
import json
import csv
import os
import sys
import subprocess as sp
import numpy as np


def levels(x):
    def db(v):
        return [round(float(20*np.log10(a)), 2) if a > 0 else None for a in v]
    assert len(x) and np.isfinite(x).all()
    return dict(samples=len(x), rms=db(np.sqrt(np.mean(x*x, axis=0))), peak=db(abs(x).max(axis=0)))


def pcm(p, channels=2):
    data = sp.check_output([os.getenv('FFMPEG', 'ffmpeg'), '-v', 'error', '-nostdin', '-xerror',
                            '-i', p, '-map', '0:a:0', '-ar', '48000', '-ac', str(channels), '-f', 'f32le', '-'])
    return np.frombuffer(data, '<f4').reshape(-1, channels).astype(float)


def raw(p, channels=2):
    return np.fromfile(p, dtype='<i2').reshape(-1, channels) / 32768.


def centre(x):
    assert len(x) > 4*48000
    return x[24000:-12000]


def digest(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


def main(out):
    session = json.loads((out / 'session.json').read_text())
    assert session['mode'] == 'emulator' and session['microphone'] == 'virtual'
    assert session['build'] == dict(buildCommit=os.environ['TESTED_COMMIT'], buildRun=os.environ['TESTED_RUN'])
    assert not session['errors']
    log = {e['id']: e for e in map(json.loads, (out / 'events.jsonl').read_text().splitlines())}
    results, problems = {}, []
    with (out / 'rms-peak.csv').open('w', encoding='utf-8-sig', newline='') as stream:
        table = csv.writer(stream, delimiter=';')
        table.writerow(['essai','début UTC invité','fin UTC invité','REC','écoute','CH','volume Android',
                        'Hz','échantillons/côté','RMS G','RMS D','crête G','crête D','id mesure','Master RMS G',
                        'Master RMS D','Master crête G','Master crête D','sortie Web RMS G','sortie Web RMS D',
                        'sortie Web crête G','sortie Web crête D','PGM actif'])
        for key, w in session['windows'].items():
            path = out/(key+'.raw')
            x = raw(path)
            y = levels(centre(x))
            vol = w['system']['music']
            result = dict(centre=y, full=levels(x), sha256=digest(path), volume=vol,
                          start=w['start']['utc'], end=w['end']['utc'], recording=w['recording'], listening=w['listening'])
            if 1 in w['strips']:
                result['feed'] = levels(centre(raw(out/(key+'-feed.raw'), 1)))
            results[key] = result
            for identifier in w['meterIds']:
                m = log[identifier]['details']
                def pair(k, s): return [m[k][side][s] for side in ('left','right')]
                table.writerow([key,result['start'],result['end'],int(w['recording']),int(w['listening']),
                                '+'.join(map(str,w['strips'])), f"{vol['value']}/{vol['max']}", 48000,y['samples'],
                                *y['rms'],*y['peak'],identifier,*pair('master','rmsDb'),*pair('master','peakDb'),
                                *pair('output','rmsDb'),*pair('output','peakDb'),m['output']['pgmTrack']['readyState']])
            result['meter'] = {k:m[k] for k in ('master','output','channels')}
            print(f'::notice title=Sortie {key}::{json.dumps(result, separators=(",", ":"))}')
            vals = [a if a is not None else -200 for a in y['rms']]
            if not w['listening'] and max(vals) >= -95: problems.append(key + ': OFF non silencieux')
            if w['listening'] and key != 'cam1-no-stimulus' and min(vals) <= -90: problems.append(key + ': ON sans signal')
    recordings = {}
    for name, rec in session['recordings'].items():
        path = out/(name+'.webm')
        result = dict(**levels(pcm(path)), sha256=digest(path), started=rec['started']['timestamp'], closed=rec['saved']['timestamp'])
        assert min(result['rms']) > -60
        recordings[name] = result
        print(f'::notice title=WebM {name}::{json.dumps(result)}')
    assert set(recordings) == {'cam1', 'media', 'mix', 'off'} and len(results) == 19
    (out/'levels.json').write_text(json.dumps(dict(windows=results, recordings=recordings, errors=problems), indent=2)+'\n')
    if problems:
        raise ValueError(problems)


if __name__ == '__main__':
    main(Path(sys.argv[1]))
