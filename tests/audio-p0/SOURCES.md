# Audio P0 · contrôle avec des enregistrements

Aucun média n’est embarqué dans l’application. `fixtures.py` vérifie le SHA-256 des trois fichiers publics avant utilisation. Les WebM de test sont de courts extraits lus, mixés et réencodés par la régie.

- **CAM 1** : Marion Bryce, *The Ashiel Mystery*, ch. XVI, lecture de **Garth Comira**, extrait LibriSpeech SLR12, [source et attribution](https://github.com/librosa/data/blob/d151e0470d92f6bd3c8822e0f255e4376bdf6184/audio/5703-47212-0000.toml), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Ogg mono converti en WAV mono 48 kHz, amplitude ×0,5. La voix est enregistrée, mais **le micro est virtuel** : fichier de capture Chrome ou source PulseAudio dédiée à l’émulateur Android.
- **MEDIA vidéo** : [friday.mp4](https://github.com/mdn/interactive-examples/blob/13024db581b08fae11a0ca229497198b9b0534e7/live-examples/media/cc0-videos/friday.mp4), MDN interactive examples, CC0. Fichier vidéo avec sa propre bande-son AAC, non remplacée par un oscillateur.
- **MEDIA audio** : Johannes Brahms, *Hungarian Dance number 5*, interprétation **US Army Strings**, [source et attribution](https://github.com/librosa/data/blob/d151e0470d92f6bd3c8822e0f255e4376bdf6184/audio/Hungarian_Dance_number_5_-_Allegro_in_F_sharp_minor_(string_orchestra).toml), domaine public (PDM 1.0). Ogg Vorbis stéréo inchangé.

## Lecture des résultats

Chaque dossier de campagne contient `session.json` (identité, état des pistes, niveaux instantanés de la régie), les REC bruts de ce banc et, si l’analyse a pu aboutir, `measurements.json` (PCM décodé par FFmpeg et liste `failures`). La présence d’un fichier ou d’une piste `live` n’est pas un succès. Vérifier le statut du job et les résultats de chaque prise.

| REC | Ce qui est recherché |
|---|---|
| `cam1` | voix seule, entrée CH1 après activation de la caméra, écoute ON explicite après connexion |
| `video` | images du MP4 après CUT et les deux canaux de sa bande-son, audio sur CH8 |
| `audio`, `monitor-off`, `monitor-on` | orchestre seul sur CH2, écoute automatique / OFF explicite / ON explicite, gain REC inchangé par rapport au passage correspondant de la source |
| `master50` | orchestre avec Master à 50 %, soit environ −6,02 dB |
| `mix` | voix sur CH1 et orchestre sur CH2 en même temps, gains des tranches et Master à 100 %, écoute ON |
| `stereo` | PAN extrêmes, voix à gauche, orchestre à droite, Master à 50 % |

`rms` et `peak` sont les niveaux en dBFS par canal. `fullScale` compte les échantillons flottants atteignant ou dépassant l’unité (48 kHz). `maxPacketGapMs` décrit les horodatages audio. Pour identifier un enregistrement, on cherche dans sa référence les passages les plus corrélés aux fenêtres de REC de 250 ms (moyennes par groupes de six échantillons, 8 kHz). `median` et `best` sont des corrélations normalisées, pas des notes de qualité. `gainDb` est le rapport des niveaux des fenêtres corrélées à au moins 0,7 ; il ne représente le gain du Master que pour une source isolée, sans modification du PAN ni changement du nombre de canaux.

Pour `video`, FFmpeg décode chaque image du MP4 et de REC en luminance à 96 × 54 pixels. Le programme étire le MP4 4:3 sur le canvas 16:9. On retire la moyenne de chaque image et on recherche sa meilleure corrélation normalisée avec le film. Au moins 80 % des images enregistrées doivent atteindre 0,90 et correspondre à au moins quatre images différentes du film. Ce contrôle repère notamment un écran uniforme ou un blocage sur une seule image. Il ne mesure pas la fidélité des couleurs ni la synchronisation labiale.

Dans Chrome, une sonde passive vérifie le retour numérique, l’unicité de la sortie, l’absence de cycle dans les connexions observées et l’identité de la piste PGM fournie à REC. Le lecteur est remis au début avec STOP / LECTURE avant les prises MEDIA pour comparer des passages voisins, y compris sur l’émulateur où le CUT peut prendre plusieurs secondes. `mediaStart` et `mediaEnd` sont les positions de lecture observées autour de REC. Les horodatages audio des WebM doivent être strictement croissants : `duplicatePts` et `reversedPts` sont comptés sur les fichiers publiés par l’application, avant tout décodage. Sur Android, `opusClock.rawDuplicatePts` compte séparément les répétitions dans le flux MediaRecorder avant [la correction locale des dates](../../docs/audio-p0.md#horodatage-du-fichier-rec-android). Le nombre de paquets lus par FFprobe doit correspondre à celui relevé par la régie.

Dans l’émulateur, aucun remplacement des API de la WebView : le test vérifie l’APK réextrait du système, récupère les fichiers `Movies/DSK-MV` et mesure le retour de l’émulateur sur un second périphérique virtuel. Le mode audio exécute QEMU sous Xvfb (4 cœurs, 4 Gio), avec deux bus PulseAudio distincts. Seul `voix.monitor` alimente le micro, seul `regie.monitor` est mesuré pour l’écoute (`*.raw`, PCM signé 16 bits little-endian, 48 kHz, stéréo entrelacée). Les échantillons originaux, y compris les silences, sont conservés. Le banc v05 compare la sortie L/R aux sources **et** au PCM décodé de chaque WebM avec écoute ON. Pour `cam1`, `audio` et `mix`, il capture en plus `*-live.raw` avant de lancer REC et cherche les sources dans cette prise indépendante. À l’inverse, `monitor-off` exige le silence local alors que l’orchestre doit rester dans le fichier.

Dans `measurements.json`, `sink` (pendant REC) et `live` (avant REC) contiennent la mesure intégrale et `centre` (hors 500 ms initiales et 250 ms finales). Sur cette fenêtre centrale on exige, par côté, un RMS supérieur à −90 dBFS pour ON, inférieur à −95 dBFS pour OFF. La reconnaissance sur la sortie tient compte des deux horloges : blocs de 80 ms, meilleur coefficient > 0,70 et au moins trois correspondances ≥ 0,60 dont les décalages tiennent dans 150 ms (`aligned`). Le niveau seul ne suffit pas. Le test PAN compare aussi les correspondances avec le côté opposé. Les niveaux numériques ne sont pas des dB acoustiques.

Les sorties sont isolées de l’entrée : **ce test ne reproduit pas le Larsen acoustique**, ni le bruit d’un micro ou d’un casque physique. Aucun test automatique ne certifie une absence de grésillement à l’écoute.

## Rejouer le banc navigateur

Depuis la racine après `npm ci && npm run build`, avec Chrome, Python 3 + NumPy, FFmpeg et FFprobe. `CHROME_PATH`, `FFMPEG` et `FFPROBE` permettent de préciser les exécutables. Si `GITHUB_SHA` et `GITHUB_RUN_ID` sont définis, garder les mêmes valeurs pour la compilation et les tests.

```sh
travail=$(mktemp -d)
python3 tests/audio-p0/fixtures.py "$travail/entrees"
node tests/audio-p0/record.mjs browser "$travail/entrees" "$travail/chrome"
python3 tests/audio-p0/analyse.py "$travail/entrees" "$travail/chrome"
```

Le script émulateur est réservé à une VM GitHub jetable. Ne jamais l’exécuter sur le téléphone de référence.
