"""Print only the recomputed CI results. No handset diagnostics or local paths."""
import json
import os
from pathlib import Path
import sys
import re

out = Path(sys.argv[1])
dir_a = out/'Serie-A'
dir_b = out/'Serie-B'
d = json.loads((dir_a/'resultats.json').read_text())
rep = json.loads((dir_b/'resultats.json').read_text())
assert d['refs'] == rep['refs'] and d['first'] == rep['first']
for run_result in (d,rep):
    assert not run_result['meta']['errors']
    assert run_result['meta']['windows'] == len(run_result['phases']) == 19
    assert run_result['meta']['mic']==dict(state='live', enabled=True, rate=48000, channels=1)
    g = run_result['meta']['graph']
    assert g['acyclic'] and g['microphone']==g['pgm']==g['output']==1 and g['separateMonitorGain']
    assert len(run_result['rec']) == 4
    assert all(t['fullScale']==0 for t in run_result['rec'].values())

base, ref, p, rec, meta = (d[k] for k in ('first','refs','phases','rec','meta'))
project = 'https://github.com/Dskilushang/DSK-MV-switcher'
original_id = '49558840847'
run = project + '/actions/runs/' + original_id
bench = os.environ['BENCH_RUN']
second = os.environ['REPEAT_RUN']
again = project + '/actions/runs/' + second
sound = os.environ['SOUNDS_URL']
traces = os.environ['ALL_URL']
for url in (sound,traces):
    assert re.fullmatch(re.escape(project)+r'/actions/runs/\d+/artifacts/\d+', url)

retest = project + '/actions/runs/' + bench
raw_zip = retest + '/artifacts/' + os.environ['BENCH_ID']
apk = run+'/artifacts/16888229047'
fix = '712d16b9649fbf8faa50bf8ff0c39d5ee6d42526'
compiled = 'b7a60ea7438f24f91286b0a2292bd2924ffb850a'
sha = '8f59d678b41eae5e25f58020db3ca452549ffc57c1e12074ddf9d11ff98c3490'
compare = project + '/compare/' + fix + '...' + compiled
proof = project + '/attestations/81650234'
script = project + '/blob/' + os.environ['BENCH_SHA'] + '/tests/audio-p0/phases.mjs'


def f(n, prec=2):
    return '−∞' if n is None else f'{n:.{prec}f}'.replace('.',',').replace('-','−')


def pair(nums, prec=2):
    return ' / '.join(f(n,prec) for n in nums)


def meters(o):
    return pair([o[side]['rmsDb'] for side in ('left','right')],1)


def table(headers, rows, css='', groups=(), cut=()):
    head = ''.join(f'<th>{s}</th>' for s in headers)
    body = ''
    for i, row in enumerate(rows):
        style = 'group' if i in groups else 'cut' if i in cut else ''
        body += f'<tr class="{style}">'+''.join(f'<td>{v}</td>' for v in row)+'</tr>'
    return f'<div class="grid"><table class="{css}"><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table></div>'


def links(*vals):
    return '<div class="links">'+''.join(f'<a href="{a}">{b}</a>' for a,b in vals)+'</div>'


def route(*vals):
    return '<div class="route">'+''.join(f'<div><b>{a}</b><strong>{b}</strong>{c}</div>' for a,b,c in vals)+'</div>'


def steps(*vals):
    return ''.join(f'<div class="step"><span>{i:02d}</span><p><b>{a}</b> {b}</p></div>' for i,(a,b) in enumerate(vals,1))


def sample_levels(label, entry):
    return [label,pair(entry['rms']),pair(entry['peak']),f(entry['samples']/48000,3)+' s']


def score(a, k):
    if k not in a: return '—'
    l, r = a[k]
    return f'{l["aligned"]} / {r["aligned"]}'


articles = []
logo = ''.join(f'<i style="height:{h}px"></i>' for h in [9,21,31,16,26,12])

