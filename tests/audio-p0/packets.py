"""Read the unmodified files, and separate timestamp collisions from duplicate audio."""
import csv
import json
import os
from pathlib import Path
import subprocess
import sys
from levels import levels, pcm, digest


def packets(file, saved, writer):
    metadata = json.loads(subprocess.check_output([os.getenv('FFPROBE','ffprobe'),'-v','error',
        '-select_streams','a:0','-show_packets','-show_data_hash','sha256','-show_entries',
        'packet=pts_time,duration_time,size,pos,data_hash','-of','json',file]))['packets']
    x = pcm(file)
    clock = saved['opusClock']
    assert clock['packets']==len(metadata) and len(x)==2880*len(metadata)
    result = {'count':len(metadata), 'clock':clock, 'same':0, 'earlier':0, 'collisions':[],
              'sha256':digest(file), 'samples':len(x)}
    previous = None
    for i, row in enumerate(metadata):
        stamp = round(float(row['pts_time'])*1000)
        audio = levels(x[2880*i:2880*(i+1)])
        assert row['data_hash'].startswith('SHA256:')
        writer.writerow([file.stem,i+1,stamp,int(row['pos']),row['size'],row['data_hash'],*audio['rms'],*audio['peak']])
        if previous is not None and stamp <= previous:
            result['same' if previous==stamp else 'earlier']+=1
            result['collisions'].append(dict(pair=[i,i+1], ms=[previous,stamp],
                distinct=row['data_hash']!=metadata[i-1]['data_hash'], previousRMS=levels(x[2880*(i-1):2880*i])['rms'],rms=audio['rms']))
        previous = stamp
    return result


def run(folder, out, label):
    out.mkdir(exist_ok=True, parents=True)
    analysis = {}
    session = json.loads((folder/'android/session.json').read_text())
    with (out/('Opus-'+label+'.csv')).open('w', encoding='utf-8-sig', newline='') as stream:
        table=csv.writer(stream,delimiter=';')
        table.writerow(['WebM','paquet','PTS ms','position','octets','empreinte contenu','RMS G','RMS D','crête G','crête D'])
        for name, rec in session['recordings'].items():
            analysis[name]=packets(folder/'android'/(name+'.webm'),rec['saved']['details'],table)
    (out/('Opus-'+label+'.json')).write_text(json.dumps(analysis,indent=2)+'\n')
    print(f'::notice title=Opus {label}::'+json.dumps(analysis, separators=(',',':')))
    if any(v['collisions'] for v in analysis.values()):
        print('::warning title=Horloge à examiner::PTS non strictement croissants dans '+label+'. Le succès de publication ne certifie pas l’horodatage.')


if __name__=='__main__':
    run(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3])
