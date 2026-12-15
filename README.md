# dsk-mv-switcher
Mélangeur vidéo

## Audio P0 · essai isolé et traçable

[Origine du code, vérification du SHA-256 et de l’attestation GitHub, protocole Z2453](docs/audio-p0.md) · [Essais sur voix, vidéo et orchestre enregistrés](tests/audio-p0/SOURCES.md).

CAM 1 demande le micro séparément et utilise CH1 si libre. LECTURE affecte MEDIA à CH8 ou à une tranche libre ; DÉCONNECTER laisse le lecteur muet. Le retour local est indépendant du PGM. Il est bloqué si un micro ou une capture USB est actif car la sortie casque n’est pas vérifiable.

## Vérifier le mixeur et une fermeture Android

**Retour à l'accueil Android (#31)** : [diagnostic P0, PID et mesures par scénario](docs/diagnostic-android-p0.md) · [protocole téléphone et collecte ADB](tests/android/README.md). Exporter le journal avant toute mise à jour. Un test sur émulateur ne valide pas le téléphone concerné.

**Test local** (Node.js 20+, Chrome récent) : `npm ci` puis `npm test`. Pour utiliser un autre Chromium, renseigner `CHROME_PATH` avec le chemin de son exécutable. Les tests compilent le site, utilisent des périphériques simulés et génèrent une vidéo WebM avec son. Ils vérifient notamment le geste tactile sur le Master, les réglages GAIN/PAN, les sorties ISO, les pertes de pistes, le rendu PGM et REC. La signalisation PC et le pont Android sont simulés, pas la politique mémoire d’Android.

**Essai sur l’appareil concerné** (APK `dsk-r8-apk-debug` du workflow Android) :

1. Si un incident a déjà eu lieu, exporter le journal **avant** de mettre à jour ou de désinstaller l’application. Noter le modèle, la RAM, les versions Android et Android System WebView. Après mise à jour, vérifier dans **SYSTEM → JOURNAL LOGS** que **BUILD** correspond au numéro dans l’URL `actions/runs/…` de l’APK.
2. Lire la vidéo MEDIA habituelle puis déconnecter explicitement son audio. Activer la caméra locale, rouvrir AUDIO et vérifier CH1. Ne connecter CH2 que si une deuxième entrée distincte est disponible. Laisser REC, LIVE et l’écoute locale désactivés. Défiler horizontalement jusqu’au Master, le régler verticalement et manipuler GAIN/PAN. Alterner pendant quelques minutes entre AUDIO et le multiview. Vérifier les huit tranches, le Master L/R, la reprise de l’image et la conservation des réglages.
3. Tester séparément DIRECT, FREEZE, CUT/AUTO, le fichier MEDIA en boucle routé vers une tranche libre, l’écoute au casque sur MEDIA seul (micro et USB déconnectés), puis REC. Rouvrir AUDIO pendant REC et relire le fichier : le programme doit continuer avec l’image et le son. Prolonger l’essai 30 à 60 minutes. Tester séparément le passage en arrière-plan et le retour.
4. En cas de sortie, noter l’heure, la dernière action et l’état REC/LIVE. Rouvrir l’application, attendre une quinzaine de secondes puis **SYSTEM → JOURNAL LOGS → EXPORTER JSON**. Conserver `Téléchargements/DSK-MV/DSK-MV-diagnostics-*.json` (Android 10+), sans effacer les données. Si possible, joindre l’extrait Logcat autour de l’incident. Vérifier les informations sensibles avant de partager ces fichiers.

Pour lire le rapport, rapprocher les horodatages :

- `buildRun` identifie le run GitHub Actions, `buildCommit` le SHA complet (sinon `null`). Les entrées `session` permettent de distinguer les versions dans un même journal.
- `entries` : gestes du Master, ouverture/fermeture d’AUDIO, pistes caméra et audio, MEDIA, cycle de vie et instantanés `runtime-snapshot`. Une piste `ended` ou une mise en arrière-plan n’est pas une preuve d’arrêt du processus.
- `runtime-snapshot.details.programCanvas` décrit le PGM 1280 × 720. Le moniteur et DIRECT affichent le même canvas, sans lecteur vidéo PGM supplémentaire. Le mode `covered` signifie qu’AUDIO masque le moniteur sans REC, LIVE ou DIRECT : seul le dessin est suspendu, pas les sources ni le mixage. La capture à 30 images/s est réservée à REC.
- `nativeAndroidLog` : événements de l’Activity avec PID, mémoire, exceptions et éventuellement `WebView.onRenderProcessGone` (Android 8+). `didCrash=false` ne suffit pas à prouver un manque de mémoire.
- `androidProcess.previousExit` : raison déclarée par Android 11+ seulement si le PID, le nom et l’intervalle de temps correspondent au processus précédent observé. `LOW_MEMORY` (code 3) indique un arrêt sous pression mémoire, pas nécessairement une fuite de l’application. `systemLowMemory` décrit l’instant de la mesure, pas les secondes suivantes. Une valeur `previousExit: null` signifie qu’aucune correspondance n’est disponible, pas que tout s’est bien passé.