def page(label, title, lead, content):
    first=len(articles)<2
    n = len(articles)+1 if first else len(articles)-1
    group = 'APK & NIVEAUX' if first else 'CONTRÔLE ANDROID'
    campaign = 'Build '+original_id if first else ('Série A '+bench if n<4 else 'Séries A et B')
    articles.append(f'''<article><header><div class="brand"><span class="logo">{logo}</span>DSK-MV</div>
      <div class="badge">{group} · v05</div></header><section><div class="label">{label}</div>
      <h1>{title}</h1><p class="lead">{lead}</p>{content}</section><footer>
      <span><b>Audio P0</b>　/　{campaign}　·　APK b7a60ea7438f</span><span>{n:02d}　/　{2 if first else 5:02d}</span>
      </footer></article>''')


labels = {'cam1':'Voix · CH1','audio':'MEDIA · CH2','mix':'Voix + MEDIA'}

page('01　/　Provenance vérifiée','Le correctif est bien dans l’APK testé',
     'Le correctif est le parent direct du commit compilé. Seul le traitement des erreurs dans GitHub Actions diffère. La commande Gradle et le code audio sont identiques.',f'''
<div class="box dark"><b>Le build {original_id} a produit l’APK.</b> Les contrôles {bench} et {second} réutilisent ce fichier sans recompilation. L’APK relu sur chaque émulateur après installation est identique, octet par octet.</div>
<h2>Comparaison Git</h2>
<div class="box small">
<div class="key"><b>Correctif</b><a href="{project}/commit/{fix}"><code>{fix}</code></a></div>
<div class="key"><b>Compilation</b><a href="{project}/commit/{compiled}"><code>{compiled}</code></a></div>
<div class="key"><b>Seul écart</b>.github/workflows/build-apk.yml　·　7 ajouts, 1 retrait</div></div>
<p class="sub">Git confirme un seul commit d’écart et des arbres <b>src</b>, <b>native</b> et <b>tests</b> identiques. Les journaux contiennent le diff complet (<b>proof/unique.diff</b>) et les identifiants des arbres (<b>proof/check.log</b>).</p>
<h2>Binaire et contrôles indépendants</h2>
{table(['Point contrôlé','Constat'],[
('Installation séparée','DSK-MV Audio P0 v05 · com.dskmv.app.audiop0v05 · code 5. APK de test signé, 3 907 787 octets.'),
('Signature','Signature Android contrôlée avec apksigner. Attestation GitHub du fichier APK vérifiée pour le commit et le workflow exacts.'),
('Reçu embarqué','Les 39 empreintes source du reçu correspondent aux objets Git du build. Les 3 ressources web correspondent à celles de l’APK.'),
('Contrôle audio','8 WebM Android et 8 WebM Chrome du premier essai redécodés. Deux nouvelles séries de quatre prises sur Android.')], 'text')}
<div class="box good"><b>SHA-256 de l’APK après extraction du ZIP</b><br><code>{sha}</code></div>
{links((apk,'APK dans son ZIP'),(compare,'Comparer sur GitHub'),(proof,'Attestation'),(run+'/artifacts/16888253968','Compilation'))}
<p class="sub">Sur téléphone, ouvrir les liens dans un navigateur connecté à GitHub, télécharger l’archive, puis l’extraire. Si un lien direct échoue, ouvrir les <a href="{run}">artefacts du build</a>. Les fichiers GitHub Actions ont une durée de conservation limitée.</p>
<div class="box warn"><b>Validation physique en attente.</b> Android 14 émulé, WebView 113, micro virtuel et voix enregistrée. Le banc ne teste ni le casque ni le haut-parleur du Z2453.</div>
''')

old = []
for key,name in labels.items():
    a=base[key]
    old.append([name,pair(a['rec']['rms']),pair(a['rec']['peak']),pair(a['sink']['rms']),pair(a['sink']['peak'])])
measures = []
for k,label in labels.items():
    a=base[k]
    diff=[v['gain'] for v in a['matches']]
    measures.append([label,pair(a['master'],1),meters(a['output']), pair(diff), pair([n-a['returnDb'] for n in diff])])
