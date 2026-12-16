# Audio P0 — du commit à l’APK de test

## Rectification de la v03

`466a4e0b10bdbcc450361f6d3c3ec18429ca33ca` (main) et `2d9b02106881fd98e78167607cbb782fd55f73d8` (livraison v03) ont le **même** arbre `src`, `73b2c27e5fa194ca1bd4550dacef966783db1c9f`. Le [workflow v03](https://github.com/Dskilushang/DSK-MV-switcher/blob/2d9b02106881fd98e78167607cbb782fd55f73d8/.github/workflows/build-apk.yml#L12-L47) récupérait un binaire déjà signé. La compilation locale intégrait des changements non versionnés. **Aucun commit n’est attestable comme origine complète de cet ancien APK.** Sa signature et sa somme de contrôle ne prouvaient pas cette origine.

| Paquet à conserver | versionCode | SHA-256 du fichier APK |
|---|---:|---|
| Référence `com.dskmv.app.essai` | 2 | `5070e478773ab06980aed8a6652e30e3c8bfdd3d85ac915870318ed022e47522` |
| Ancien essai `com.dskmv.app.audiop0` | 3 | `81f9026a836a56c2a435dbc257ffde93d0ee3a20e2066d83ca1a4d4ae99f1d9d` |

Les [cinq espaces et CAM 1–8](https://github.com/Dskilushang/DSK-MV-switcher/commit/7f45ed4dcf7f9102aa37ec72dbb0bda8dcbf96da), puis le [correctif audio isolé](https://github.com/Dskilushang/DSK-MV-switcher/commit/26bfd8ae8d8c2f3c551dd5e166597c394f20bfc9) ont été versionnés **après** cette livraison. Une reconstruction Vite de `26bfd8a` sans variables GitHub reproduit les trois fichiers de `dist` présents dans la v03, dont `assets/index-BU-Ao7no.js` (`0ce192cf6314c17614d14fc2e75a541457b4c2b21fcec4478b18b4e69d5c32d5`). Cette comparaison concerne le web, pas la construction native historique.

### Où lire les corrections

| Fonction | Source |
|---|---|
| CAM 1 | [`App.tsx`](../src/App.tsx) : `startCamera` demande d’abord la vidéo seule, puis `connectCameraMic`. [`AudioMixerPanel.tsx`](../src/AudioMixerPanel.tsx) : `connectChannel`, `trackInput` gèrent CH1, le refus et l’arrêt. [`AudioEngine.ts`](../src/audio/AudioEngine.ts) : `requestInputStream` appelle `getUserMedia` **audio** et vérifie la piste. |
| MEDIA | `App.tsx` : `startMedia` / `disconnectMedia`. `AudioMixerPanel.tsx` : `connectMedia` choisit une tranche libre, CH8 par défaut. `AudioEngine.ts` : `connectMediaElement` réutilise le même décodeur et préserve une affectation existante en cas d’échec. |
| Master, PGM, REC | `AudioMixerPanel.tsx` : `prepareRecording`, `refreshMeters`. `AudioEngine.ts` : `getProgramStream`, `getMasterStereoMeters`. `App.tsx` : `toggleRecording` attache exactement une piste PGM avant `start()`, même si les entrées arrivent plus tard. |
| Écoute, doublons, surcharge | `AudioEngine.ts` : `checkCapture`, `assertDistinctInput`, `cutMonitor`, `setMonitorEnabled`, `installLimiter` ; [`peakLimiter.js`](../src/audio/peakLimiter.js) applique un seul gain pour la paire stéréo. Pas de correction d’un signal déjà saturé en entrée. |
| Horodatage REC Android | `App.tsx` : `ondataavailable` et `onstop` passent les blocs à [`WebmOpusClock.ts`](../src/audio/WebmOpusClock.ts) avant l’écriture MediaStore. Le plugin natif et le téléchargement web restent inchangés. |
| Contrôles | [`android-mixer.test.mjs`](../tests/android-mixer.test.mjs) pour les régressions, [banc d’enregistrements](../tests/audio-p0/SOURCES.md) pour les correspondances entre sources et PCM décodé. |

### Horodatage du fichier REC Android

Le [banc Android 14 de `ad23701`](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/49445700616/job/152207056564) a **échoué** : 83 horodatages répétés sur 524 paquets Opus, dans huit prises. Les deux paquets de chaque paire contiennent des données distinctes. La répétition ne prouve ni un écho ni une coupure audible. Ce run n’est pas la livraison à installer.

Le correctif ne s’applique qu’au flux WebM Android reconnu (Chrome, horloge en millisecondes, vidéo VP8/VP9 et Opus stéréo en paquets de 60 ms). Le [premier traitement par paires](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/49448757229/job/152217592536) a laissé une répétition à 726 ms dans la prise « orchestre ». Le correctif traite ensemble les paquets groupés dans une fenêtre de 10 ms du même cluster. Il cherche l’espacement maximal possible, avec un déplacement limité à 30 ms par paquet, sans franchir les blocs voisins. Pas de déplacement de la vidéo, de réencodage, de suppression de paquets ni de recalage global. Les intervalles peuvent rester irréguliers. Un format imprévu, plus de 16 paquets dans une rafale ou plus de 512 Kio de données en attente désactivent le traitement pour la suite, sans jeter les octets.

Le journal `Finalisation REC Android terminée` expose `opusClock` : paquets reconnus, `rawDuplicatePts` avant correction, taille de la plus grande rafale (`maxBurst`), nombre de dates ajustées, déplacement maximal et `bypass`. Le contrôle final reste indépendant : FFprobe lit le WebM extrait de `Movies/DSK-MV` ; deux dates audio identiques ou un retour en arrière font toujours échouer le test.

### Contrôle indépendant de l’image MEDIA

Sur le [témoin Android 14 avec le même APK `0abc60d`](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/49450112024), la bande-son MP4 était reconnaissable, tout comme les images lues directement depuis le lecteur. En revanche, **aucune** des quatre images échantillonnées sur le canvas PGM ne correspondait au film. Même écart avec les décodeurs virtuels désactivés. Ce test sépare le décodage de la composition, mais ne décrit pas le téléphone réel.

[`videoFrames.ts`](../src/video/videoFrames.ts) vérifie désormais à la première copie que le moteur lit vraiment l’option de conversion RGBA. Si `copyTo` ignore l’option, la régie utilise son chemin de dessin natif pour cette source avant même d’afficher la première copie. Une seule surface réutilisable est conservée sur les moteurs compatibles. Le [banc](../tests/audio-p0/analyse.py) recherche désormais aussi les images du MP4 dans le WebM publié, indépendamment du son.

## v05 — silence local et lecture MEDIA

Sur la [v04](https://github.com/Dskilushang/DSK-MV-switcher/commit/d88231cc66750da1afc09932c6140a2313681655), `masterAnalyser` alimente deux destinations distinctes. La piste PGM arrive à REC même si le gain de la seule liaison vers `AudioContext.destination` est nul. Il est nul au démarrage et à l’ouverture d’une capture. `setMonitorEnabled(true)` refusait **toute** capture active, même au casque. Le vumètre Master était en amont de cette coupure. Le [témoin Android 14 v04](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/49540225746) contient par exemple de la voix à −19,05 dBFS RMS par côté dans le WebM, mais seulement −114,20 / −114,10 dBFS dans la fenêtre centrale de la sortie système (micro virtuel). Le banc v04 exigeait ce silence ; le banc v05 le rejette.

### Comportement de la sortie

- Une capture micro/USB commence avec le retour coupé. Brancher le casque **avant**, puis, une fois CH1 connecté, appuyer sur **Écoute OFF** dans AUDIO pour passer à **ON**. Ce geste permet désormais de contrôler le Master entier, même avec une capture active. Ne pas placer un haut-parleur devant le micro. Aucun casque n’est déduit de la liste des périphériques.
- Sans capture, **LECTURE** (ou le routage d’un lecteur en cours) ouvre le retour du Master. Un OFF explicite reste prioritaire, y compris après STOP/LECTURE. Une nouvelle capture, une mise en arrière-plan ou un changement de périphérique coupe l’écoute. Après le sélecteur Android, vérifier ON si le micro est ouvert. La reprise d’un contexte suspendu par le système n’active pas le retour micro.
- Un seul chemin de sortie, toujours après le limiteur, sans écoute directe du lecteur, ni modification du niveau du téléphone. Réglages inchangés : tranches et Master à 100 % au départ, écoute à 18 % (−14,89 dB), limite à 50 %. OFF, changement de niveau et coupures du retour n’interrompent ni le PGM, ni les ISO, ni REC.

### Lecture et mesures

[La préparation du fichier](../src/audio/mediaFile.ts) lit en flux les octets compressés des sélections de taille connue jusqu’à 64 Mio, dans un nouveau Blob. Ce n’est ni une deuxième piste ni un décodage intégral en mémoire. Le lecteur n’a plus besoin de rouvrir le fichier d’origine lors des recherches ou boucles. Au-delà, si la taille est inconnue ou si les flux Web sont absents, la lecture reste directe : garder le fichier local accessible. Une sélection remplacée est annulée. Une erreur 2 est une erreur de lecture, pas une preuve d’un codec incompatible ; une nouvelle commande recharge le lecteur défaillant. Sans le média d’origine, on ne peut conclure ni que sa piste contient du son, ni que la perte d’accès reproduite sur copie est l’unique cause du silence observé avant l’erreur.

Dans l’export, `audio-meter` contient le PCM pré/post des tranches, `master` L/R puis `output` L/R (deux sondes après le gain d’écoute, avant Android), l’horloge du contexte et la piste PGM. `media` contient notamment position, état du lecteur et compte d’octets décodés si disponible. Le code −120 du journal indique un niveau non fini, pas le bruit de fond du téléphone. Même hors AUDIO et hors REC, une mesure toutes les 5 s documente les entrées actives au premier plan. `runtime-snapshot.details.native.audio` relève autorisation, micro coupé ou non, modes, volumes multimédia/appel et types de sortie disponibles, **sans** modifier les réglages. Aucun de ces relevés ne prouve qu’un haut-parleur physique émet du son. Le banc prend donc aussi du PCM en sortie de l’émulateur avant et pendant REC.

## Compiler la v05 sans réutiliser d’APK

Le mode manuel `android_p0=audio-p0` du [workflow Android](../.github/workflows/build-apk.yml) produit **DSK-MV Audio P0 v05**, `com.dskmv.app.audiop0v05`, code **5**. Ce n’est ni le paquet standard, ni `.essai`, ni `.audiop0`, ni `.audiop0v04`. La clé de débogage est générée sur le runner, jamais distribuée. Les autres modes ne sélectionnent pas cette identité.

```sh
gh workflow run build-apk.yml --ref arena/1421d9ef-dsk-mv-switcher -f android_p0=audio-p0
```

Le commit de compilation est le **`headSha` du run manuel concerné**, pas le sommet ultérieur de la branche, un run `pull_request` ni le commit d’introduction du correctif. Le job `build` vérifie son checkout vierge, installe avec `npm ci`, compile Vite, génère le projet Capacitor, inscrit un reçu dans `assets/dsk-build.json`, puis exécute Gradle `assembleDebug`. Le reçu ne contient pas l’empreinte de l’APK lui-même : celle-ci est calculée après signature, attestée par GitHub et fournie séparément.

- `DSK-MV-Audio-P0-v05` : un seul `.apk` à la racine du ZIP.
- `DSK-MV-Compilation-Audio-P0-v05` : journal Gradle, reçu, vérification des ressources, manifeste, signature et `SHA256SUMS.txt`.
- `DSK-MV-Mesures-Audio-P0-v05` : résultats du second runner. Ce runner recompile le web et compare chaque fichier avec l’APK téléchargé avant les essais. Les sorties partielles sont conservées en cas d’échec ; vérifier les statuts et `failures`.

Le job d’attestation n’exécute ni npm ni Gradle. Il télécharge l’artefact produit dans **ce même run**, vérifie le ZIP puis le contenu, et fait signer la provenance SLSA du **fichier APK** par GitHub. Un simple texte portant un SHA dans l’interface ou une signature Android de débogage ne remplace pas ce contrôle.

### Vérifier indépendamment

Avec une version récente de GitHub CLI, depuis une copie propre du dépôt contenant le commit du run (outils SDK Android dans le `PATH`) :

```sh
set -eu
# Renseigner RUN avec le numéro du run manuel publié, pas celui de la PR.
: "${RUN:?numéro de run manquant}"
repo=Dskilushang/DSK-MV-switcher
sha=$(gh run view "$RUN" -R "$repo" --json headSha --jq .headSha)
d=$(mktemp -d)
gh run download "$RUN" -R "$repo" -n DSK-MV-Audio-P0-v05 -D "$d"
gh run download "$RUN" -R "$repo" -n DSK-MV-Compilation-Audio-P0-v05 -D "$d"
(cd "$d" && sha256sum -c SHA256SUMS.txt)
apk="$d/DSK-MV-Audio-P0-v05.apk"
gh attestation verify "$apk" -R "$repo" --source-digest "$sha" \
  --signer-workflow "$repo/.github/workflows/build-apk.yml" --deny-self-hosted-runners
apksigner verify --verbose --print-certs "$apk"
aapt dump badging "$apk" | head -1
unzip -p "$apk" assets/dsk-build.json

# Même révision, mêmes variables que le run. Aucun APK n’est injecté dans dist.
test "$(git rev-parse HEAD)" = "$sha"
export GITHUB_SHA="$sha" GITHUB_RUN_ID="$RUN"
npm ci
npm run build
python3 scripts/audio_p0.py verify "$apk"
```

La comparaison est octet par octet pour les fichiers web. Une autre exécution Gradle peut avoir une clé debug ou des métadonnées différentes ; on ne prétend pas reconstruire le même APK signé bit à bit. Le SHA-256 du ZIP n’est pas celui du fichier extrait.

## Contrôle physique sur Z2453

1. Garder la v04 et ses journaux. Installer l’APK de test isolé **DSK-MV Audio P0 v05**. Vérifier **SYSTEM → JOURNAL LOGS** (`BUILD`, préfixe `COMMIT`). Brancher un casque, commencer à faible volume multimédia Android. Garder les gains à 100 %.
2. Caméra arrêtée, charger un fichier audio connu. Choisir CH2, **ROUTER AUDIO**, **LECTURE**. Écouter avant REC et enregistrer 15 s. Refaire avec la vidéo habituelle. Vérifier aussi OFF → ON puis **RETIRER**.
3. Activer CAM 1, autoriser caméra et micro. Attendre « CH 1 connecté » dans AUDIO puis **Écoute OFF → ON**. Parler et faire deux pauses, d’abord sans REC puis dans une prise de 15 s. Ne pas affecter une deuxième fois le micro à CH2.
4. Ajouter le fichier sur CH2, vérifier de nouveau ON après le sélecteur Android. Écouter puis enregistrer la voix et MEDIA ensemble. Tester MUTE sur chaque tranche, puis PAN voix à gauche et musique à droite. Passer l’écoute sur OFF pendant quelques secondes : le son doit rester dans REC.
5. Arrêter REC et couper les captures. Relire les WebM de `Movies/DSK-MV` dans un lecteur indépendant. **EXPORTER JSON** dans la même session. Si un défaut subsiste, noter prise, position, périphérique et étape ; transmettre en privé le JSON, le WebM non recompressé et, si possible, le média en cause. Ne publier aucun journal personnel.

Une voix enregistrée envoyée à un microphone virtuel ne valide ni la capsule du Z2453 ni son traitement constructeur. L’écoute et l’essai physique sont indispensables pour valider le téléphone.
