"""Stamp the generated Capacitor project, or check the signed APK against HEAD + dist/.

The stamp is inspectable data, not a signature. The delivery job also verifies
GitHub's independent build attestation for the SHA-256 of the entire APK.
"""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess
import zipfile


APP = 'com.dskmv.app.audiop0v04'
LABEL = 'DSK-MV Audio P0 v04'
CODE = 4
VERSION = '1.0-test-cam8-audio-p0.4'
DIST = Path('dist')
LIMITER = Path('src/audio/peakLimiter.js')


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def git(*args):
    return subprocess.check_output(['git', *args], text=True).strip()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def receipt(run):
    commit = git('rev-parse', 'HEAD')
    require(commit == os.environ.get('GITHUB_SHA', commit), 'Checkout différent du commit du run')
    require(run.isdigit() and run == os.environ.get('GITHUB_RUN_ID', run), 'Numéro de run incorrect')
    require(not git('status', '--porcelain', '--untracked-files=no'), 'Sources suivies modifiées')
    # Gradle writes build/ next to the local plugin, outside its source roots.
    require(not git('ls-files', '--others', '--', 'src', 'native/dsk-streaming/src',
                    'native/dsk-streaming/android/src'), 'Source non versionnée')
    sources = git('ls-files', '--', 'src', 'native', 'package*.json', 'capacitor.config.ts',
                  'vite.config.ts', 'tailwind.config.js', 'postcss.config.js', 'tsconfig.json',
                  'index.html', 'scripts/audio_p0.py', '.github/workflows/build-apk.yml')
    web = {p.relative_to(DIST).as_posix(): p.read_bytes() for p in sorted(DIST.rglob('*')) if p.is_file()}
    js = b'\n'.join(data for path, data in web.items() if path.endswith('.js'))
    require(commit.encode() in js and run.encode() in js, 'Commit ou run absent du JavaScript compilé')
    require(base64.b64encode(LIMITER.read_bytes()) in js, 'Le limiteur embarqué ne correspond pas au source')
    return {
        'commit': commit, 'tree': git('rev-parse', 'HEAD^{tree}'), 'runId': run,
        'appId': APP, 'versionCode': CODE, 'versionName': VERSION,
        'sources': {name: sha(Path(name).read_bytes()) for name in sources.splitlines()},
        'web': {name: sha(data) for name, data in web.items()}
    }


def prepare():
    require(os.environ.get('DSK_AUDIO_P0') == 'v04', 'Variante de test non sélectionnée')
    project = Path('android/app')
    gradle = project / 'build.gradle'
    text = gradle.read_text()
    require(f'applicationId "{APP}"' in text, 'Ne jamais modifier la version de référence')
    for before, after in [('versionCode 1', f'versionCode {CODE}'),
                          ('versionName "1.0"', f'versionName "{VERSION}"')]:
        require(text.count(before + '\n') == 1, 'Modèle Capacitor inattendu : ' + before)
        text = text.replace(before + '\n', after + '\n')
    info = receipt(os.environ['GITHUB_RUN_ID'])
    gradle.write_text(text)
    stamp = project / 'src/main/assets/dsk-build.json'
    stamp.write_text(json.dumps(info, indent=2) + '\n')
    print(stamp.read_text())


def verify(apk):
    with zipfile.ZipFile(apk) as z:
        require(len(set(z.namelist())) == len(z.namelist()) and not z.testzip(), 'APK illisible ou doublon')
        info = json.loads(z.read('assets/dsk-build.json'))
        require(info == receipt(info['runId']), 'Reçu différent du commit ou de la recompilation')
        cfg = json.loads(z.read('assets/capacitor.config.json'))
        require(cfg['appId'] == APP and cfg['appName'] == LABEL, 'Identité Capacitor incorrecte')
        prefix = 'assets/public/'
        assets = {name[len(prefix):]: z.read(name) for name in z.namelist()
                  if name.startswith(prefix) and not name.endswith('/')}
        # Capacitor creates these two empty Cordova compatibility files after Vite.
        for name in ['cordova.js', 'cordova_plugins.js']:
            require(not assets.pop(name, b''), 'Code Cordova non prévu')
        require(set(assets) == set(info['web']), 'Liste des ressources web incorrecte')
        for name, data in assets.items():
            require(data == (DIST / name).read_bytes(), 'Ressource non identique : ' + name)
        print(json.dumps({**{k: info[k] for k in ('commit', 'tree', 'runId', 'web')},
                          'sourcesChecked': len(info['sources']), 'apk': sha(apk.read_bytes()),
                          'dex': sha(z.read('classes.dex'))}, ensure_ascii=False))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='action', required=True)
    commands.add_parser('prepare')
    commands.add_parser('verify').add_argument('apk', type=Path)
    args = parser.parse_args()
    if args.action == 'prepare':
        prepare()
    else:
        verify(args.apk)