page('02　/　Niveaux du build initial','Que représentent les −68 dBFS ?',
     'C’est le niveau numérique de la sortie de l’émulateur, après le réglage d’écoute et le système. Ce n’est ni le niveau du Master, ni le volume acoustique du téléphone.',f'''
<h2>Références d’entrée</h2>
{table(['Fichier complet','RMS','Crête','Durée'],[sample_levels('Voix · WAV mono',ref['speech']),sample_levels('Orchestre · Ogg stéréo',ref['media'])])}
<p class="sub">PCM à 48 kHz. Voix mesurée après préparation (amplitude ×0,5), en mono. Le mixage utilise ces deux sources indépendantes. Sa référence commune est le PGM enregistré, pas une somme théorique.</p>
<h2>Référence PGM et sortie Android autour de REC</h2>
{table(['Essai','PGM RMS','PGM crête','Sortie RMS','Sortie crête'],old,'focus')}
<p class="sub">dBFS G / D. Même fenêtre pour le RMS et la crête d’échantillon. PGM : Opus décodé entier. Sortie : fenêtre autour de REC, hors 500 ms au début et 250 ms à la fin. Durées distinctes.</p>
<h2>De la sortie du mixeur au périphérique virtuel</h2>
{table(['Essai','Master¹','Écoute¹','Écart total²','Après écoute²'],measures)}
<p class="sub">¹ Instantanés RMS en dBFS sur 2 048 échantillons.　² Écarts en dB : médiane des rapports de niveau sur les blocs de 80 ms corrélés au PGM à 0,70 ou plus, et non soustraction de moyennes globales.</p>
<div class="box dark"><b>18 % d’amplitude = −14,89 dB.</b> Sur les −47,5 dB mesurés, la régie applique 20 log₁₀(0,18). L’écart restant est voisin de −32,6 dB. Voir le test à niveau constant du second rapport.</div>
<h2>Sortie avant le démarrage de REC</h2>
{table(['Écoute ON','RMS G / D','Crête G / D','Fenêtre'],[sample_levels(labels[k],base[k]['live']) for k in labels],'tight')}
<p class="sub">Le <a href="{run}/artifacts/16889096887">banc initial</a> n’isolait pas l’après-REC. Les séries A et B la mesurent après sauvegarde.</p>
''')
# Report B: only the supplementary captures, never infer an after-period from a recorder tail.
status = project+'/actions/runs/49651485145'
engine = project+'/blob/'+compiled+'/src/audio/AudioEngine.ts#L105-L125'
rows=[]
for item,label in [('cam1','Voix'),('media','MEDIA'),('mix','Ensemble')]:
    for suffix,caption in [('before','avant'),('during','pendant'),('after','après')]:
        a=p[item+'-'+suffix]
        rows.append([label+' · '+caption,a['mid'],a['start'][11:19],pair(a['rms']),pair(a['peak']),score(a,'voice'),score(a,'music')])
cut=p['cam1-no-stimulus']
start=p['mix-after']['start'][11:23]
end=rec['mix']['end'][11:23]
g=meta['graph']
assert g['acyclic'] and g['separateMonitorGain'] and meta['mic']['state']=='live'
page('01　/　Série A · écoute ON','La sortie fonctionne aussi hors REC',
     'CAM 1 reste active pendant les essais de mixage. Le banc retrouve la voix et la musique des deux côtés de la sortie avant, pendant et après REC.', f'''
<h2>Sortie de l’émulateur · capture indépendante de REC</h2>
{table(['Sources · REC','ID','UTC','RMS G / D','Crête G / D','Voix¹','Musique¹'],rows,'tight',groups=(3,6))}
<p class="sub">dBFS. UTC : début du contrôle. ID : mesure dans events.jsonl. « Ensemble · pendant » correspond à la première partie de la prise, avant la coupure volontaire de l’écoute. Horaires précis dans les CSV.</p>
<p class="sub">¹ Blocs reconnus G / D. Tiret : source non demandée. Critère : au moins trois blocs de 80 ms de corrélation ≥ 0,60 avec décalages groupés sur 150 ms ; maximum supérieur à 0,70.</p>
<div class="box good"><b>Mixage.</b> MediaStore confirme la fermeture à {end.replace('.',',')} UTC. Nouvelle capture à {start.replace('.',',')}, sans relancer CAM 1, la lecture ou REC.</div>
<h2>Micro actif, sans boucle numérique observée</h2>
<p>Une seule capture micro mono à 48 kHz. L’écoute a été activée après la connexion de CH1. Le contexte audio est actif, le limiteur AudioWorklet fonctionne. Les événements Web Audio de la WebView décrivent {g['nodes']} nœuds et {g['connections']} connexions au fil des essais : aucun cycle, une seule destination locale et un départ PGM distinct.</p>
<p>Le micro reçoit le bus <b>voix.monitor</b>. La sortie est lue sur <b>regie.monitor</b>, sans renvoi vers l’entrée. Quand le banc interrompt uniquement la voix injectée, avec CH1 et Écoute ON, le retour tombe à <b>{pair(cut['rms'])} dBFS</b>. Aucun bloc de voix n’y est reconnu.</p>
<div class="box warn"><b>Limite physique.</b> Un microphone placé près d’un haut-parleur peut capter le son émis. L’absence de boucle numérique n’exclut pas ce risque. Commencer au casque.</div>
{links((raw_zip,'Télécharger la série A'),(status,'ZIP revérifié'),(script,'Protocole'),(engine,'Code du retour'))}
''')

