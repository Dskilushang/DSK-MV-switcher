"""Package readable tables and unchanged reference playback for mobile users."""
from pathlib import Path
import csv
import json
import sys
import wave
import subprocess as sp
import os
import shutil

root, original, report, listen = map(Path, sys.argv[1:])
listen.mkdir(parents=True,exist_ok=True)
result = json.loads((report/'resultats.json').read_text())
assert not result['meta']['errors']
with (report/'Niveaux-GD.csv').open('w',encoding='utf-8-sig',newline='') as f:
    w = csv.writer(f,delimiter=';')
    w.writerow(['origine','essai','signal','échantillons par canal à 48 kHz','RMS G ou mono','RMS D','crête G ou mono','crête D','nombre de canaux'])
    def save(run,case,part,m):
        n=len(m['rms'])
        def cells(a):return [(str(v).replace('.',',') if v is not None else '-inf') for v in m[a]] + ['']*(2-n)
        w.writerow([run,case,part,m['samples'],*cells('rms'),*cells('peak'),n])
    for case,x in result['refs'].items():save('Référence',case,'Fichier complet',x)
    for case,x in result['first'].items():
        for key,name in [('live','Avant REC'),('sink','Capture autour de REC')]:
            if key in x:
                save('Build v05',case,name+' · sortie centre',x[key]);save('Build v05',case,name+' · sortie entière',x[key]['untrimmed'])
        save('Build v05',case,'PGM décodé',x['rec'])
    for case,x in result['phases'].items():
        save('Contre-essai',case,'Sortie centre',x)
        if 'feed' in x: save('Contre-essai',case,'Voix injectée (entrée du banc)',x['feed'])
        if 'segment' in x: save('Contre-essai',case,'PGM entre repères, hors marges',x['segment'])
    for case,x in result['rec'].items(): save('Contre-essai',case,'PGM décodé',x)

# No normalization. Decoded PGM is different from the independent host tap.
ffmpeg = [os.getenv('FFMPEG','ffmpeg'),'-nostdin','-v','error','-xerror','-y','-i']
for source,name in [('cam1','01-Voix'),('audio','02-Orchestre'),('mix','03-Voix-et-orchestre')]:
    sp.run(ffmpeg+[original/'android'/(source+'.webm'),'-map','0:a:0','-map_metadata','-1','-c:a','pcm_s16le',listen/(name+'-REC-initial.wav')],check=True)
sp.run(ffmpeg+[root/'android'/'off.webm','-map','0:a:0','-map_metadata','-1','-c:a','pcm_s16le',listen/'04-REC-avec-ecoute-OFF.wav'],check=True)
sp.run(ffmpeg+[root/'inputs'/'strings.ogg','-t','30','-map','0:a:0','-map_metadata','-1','-c:a','aac','-b:a','160k',listen/'05-Temoin-MEDIA-30s.m4a'],check=True)
for f in listen.glob('*.wav'):
    with wave.open(str(f)) as stream:
        assert stream.getframerate()==48000 and stream.getnchannels()==2 and stream.getsampwidth()==2
        expected=result['rec']['off'] if f.name.startswith('04') else result['first'][['cam1','audio','mix'][int(f.name[:2])-1]]['rec']
        assert stream.getnframes()==expected['samples']
for folder in [listen,report]:
    (folder/'Credits.md').write_text((root/'protocol/SOURCES.md').read_text().split('## Lecture des résultats')[0]+'''
Ces extraits sont utilisés pour des essais de mixage et de lecture. Les pistes Opus sont décodées en WAV stéréo 16 bits sans normalisation. Le témoin MEDIA de 30 secondes est une conversion en AAC de l’enregistrement de l’orchestre.
''')
(listen/'Lire-moi.txt').write_text('''DSK-MV · Écoutes de référence et témoin pour MEDIA

Commencer à faible volume. Ces WAV sont les enregistrements PGM décodés. Ce ne sont PAS les sorties de l’émulateur à environ −68 dBFS. Ne pas monter le volume à fond pour compenser cet écart.
01–03 : CAM 1 (micro virtuel), MEDIA, puis le mélange depuis les 3 WebM du build 49558840847.
04 et 06 : prises off.webm des séries A et B, CAM 1 et MEDIA conservés, écoute locale coupée avant, pendant et après REC. Les deux sources sont présentes dans le fichier.
05 : témoin audio à copier sur le téléphone et à ouvrir avec MEDIA (CH2). Ce n’est pas le fichier de l’utilisateur.
Aucun enregistrement du téléphone. Voir Credits.md pour les sources et licences.
''')
for name in ['events.jsonl','session.json','rms-peak.csv','web-audio.json','levels.json','installed.sha256','webview.txt','virtual.pa']:
    dest=report/'Journaux'/name
    dest.parent.mkdir(exist_ok=True);shutil.copyfile(root/'android'/name,dest)
for name in ('base','low','back'):
    leaf='flinger-'+name+'.txt'
    shutil.copyfile(root/'android'/leaf,report/'Journaux'/leaf)
shutil.copytree(root/'proof',report/'proof',dirs_exist_ok=True)
