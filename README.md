# dsk-mv-switcher
Mélangeur vidéo

## Vérifier le mixeur et une fermeture Android

**Test local** (Node.js 20+, Chrome installé) : `npm ci` puis `npm test`. Pour utiliser un autre Chromium, renseigner `CHROME_PATH` avec le chemin de son exécutable. Le test compile le site, utilise des périphériques simulés, génère une vidéo WebM avec son et reproduit le défilement vers le Master puis le geste vertical. Il vérifie aussi les pertes de pistes et l’export avec un pont Android simulé. Il ne simule pas la politique mémoire d’Android.

**Essai sur l’appareil concerné** (APK `dsk-r8-apk-debug` du workflow Android) :

1. Noter le modèle, la RAM, la version Android et celle d’Android System WebView. Si un incident a déjà eu lieu, exporter le journal **avant** de mettre à jour ou de désinstaller l’application.
2. Connecter CH1 et CH2. Défiler horizontalement depuis une tranche vers PGM MASTER, puis régler verticalement le Master. Vérifier les niveaux L/R, les huit tranches et la valeur du Master après fermeture et réouverture d’AUDIO.
3. Refaire l’essai en ajoutant successivement la caméra locale, le fichier MEDIA habituel en boucle avec son routé vers une tranche libre, puis l’écoute au casque et REC. Observer pendant 30 à 60 minutes. Tester séparément le passage en arrière-plan et le retour. Noter l’heure, la dernière action et l’état REC/LIVE si l’application disparaît.
4. En cas de sortie, rouvrir l’application, attendre une quinzaine de secondes puis **SYSTEM → JOURNAL LOGS → EXPORTER JSON**. Conserver `Téléchargements/DSK-MV/DSK-MV-diagnostics-*.json` (Android 10+), sans effacer les données. Si possible, joindre l’extrait Logcat autour de l’incident. Vérifier les informations sensibles avant de partager ces fichiers.

Pour lire le rapport, rapprocher les horodatages :

- `entries` : gestes du Master, ouverture/fermeture d’AUDIO, pistes caméra et audio, MEDIA, cycle de vie et instantanés `runtime-snapshot`. Une piste `ended` ou une mise en arrière-plan n’est pas une preuve d’arrêt du processus.
- `nativeAndroidLog` : événements de l’Activity avec PID, mémoire, exceptions et éventuellement `WebView.onRenderProcessGone` (Android 8+). `didCrash=false` ne suffit pas à prouver un manque de mémoire.
- `androidProcess.previousExit` : raison déclarée par Android 11+ seulement si le PID, le nom et l’intervalle de temps correspondent au processus précédent observé par cette version. Une valeur `null` signifie qu’aucune correspondance n’est disponible, pas que tout s’est bien passé. Un changement de PID seul n’indique pas la cause.