switches=[]
for k,tag in [('mix-during','ON'),('mix-during-off','OFF'),('mix-during-resumed','ON repris')]:
    a=p[k]; interval=a['segment']['interval']
    switches.append([tag,meters(a['master']),pair(a['rms']),pair(a['segment']['rms']),f(interval[0])+'–'+f(interval[1])+' s'])
owned=[]
for k,label in [('media','MEDIA'),('cam1','CAM 1'),('mix','Mix · ON/OFF/ON'),('off','Mix · toujours OFF')]:
    a=rec[k]; owned.append([label,f(a['samples']/48000)+' s',pair(a['rms']),pair(a['peak']),score(a,'voice'),score(a,'music')])
sequence=p['mix-during-off']
page('02　/　Série A · commande d’écoute','Écoute OFF ne coupe pas le PGM',
     f'Une prise de {f(rec["mix"]["samples"]/48000)} s documente le passage ON → OFF → ON. La suivante vérifie le mixage avec l’écoute coupée du début à la fin.', f'''
<h2>Une seule prise, trois états d’écoute</h2>
{table(['Écoute','Master RMS¹','Sortie RMS','REC RMS²','Fenêtre REC'],switches,'',cut=(1,))}
<p class="sub">¹ Instantané du Master.　² Trames du WebM sélectionnées selon les horodatages, avec 1 s de marge à chaque bord. Pas de synchronisation à l’échantillon près. Niveaux en dBFS G / D.</p>
<div class="box dark"><b>Pendant OFF, seule l’écoute est coupée.</b> Dans le même WebM, le banc reconnaît encore {score(sequence['segment'],'voice')} blocs de voix et {score(sequence['segment'],'music')} blocs de musique, à gauche / droite.</div>
<h2>Deuxième prise : écoute coupée du début à la fin</h2>
<p>L’écoute reste sur OFF avant, pendant et après <b>off.webm</b>. Le gain de retour est à zéro, le Master à 100 %. La piste PGM reste active et non muette.</p>
{table(['Phase · OFF','ID','Master RMS','Retour Web','Sortie système RMS'],[[label,p[k]['mid'],meters(p[k]['master']),meters(p[k]['web']),pair(p[k]['rms'])] for k,label in [('off-before','Avant'),('off-during','Pendant'),('off-after','Après')]],'tight')}
<p class="sub">−120 : code de silence du journal. −∞ : fenêtre PCM entièrement nulle. Un faible résidu reste possible.</p>
<h2>Fichiers MediaStore relus en entier</h2>
{table(['Prise','Durée','RMS G / D','Crête G / D','Voix¹','Musique¹'],owned,'tight')}
<p class="sub">¹ Blocs reconnus par côté. Une piste Opus stéréo 48 kHz par fichier. Durées calculées sur les échantillons décodés. Aucune normalisation. Pour l’horloge de MEDIA, voir page 4.</p>
<div class="box good"><b>Retour sur ON.</b> Hors REC : voix et orchestre présents à {pair(p['mix-final']['rms'])} dBFS.</div>
''')


def stream_volume(label):
    text=(dir_a/'Journaux'/('flinger-'+label+'.txt')).read_text()
    levels = re.findall(r'Stream volumes in dB:[^\n]*?\b3:(-?\d+(?:\.\d+)?)',text)
    assert levels and len(set(levels))==1
    return float(levels[0])


