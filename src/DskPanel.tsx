import { useState } from 'react';

export type DskLayer = {
  id: 1 | 2 | 3 | 4;
  name: string;
  type: 'text' | 'image';
  content: string;
  enabled: boolean;
  x: number;
  y: number;
  opacity: number;
  fontSize: number;
};

type DskPanelProps = {
  layers: DskLayer[];
  onChange: (layers: DskLayer[]) => void;
};

const updateLayer = (layers: DskLayer[], id: DskLayer['id'], patch: Partial<DskLayer>) =>
  layers.map((layer) => layer.id === id ? { ...layer, ...patch } : layer);

export default function DskPanel({ layers, onChange }: DskPanelProps) {
  const [selectedId, setSelectedId] = useState<DskLayer['id']>(1);
  const [fileError, setFileError] = useState('');
  const selected = layers.find((layer) => layer.id === selectedId) ?? layers[0];

  const handleImage = (file?: File) => {
    setFileError('');
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setFileError('Choisissez un fichier image.');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setFileError('Image trop volumineuse (maximum 8 Mo).');
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => setFileError('Impossible de lire ce fichier image.');
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onChange(updateLayer(layers, selectedId, { type: 'image', content: reader.result }));
      }
    };
    reader.readAsDataURL(file);
  };

  const patch = (value: Partial<DskLayer>) => onChange(updateLayer(layers, selectedId, value));

  return (
    <div className="tool-body" aria-label="Panneau DSK">
      <div className="dsk-layers">
        {layers.map(layer => (
          <button key={layer.id} aria-pressed={selectedId === layer.id}
            onClick={() => { setSelectedId(layer.id); setFileError(''); }}>
            <strong>DSK {layer.id}</strong>
            <span className="truncate">{layer.name}</span>
            <span className={layer.enabled ? 'text-emerald-300' : 'text-slate-400'}>
              {!layer.enabled ? 'OFF' : layer.content.trim() ? 'ON AIR' : 'Vide'}
            </span>
          </button>
        ))}
      </div>
      <div className="tool-box">
        <div className="tool-heading">
          <h2>DSK {selected.id} · {selected.name}</h2>
          <button className="action" aria-pressed={selected.enabled} onClick={() => patch({ enabled: !selected.enabled })}>
            {selected.enabled ? 'DÉSACTIVER' : 'ACTIVER'}
          </button>
        </div>
        <div className="control-pair">
          <label>Nom du canal
            <input value={selected.name} maxLength={24} onChange={event => patch({ name: event.target.value })} />
          </label>
          <label>Type de couche
            <select value={selected.type} onChange={event => patch({ type: event.target.value as DskLayer['type'] })}>
              <option value="text">Texte</option>
              <option value="image">Image / logo / graphique</option>
            </select>
          </label>
        </div>
        {selected.type === 'text' ? (
          <>
            <label>Texte à afficher
              <textarea value={selected.content} maxLength={120} rows={2} onChange={event => patch({ content: event.target.value })}
                placeholder="Saisir le texte du bandeau…" />
            </label>
            <label>Taille du texte · {selected.fontSize} px
              <input type="range" min="14" max="64" value={selected.fontSize} onChange={event => patch({ fontSize: Number(event.target.value) })} />
            </label>
          </>
        ) : (
          <label>Importer une image · PNG, JPG, WebP ou GIF · 8 Mo maximum
            <input key={selectedId} type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={event => handleImage(event.target.files?.[0])} />
            {selected.content && <span className="text-emerald-300">Image chargée dans ce canal.</span>}
          </label>
        )}
        {fileError && <p role="alert" className="text-red-300">{fileError}</p>}
        <div className="control-pair">
          <label>Horizontale · {selected.x} %
            <input type="range" min="0" max="100" value={selected.x} onChange={event => patch({ x: Number(event.target.value) })} />
          </label>
          <label>Verticale · {selected.y} %
            <input type="range" min="0" max="100" value={selected.y} onChange={event => patch({ y: Number(event.target.value) })} />
          </label>
        </div>
        <label>Opacité · {Math.round(selected.opacity * 100)} %
          <input type="range" min="10" max="100" value={Math.round(selected.opacity * 100)} onChange={event => patch({ opacity: Number(event.target.value) / 100 })} />
        </label>
        <button className="action text-red-300" onClick={() => patch({ enabled: false, content: '' })}>
          Effacer le contenu et couper ce canal
        </button>
      </div>
      <p>Les couches sont superposées au programme de DSK 1 à DSK 4. Les modifications sont conservées pendant la session.</p>
    </div>
  );
}
