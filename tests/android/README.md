# Reproduire et mesurer une disparition de DSK-MV

[Diagnostic P0 et mesures](../../docs/diagnostic-android-p0.md) · [Incident #31](https://github.com/Dskilushang/DSK-MV-switcher/issues/31)

> **Audio P0 v04 :** utiliser le [protocole et le paquet isolé](../../docs/audio-p0.md). La procédure historique ci-dessous documente la version de `main` analysée pour #31 ; ses noms de paquet et ses hypothèses de routage ne valent pas pour la v04.

## Sur le téléphone concerné — prioritaire

1. **Avant une mise à jour**, exporter le journal existant. Ne pas effacer les données, le journal ou Logcat. Noter le modèle, la RAM, Android, le fournisseur et la version de WebView, l’heure avec fuseau et le numéro **SYSTEM → JOURNAL LOGS → BUILD**. Ne pas mélanger deux builds. Pour le `main` analysé, vérifier **`48925856704`** ([APK Switcher dans les artefacts de ce run](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/48925856704)). Si Android refuse une mise à jour par différence de signature debug, ne pas désinstaller au prix de la perte des traces.
2. Garder le même téléphone en paysage, la même alimentation, le même état thermique et les mêmes applications en arrière-plan. Accorder les autorisations en amont. Fixer caméra, média, sorties et périphériques ; relever les dimensions et la cadence réellement accordées. Garder le casque branché pour toute la série, volume bas. Ne pas activer l'écoute sur haut-parleur face aux micros.
3. Pour chaque ligne, repartir d'une session propre, noter toute fermeture **volontaire** entre deux essais. Ne pas toucher au processus pendant la mesure. Garder le PGM 1280 × 720, cible 30 i/s ; caméra locale en CAM 1 / PGM si demandée. Pour MEDIA : même fichier en lecture, muet, non routé, boucle ON, envoyé en PVW. Pas de LIVE, PC/OBS, réseau caméra, effet, FREEZE ou DIRECT. CH1 et CH2 : mêmes sélections, gain 1, panoramique centré, pas de mute. Deux pistes ne garantissent pas deux micros physiques.
4. Attendre 2 s après configuration. Mesurer **65 s** par essai en première passe, toutes les 5 s, sans changer d'application. Garder AUDIO ouvert pour les essais audio, sinon garder le multiview. Répéter à durée égale (5–10 min, puis 30–60 min d'endurance) ; conserver les essais interrompus. Ne pas mélanger essais courts, endurance et passage volontaire à l'accueil.

| Essai | Configuration | Manipulation |
|---|---|---|
| 1 | Application seule | Aucun périphérique actif |
| 2 | Caméra locale | Vérifier le mouvement sur PGM |
| 3 | MEDIA seul | Vérifier la progression du fichier en PVW |
| 4 | CH1 + CH2 | Contrôle des tranches et niveaux, sans geste Master |
| 5 | Caméra locale + MEDIA | Deux sources, moteur audio arrêté |
| 6 | Caméra locale + CH1 + CH2 + Master L/R | Balayer les tranches vers PGM, puis déplacer le Master verticalement toutes les 10 s en alternant haut/bas |
| 7 | 6 + monitoring | Même geste, écoute locale à 18 % au casque |
| 7M | 7 + MEDIA, sans REC | Témoin pour ne pas attribuer à REC le coût de MEDIA |
| 8 | 7M + REC | Démarrer REC avant la mesure, rouvrir AUDIO, même geste. Ensuite arrêter REC et relire le WebM avec son |

Faire **à part** une reproduction de l'ordre réel de l'incident : MEDIA habituel **sans** boucle ni routage → moteur → Master → écoute → CH2 → écoute OFF → fermer AUDIO → caméra → rouvrir AUDIO → CH1. Noter l'instant exact du retour à l'accueil, les gains, la dernière action, l'image, le son et REC/LIVE. Ne pas reproduire un niveau sonore dangereux.

### Avec ADB et Node.js 20+ sur l'ordinateur

Les commandes suivantes sont en lecture seule pour le téléphone. Utiliser un ordinateur de confiance et un seul appareil autorisé (`adb devices`, ou sélectionner `ANDROID_SERIAL`). Les fichiers peuvent contenir des informations sur d'autres applications, des identifiants et des chemins privés. **Les garder hors du dépôt** et examiner chaque extrait avant partage. Le script de mesure seul ne nécessite pas `npm ci`.

```sh
umask 077
dossier=$(mktemp -d /tmp/dsk-p0-XXXXXX)
echo "$dossier"
app=com.dskmv.app
adb shell dumpsys webviewupdate > "$dossier/webview.txt"
adb shell dumpsys activity exit-info "$app" > "$dossier/avant.txt"
adb logcat -v epoch -b main -b system -b events -b crash -T 1 \
  ActivityManager:I ActivityTaskManager:I am_proc_start:I am_proc_died:I am_kill:I \
  wm_finish_activity:I am_crash:I am_anr:I lmkd:I lowmemorykiller:I AndroidRuntime:E \
  chromium:W libc:F DEBUG:E CameraService:I MediaCodec:W AudioFlinger:W AudioRecord:W \
  '*:S' > "$dossier/logcat.txt" &
logcat_pid=$!
```