initial = json.loads((out/'Compilation/Mesures-Android-initiales.json').read_text())
def gain_to_music(name):
    return pair([m['gainDb'] for m in initial['measurements'][name]['media']])


cal=[]
for tag in ['base','low','back']:
    a=p['tone-'+tag]
    cal.append([str(a['volume'])+' / '+str(a['maxVolume']),f(stream_volume(tag),0)+' dB', meters(a['master']),
                meters(a['web']),pair(a['rms']),pair(a['peak'])])
first=p['tone-base'];last=p['tone-back'];low=p['tone-low']
assert [a['volume'] for a in [first,low,last]] == [5,4,5] and first['frequency']==[997,1499]
returned=first['web']['left']['rmsDb']
pathdb=first['rms'][0]-returned
page('03　/　Étalonnage · série A','Où le niveau diminue-t-il ?',
     'Un fichier stéréo à niveau constant passe par MEDIA, sans microphone. Le test distingue l’atténuation de la régie de celle du reste du trajet, Android compris.', f'''
<h2>Une référence suivie de bout en bout</h2>
<p>WAV PCM 16 bits à 48 kHz, sinus de 997 Hz à gauche et 1 499 Hz à droite. Le fichier mesure <b>{f(ref['tone']['rms'][0])} dBFS RMS</b> par côté, avec une crête de {f(ref['tone']['peak'][0])} dBFS. Fader CH2 et Master à 100 %, panoramique centré. Aucun gain ajouté pour ce test.</p>
{route(('Master',f(first['master']['left']['rmsDb'],1),'dBFS RMS'),('Écoute 18 %',f(returned,1),'dBFS RMS'),('Sortie Android',f(first['rms'][0]),'dBFS RMS à 5/15'))}
<div class="box dark"><b>Deux atténuations distinctes.</b> Le gain d’écoute enlève 14,89 dB. L’écart supplémentaire mesuré en aval vaut environ {f(pathdb)} dB. Android indique {f(stream_volume('base'),0)} dB, en valeur arrondie, pour le flux multimédia n° 3.</div>
<h2>Contrôle du volume système : un cran en moins, puis retour</h2>
{table(['Android','Flux 3','Master','Web Audio','RMS système','Crête système'],cal,'tight')}
<p class="sub">Gauche / droite en dBFS, sauf colonne « Flux 3 » en dB. Les instantanés Master et Web Audio mesurent le RMS. Les crêtes système incluent les transitoires présents. Voir tone.py et flinger-*.txt.</p>
<p>Le banc, et non l’application, a simulé Volume − puis Volume +. Android a retrouvé le réglage initial. L’index 5 sur 15 n’est pas un facteur d’amplitude de 5/15.</p>
<h2>Interpréter le niveau de la voix</h2>
<p>La voix est à {f(base['cam1']['rec']['rms'][0])} dBFS RMS dans la prise initiale. L’écart de {f(base['cam1']['matches'][0]['gain'])} dB sur les passages alignés explique l’ordre de grandeur des {f(base['cam1']['sink']['rms'][0])} dBFS mesurés en sortie.</p>
<div class="box warn"><b>Le retour du banc est faible.</b> Identifier la phrase dans les échantillons ne dit pas si elle sera assez forte au casque ou au haut-parleur. Le niveau numérique ne se convertit pas en pression acoustique sans étalonnage du périphérique réel.</div>
<p class="sub"><b>Contrôle distinct du build, orchestre seul.</b> Gain du fichier par rapport à la musique sur les passages corrélés : {gain_to_music('monitor-off')} dB avec Écoute OFF ; {gain_to_music('monitor-on')} dB avec ON ; {gain_to_music('master50')} dB avec Master à 50 %. Le fichier suit le Master, pas l’écoute.</p>
<p class="sub">Sortie regie.monitor : PCM 16 bits stéréo à 48 kHz. Analyse hors 500 ms au début et 250 ms à la fin.</p>
''')

