"""Keep the interrupted repetition separate. Never turn it into a complete take."""
from pathlib import Path
import csv
import json
import sys
from levels import pcm, centre, raw, levels
from packets import packets
from compare import stereo, APK_SHA, BUILD


def inspect(root, dest):
    dest.mkdir(parents=True, exist_ok=True)
    a=root/'android'
    s=json.loads((a/'session.json').read_text())
    assert s['build']==BUILD and (a/'installed.sha256').read_text().strip()==APK_SHA
    events=[json.loads(x) for x in (a/'events.jsonl').read_text().splitlines()]
    speech=pcm(root/'inputs/speech.wav',1)
    song=pcm(root/'inputs/strings.ogg')
    last=s['windows']['mix-after']
    stop=last['end']
    detail={'first':last['start'],'last':stop, 'songSeconds':len(song)/48000,
            'cameraLive':stop['camera']=='live', 'closed':s['recordings']['mix']['saved']['timestamp'],
            'errors':s['errors']+[e['message'] for e in events if e['level'] in ('error','fatal')],
            'tail':[[e['timestamp'],e['message']] for e in events[-6:]]}
    detail['endOfInput']=stop['mediaPaused'] and abs(stop['mediaTime']-len(song)/48000)<.05
    print('::notice title=Interruption::'+json.dumps(detail,ensure_ascii=False),flush=True)
    output={'stop':detail,'files':{},'captures':{}}
    with (dest/'paquets.csv').open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.writer(f,delimiter=';')
        w.writerow(['WebM','paquet','PTS ms','position','octets','empreinte contenu','RMS G','RMS D','crête G','crête D'])
        for name, rec in s['recordings'].items():
            file=a/(name+'.webm')
            if not file.exists():
                print('::notice title=Fichier non extrait::'+name)
                continue
            v=packets(file,rec['saved']['details'],w)
            x=pcm(file)
            v.update(levels(x))
            if name!='cam1':v['music']=stereo(x,song[:18*48000])
            if name!='media':v['voice']=stereo(x,speech)
            output['files'][name]=v
            print('::notice title=Reprise partielle '+name+'::'+json.dumps(v))
    for key,win in s['windows'].items():
        y=centre(raw(a/(key+'.raw')))
        stats=levels(y)
        if win['listening'] and 2 in win['strips'] and not key.startswith('tone-'):
            begin,end=[win[t]['mediaTime'] for t in ('start','end')]
            stats['music']=stereo(y,song[max(0,int((begin-2)*48000)):int((end+2)*48000)])
        if win['listening'] and 1 in win['strips'] and key!='cam1-no-stimulus':
            stats['voice']=stereo(y,raw(a/(key+'-feed.raw'),1))
        output['captures'][key]=stats
    (dest/'interruption.json').write_text(json.dumps(output,ensure_ascii=False,indent=2)+'\n')
    print('::notice title=Séquence partielle::'+json.dumps({k:[v['rms'],v['peak']] for k,v in output['captures'].items()}))
    if not detail['endOfInput'] or detail['errors']:
        raise RuntimeError('Ne pas imputer la pause à la durée du morceau')


if __name__=='__main__':
    inspect(*map(Path,sys.argv[1:]))
