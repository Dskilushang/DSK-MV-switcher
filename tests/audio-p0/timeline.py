"""Condense the independent measurements and linked journal IDs, without modifying the captures."""
from pathlib import Path
import csv
import json
import sys


def values(parts):
    return [str(v).replace('.', ',') if v is not None else '-inf' for v in parts]


def pair(entry, key):
    return values(entry[key]) if key in entry else ['', '']


def identified(entry, key):
    return '/'.join(str(x['aligned']) for x in entry[key]) if key in entry else ''


def meters(entry):
    return values([entry[side][key] for key in ['rmsDb', 'peakDb'] for side in ['left', 'right']])


def build(report):
    headings = ['Série','Essai','Début UTC','Fin UTC','REC','Écoute','Volume multimédia',
                'Sortie RMS G','Sortie RMS D','Sortie crête G','Sortie crête D',
                'Voix sortie (blocs G/D)','Musique sortie (blocs G/D)',
                'ID mesure','UTC mesure','Master RMS G','Master RMS D','Master crête G','Master crête D',
                'Retour Web RMS G','Retour Web RMS D','Retour Web crête G','Retour Web crête D',
                'Voix injectée RMS mono','Voix injectée crête mono','Fichier associé','Début prise UTC','Fermeture UTC',
                'Extrait : début (s)','Extrait : fin (s)','Extrait RMS G','Extrait RMS D','Extrait crête G','Extrait crête D',
                'Voix extrait (blocs G/D)','Musique extrait (blocs G/D)','Sortie : échantillons par canal à 48 kHz']
    records=[]
    for name in ['A', 'B']:
        r=json.loads((report/('Serie-'+name)/'resultats.json').read_text())
        for tag,w in sorted(r['phases'].items(),key=lambda item:item[1]['start']):
            clip=tag.split('-')[0]
            rec=r['rec'].get(clip) if tag not in ('cam1-no-stimulus','mix-final') else None
            part=w.get('segment',{})
            feed=w.get('feed')
            assert w['recording']==bool(part)
            cells=[name,tag,w['start'],w['end'],'ON' if w['recording'] else 'OFF','ON' if w['listening'] else 'OFF',
                   f"{w['volume']} sur {w['maxVolume']}",*pair(w,'rms'),*pair(w,'peak'),identified(w,'voice'),
                   identified(w,'music'),w['mid'],w['utc'],*meters(w['master']),*meters(w['web']),
                   *(values([feed['rms'][0],feed['peak'][0]]) if feed else ['','']),
                   *([clip+'.webm',rec['start'],rec['end']] if rec else ['','','']),
                   *pair(part,'interval'),*pair(part,'rms'),*pair(part,'peak'),
                   identified(part,'voice'),identified(part,'music'),w['samples']]
            assert len(headings)==len(cells)
            records.append(cells)
    assert len(records)==38
    dest=report/'03-Chronologie-REC-v05.csv'
    with dest.open('w',encoding='utf-8-sig',newline='') as stream:
        table=csv.writer(stream,delimiter=';')
        table.writerow(headings)
        table.writerows(records)


if __name__=='__main__':
    build(Path(sys.argv[1]))