# Independent FFprobe packet inventory for each run; do not infer good
# timing from successful decoding or from the application's own counters.
clock = [json.loads((out/'Paquets'/('Opus-'+name+'.json')).read_text()) for name in ('bench','repeat')]
collisions=[]
counts=[]
for series, inventory, series_data in zip(('A','B'),clock,(d,rep)):
    assert inventory.keys()==series_data['rec'].keys()
    for take, row in inventory.items():
        data=series_data['rec'][take]
        assert row['samples']==data['samples'] and row['count']==data['packets']
        assert row['same']+row['earlier']==len(row['collisions'])==data['nonIncreasing']
        for item in row['collisions']:
            collisions.append((series,take,item))
    counts.append([series,sum(r['count'] for r in inventory.values()),
        sum(r['clock']['rawDuplicatePts'] for r in inventory.values()),
        sum(r['same'] for r in inventory.values()),sum(r['earlier'] for r in inventory.values()),
        sum(r['fullScale'] for r in series_data['rec'].values())])

pb=rep['phases'];rb=rep['rec']
repeat_rows=[]
for item,label in [('cam1','Voix'),('media','MEDIA'),('mix','Ensemble')]:
    repeat_rows.append([label, *[pair(pb[item+'-'+s]['rms']) for s in ('before','during','after')], pair(rb[item]['rms'])])


partial=json.loads((out/'Essai-interrompu/interruption.json').read_text())
stop=partial['stop']
assert stop['endOfInput'] and not stop['errors'] and stop['cameraLive']
assert set(partial['files'])=={'media','cam1'}
assert all(item['same']==item['earlier']==0 for item in partial['files'].values())
assert len(collisions) and collisions[0][0:2]==('A','media')
intermediate=project+'/actions/runs/49652861625'


assert [c[:2] for c in collisions]==[('A','media'),('B','mix')]
first_issue,second_issue=[c[2] for c in collisions]
assert first_issue['pair']==[79,80] and first_issue['ms']==[4755,4755]
assert second_issue['pair']==[244,245] and second_issue['ms']==[14723,14723]
assert all(issue['distinct'] for issue in (first_issue,second_issue))
assert [row[1:5] for row in counts]==[[825,114,1,0],[840,120,1,0]]
page('04　/　Répétition · série B et contrôle des deux séries','Deux horodatages restent en défaut',
     'La série B réutilise l’APK et les trois signaux de la série A sur un autre émulateur. La voix et la musique sont identifiées dans le PCM. Un point reste ouvert sur les dates des paquets audio.', f'''
<h2>Série B · écoute ON et programme enregistré</h2>
{table(['Source','Avant REC','Pendant REC','Après REC','PGM entier'],repeat_rows,'tight')}
<p class="sub">RMS en dBFS G / D. Les trois premières mesures concernent la sortie ; la dernière est la prise Opus décodée. La prise « Ensemble » comprend aussi le passage sur OFF. Crêtes et horaires : 03-Chronologie-REC-v05.csv.</p>
<div class="box good"><b>Contrôle OFF répété.</b> Retour du mix : {pair(pb['mix-during-off']['rms'])} dBFS. La prise entièrement en OFF ({f(rb['off']['samples']/48000)} s) contient les deux sources à {pair(rb['off']['rms'])} dBFS RMS.</div>
<h2>Horodatage des huit WebM des séries A et B</h2>
{table(['Série','Paquets','Égaux bruts¹','Égaux finaux','Retours en arrière','Pleine échelle²'],counts,'tight')}
<p class="sub">¹ Dates de présentation (PTS) répétées avant le correcteur de la v05. Les deux colonnes suivantes sont mesurées par FFprobe sur les fichiers finaux, sans les modifier.　² Échantillons décodés tels que |x| ≥ 1.</p>
<div class="box warn"><b>Deux paires de paquets sur 1 665 paquets Opus.</b><br>A · media.webm : paquets 79 et 80 à 4 755 ms. B · mix.webm : 244 et 245 à 14 723 ms. Les contenus de chaque paire sont distincts et non silencieux. Le décodage réussi ne garantit pas une lecture continue sur tous les lecteurs.</div>
<p class="sub">RMS G / D des deux paires en dBFS : A, {pair(first_issue['previousRMS'])} puis {pair(first_issue['rms'])} ; B, {pair(second_issue['previousRMS'])} puis {pair(second_issue['rms'])}. Les SHA-256, dates et niveaux de chaque paquet figurent dans les CSV de Paquets.</p>
<h2>Essais interrompus et relecture</h2>
<p>ZIP A : après un premier échec HTTP 404, une autre machine a téléchargé la même archive et vérifié les 67 empreintes.</p>
<p>Un <a href="{intermediate}">essai à part</a> a atteint la fin du morceau ({f(stop['last']['mediaTime'],3)} s) après REC. Pour B, seul le délai minimal des mesures du mix passe de 5,7 à 4,4 s. Les seuils restent identiques.</p>
{links((traces,'Traces A + B'),(retest,'Acquisition A'),(status,'Relecture A'),(again,'Répétition B'))}
''')

