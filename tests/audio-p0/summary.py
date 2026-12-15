"""Expose a compact, machine-readable summary next to the downloadable files."""
from pathlib import Path
import json
import sys

folder,stage = Path(sys.argv[1]),sys.argv[2]
results = json.loads((folder/'resultats.json').read_text())

def show(title, value):
    print(f'::notice title={title}::' + json.dumps(value, separators=(',',':'), ensure_ascii=False))

if stage == 'levels':
    show('Metadonnees', results['meta'])
    show('Entrees', results['refs'])
    show('Prises', results['rec'])
    for i in range(0, len(results['phases']), 3):
        show(f'Phases {i}', dict(list(results['phases'].items())[i:i+3]))
else:
    for k, item in results['first'].items():
        show('Origine '+k, {i: j for i,j in item.items() if i != 'name'})
