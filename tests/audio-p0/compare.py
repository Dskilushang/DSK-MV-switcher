"""Second runner: compare the three downloaded archives without modifying the PCM."""
from datetime import datetime

import json
import math
import os
from pathlib import Path
import subprocess
import sys

import numpy as np

from levels import levels, pcm, raw, centre, digest


RATE = 48000
BUILD = {'buildRun': '49558840847', 'buildCommit': 'b7a60ea7438f24f91286b0a2292bd2924ffb850a'}
APK_SHA = '8f59d678b41eae5e25f58020db3ca452549ffc57c1e12074ddf9d11ff98c3490'


def data(path):
    return json.loads(path.read_text())


def note(key, obj):
    print(f'::notice title={key}::{json.dumps(obj, ensure_ascii=False, separators=(",", ":"))}', flush=True)


def seconds(ts, start):
    return (datetime.fromisoformat(ts.replace('Z', '+00:00')) - datetime.fromisoformat(start.replace('Z', '+00:00'))).total_seconds()


def identify(sample, reference):
    """Normalized cross-correlation; 80 ms, 8 kHz for identification only.

    As in the initial bench, require a *sequence* of matching time offsets,
    not a single peak. Exclude near-silent blocks before normalizing. The
    reference is not scaled to emulate an expected channel/master level.
    """
    def to_8k(x):
        return x[:len(x)//6*6].reshape(-1, 6).mean(axis=1)
    x, ref = to_8k(sample), to_8k(reference)
    n = 640
    fft_size = 1 << (len(ref) + n - 1).bit_length()
    spectrum = np.fft.rfft(ref, n=fft_size)
    energy = np.cumsum(np.r_[0., ref*ref])
    power = energy[n:] - energy[:-n]
    denominator = np.sqrt(np.where(power > n*1e-8, power, np.inf))
    offsets, gains = [], []
    best = 0.
    starts = range(800, len(x) - n - 800, n)
    for i in starts:
        block = x[i:i+n]
        norm = np.linalg.norm(block)
        if norm**2 < n*1e-10:
            continue
        prod = spectrum*np.conjugate(np.fft.rfft(block, n=fft_size))
        score = np.fft.irfft(prod, n=fft_size)[:len(denominator)] / (norm*denominator)
        k = int(score.argmax())
        best = max(best, float(score[k]))
        if score[k] >= .60:
            offsets.append(k - i)
        if score[k] >= .70:
            gains.append(20*math.log10(norm/denominator[k]))
    aligned = max((sum(t <= lag <= t+1200 for lag in offsets) for t in offsets), default=0)
    assert 0 <= best <= 1.00001
    return {'best':round(best, 4), 'aligned':aligned, 'blocks':len(starts), 'identified':best>.70 and aligned>=3,
            'gain':round(float(np.median(gains)), 2) if gains else None}


def stereo(x, ref):
    return [identify(x[:, i], ref[:, i % ref.shape[1]]) for i in (0, 1)]


def track_info(path, frames):
    meta = json.loads(subprocess.check_output([os.getenv('FFPROBE', 'ffprobe'), '-v','error', '-select_streams','a',
        '-show_entries','stream=codec_name,channels,sample_rate:frame=nb_samples,pts_time', '-of','json',path]))
    track, = meta['streams']
    assert track['channels']==2 and track['sample_rate']=='48000' and track['codec_name']=='opus'
    at = np.array([float(v['pts_time']) for v in meta['frames']])
    indices = np.cumsum([0] + [int(v['nb_samples']) for v in meta['frames']])
    assert indices[-1] == len(frames)
    at -= at[0]
    return at, indices


def slice_rec(rec, timing, record, window):
    # Keep full Opus frames inside the indicated phase, leaving one second
    # on each side for the independent clocks. Not a sample-accurate sync claim.
    start = record['started']['timestamp']
    a = seconds(window['start']['utc'], start)+1
    b = seconds(window['end']['utc'], start)-1
    at, indices = timing
    inside = np.where((at>=a) & (at + np.diff(indices)/RATE <= b))[0]
    begin, end = indices[inside[0]], indices[inside[-1]+1]
    assert end-begin >= 2*RATE
    return rec[begin:end], [round(float(at[inside[0]]),3), round(float(at[inside[-1]] + (end-indices[inside[-1]])/RATE),3)]


def original(path, speech, music):
    res = {}
    for env in ('browser','android'):
        old = data(path/env/'measurements.json')
        session = data(path/env/'session.json')
        assert old['build'] == session['build'] == BUILD and not old['failures'] and not session['errors']
        assert len(old['measurements']) == len(session['recordings']) == 8
        for name, measured in old['measurements'].items():
            webm = path/env/(name+'.webm')
            assert digest(webm)==measured['sha256']
            pgm = pcm(webm)
            m = levels(pgm)
            assert not any(measured[k] for k in ['fullScale','duplicatePts','reversedPts'])
            for key in ('rms','peak'):
                assert np.allclose(m[key],measured[key],atol=.02)
            probe = session['recordings'][name]
            if env=='browser':
                assert probe['tap']['targets']==1 and probe['tap']['sameTrack']
                continue
            gain = probe['output']['gain']
            assert probe['output']['limiter']=='worklet' and probe['output']['pgmTrack']['readyState']=='live'
            dest = res[name] = dict(rec=m, master=probe['master'], output=probe['output'], volume=probe['system']['music'])
            for kind, suffix in [('sink','.raw'), ('live','-live.raw')]:
                if kind not in measured:
                    continue
                source = path/env/(name+suffix)
                assert digest(source)==measured[kind]['sha256']
                x = raw(source)
                common = x[24000:-12000]
                values = levels(common)
                assert values['rms']==measured[kind]['centre'] and levels(x)['peak']==measured[kind]['peak']
                dest[kind] = dict(**values, untrimmed=levels(x))
                if kind=='sink' and name in ('cam1','audio','mix'):
                    scores = stereo(common, pgm)
                    assert all(i['identified'] for i in scores)
                    assert np.allclose([i['gain'] for i in scores], [i['gainDb'] for i in measured[kind]['pgm']],atol=.03)
                    dest.update(matches=scores, returnDb=round(20*math.log10(gain),2))
                    for label, ref in [('speech',speech),('strings',music[:12*RATE])]:
                        if (name,label) not in [('cam1','strings'),('audio','speech')]:
                            dest[label]=stereo(common,ref)
                            assert all(i['identified'] for i in dest[label])
    return res


def verify(raw_dir, initial, out):
    out.mkdir(exist_ok=True, parents=True)
    android = raw_dir/'android'
    speech = pcm(raw_dir/'inputs/speech.wav',1)
    music = pcm(raw_dir/'inputs/strings.ogg')
    refs = dict(speech=levels(speech), media=levels(music), tone=levels(pcm(raw_dir/'inputs/tone.wav')))
    assert digest(raw_dir/'inputs/strings.ogg')=='8e93ff0182a93168b15346c497b164cb49d2a97bf1e987a1149ea579e914532e'
    first = original(initial, speech, music)
    note('Références', refs)
    for name in ('cam1','audio','mix'):
        note('Original '+name, first[name])
    log = {e['id']:e for e in map(json.loads,(android/'events.jsonl').read_text().splitlines())}
    d = data(android/'session.json')
    initial_analysis = data(android/'levels.json')
    assert (android/'installed.sha256').read_text().strip()==APK_SHA
    assert d['build']==BUILD and not initial_analysis['errors'] and not d['errors']
    assert len({w['system']['pid'] for w in d['windows'].values()})==1
    assert d['camera']['state']=='live' and d['camera']['enabled']
    assert len([e for e in log.values() if e['message']=='Capture microphone obtenue'])==1
    failed=[]
    def check(ok, name):
        if not ok: failed.append(name)
    def correlate(title,x,ref):
        scores = stereo(x,ref)
        check(all(i['identified'] for i in scores), title)
        return scores
    check(d.get('graph',{}).get('acyclic') and d['graph']['microphone']==1 and d['graph']['output']==d['graph']['pgm']==1, 'graphe')
    readings, audio, files = {}, {}, {}
    for name, rec in d['recordings'].items():
        path = android/(name+'.webm')
        x = pcm(path)
        t = track_info(path, x)
        audio[name] = (x,t)
        assert digest(path)==initial_analysis['recordings'][name]['sha256'] and levels(x)['rms']==initial_analysis['recordings'][name]['rms']
        info=files[name]=dict(**levels(x), packets=len(t[0]), nonIncreasing=int((np.diff(t[0])<=0).sum()),
                              fullScale=int(np.sum(abs(x)>=1)), start=rec['started']['timestamp'], end=rec['saved']['timestamp'])
        for k in ('started','requested','saved'):
            assert log[rec[k]['id']]==rec[k]
        assert rec['saved']['details']['saved'] and rec['saved']['details']['audioTrackCount']==1
        assert path.stat().st_size==rec['saved']['details']['bytes']
        if name!='media':
            info['voice']=correlate('REC '+name+' voix', x, speech)
        if name!='cam1':
            upto = int((d['windows'][name+'-after']['start']['mediaTime']+2)*RATE)
            info['music']=correlate('REC '+name+' MEDIA', x, music[:upto])
        note('Décodage '+name,info)
    for key, w in d['windows'].items():
        path = android/(key+'.raw')
        y = centre(raw(path))
        base = initial_analysis['windows'][key]
        assert digest(path)==base['sha256'] and levels(y)==base['centre']
        m = base['meter']
        r = readings[key] = dict(**levels(y), start=w['start']['utc'], end=w['end']['utc'], listening=w['listening'],
            recording=w['recording'], volume=w['system']['music']['value'], maxVolume=w['system']['music']['max'], ids=w['meterIds'],
            mid=w['meterIds'][-1], utc=log[w['meterIds'][-1]]['timestamp'], master=m['master'],
            web={k:m['output'][k] for k in ('left','right')})
        for mid in w['meterIds']:
            assert r['start']<=log[mid]['timestamp']<=r['end']
            meter=log[mid]['details']
            assert meter['recording']==w['recording'] and meter['output']['enabled']==w['listening']
            assert meter['output']['pgmTrack']=={'readyState':'live','muted':False,'enabled':True}
            assert np.isclose(meter['output']['gain'], .18 if w['listening'] else 0)
            if not w['listening']:
                assert all(meter['output'][side][k]==-120 for side in ('left','right') for k in ('rmsDb','peakDb'))
                check(max(meter['master'][side]['rmsDb'] for side in ('left','right')) > -70,key+' master')
        if key.startswith('tone-'):
            fundamental = []
            for i, frequency in enumerate((997,1499)):
                f = int(np.argmax(abs(np.fft.rfft(y[:,i])))*RATE/len(y)+.5)
                check(abs(f-frequency) <= 5, key+' fréquence')
                fundamental.append(f)
            r['frequency']=fundamental
        elif key=='cam1-no-stimulus':
            r['feed']=levels(centre(raw(android/(key+'-feed.raw'),1)))
            r['voice']=stereo(y,speech)
            check(all(a is None or a < -80 for a in r['feed']['rms']), 'injection de silence')
            check(not any(v['identified'] for v in r['voice']), 'voix après coupure du signal')
        else:
            take = key.split('-')[0]
            if take=='media' or take=='mix' or take=='off':
                a, b = (w['start']['mediaTime']-2, w['end']['mediaTime']+2)
                passage = music[max(0, int(a*RATE)):int(b*RATE)]
            if 1 in w['strips']:
                feed = raw(android/(key+'-feed.raw'),1)
                r['feed']=levels(centre(feed))
                if w['listening']: r['voice']=correlate(key+' voix en sortie',y,feed)
            if 2 in w['strips'] and w['listening']:
                r['music']=correlate(key+' MEDIA en sortie',y,passage)
            if w['recording']:
                rec, timing = audio[take]
                frames, interval = slice_rec(rec, timing, d['recordings'][take], w)
                r['segment'] = dict(**levels(frames), interval=interval)
                if 1 in w['strips']:
                    r['segment']['voice']=correlate(key+' voix dans la prise', frames, speech)
                if 2 in w['strips']:
                    r['segment']['music']=correlate(key+' MEDIA dans la prise', frames, passage)
                if w['listening']: r['pgm']=correlate(key+' PGM', y, rec)
            if key.endswith('-before'):
                assert r['end'] < files[take]['start']
            if key.endswith('-after'):
                assert r['start'] >= files[take]['end']
        note('Contrôle '+key,r)
    commands = [e for e in log.values() if e['message']=='Commande de monitoring locale']
    changes = [dict(id=e['id'], utc=e['timestamp'], enabled=e['details']['enabled']) for e in commands]
    assert [e['enabled'] for e in changes if files['mix']['start'] < e['utc'] < files['mix']['end']]==[False,True]
    assert changes[-2]['enabled']==False and changes[-2]['utc']<readings['off-before']['start']<files['off']['start']
    assert changes[-1]['utc']>readings['off-after']['end']>=files['off']['end']
    assert readings['tone-base']['volume']==readings['tone-back']['volume']
    for tag in ('base','low','back'):
        text=(android/('flinger-'+tag+'.txt')).read_text().splitlines()
        note('AudioFlinger '+tag,'\n'.join(s.strip() for s in text if 'dB' in s or ('-' in s and '  ' in s))[:3200])
    meta = dict(graph=d.get('graph'), mic=d['camera'], changes=changes,
                view=(android/'webview.txt').read_text().strip(), errors=failed, windows=len(readings), events=len(log))
    note('Bilan',meta)
    report = dict(first=first, refs=refs, meta=meta, phases=readings, rec=files)
    (out/'resultats.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
    if failed:
        raise ValueError(failed)


if __name__=='__main__':
    verify(*map(Path,sys.argv[1:]))
