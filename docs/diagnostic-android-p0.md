# P0 — Retour à l'accueil Android pendant une production DSK-MV

**12 décembre 2026 · [Incident #31](https://github.com/Dskilushang/DSK-MV-switcher/issues/31) ouvert · [Protocole de reproduction et collecte ADB](../tests/android/README.md)**

**Constat sur le téléphone :** Android a enregistré la fin du processus principal `com.dskmv.app` **PID 20350** au premier plan, raison **`REASON_LOW_MEMORY` (3)**. Le retour à l'accueil signalé ne se réduit donc pas à un panneau AUDIO fermé. La sortie d'un processus isolé WebView est enregistrée 98 ms plus tôt. Les traces ne permettent pas d'identifier le premier événement causal, une allocation fautive ou un crash Java/natif. Elles ne permettent pas non plus d'attribuer toutes les disparitions au même mécanisme.

**Reproduction distincte en laboratoire :** sur un émulateur Android 14, la même disparition de l'Activity est survenue dès l'essai 1, sans caméra, MEDIA ou moteur audio. Logcat et Android établissent une **mort de dépendance (12)** : l'hôte était client d'un fournisseur de polices de Google Play Services. La suppression du processus WebView a suivi, pas précédé, celle de l'hôte. Ce n'est **pas** la raison 3 enregistrée sur le téléphone.

**Chemin WebView vérifié séparément :** dans un test volontaire sur un autre émulateur, DSK reçoit bien `onRenderProcessGone didCrash=true`. Comme la perte n'est pas traitée, Chromium déclenche alors un crash natif de l'hôte (`CRASH_NATIVE`, 5). Ce contraste permet de reconnaître ce chemin **sans l'attribuer au Z2453**.

**Série Android complète :** après stabilisation de l’émulateur, [huit essais et un témoin sans REC](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/49022546687) ont livré 126 relevés des deux PID sans nouvelle perte pendant les mesures. Le pic échantillonné de PSS du rendu passe de 109,6 à 324,2 Mio avec REC, désactivé lors de l'incident physique. Sur le WebView 113 du banc, le Master répond sur l'axe horizontal et non comme attendu sur l'axe vertical.

**Limite décisive :** les deux exports privés disponibles précèdent la fusion de la PR #34. **Aucun essai sur le Z2453 n'est attesté pour le `main` analysé**. Cette PR apporte des moyens de mesure et des résultats, pas un correctif de l'application. Elle ne doit pas servir à clôturer #31.

## Référence vérifiée avant modification

- `main` distant : [`466a4e0b10bdbcc450361f6d3c3ec18429ca33ca`](https://github.com/Dskilushang/DSK-MV-switcher/commit/466a4e0b10bdbcc450361f6d3c3ec18429ca33ca), arbre `5ba8aa3d611b8085416e8de819adb24cdf4f0a01`. Les sources et les dépendances applicatives sont identiques dans la PR de diagnostic, mais chaque compilation Actions porte son propre `buildRun`.
- [PR #33](https://github.com/Dskilushang/DSK-MV-switcher/pull/33/files) relue intégralement : `4dc308f` → `feeaedf`, fusion `73763e6`, 12 fichiers, +732/−148. L'arbre fusionné égale celui du commit de la PR.
- [PR #34](https://github.com/Dskilushang/DSK-MV-switcher/pull/34/files) déjà intégrée : `73763e6` → `e9e23c4`, fusion `466a4e0` à 03:34:18 UTC, même arbre que `e9e23c4`. Elle modifie notamment le rendu et les sorties audio. On ne peut pas extrapoler un résultat obtenu avant cette fusion au binaire actuel.

## 1. Preuves Android physiques

Appareil signalé dans les rapports : Z2453, Android 14 / API 34, WebView Chrome 158.0.8127.92, vue 719 × 327 à DPR 2. Horaires ci-dessous en **UTC le 12/12**, sauf indication contraire ; le journal natif est en UTC+01:00. Les fichiers bruts ne sont pas publiés.

- **F1** (export 02:48:03.022Z) : 390 entrées, 56 instantanés, pas d'historique des sorties exploitable. Les trois entrées Web `fatal` 348, 470 et 652 importent un journal ne contenant que des `[INFO]`. Sur les sessions du 12/12, PID 14290 → 15646 → 16440 → 17423, raisons **inconnues**. Le PID 16440 répond encore à 02:47:39.418, soit 64,558 s après la fin du réglage Master (entrée 635). Ni le mot `fatal` de cet ancien export ni une succession de PID ne suffisent à diagnostiquer un crash.
- **F2** (export 03:01:33.348Z) : 86 entrées sur 3 sessions, 13 instantanés, 0 `fatal`, 0 `error`, 1 avertissement audio initial. Les identifiants du lecteur et l'historique corrélé sont cohérents avec #33 ; les événements « Flux PGM partagé (re)créé à 30 FPS » correspondent au rendu antérieur à #34. Pas de `buildRun` : **SHA exact de l'APK non prouvable** à partir des fichiers.

### Sorties `ApplicationExitInfo` de F2

Dédupliquer `entries[].details.native.historicalProcessExits` par `(processName, pid, timestamp)` : **14 occurrences, 3 sorties**, pas 14 arrêts. Les deux dernières sont présentes aux entrées 104 et 105. `androidProcess.previousExit` du nouvel hôte 21381 confirme la correspondance **nom + PID 20350 + intervalle** entre `previousObservedAt` 02:58:49.045 et `processObservedAt` 03:01:01.259. L'historique du paquet peut aussi inclure un [service externe lié](https://github.com/aosp-mirror/platform_frameworks_base/blob/android-14.0.0_r1/core/java/android/app/ActivityManager.java#L4060-L4085).

| Heure UTC | Processus / PID | Raison / statut / importance | PSS / RSS rapportées (KiB) | Description Android |
|---|---|---|---:|---|
| 02:58:30.560 | `com.dskmv.app` 19417 | `LOW_MEMORY` 3 / 0 / 100 | 133855 / 246500 | `[FORCE STOP] stop com.dskmv.app due to from pid 963` |
| 03:00:47.395 | WebView `sandboxed_process0` 20382 | `LOW_MEMORY` 3 / 0 / 400 | 113879 / 167644 | `[ISOLATED NOT NEEDED] isolated not needed` |
| **03:00:47.493** | **`com.dskmv.app` 20350** | **`LOW_MEMORY` 3 / 0 / 100** | **81329 / 145476** | vide |

- **04:00:47.493 heure locale**, instant Android `1797044447493`. Importance 100 = premier plan, 400 = cache. `status=0` n'est pas une preuve de sortie volontaire. Le code n'est ni `EXIT_SELF` (1), ni `CRASH` (4), ni `CRASH_NATIVE` (5), ni `ANR` (6). Voir [codes](https://github.com/aosp-mirror/platform_frameworks_base/blob/android-14.0.0_r1/core/java/android/app/ApplicationExitInfo.java#L65-L113) et [importance](https://github.com/aosp-mirror/platform_frameworks_base/blob/android-14.0.0_r1/core/java/android/app/ActivityManager.java#L3487-L3492).
- L'historique nomme `com.google.android.webview:sandboxed_process0:org.chromium.content.app.SandboxedProcessService0:0`. Le libellé `ISOLATED NOT NEEDED` est compatible avec le [nettoyage d'un isolat sans service](https://github.com/aosp-mirror/platform_frameworks_base/blob/android-14.0.0_r1/services/core/java/com/android/server/am/OomAdjuster.java#L1360-L1371). Le système de référence peut [mettre à jour la raison sans réécrire la description](https://github.com/aosp-mirror/platform_frameworks_base/blob/android-14.0.0_r1/services/core/java/com/android/server/am/AppExitInfoTracker.java#L485-L515). Conserver les deux champs. Ne pas déduire de ces 98 ms que le rendu a tué l'hôte ni l'inverse. **19417 est ambigu** : pause à 02:58:24.145, mention `FORCE STOP`, initiateur non identifié ; ne pas le compter comme reproduction certaine « caméra seule ».

### Dernières actions du PID 20350

| UTC | Fait enregistré |
|---|---|
| 02:58:49.081 → 02:58:51.954 | Plugin chargé, puis session Web. |
| 02:59:12.996 → 02:59:18.340 | MEDIA 576 × 1024 chargé puis lu, muet, sans routage, boucle **OFF**. |
| 02:59:28.499 → 02:59:34.551 | AudioEngine à 44,1 kHz ; dernière reprise de l'Activity à 02:59:33.756. La première demande micro sert à l'énumération, pas à CH1. |
| 02:59:47.671 → 02:59:48.132 | Geste Master 1 → 2 **avant** la connexion des deux tranches. Fin du geste 59,361 s avant la sortie. |
| 02:59:52.808 → 03:00:06.147 | Écoute locale à 34 %, CH2 connecté à 02:59:59.501 (gain 2), puis écoute OFF. Pic Master L/R à +6,5 dB à 03:00:04.531 : risque de saturation, pas une trace d'arrêt. |
| 03:00:10.585 → 03:00:17.060 | Fermeture d'AUDIO, caméra 640 × 480 à 30 i/s à 03:00:15.226, réouverture d'AUDIO. Même PID. |
| 03:00:30.272 → 03:00:38.954 | CH1 connecté, gain ensuite à 1,96. Deux captures mono 44,1 kHz. Dernier défilement enregistré. |
| 03:00:39.765 | Entrée 98 : visible, PGM 1280 × 720 à 30 i/s, caméra active, MEDIA non pausé `readyState=2`. Ce dernier indicateur n'est pas une erreur de codec. |
| 03:00:42.985 | Entrée 99 : moteur `running`, CH1/CH2 connectés, Master 2, RMS −27,1 dB et pic −16,2 dB des deux côtés, aucune alerte. Aucune trace de REC ou LIVE actifs. |
| 03:00:47.395 → 03:00:47.493 | Sorties ci-dessus. Derniers écarts avant l'arrêt de l'hôte : caméra 32,267 s, CH1 17,221 s, mémoire 7,728 s, audio 4,508 s. |
| 03:01:01.283 → 03:01:05.537 | Nouveau PID 21381, puis nouvelle session. Impossible d'inférer le mode de réouverture. |

**Journal natif F2 :** 15 messages `INFO`. Pour 20350, aucune trace persistée de `onStop`, `onDestroy`, `onTrimMemory`, `onLowMemory`, `WebView.onRenderProcessGone`, exception non interceptée ou service LIVE. La dernière trace native de ce PID est `Activity.onResume`. Pas de Logcat système, de trace ANR ou de tombstone fournis. Un hôte supprimé peut ne plus écrire ; absence de message ≠ absence d'événement. L'ordre de F2 diffère de celui de #31 (les deux canaux déjà ouverts lors du geste) : tester les deux.

### Mémoire physique disponible dans F2

Mio, arrondis à deux décimales. La **PSS** répartit le coût des pages partagées entre processus ; la **RSS** inclut toutes les pages résidentes, y compris celles partagées. Les lectures de deux PID ne sont pas simultanées. `Debug.getMemoryInfo()` échantillonne **uniquement le processus appelant** ; le tas Java n'est pas le tas JS, la PSS ni la mémoire de l'ensemble appareil + GPU. RAM annoncée 1 897,2 Mio, seuil `ActivityManager` 144 Mio, plafond du tas Java 128 Mio.

| UTC | PID / entrée | Charge à cet instant | PSS hôte | Java utilisé | Disponible système |
|---|---|---|---:|---:|---:|
| 02:57:46.298 | 19417 / 5 | Initiale | 83,44 | 6,70 | 668,01 |
| 02:58:00.639 | 19417 / 7 | Caméra | 118,02 | 5,05 | 619,28 |
| 02:58:17.461 | 19417 / 8 | Caméra | 158,58 | 6,48 | 530,65 |
| 02:58:52.384 | 20350 / 13 | Initiale | 76,84 | 12,60 | 798,32 |
| 02:59:07.327 | 20350 / 14 | Moniteur | 83,80 | 5,36 | 765,12 |
| 02:59:22.160 | 20350 / 17 | MEDIA | 84,95 | 5,96 | 736,08 |
| 02:59:37.163 | 20350 / 27 | MEDIA + moteur | 107,27 | 7,68 | 770,02 |
| 02:59:52.128 | 20350 / 59 | Après le Master | 108,35 | 8,25 | 783,57 |
| 03:00:07.188 | 20350 / 74 | MEDIA + CH2, écoute OFF | 127,74 | 8,78 | 726,84 |
| 03:00:22.457 | 20350 / 86 | + caméra | 126,41 | 5,83 | 660,10 |
| 03:00:39.765 | 20350 / 98 | + CH1 | 132,55 | 7,23 | 461,82 |
| 03:01:06.012 | 21381 / 104 | Réouverture | 77,42 | 6,44 | 788,84 |
| 03:01:20.738 | 21381 / 105 | Moniteur | 77,94 | 6,89 | 841,90 |

En **17,308 s** (86 → 98) la mémoire disponible baisse de **198,28 Mio** alors que la PSS hôte monte de **6,14 Mio**. On ne peut pas affecter le reste à WebView par soustraction. `systemLowMemory=false` sur les 13 clichés ne décrit pas les 7,728 s finales. À l'entrée 98 : PSS native 4 998 KiB, Dalvik 909 KiB, `otherPssKb` 95 552, `privateDirtyKb` 30 960 ; ces catégories ne constituent pas un bilan additif exhaustif. Pas d'épuisement démontré du tas Java.

La seule mesure du **rendu 20382** est celle conservée par Android : **111,21 Mio PSS / 163,71 Mio RSS** ; hôte 20350 : **79,42 / 142,07 Mio**. Il s'agit des [derniers échantillons connus du système](https://github.com/aosp-mirror/platform_frameworks_base/blob/android-14.0.0_r1/core/java/android/app/ApplicationExitInfo.java#L709-L737), pas d'un pic ni de mesures synchrones à la mort. **La courbe WebView physique et la fenêtre finale manquent.**

### Contrepoint physique : F1, sans raison de sortie

Pour les quatre PID observés le 12/12 dans l'ancien format, même unité (Mio), de la première à la dernière **mesure**. Ne pas confondre cette plage avec la durée de vie du processus. Aucune courbe de rendu dans F1.

| PID | Plage UTC | Mesures | PSS hôte début / max / fin | Disponible début → fin | Contexte |
|---:|---|---:|---:|---:|---|
| 14290 | 02:41:55.414 → 02:43:40.772 | 8 | 80,7 / 172,3 / 172,3 | 696,9 → 451,7 | Caméra, MEDIA puis AUDIO ; deux connexions après le dernier cliché |
| 15646 | 02:44:10.955 → 02:44:56.305 | 4 | 72,9 / 148,7 / 134,3 | 851,6 → 464,0 | Caméra, une entrée, fermeture du panneau à 02:45:04.033 |
| 16440 | 02:45:20.858 → 02:47:39.418 | 10 | 72,3 / 207,6 / 139,8 | 944,0 → 416,7 | MEDIA, une entrée, Master, fermeture du panneau puis caméra à 02:47:16.207 |
| 17423 | 02:47:56.994 | 1 | 74,6 | 911,3 | Nouvelle session |

Quand le disponible chute entre 02:47:20.581 et 02:47:39.418, la PSS du PID 16440 **baisse** aussi. L'entrée 645 montre deux éléments vidéo à 640 × 480 ; elle ne démontre pas deux ouvertures matérielles. Un renouvellement d'hôte après ces mesures ne suffit pas à imputer un `LOW_MEMORY` à F1.

## 2. Audit des chemins de sortie et des ressources

| Fichiers examinés | Ce que fait réellement le code | Conséquence pour le diagnostic |
|---|---|---|
| [DskNativeDiagnostics.kt](../native/dsk-streaming/android/src/main/java/com/dskmv/streaming/DskNativeDiagnostics.kt#L25-L63) | #33 déplace le [gestionnaire préexistant](https://github.com/Dskilushang/DSK-MV-switcher/blob/4dc308f1d27a39d7358c41193632d3fd6d216408/native/dsk-streaming/android/src/main/java/com/dskmv/streaming/DskStreamingPlugin.kt#L32-L47) au niveau du processus et conserve le PID et l'heure de première observation. Il tente d'écrire `[FATAL]`, puis délègue au gestionnaire précédent. **Seulement en son absence, après exception non interceptée**, `Process.killProcess(Process.myPid())` puis `exitProcess(10)`. Journal tournant, lecture limitée à 120 000 octets. | Seul chemin explicite de mort de l'hôte trouvé dans DSK. Aucun appel depuis le geste, MEDIA ou la caméra. Pas de trace de cette branche dans F2 ; elle ne capte ni un arrêt brutal par Android ni tous les signaux natifs. |
| [DskStreamingPlugin.kt](../native/dsk-streaming/android/src/main/java/com/dskmv/streaming/DskStreamingPlugin.kt#L36-L165), [index.d.ts](../native/dsk-streaming/src/index.d.ts) | #33 journalise pause, reprise, arrêt et destruction. API ≥ 30 : `getHistoricalProcessExitReasons(packageName, 0, 8)`, noms, codes, PSS/RSS et échec de lecture explicite. API ≥ 26 : écouteur enregistré dans `handleOnStart`, retiré dans `handleOnDestroy`. | Le journal natif indique **le PID hôte**. Le callback WebView consigne `didCrash` et `rendererPriorityAtExit`, pas le PID isolé. [`didCrash=false`](https://github.com/aosp-mirror/platform_frameworks_base/blob/android-14.0.0_r1/core/java/android/webkit/RenderProcessGoneDetail.java#L31-L52) indique une suppression par le système, pas sa raison exacte. L'historique est borné ; ne pas prendre automatiquement la première ligne. |
| Capacitor Android 6.2.3 généré, `MainActivity`, `BridgeActivity`, `Bridge`, `BridgeWebViewClient` | Après `cap add` et `cap sync`, `MainActivity` étend simplement `BridgeActivity`. Le plugin DSK figure dans `capacitor.plugins.json`. `Bridge.Builder.create()` remplace les écouteurs après le chargement des plugins. `onStart()` appelle ensuite `handleOnStart()`. Le client WebView agrège par **OU** les résultats des écouteurs. | Le branchement est présent. DSK retourne **`false`**, ne réutilise pas la WebView morte, ne déclare pas de récupération et ne relance rien. Si aucun écouteur ne traite la perte, le [comportement Android par défaut](https://github.com/aosp-mirror/platform_frameworks_base/blob/android-14.0.0_r1/core/java/android/webkit/WebViewClient.java#L565-L591) peut entraîner la fin de l'hôte. **Chemin possible, non attesté dans F2.** |
| [diagnostics.ts](../src/services/diagnostics.ts#L102-L164), [SystemPanel.tsx](../src/SystemPanel.tsx), [vite.config.ts](../vite.config.ts) | #33 sépare les journaux natif et Web, regroupe les répétitions `debug` sur 500 ms, écrit les bornes de geste et erreurs sans ce délai, limite à 500 entrées et vise 450 000 caractères. Instantané au démarrage puis toutes les 15 s sans requête concurrente. #34 ajoute `buildRun` et `programCanvas`. | Trous dans les numéros possibles ; un arrêt peut perdre les dernières traces. `previousExit` exclut les autres noms, PID et dates. `null` n'exclut pas une sortie. Le rapport compile plusieurs sessions ; isoler la bonne avant toute comparaison. |
| [AndroidManifest.xml](../native/dsk-streaming/android/src/main/AndroidManifest.xml), [DskStreamingService.kt](../native/dsk-streaming/android/src/main/java/com/dskmv/streaming/DskStreamingService.kt), [App.tsx — LIVE](../src/App.tsx#L1086-L1138) | Service de premier plan `specialUse`, non exporté, sans processus distinct déclaré. Démarré pour LIVE/OBS, pas pour AUDIO/REC. Verrous CPU/Wi-Fi relâchés à la destruction. `stopSelf()` / `stopService()` arrêtent **le service**. `onTaskRemoved` journalise. `START_STICKY` concerne le service, pas un redémarrage de l'interface. Échec de démarrage du service : `[FATAL]` puis exception propagée. | Aucune de ces traces dans F2. Vérifier séparément les verrous et l'état réel du service lors d'une perte OBS, sans déduire cet état du seul bouton LIVE. |
| [App.tsx — MEDIA](../src/App.tsx#L49-L132) et [caméra](../src/App.tsx#L345-L441), [CameraLanReceiver.ts](../src/video/CameraLanReceiver.ts) | #33 : `getUserMedia` vidéo seule, session annulable, arrêt des pistes, retrait de `srcObject`, traitement de `ended` et des demandes tardives. MEDIA : retrait de la route, pause, suppression de `src`, `load()` et révocation du blob sans décharger un remplacement. Les sessions caméra distantes utilisent des pairs WebRTC distincts. | Fermer une fenêtre ne retire pas une source. Les images caméra et MEDIA peuvent rester décodées ensemble sous AUDIO. Pas d'événement caméra `ended` ni d'erreur du lecteur dans la fenêtre F2. |
| [PGM avant #34](https://github.com/Dskilushang/DSK-MV-switcher/blob/73763e6469a14488e3d704833fdd02d3c24ffb7d/src/App.tsx#L263-L320), [PGM actuel](../src/App.tsx#L512-L734), [videoFrames.ts](../src/video/videoFrames.ts) | Au stade #33 : dessin direct depuis les vidéos, capture PGM à 30 i/s et lecteur de contrôle même hors REC. #34 : un canvas 1280 × 720 pour moniteur et DIRECT, capture réservée à REC, dessin suspendu en mode `covered`. Copie RGBA réutilisable par vidéo avec une copie en attente, fermeture de `VideoFrame` en `finally`. Repli sur le rendu natif si incompatible, transformé ou source de plus de 2 073 600 pixels. | Vérifier `Tampon vidéo réutilisable actif` **ou** `Rendu vidéo natif conservé` et le mode du canvas. `covered` n'est pas la fin du flux. Avec l’essai 5, la caméra alimente PGM ; sans transition, MEDIA en PVW est lu mais pas recopié en continu sur le canvas PGM. Le chemin réellement pris par le Z2453 sous #34 reste inconnu. |
| [AudioMixerPanel.tsx](../src/AudioMixerPanel.tsx#L165-L285), [AudioEngine.ts](../src/audio/AudioEngine.ts), [AudioNetworkPanel.tsx](../src/AudioNetworkPanel.tsx), [AudioLanTransport.ts](../src/audio/AudioLanTransport.ts) | #33 : défilement `pan-x`/`pan-y` hors fader, `touch-none` sur le fader, état visuel local, gain immédiat lissé sur 15 ms, mesures toutes les 120 ms si ouvert, tampon de 2 048 échantillons partagé, déconnexion ciblée des pistes perdues. #34 : six lectures par cycle pour deux entrées (pré/post et Master L/R), flux ISO créés à la demande PC et libérés à la déconnexion, au lieu de 16 destinations ISO d'emblée. | Les huit tranches restent présentes. Fermer AUDIO arrête le relevé rapide, pas le moteur, les entrées ou le PGM. Le monitoring est une branche distincte. L'écart de 59 s dans F2 ne prouve pas une défaillance du curseur. |
| [App.tsx — REC](../src/App.tsx#L840-L1064), [pont MediaStore](../native/dsk-streaming/android/src/main/java/com/dskmv/streaming/DskStreamingPlugin.kt#L211-L363), [DskVideoEncoderProbe.kt](../native/dsk-streaming/android/src/main/java/com/dskmv/streaming/DskVideoEncoderProbe.kt) | REC capture le canvas à 30 i/s, reprend l'audio PGM, arrête uniquement sa vidéo. `MediaRecorder` émet par blocs d'environ 1 s ; sur Android, file asynchrone, conversion base64, écriture, finalisation ou abandon MediaStore. Sur navigateur, les blocs restent en mémoire jusqu'à l'arrêt. La sonde H.264 utilise des images de test et libère ses ressources en `finally`, hors chemin REC normal. | Une file d'écriture en retard est à mesurer pendant REC, pas une explication de F2. `finishVideoRecording()` ferme un fichier, **pas** une Activity. |
| [package.json](../package.json), [verrou](../package-lock.json), [tests](../tests/android-mixer.test.mjs), [README](../README.md) | Autres changements #33 : Playwright Core 1.56.1 en développement, commande de test, 5 cas initiaux et procédure téléphone. #34 porte la suite à 11 cas. | Aucun contrôle de durée de vie Android dans ces fichiers. Le pont simulé n'exerce pas l'OS. |

Recherche dans le code DSK et le projet Capacitor généré : pas d'appel DSK à `Activity.finish()`, `finishAffinity()`, `finishAndRemoveTask()`, `moveTaskToBack()`, `System.exit()`, `Runtime.halt()`, `App.exitApp()` ou `window.close()` dans ces chemins. La navigation système et la décision d'Android restent externes à ce constat.

## 3. Essais de laboratoire sur le code de `main`

[Configurations détaillées et commandes](../tests/android/README.md). Les numéros 1 à 8 suivent la demande. **7M** ajoute MEDIA à 7, sans REC, pour pouvoir isoler l'ajout de REC en 8. Les séries utilisent des sessions froides indépendantes et des fenêtres planifiées de 0 à 65 s, avec des mesures toutes les 5 s. Le coût des gestes peut décaler les relevés : les tableaux indiquent les heures réelles. Les maxima sont **des maxima échantillonnés**, pas des pics instantanés. On ne combine ni les PID ni les résultats d'un banc à l'autre. Les captures AVD sont conservées 14 jours dans Actions ; les principales valeurs et traces sont donc consignées ci-dessous.

### Android 14 émulé : une perte d'hôte capturée de bout en bout

[Run 49018826183, tentative 2](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/49018826183/attempts/2) · [capture AVD](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/49018826183/artifacts/16635744443) · [recoupement des traces sauvegardées](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/49019761896/job/150778306985). Référence de test `f10bb75`, même code applicatif que `466a4e0`. Google APIs x86_64, API 34, WebView 113.0.5672.136, `MemTotal` 2 534 552 KiB. Le premier démarrage de l'image venait d'avoir lieu. **Essai 1, application seule** : premier plan, pas de capture, pas de média, pas d'entrée audio, pas de REC ou LIVE.

| Heure appareil UTC | PSS / RSS hôte 3099 (KiB) | PSS / RSS rendu 3430 (KiB) | `MemAvailable` (KiB) | État |
|---|---:|---:|---:|---|
| 19:59:41.193 | 81406 / 208136 | 49697 / 145756 | 1103908 | Reprise confirmée |
| 20:00:36.012 | 73617 / 176352 | 51421 / 145472 | 1036656 | t + 55 s |
| 20:00:40.999 | 70018 / 159872 | 39470 / 122880 | 985236 | Dernière lecture avec les deux PID |
| 20:00:45.990 | absent | absent | 1090056 | Autre activité au premier plan |

Extraits recoupés de `logcat.txt`, `native.txt`, `exits.txt` et `matrix.ndjson` (heures UTC ; lignes abrégées) :

```text
19:59:28.963  Force stopping com.dskmv.app ... from pid 3021   [préparation, avant l'essai]
19:59:30.052  ActivityManager: Start proc 3099:com.dskmv.app
19:59:33.583  Start proc 3430:com.google.android.webview:sandboxed_process0... for {com.dskmv.app/...}
19:59:34.273  [INFO] pid=3099 Activity.onResume
20:00:43.306  am_kill: [0,3099,com.dskmv.app,0,depends on provider com.google.android.gms/.fonts.provider.FontsProvider in dying proc com.google.android.gms.persistent (adj -10000)]
20:00:43.355  am_proc_died: [0,3099,com.dskmv.app,0,2]
20:00:43.383  ActivityManager: Killing 3430:com.google.android.webview:sandboxed_process0...: isolated not needed
20:00:43.384  ActivityTaskManager: Force removing ActivityRecord{... com.dskmv.app/.MainActivity ...}: app died, no saved state
20:00:43.385  wm_finish_activity: [...,com.dskmv.app/.MainActivity,proc died without state saved]
20:00:43.478  am_proc_died: [0,3430,com.google.android.webview:sandboxed_process0...,900,17]
```

`ApplicationExitInfo` de **3099** : `reason=12 (DEPENDENCY DIED)`, `subreason=0`, statut 0, importance 100. Pour **3430** : `reason=1 (EXIT_SELF)`, `subreason=17 (ISOLATED NOT NEEDED)`, statut 0, importance 400. L'entrée du rendu est la plus récente, **pas celle de l'application**. Pas de callback `onRenderProcessGone` ni de fatal dans le journal natif. Le retrait de l'Activity est ici la **conséquence** de la mort du processus. La ligne de Logcat correspond au [traitement par Android de la perte d'un fournisseur lié](https://github.com/aosp-mirror/platform_frameworks_base/blob/android-14.0.0_r1/services/core/java/com/android/server/am/ContentProviderHelper.java#L1791-L1805). On ne sait pas pourquoi le fournisseur a disparu ni quelle bibliothèque a créé la liaison. Pas d'appel direct à ce fournisseur trouvé dans DSK. Ne pas confondre une mention de `lowmemorykiller` à propos d'un PID déjà parti avec une décision de tuer l'hôte pour manque de mémoire.

**Le contrôle a échoué et s'est arrêté**, sans relance de DSK. Cette perte après 62,113 s d'observation est conservée séparément. Les essais 2–8 n'ont pas été exécutés dans cette série interrompue. Les mesures suivantes utilisent une nouvelle image de même type, avec une attente fixe de 120 s avant le premier lancement pour séparer l'initialisation du système des scénarios. Aucun service n'est désactivé.

### Séries Android après stabilisation

<details>
<summary>Premier passage : essais 1 à 5 mesurés, essai 6 sans contact avec le Master</summary>

[Run 49019900606](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/49019900606/job/150779304972) · [capture](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/49019900606/artifacts/16635729490) · `1be8b97`, WebView 113.0.5672.136, `MemTotal` 2 534 548 KiB. 14 couples de lectures par scénario. Démarrage à froid **entre** les essais. Les PID ne changent pas **dans** les fenêtres. Le retour à l'accueil spontané du premier AVD ne s'est pas reproduit ici.

| Essai | UTC appareil | PID hôte / rendu | PSS max hôte / rendu (KiB) | Résultat |
|---|---|---|---:|---|
| 1 | 20:09:01.333 → 20:10:06.290 | 6192 / 6241 | 85446 / 52931 | Configuration vérifiée |
| 2 | 20:10:15.795 → 20:11:20.787 | 7332 / 7364 | 88923 / 58655 | Configuration vérifiée |
| 3 | 20:11:31.925 → 20:12:36.922 | 8294 / 8324 | 90692 / 71096 | Configuration vérifiée |
| 4 | 20:12:50.886 → 20:13:55.864 | 9231 / 9276 | 85146 / 81208 | Configuration vérifiée |
| 5 | 20:14:08.805 → 20:15:13.830 | 10443 / 10471 | 96371 / 84292 | Configuration vérifiée |
| 6 | 20:15:31.264 → 20:16:35.987 | 11388 / 11431 | 93582 / 89779 | **Geste non reçu** |

Le contrôle 6 a **échoué sur le geste**, pas sur une perte de PID : deux traces de défilement, **zéro** marqueur Master et sept valeurs à 1. CH1/2 connectés, moteur actif à 48 kHz. Les dernières sorties étaient celles des PID de l'essai **5**, à 20:15:14.453 (`USER_REQUESTED` 10 / `FORCE STOP` 21) et .454 (`ISOLATED NOT NEEDED`), **après** sa dernière mesure et **avant** l'essai 6. Ce sont les effets attendus du `am start -S` de préparation. Pas d'essai 7 ou 8 dans cette passe.

Sur Chromium 113 Linux, reproduction de deux problèmes de mesure distincts : le centre annoncé par `getBoundingClientRect` était hors écran (x ≈ 758 pour 719 px) avec le [zoom de panneau à 90 %](../src/index.css#L120-L127). Le point corrigé atteignait l'`input` (x ≈ 682) mais le style calculé était `horizontal-tb` malgré `writingMode: 'vertical-lr'`. Glissement vertical : marqueurs présents, gain à 1 ; horizontal : gain modifié. Sur Chromium 141 le déplacement vertical suffit. Ce contrôle ne démontre pas un défaut de geste sur le téléphone : **F2 contient un mouvement Master complet 1 → 2.** Le pilote vérifie désormais le défilement, la cible par `elementFromPoint`, les annulations et les valeurs sur chaque axe sans modifier le style du produit.

</details>

<details>
<summary>Deuxième passage : 1 à 6 mesurés, interruption du pilote avant la mesure de 7</summary>

[Run 49020887067](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/49020887067/job/150782520635) · [capture](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/49020887067/artifacts/16636769662) · `12c8949`, WebView 113.0.5672.136, `MemTotal` 2 534 552 KiB. PSS en Mio, début / maximum / fin. RSS et disponible en Mio aussi. 14 relevés au premier plan par ligne, PID inchangés pendant chaque fenêtre. Pas de signalement d'erreur dans les sessions mesurées.

| Essai | UTC appareil | PID hôte / rendu | PSS hôte | PSS rendu | RSS max hôte / rendu | Min. disponible |
|---|---|---|---:|---:|---:|---:|
| 1 | 20:19:03.045 → 20:20:08.036 | 6241 / 6274 | 82,5 / 82,7 / 80,1 | 48,6 / 51,6 / 51,6 | 205,7 / 144,3 | 1012,4 |
| 2 | 20:20:16.231 → 20:21:21.249 | 7306 / 7338 | 86,6 / 86,6 / 86,4 | 56,3 / 57,3 / 56,5 | 211,7 / 152,0 | 1020,2 |
| 3 | 20:21:30.234 → 20:22:35.232 | 8261 / 8294 | 89,0 / 89,0 / 88,4 | 68,2 / 69,7 / 64,5 | 217,9 / 164,3 | 977,6 |
| 4 | 20:22:46.098 → 20:23:51.087 | 9230 / 9265 | 84,0 / 84,1 / 83,8 | 71,2 / 79,8 / 74,8 | 208,4 / 174,2 | 968,0 |
| 5 | 20:24:00.736 → 20:25:05.727 | 10346 / 10374 | 92,5 / 94,7 / 94,7 | 71,9 / 75,3 / 67,7 | 225,7 / 172,0 | 989,8 |
| 6 | 20:25:19.483 → 20:26:23.616 | 11283 / 11312 | 87,8 / 91,4 / 91,4 | 77,5 / 83,9 / 81,9 | 218,3 / 180,2 | 989,6 |

En 6, le Master reçoit **28 marqueurs** sans annulation : sept gestes verticaux se terminent tous au gain 1, les sept contrôles horizontaux alternent 2 et 0. La caméra 640 × 480 à 30 i/s déclenche ici `Rendu vidéo natif conservé` / `Conversion RGBA indisponible`. Le son est échantillonné à 48 kHz.

Le pilote échoue ensuite en **préparation** de 7 (`touch did not scroll the strips`). Après l'arrêt volontaire de 11283 à 20:26:23.930, Logcat indique le démarrage de **12302** à 20:26:24.352, de **12333** à .996 puis la connexion caméra à 20:26:28.448. Pas d'arrêt inattendu de ces PID établi. Aucune mesure de 7, 7M ou 8 dans cette passe. Le pilote suivant fixe la position de départ des tranches, espace les mouvements et relève `scrollLeft` avant/après le geste. Une erreur tactile reste un échec du job, mais ne fait plus perdre les mesures suivantes ; une disparition de processus interrompt toujours immédiatement la série.

</details>

#### Passage complet · 8 scénarios + témoin 7M

**[Run Android 49022546687](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/49022546687/job/150788089468) réussi** · [mesures et traces](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/49022546687/artifacts/16637364587) · [recoupement avec la capture](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/49024518492/job/150793789856). `e484b86`, code applicatif de `466a4e0`, `buildRun=49022546687` vérifié dans les 9 sessions. Un même AVD pour les neuf essais : Android 14 Google APIs x86_64, deux cœurs, rendu logiciel, WebView 113.0.5672.136, vue 720 × 352 à DPR 2. **`MemTotal` mesuré : 2 534 556 KiB** (2 475,2 Mio, et non les 2 048 Mio demandés au lanceur). Ce n'est pas le Z2453 de 1 897,2 Mio.

- Caméra virtuelle 640 × 480, 30 i/s déclarées ; même mire VP8/Opus 576 × 1024 à 30 i/s de 6 s en boucle, muette, sans routage, en PVW lorsqu'elle est demandée. AUDIO : deux entrées virtuelles, moteur `running` à 48 kHz, huit tranches et deux vumètres PGM présents. Écoute à 18 % en 7, 7M et 8. PGM 1280 × 720, `monitor` en 1/2/3/5, `covered` en 4/6/7/7M et `recording` en 8. Pas de LIVE.
- **126 relevés appariés** : 14 par essai, Activity reprise, même hôte et même isolat lié à DSK tout au long de chaque fenêtre, sans erreur rapportée par la page. `dumpsys meminfo --local -s` par PID. **En Mio : PSS début / maximum / fin**, maxima RSS séparés, minimum de `MemAvailable` système. Les maxima ne sont pas forcément simultanés. Ne pas additionner les RSS.

| Essai | UTC appareil | PID hôte / rendu | PSS hôte | PSS rendu | RSS max hôte / rendu | Min. disponible |
|---|---|---|---:|---:|---:|---:|
| 1 · Seule | 20:35:32.620 → 20:36:37.609 | 6345 / 6387 | 82,3 / 82,6 / 79,6 | 48,8 / 51,9 / 51,9 | 208,0 / 148,3 | 1003,3 |
| 2 · Caméra | 20:36:47.510 → 20:37:52.492 | 7415 / 7449 | 85,9 / 87,0 / 87,0 | 56,4 / 58,1 / 57,3 | 213,8 / 156,7 | 1010,2 |
| 3 · MEDIA | 20:38:04.289 → 20:39:09.266 | 8386 / 8426 | 88,8 / 88,8 / 88,0 | 65,8 / 67,8 / 64,3 | 220,1 / 165,7 | 989,6 |
| 4 · CH1 + CH2 | 20:39:23.778 → 20:40:28.767 | 9334 / 9371 | 83,7 / 83,7 / 83,6 | 68,9 / 77,6 / 74,1 | 210,1 / 175,3 | 969,9 |
| 5 · Caméra + MEDIA | 20:40:42.503 → 20:41:47.493 | 10666 / 10693 | 87,9 / 94,6 / 94,6 | 72,0 / 72,9 / 68,5 | 227,7 / 172,8 | 947,3 |
| 6 · Caméra + CH1/2 + Master | 20:42:05.708 → 20:43:09.801 | 11624 / 11652 | 87,6 / 91,1 / 91,1 | 81,4 / 87,2 / 81,7 | 220,0 / 187,2 | 962,1 |
| 7 · 6 + écoute | 20:43:28.487 → 20:44:32.531 | 12677 / 12709 | 94,0 / 97,4 / 97,4 | 82,9 / 88,6 / 83,9 | 221,0 / 184,9 | 1183,3 |
| 7M · 7 + MEDIA | 20:45:00.729 → 20:46:03.062 | 13804 / 13832 | 99,8 / 104,8 / 104,5 | 103,8 / 109,6 / 103,5 | 233,0 / 207,4 | 1167,0 |
| 8 · 7M + REC | 20:46:43.537 → 20:47:43.924 | 14869 / 14906 | 116,1 / 118,0 / 118,0 | 314,8 / 324,2 / 317,9 | 259,6 / 435,0 | 954,8 |

**Geste.** En 6, 7, 7M et 8, `scrollLeft` passe de 0 à 342,78. Chaque essai enregistre 28 marqueurs, sans annulation. Les sept gestes verticaux finissent à 1 quelle que soit la direction ; les sept glissements de contrôle sur X alternent 2 et 0. Le gain change donc bien sous charge mais **le réglage vertical n'est pas validé sur ce WebView ancien**. Le workflow le signale explicitement. Ces gestes supplémentaires n'ont pas été effectués sur le téléphone.

**Journaux.** Le recoupement des 126 lignes de `matrix.ndjson` vérifie PID, état de l'Activity et maxima PSS. Aucun `am_kill`, `am_proc_died`, `am_crash`, `am_anr` ni signal fatal correspondant à DSK ou au rendu dans les fenêtres de Logcat filtré. Les huit `am_kill` de l'hôte sont aux frontières volontaires entre essais. Exemple : fin 7M à 20:46:03.062, `FORCE STOP` du PID 13804 à 20:46:04.481, nettoyage du 13832 à .482. Pas de perte du PID 14869 du REC. En fin de série, `ServiceRecord … com.dskmv.app/org.chromium.content.app.SandboxedProcessService0:0` → `14906:com.google.android.webview:sandboxed_process0…`. Pas de service LIVE dans ce relevé ni de trace de perte du rendu, d'alerte mémoire ou d'exception dans le journal natif de cette série.

**Coût de REC.** Sur 7M → 8, la PSS maximale du rendu augmente de **214,51 Mio** (112 276 → 331 936 KiB), celle de l'hôte de **13,25 Mio** (107 291 → 120 861 KiB). Le rendu est **déjà à 314,8 Mio à la première lecture** de 8. L'activation de REC entraîne aussi la reprise du dessin PGM sous AUDIO. Le repli `Rendu vidéo natif conservé` / `Conversion RGBA indisponible` est enregistré pour `local-camera` avec et sans REC. Ces résultats n'isolent pas l'encodeur et ne démontrent pas une fuite. **REC ne tournait pas dans F2.**

**Décodage.** Le PID 14869 prépare MediaStore à 20:46:23.556 et confirme la sauvegarde à 20:47:48.032 : **2 491 307 octets**. FFmpeg décode les deux flux jusqu'au bout, **VP9 1280 × 720 + Opus stéréo 48 kHz**. Il rapporte 1 016 images pour un temps final de 82,21 s (environ 12,4 images par seconde de média sur cet AVD). Les 30 i/s sont une cible, **pas une cadence de sortie démontrée**. Ce ratio décrit le fichier, pas les performances du téléphone. Les faibles niveaux des micros virtuels ne permettent pas d'attester une qualité sonore réelle.

**Limites de mesure.** Le mode sans REC n'est pas un témoin à mémoire système constante : d'autres processus et services évoluent. L'appel aux gestes automatisés précède le relevé concerné. En 8, sous charge, les 14 mesures planifiées sur 65 s ne sont **pas** régulièrement espacées : 60,387 s entre la première et la dernière, intervalles de 0,40 à 9,99 s environ. Ne pas calculer une pente à partir de l'indice théorique `t` ni exclure un pic entre les lectures. Le collecteur téléphone est indépendant des gestes.

### Témoin Android isolé : panneau, accueil et crash de rendu **provoqué**

[Run 49021462795](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/49021462795/job/150784553237) · [capture](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/49021462795/artifacts/16636549697) · `c046e14`, Android 14, WebView 113.0.5672.136. AVD distinct, hors série, sans caméra, MEDIA, moteur audio ni REC. Le [contrôle volontaire](../tests/android/avd.mjs#L88-L138) teste le chemin d'erreur du véritable APK debug. Il ne simule **ni** un manque de mémoire **ni** le geste ayant précédé l'incident du téléphone.

| UTC appareil | Action | PID hôte / rendu | PSS hôte / rendu (KiB) | Activity reprise |
|---|---|---|---:|---|
| 20:25:04.191 | Initiale | 6214 / 6263 | 85571 / 50459 | Oui |
| 20:25:09.844 | Ouvrir et fermer AUDIO | 6214 / 6263 | 83817 / 57102 | Oui |
| 20:25:12.400 | Accueil demandé | 6214 / 6263 | 83235 / 56952 | Non |
| 20:25:15.050 | Remise au premier plan de la tâche vivante | 6214 / 6263 | 83234 / 57228 | Oui |
| 20:25:22.987 | Après l'injection ci-dessous | hôte absent, liaison perdue | — | Non |

```text
20:25:10.373  pid=6214 Activity.onPause
20:25:11.687  pid=6214 Application.onTrimMemory level=20
20:25:11.831  pid=6214 Activity.onStop finishing=false
20:25:12.792  pid=6214 Activity.onResume
20:25:16.063  [témoin explicite] injected-renderer-crash, cible 6263 (DevTools Page.crash)
20:25:17.606  am_proc_died: 6263 com.google.android.webview:sandboxed_process0…
20:25:17.618  [ERROR] pid=6214 WebView.onRenderProcessGone didCrash=true rendererPriorityAtExit=2
20:25:17.620  F chromium: Render process (6263)'s crash wasn't handled by all associated  webviews, triggering application crash.
20:25:17.620  F libc: Fatal signal 5 (SIGTRAP) … pid 6214 (com.dskmv.app)
20:25:17.960  am_proc_died: 6214 com.dskmv.app
```

`ApplicationExitInfo` : **6263**, 20:25:17.606, `SIGNALED` (2) statut 5 ; **6214**, 20:25:17.913, `CRASH_NATIVE` (5) statut 5, importance 100, description `crash`. `onTrimMemory` à 20 est concomitant au **passage à l'accueil**, pas une preuve de manque de RAM. Le test réussit parce que le callback est observé, pas parce que l'application survit.

**Ce qui est démontré :** l'écouteur #33 est bien appelé sur cet Android. Le plugin journalise la perte du rendu et retourne `false` ; aucun autre écouteur ne la traite ici. Chromium termine alors l'hôte. Ce crash natif est **induit** et distinct de la mort de dépendance spontanée et de F2. Aucune relance après l'injection. Un simple `return true` serait incorrect : il faudrait abandonner la WebView inutilisable, maîtriser les ressources en cours et informer l'opérateur de la perte de session. Cette PR ne prétend pas effectuer cette récupération.

### Comparaison locale — Chromium Linux, pas Android

Sur une archive propre du `main` `466a4e0` : Chromium 141.0.7390.0, Playwright Core 1.56.1, caméra artificielle 640 × 480, deux captures simulées à 44,1 kHz, 719 × 327 à DPR 2. Même WebM synthétique VP8/Opus de 6 s, 576 × 1024 à 30 i/s, en boucle, muet, non routé en PVW ; contrairement à F2 la boucle garantit une charge continue. PGM 1280 × 720, cible 30 i/s. Une instance froide par essai, 2 s de stabilisation, fenêtre de 65 s, 14 relevés à 5 s d'intervalle, après le geste s'il y en a un. Lecture `/proc/<pid>/smaps_rollup` de l'arbre Chromium. **Première passe**, sans moyenne inter-essais. Les PID Linux ci-dessous n'ont aucun lien avec les PID du téléphone.

**PSS en Mio : début / maximum observé / fin**. Total = navigateur, rendu, GPU, utilitaires et zygotes ; pas la mémoire globale de l'appareil.

| Essai | UTC début → fin | PID navigateur / rendu | Navigateur | Rendu | Total Chromium |
|---|---|---|---:|---:|---:|
| 1 · Seule | 19:41:22.760 → 19:42:27.759 | 2407 / 2450 | 40,5 / 40,6 / 40,2 | 79,1 / 81,7 / 80,5 | 186,8 / 189,2 / 187,3 |
| 2 · Caméra | 19:42:30.074 → 19:43:35.072 | 2492 / 2535 | 37,9 / 37,9 / 37,7 | 90,8 / 93,8 / 92,3 | 211,4 / 214,3 / 212,4 |
| 3 · MEDIA | 19:43:37.557 → 19:44:42.556 | 2707 / 2742 | 39,1 / 39,2 / 38,9 | 117,6 / 117,6 / 108,1 | 239,1 / 239,1 / 227,3 |
| 4 · CH1 + CH2 | 19:44:44.998 → 19:45:49.997 | 2957 / 2991 | 37,2 / 38,8 / 38,2 | 110,8 / 125,9 / 118,3 | 238,3 / 245,8 / 237,2 |
| 5 · Caméra + MEDIA | 19:45:52.585 → 19:46:57.583 | 4256 / 4291 | 37,1 / 37,2 / 36,9 | 127,7 / 127,7 / 118,5 | 262,3 / 262,3 / 250,9 |
| 6 · Caméra + CH1/2 + Master | 19:47:01.684 → 19:48:06.252 | 4669 / 4699 | 37,5 / 37,9 / 37,0 | 119,3 / 127,3 / 119,2 | 253,3 / 261,9 / 252,8 |
| 7 · 6 + écoute | 19:48:10.399 → 19:49:14.966 | 5208 / 5251 | 37,1 / 37,6 / 36,7 | 120,5 / 129,3 / 111,3 | 253,6 / 263,0 / 243,8 |
| 7M · 7 + MEDIA | 19:49:19.344 → 19:50:23.873 | 5303 / 5349 | 38,3 / 38,7 / 37,8 | 152,0 / 161,3 / 143,5 | 292,7 / 302,1 / 282,9 |
| 8 · 7M + REC | 19:50:28.337 → 19:51:32.834 | 6239 / 6291 | 38,8 / 47,0 / 47,0 | 350,2 / 358,9 / 343,6 | 489,0 / 505,5 / 492,3 |

**Résultat :** aucune perte de PID, erreur de page ou interruption observée pendant ces fenêtres. En 6/7/7M/8 : sept réglages tactiles, 14 marqueurs par essai, huit tranches et deux vumètres PGM. Écoute à 18 % pour 7/7M/8. REC Web : 8 862 734 octets VP9/Opus, une piste audio sélectionnée. Le maximum PSS rendu augmente de 197,6 Mio entre 7M et 8. REC réactive aussi le dessin du programme sous AUDIO (`covered` → `recording`) et le stockage Web diffère de MediaStore : **ce delta n'est ni une fuite démontrée, ni transposable au téléphone, ni une explication de F2**.

#### Contre-épreuve : distinguer rendu vidéo et geste Master

Même charge sur une archive de la fusion #33 (`73763e6`) puis sur `main` **avec `VideoFrame` masqué uniquement dans la page de test**, pour provoquer le repli natif. Dans les essais de référence sur `main` ci-dessus, la caméra utilisait le tampon réutilisable. Aucun changement de dimension du PGM ni du flux d'entrée.

| Essai Chromium supplémentaire | UTC début → fin | PID navigateur / rendu | PSS rendu début / max / fin (Mio) | PSS fin, `main` normal |
|---|---|---|---:|---:|
| #33 · 5, sans moteur audio | 19:53:47.159 → 19:54:52.158 | 8512 / 8561 | 177,7 / 579,6 / 568,7 | 118,5 |
| #33 · 7M, AUDIO ouvert | 19:54:56.530 → 19:56:01.035 | 8976 / 9020 | 246,0 / 612,3 / 596,2 | 143,5 |
| `main` en repli · 5 | 19:56:04.054 → 19:57:09.053 | 9716 / 9758 | 190,2 / 572,2 / 562,5 | 118,5 |
| `main` en repli · 7M | 19:57:13.551 → 19:58:18.057 | 11670 / 11706 | 151,7 / 161,6 / 143,3 | 143,5 |

**Reproductible sous ce Chromium :** en 5, le repli retrouve une consommation élevée sans aucun geste ni moteur audio. La montée se stabilise autour de 560–580 Mio ; cela ne démontre pas une fuite illimitée. En 7M, quand le dessin est masqué sous AUDIO sans sortie vidéo active, le même repli ne reproduit pas la montée. C'est une piste concrète à départager sur le téléphone, pas une démonstration que le Z2453 emprunte ce chemin, ni que le rendu y précède causalement la perte de l'hôte.

#### Répétitions et ancien moteur, toujours hors Android

Deux nouvelles passes complètes sous Chromium 141 aboutissent sans perte de PID ni annulation du geste Master. Pour 5, les maxima du rendu des trois passes normales restent entre **127,2 et 128,7 Mio**. Répétition A/B à part : **129,5 Mio** contre **572,7 Mio** en masquant `VideoFrame` ; en 7M **158,0** contre **161,1 Mio**. Sous Chromium Linux 113, la caméra emprunte spontanément le repli (`Conversion RGBA indisponible`), avec un maximum à **544,2 Mio** en 5 et **748,9 Mio** en 8. À l'inverse, sur l'AVD du deuxième passage, le même message de repli apparaît en 5 avec **75,3 Mio** de PSS maximale du rendu. **Le chemin de repli seul ne suffit pas à prédire la consommation sur Android.** Le matériel, le moteur vidéo, la répartition des tampons et la comptabilité graphique diffèrent entre les bancs.

<details>
<summary>Contrôles de répétabilité Linux : horaires UTC, PID et PSS en Mio (déplier)</summary>

Même résolution de test, même fichier MEDIA, 14 relevés par essai. `141 R` désigne la deuxième série complète avec [le pilote local](../tests/android/compare-linux.mjs) et `141 F` la troisième avec la mesure du défilement depuis une origine fixe. `141 A/B` désigne le contrôle ciblé des cas 5 et 7M avec puis sans `VideoFrame`. `113` est Chromium **Linux** 113.0.5672.0, non le WebView Android. Ne pas fusionner ses mesures avec la série 141 (moteur, conversion RGBA et contrôle tactile différents).

| Moteur · essai | UTC | PID navigateur / rendu | Max navigateur | Rendu début / max / fin | Max total |
|---|---|---|---:|---:|---:|
| 141 R · 1 | 20:14:15.669 → 20:15:20.668 | 25272 / 25314 | 39,3 | 79,2 / 81,9 / 81,0 | 188,7 |
| 141 R · 2 | 20:15:23.062 → 20:16:28.061 | 26796 / 26839 | 37,9 | 88,9 / 91,7 / 90,4 | 212,1 |
| 141 R · 3 | 20:16:30.526 → 20:17:35.525 | 29727 / 29778 | 39,4 | 117,9 / 117,9 / 108,4 | 239,4 |
| 141 R · 4 | 20:17:37.956 → 20:18:42.955 | 30767 / 30810 | 39,1 | 109,7 / 124,6 / 114,2 | 243,9 |
| 141 R · 5 | 20:18:45.472 → 20:19:50.470 | 30952 / 30983 | 37,2 | 128,7 / 128,7 / 118,3 | 263,7 |
| 141 R · 6 | 20:19:54.739 → 20:20:59.300 | 31145 / 31192 | 38,4 | 119,2 / 125,6 / 117,3 | 260,2 |
| 141 R · 7 | 20:21:03.502 → 20:22:08.076 | 31265 / 31306 | 37,0 | 119,8 / 126,9 / 118,4 | 259,6 |
| 141 R · 7M | 20:22:12.797 → 20:23:17.241 | 33085 / 33128 | 38,9 | 147,2 / 157,1 / 142,7 | 295,3 |
| 141 R · 8 | 20:23:21.832 → 20:24:26.298 | 36891 / 36936 | 46,8 | 350,6 / 358,4 / 341,4 | 502,5 |
| 141 F · 1 | 20:29:52.979 → 20:30:57.977 | 49966 / 50017 | 39,6 | 79,6 / 82,3 / 81,4 | 188,8 |
| 141 F · 2 | 20:31:00.358 → 20:32:05.357 | 50076 / 50124 | 37,7 | 90,9 / 93,3 / 91,9 | 213,5 |
| 141 F · 3 | 20:32:07.790 → 20:33:12.789 | 52345 / 52383 | 38,5 | 117,5 / 117,5 / 108,3 | 238,3 |
| 141 F · 4 | 20:33:15.313 → 20:34:20.311 | 53493 / 53527 | 39,5 | 110,9 / 125,4 / 115,5 | 244,4 |
| 141 F · 5 | 20:34:23.019 → 20:35:28.017 | 57335 / 57362 | 36,9 | 126,9 / 127,2 / 118,2 | 260,9 |
| 141 F · 6 | 20:35:32.949 → 20:36:37.524 | 61162 / 61200 | 38,0 | 119,7 / 129,8 / 125,6 | 264,6 |
| 141 F · 7 | 20:36:42.365 → 20:37:46.952 | 63914 / 63952 | 38,0 | 121,5 / 133,8 / 127,2 | 268,6 |
| 141 F · 7M | 20:37:52.093 → 20:38:56.557 | 67883 / 67926 | 38,5 | 152,5 / 159,2 / 142,6 | 299,0 |
| 141 F · 8 | 20:39:01.757 → 20:40:06.221 | 71863 / 71907 | 47,3 | 350,0 / 357,9 / 342,4 | 502,2 |
| 141 A · 5 | 20:01:55.515 → 20:03:00.513 | 16553 / 16604 | 37,2 | 129,5 / 129,5 / 119,2 | 263,9 |
| 141 A · 7M | 20:03:04.997 → 20:04:09.514 | 17178 / 17219 | 38,3 | 147,3 / 158,0 / 140,9 | 297,7 |
| 141 B · 5 | 20:04:12.513 → 20:05:17.511 | 17403 / 17454 | 37,4 | 199,4 / 572,7 / 563,3 | 705,8 |
| 141 B · 7M | 20:05:21.992 → 20:06:26.492 | 17644 / 17678 | 39,3 | 140,5 / 161,1 / 144,9 | 301,8 |
| 113 · 5 | 20:24:29.410 → 20:25:34.408 | 40711 / 40741 | 29,3 | 172,9 / 544,2 / 538,1 | 656,2 |
| 113 · 6 | 20:25:38.855 → 20:26:42.991 | 44022 / 44047 | 29,0 | 96,7 / 102,6 / 92,8 | 214,8 |
| 113 · 7M | 20:26:47.973 → 20:27:51.860 | 46605 / 46625 | 29,1 | 123,6 / 127,1 / 114,5 | 242,7 |
| 113 · 8 | 20:27:56.822 → 20:29:00.900 | 46882 / 46905 | 38,3 | 365,4 / 748,9 / 736,0 | 868,3 |

</details>

#### Ordre des actions de F2, sans boucle MEDIA

Contrôle chronométré séparé sous Chromium 141 Linux : 125 s depuis l'interface prête, relevés tous les 5 s et à +115,54 s (écart entre le démarrage de la session Web et la sortie dans F2). Même mire 576 × 1024, réassemblée en WebM de 144 s, lecture muette **sans** boucle ni routage, périphériques artificiels, sortie physique coupée. Ce n'est ni le média d'origine ni le système du téléphone.

- Lecture vers +26 s, moteur +37 s, défilement puis Master tactile 1 → 2 à +56 s, écoute 34 % +61 s, CH2 gain 2 +67 s, écoute OFF +74 s. Fermeture AUDIO +79 s, caméra +83 s, réouverture AUDIO +85 s, CH1 +98 s, gain 1,96 puis défilement. Pas de REC ni LIVE.
- Deux essais, 27 mesures chacun ; même PID de rendu durant chaque essai. Au terme des deux, MEDIA en lecture, caméra 640 × 480, contexte `running`, deux canaux, gains finaux attendus, aucune erreur. Ce rejeu ne simule pas les dialogues ni les interruptions d'Activity. Les gains de test ne sont pas une recommandation d'écoute.

| Référence | UTC | PID navigateur / rendu | PSS rendu à +55 / +60 s | +80 / +90 s | Max rendu / total (Mio) |
|---|---|---|---:|---:|---:|
| `main` | 20:40:10.530 → 20:42:15.530 | 75938 / 75980 | 131,9 / 133,9 | 141,2 / 152,3 | 166,0 / 299,6 |
| #33 | 20:42:16.121 → 20:44:21.120 | 81239 / 81288 | 141,0 / 143,4 | 151,4 / 307,2 | 617,5 / 750,6 |

Sur ce banc, la forte divergence s'observe **après l'ajout de la caméra**, pas au geste Master. La PSS fluctue et la comparaison entre révisions regroupe plusieurs changements : ni l'ordre des actions ni ces pics Linux n'établissent une cause de la fermeture physique.

#### Geste et charge du mixeur (contrôle supplémentaire, Chromium 141)

Même charge que 6 ; compteurs injectés **dans la page de test uniquement** autour des intervalles de 120 ms, de `getFloatTimeDomainData`, `setTargetAtTime`, de `createMediaStreamDestination` et des écritures du journal. Mesure du travail demandé, pas du temps total de rendu React ni d'un taux d'images.

| Référence | UTC début → fin du contrôle | PID navigateur / rendu | 5 s sans geste | 15 s, 5 gestes Master | Destinations audio créées |
|---|---|---|---|---|---:|
| #33 | 20:13:04.659 → 20:13:30.898 | 23182 / 23233 | 42 cycles, 756 lectures | 125 cycles, 2 250 lectures | 17 |
| `main` | 20:13:34.882 → 20:14:01.123 | 23630 / 23676 | 42 cycles, 252 lectures | 125 cycles, 750 lectures | 1 |

- Dans les deux cas : période moyenne proche de 120 ms, un seul tampon de 2 048 valeurs réutilisé. Le geste ne rajoute pas de lecture aux cycles (18 par cycle sur #33, 6 sur `main`). Cinq gestes ont produit 34 mises à jour lissées du gain dans chaque essai. Une rafale distincte de 100 événements `input` dans une même tâche a déclenché 100 appels de gain, **0** lecture et **0** écriture synchrone du journal pendant la rafale. Cela ne vise pas les écritures de début et fin du geste.
- Après fermeture d'AUDIO : 0 cycle et 0 lecture pendant 5 s sur les deux versions. Sur `main`, le panneau continue de recevoir des tableaux d'état au rythme du minuteur lorsqu'il est ouvert. Les composants GAIN/PAN utilisent `memo`, le curseur Master conserve son état local et le parent reçoit le nombre d'entrées seulement si celui-ci change. Ces mesures ne démontrent pas que la charge du mixeur provoque une fin de processus sur Android. Elles n'excluent pas un coût de rendu React.

## 4. Validation, compilation Android et limites

- **Référence** : [CI `main` après #33](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/48920026171) et [CI `main` après #34](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/48925856704) réussies. Pour `466a4e0`, compilation Gradle debug des deux applications sous Java 17 : [DSK-MV](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/48925856704/job/150476043181) et [DSK Camera](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/48925856704/job/150476043582). Pour le contrôle physique, utiliser **[DSK-MV BUILD 48925856704](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/48925856704/artifacts/16594983435)** (`dsk-r8-apk-debug`, pas le compagnon). La version de manifeste `1.0` ne suffit pas à distinguer les builds.
- **Archives propres de `main` et de la branche (`e484b86`)** : `npm ci`, `npx tsc --noEmit`, syntaxe du serveur Receiver, Vite, `npx cap add android`, `npx cap sync android` réussis. [Suite Web](../tests/android-mixer.test.mjs) **11/11** : défilement et Master stéréo, GAIN/PAN, perte de piste, MEDIA, rendu et repli, FREEZE, DIRECT, REC, ISO et export. Le pont Android et la signalisation PC de cette suite sont simulés. Pas de SDK Android, de KVM ou d'appareil connecté dans l'environnement local : les APK et l'exécution Android viennent d'Actions, pas de cette suite.
- **Relecture privée** des données F1 entrée 651 et F2 entrées 5, 13, 104 dans le lecteur de `main` avec pont simulé : **4/4**. PID courants 17423, 19417, 20350, 21381 ; antécédents respectifs indisponible, aucun, 19417, 20350. Pas de faux `fatal` importé des lignes `INFO`. Il s'agit d'un test de lecture, pas d'une reproduction de la fermeture.
- **Mise au point de la collecte** : [49017870855](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/49017870855) s'arrête pendant la préparation AVD, sans trace exploitable. [49018314417](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/49018314417) détecte les PID 3213/3434 à 19:51:49.108 mais la première mesure du rendu manque ; essai invalidé, **pas de preuve d'arrêt DSK**. Le [mode `--local`](https://github.com/aosp-mirror/platform_frameworks_base/blob/android-14.0.0_r1/services/core/java/com/android/server/am/ActivityManagerService.java#L11814-L11884) lit ensuite depuis `system_server` sans [forcer de GC dans le processus](https://github.com/aosp-mirror/platform_frameworks_base/blob/android-14.0.0_r1/core/java/android/app/ActivityThread.java#L1466-L1476). [49018826183, première tentative](https://github.com/Dskilushang/DSK-MV-switcher/actions/runs/49018826183/attempts/1) : Gradle Switcher code 1, cause non établie ; les deux compilations ont réussi à la seconde tentative, même commit. Ne pas compter ces échecs comme des sorties Android.
- **Périmètre de la PR** : [collecte en lecture seule](../tests/android/observe.mjs), [tests de parsing](../tests/android/observe.test.mjs) **2/2**, [scénarios](../tests/android/scenarios.mjs), [comparaison Linux](../tests/android/compare-linux.mjs), [pilote Android](../tests/android/avd.mjs), [AVD](../tests/android/avd.sh), [workflow manuel désactivé par défaut](../.github/workflows/build-apk.yml) et documentation. Les deux jobs de compilation, leurs déclencheurs push/PR, `src/`, `native/`, le compagnon et les dépendances applicatives restent inchangés. Aucune relance en cas d'incident, aucun canal, service ou mode vidéo retiré.

## 5. Décision et prochaine vérification

| État | Conclusion | Comment trancher |
|---|---|---|
| **Établi sur le Z2453** | Fin de l'hôte 20350 au premier plan attribuée à la mémoire par Android ; sortie de l'isolat 20382 très proche. Pas une simple fermeture du mixeur. | Relever la même séquence **sur le build identifié** ; conserver les descriptions et l'historique brut, pas seulement l'étiquette d'interface. |
| **Piste prioritaire non attribuée** | Pression globale : décodage caméra + MEDIA, surfaces graphiques, rendu WebView, codecs et autres consommateurs système. Le repli coûte cher dans une expérience Linux, pas nécessairement sur Android. | Comparer 2, 3, 5 puis 7M sur le Z2453 : PSS des deux PID, disponible, chemin vidéo, mode du canvas et Logcat. Comparer les mêmes sources avec panneau ouvert puis fermé dans un essai séparé. |
| **Ordre causal inconnu** | Perte du rendu entraînant l'hôte, arrêt de l'hôte et nettoyage de l'isolat, ou pression commune. Rien ne prouve que 98 ms désignent l'initiateur. | Corréler `onRenderProcessGone`, `didCrash`, `lmkd`, `am_kill`, `am_proc_died`, sortie Android, activité et changement de PID sur la même horloge. |
| **Non démontré dans F2** | Crash Java/natif, ANR, saturation du tas Java, décision explicite du mixeur, panne du service LIVE, défaut du Master ou du monitoring. REC inactif. | Comparer 4/6/7, puis 7M/8. Contrôler les erreurs natives, la présence des pistes et la fin de fichier. Vérifier LIVE/OBS séparément. |

**Pas de correctif ni de clôture de #31 sur cette base.** Le prochain élément déterminant est une série physique selon [le protocole](../tests/android/README.md), puis la séquence exacte de F2 et une endurance à configuration identique. Au premier retour à l'accueil, relever l'heure avec fuseau, l'essai et la dernière action ; capturer les sorties et Logcat **avant** la réouverture manuelle ; transmettre en privé l'export `SYSTEM → JOURNAL LOGS → EXPORTER JSON` avec `buildRun`, et si possible les échantillons ADB. Ne pas valider une correction sans répéter les essais physiques, vérifier les huit tranches et le Master L/R, la caméra, MEDIA, REC et LIVE. Un passage sans incident de 65 s n'est pas une garantie de stabilité en production.