Démarrer le journal **avant** l'ouverture de DSK. Dans le même terminal, depuis la racine du projet, remplacer `6` par le numéro de l'essai. Garder un nom de fichier distinct à chaque répétition.

```sh
essai=6
base="$dossier/$(date -u +%Y%m%dT%H%M%SZ)-$essai"
adb shell dumpsys activity services "$app" > "$base-services-avant.txt"
node tests/android/observe.mjs "$essai" 65 > "$base.ndjson"
adb shell dumpsys activity exit-info "$app" > "$base-sorties.txt"
adb shell dumpsys activity services "$app" > "$base-services-apres.txt"
# À la fin de la série seulement : arrêter le lecteur Logcat de l'ordinateur.
kill "$logcat_pid"
```

- L'échantillonneur lit `pidof`, l'activité reprise, les liaisons de services, `/proc/meminfo` et `dumpsys meminfo --local -s PID`. Une ligne JSON par mesure : heure UTC de l'ordinateur et de l'appareil, temps prévu `t`, durée `sampleMs`, `resumed`, `host`, `renderers[]` et `memAvailableKb`. Diviser les KiB par 1024 pour obtenir les Mio. Les lectures sont successives, non atomiques. Le mode `--local` évite de demander un GC au processus mesuré. Les sondes elles-mêmes ont un coût ; garder la même cadence.
- Ne pas prendre le premier `sandboxed_process` global. Vérifier le `ServiceRecord` avec composant DSK ou client hôte et l'identité du PID dans `meminfo`. `renderers: []`, plusieurs candidats, `resumed: null`, PSS/RSS `null` ou une commande refusée demandent une vérification manuelle, pas une conclusion de disparition. Ne pas additionner des RSS avec pages partagées. `MemAvailable` du noyau et `ActivityManager.MemoryInfo.availMem` ne sont pas la même série.
- Si DSK disparaît, **ne pas le relancer immédiatement**. Laisser tourner les sondes quelques secondes. Depuis un autre terminal, relever `adb shell date`, `adb shell pidof com.dskmv.app`, `adb shell dumpsys activity activities` et `adb shell dumpsys activity exit-info com.dskmv.app` avant toute autre manipulation. Garder l'intervalle Logcat autour de l'incident (système **et** application ; pas seulement `--pid`). Les filtres et la politique du constructeur peuvent masquer des événements.
- Rouvrir **manuellement** une seule fois après la collecte ; attendre au moins 15 s. **SYSTEM → JOURNAL LOGS → EXPORTER JSON**, puis récupérer le rapport dans **Téléchargements/DSK-MV/**. Sans ADB, transmettre au minimum ce JSON, le numéro de l'essai et l'heure avec fuseau. Ne pas publier de journal brut sur l'issue publique.

### Lecture des traces

| Indices concordants | Interprétation à vérifier |
|---|---|
| `Mixeur audio fermé`, PIDs et activité inchangés, écran principal visible | Panneau fermé (ce message existe aussi au montage initial) |
| `onPause` / `onStop`, `resumed=false`, hôte toujours présent | Activité masquée, autre application ou navigation ; vérifier `finishing` et `changingConfig` |
| Même hôte, processus de rendu perdu/remplacé, `WebView.onRenderProcessGone` | Rendu interrompu ; conserver `didCrash` et `rendererPriorityAtExit` |
| Hôte absent ou autre PID et entrée d'historique de même nom, ancien PID et intervalle | Sortie du processus ; lire **le code Android**, le statut, la description et les journaux système |
| Changement de PID seul, `previousExit: null` ou aucune exception dans le journal | Cause non établie |

## Sur l'émulateur uniquement

**Actions → Build Android APK → Run workflow → `android_p0`** sur une référence contenant ce protocole. L'APK debug est compilé dans le même run. Quatre modes exclusifs :

- `off` (par défaut) : compilation habituelle, pas d'émulateur. Identique pour les push et pull requests.
- `audio-p0` : APK isolé, attestation et [banc avec enregistrements publics](../audio-p0/SOURCES.md). Aucun téléphone physique n’est piloté.
- `matrix` : huit scénarios et le témoin 7M, environ 18 min avec la compilation. Si le formulaire de la branche par défaut ne montre pas encore cette option : `gh workflow run build-apk.yml --ref NOM_DE_LA_BRANCHE -f android_p0=matrix` en indiquant la branche de diagnostic.
- `renderer-control` : **témoin volontaire, jamais les mesures de la série**. Sur un autre émulateur jetable, le pilote ouvre puis ferme AUDIO, demande l'accueil Android, vérifie les deux PID, remet la tâche vivante au premier plan et provoque **une seule** perte du rendu via DevTools (`Page.crash`). Il vérifie le journal `WebView.onRenderProcessGone didCrash=true` de l'hôte sans rouvrir l'application. Ce mode sert à reconnaître la signature d'un crash provoqué, pas à tester la pression mémoire. Ne jamais compter le marqueur `injected-renderer-crash` comme un incident spontané.

Dans la matrice de cette révision, CH1 est automatique avec CAM 1. Sur l’AVD, on utilise un seul micro virtuel, jamais son alias haut-parleur comme deuxième micro. Sur Linux on conserve un deuxième périphérique simulé distinct. MEDIA est explicitement déconnecté après LECTURE pour garder le témoin vidéo muet. Dans les cas 7, 7M et 8 la commande d’écoute doit désormais être refusée avec un micro actif. Les résultats ne sont donc pas directement comparables aux mesures historiques. Le mode `audio-p0` teste séparément le retour ON avec MEDIA seul.

L'artefact `dsk-p0-android-34` conserve 14 jours les mesures (`matrix.ndjson`), les sorties, le journal natif, les services et Logcat de l'émulateur. Les résumés par scénario donnent **première / maximum échantillonné / dernière**, en KiB. Dans la série automatisée le geste précède la mesure ; vérifier les intervalles réels via `deviceTime`, pas seulement l’échéance prévue `t`. Les tests du parseur seul se lancent avec `node --test tests/android/observe.test.mjs`.

Le pilote est réservé à un AVD jetable, **pas au téléphone**. Il attend 120 s après le démarrage et l’installation de l’APK, sans désactiver les services Android. Les démarrages à froid par `am start -S` entre essais apparaissent comme des arrêts dans l'historique. Chaque frontière est marquée `coldStart`, hors intervalle mesuré. Une perte détectée pendant l'essai fait échouer le contrôle sans nouvelle tentative. Les périphériques virtuels, la sélection programmatique du fichier, la version de WebView et le rendu logiciel ne reproduisent ni les pilotes ni la politique mémoire du Z2453.

Le pilote confirme l'Activity reprise et les PID pendant la fenêtre. Si le défilement ou le geste n'est pas validé alors que les deux processus sont bien restés présents, l'échec tactile est conservé dans `touch-errors.txt` et le job échoue après collecte des autres scénarios. Ce n'est pas une preuve de fermeture. Pour REC il vérifie la présence d'un fichier MediaStore non vide puis décode les deux flux avec FFmpeg. Cela ne garantit ni le niveau du son ni la fluidité de l'image. Les archives Actions contiennent uniquement les données synthétiques et les journaux de l'AVD, **jamais les exports du téléphone**.

## Comparaison facultative sur Chromium / Linux

Il s'agit d'une contre-épreuve du traitement Web, **pas** d'une mesure de l'APK. Prévoir Node 20+, Chromium, FFmpeg avec libvpx et libopus, et un accès en lecture à `/proc/<pid>/smaps_rollup` pour les processus lancés. Depuis la racine du dépôt :

```sh
npm ci && npm run build
dossier=$(mktemp -d /tmp/dsk-chromium-XXXXXX)
# Facultatif : export CHROME_PATH=/chemin/vers/chromium
ffmpeg -nostdin -v error -f lavfi -i 'testsrc2=size=576x1024:rate=30' \
  -f lavfi -i 'sine=frequency=440' -t 6 -c:v libvpx -deadline realtime \
  -cpu-used 8 -threads 2 -b:v 650k -c:a libopus -b:a 32k "$dossier/portrait.webm"
node tests/android/compare-linux.mjs "$dossier/portrait.webm" > "$dossier/serie.ndjson"
# Même fichier ; cette fois, seulement les essais 5 et 7M, VideoFrame masqué dans les pages de test.
DSK_TEST_NO_VIDEO_FRAME=1 node tests/android/compare-linux.mjs "$dossier/portrait.webm" 5 7M > "$dossier/repli.ndjson"
```

Un navigateur par ligne de la matrice, périphériques artificiels, chargement de `dist/` sans serveur, pas de pont natif. Les sorties indiquent les PID, l'heure UTC, la PSS en KiB du navigateur, de son processus de rendu et de **tout l'arbre Chromium**, puis l'état final. `fallback` signale le masquage demandé ; `state.frame` indique le chemin réellement emprunté, y compris un repli spontané. Ne pas additionner les colonnes au total.

**Geste sur les deux bancs automatisés :** la glissade horizontale part d'une tranche et doit la faire défiler. Le pilote centre ensuite le Master, vérifie que le point de contact atteint bien le curseur et mesure le gain après le geste vertical. Si un ancien moteur calcule un curseur horizontal malgré `writing-mode: vertical-lr`, il enregistre séparément `vertical` et un contrôle `horizontal` supplémentaire, signale l'écart et vérifie les changements de gain sur X. **Ce contrôle ne valide pas le réglage vertical.** Les deux axes utilisent des événements tactiles, sans réécriture de la valeur du fader ni du CSS. Sur le téléphone, conserver le geste vertical normal et signaler s'il reste sans effet.