page('05　/　Contrôle à réaliser sur le téléphone','Ce qu’il reste à écouter sur le Z2453',
     'Le microphone et la sortie du banc sont virtuels. Les niveaux numériques ne valident ni le volume ni la qualité acoustique sur le téléphone.',f'''
<div class="box dark"><b>Repère de version :</b> DSK-MV Audio P0 v05, BUILD {original_id}, COMMIT b7a60ea7438f. Garder la v04. Extraire le ZIP de GitHub Actions avant installation.</div>
{links((apk,'Télécharger l’APK'),(sound,'WAV et témoin MEDIA'),(traces,'Traces A + B'),(run,'Build d’origine'))}
<h2>Essais à effectuer</h2>
{steps(
('Préparer le casque.', 'Brancher le casque avant d’activer CAM 1. Commencer à faible volume Android, conserver CH1, CH2 et le Master à 100 %. Écoute à 18 %. Ne pas affecter aussi le micro à CH2.'),
('Écouter la voix.', 'Autoriser caméra et micro. Attendre « CH 1 connecté » dans AUDIO, puis passer « Écoute OFF » sur ON. Parler, faire deux pauses et recommencer. Vérifier les deux oreilles sans REC.'),
('Ajouter MEDIA sans couper CAM 1.', 'Sur CH2, choisir 05-Temoin-MEDIA-30s.m4a, ROUTER AUDIO puis LECTURE. Vérifier de nouveau ON après le sélecteur Android. Utiliser MUTE sur une tranche à la fois, puis retirer les deux MUTE.'),
('Enregistrer.', 'Repartir du début du témoin. Pendant 20 s, basculer uniquement Écoute ON → OFF → ON. Parler et laisser jouer la musique. Après sauvegarde, écouter en direct puis relire le WebM de Movies/DSK-MV hors de l’application.'),
('Passer au haut-parleur.', 'Couper l’écoute avant de débrancher le casque. Mettre CH1 sur MUTE et baisser le volume Android. Tester MEDIA seul avec Écoute ON. Arrêter la musique, puis retirer MUTE sur CH1 à très faible volume. Couper aussitôt l’écoute en cas de sifflement ou d’emballement.'))}
<div class="box warn"><b>Le retour peut se couper par précaution.</b> Après une nouvelle capture, un changement de périphérique ou un passage en arrière-plan, contrôler l’état d’Écoute. Avec un micro actif, la réactivation demande une action explicite.</div>
<h2>Critère de décision</h2>
<p>Noter les deux résultats, casque puis haut-parleur : voix, musique, mélange, écoute après REC et fichier relu. Si un son manque, garder le WebM et exporter le JSON de la même session. Les transmettre en privé en précisant le volume et la sortie.</p>
<p class="sub">Sources du banc : Garth Comira, LibriSpeech, CC BY 4.0 (voix convertie et mixée) ; US Army Strings, Brahms, domaine public (musique). Voir <a href="{project}/blob/{compiled}/tests/audio-p0/SOURCES.md">références et licences</a>. Aucun enregistrement du Z2453 n’est publié.</p>
''')

style = Path(__file__).with_name('report.css').read_text()
(out/'Index-v05.html').write_text('''<!doctype html><html lang="fr"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>DSK-MV · Audio P0 v05 | Vérification audio Android</title>
<style>'''+style+'</style><body>'+''.join(articles)+'</body></html>')
