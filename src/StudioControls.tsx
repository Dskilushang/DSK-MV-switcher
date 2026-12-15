import type { ReactNode } from 'react';
import { AudioLines, Clapperboard, Film, Layers3, MonitorPlay, Radio, Settings, VideoOff } from 'lucide-react';

const spaces = [
  { id: 'video', label: 'Régie vidéo', short: 'Régie', icon: Clapperboard },
  { id: 'audio', label: 'Mixeur audio', short: 'Audio', icon: AudioLines },
  { id: 'media', label: 'Media', short: 'Media', icon: Film },
  { id: 'effects', label: 'Overlays & effets', short: 'Effets', icon: Layers3 },
  { id: 'broadcast', label: 'Diffusion', short: 'Diffusion', icon: Radio }
] as const;

export type Workspace = typeof spaces[number]['id'];

type NavigationProps = {
  active: Workspace;
  onSelect: (id: Workspace) => void;
  onSystem: () => void;
  children: ReactNode;
};

export function StudioHeader({ active, onSelect, onSystem, children }: NavigationProps) {
  return (
    <header className="studio-header">
      <h1 className="wordmark"><span><MonitorPlay aria-hidden="true" /></span>DSK-MV</h1>
      <nav aria-label="Espaces de travail" className="workspace-nav">
        {spaces.map(({ id, label, short, icon: Icon }) => (
          <button key={id} title={label} aria-label={id === 'audio' || id === 'media' ? short.toUpperCase() : label}
            aria-current={active === id ? 'page' : undefined} onClick={() => onSelect(id)}>
            <Icon aria-hidden="true" />
            <span className="full-name">{label}</span><span className="short-name">{short}</span>
          </button>
        ))}
      </nav>
      <div className="quick-tools">
        {children}
        <button className="system-link" aria-label="SYSTEM" title="Système et journal de diagnostic" onClick={onSystem}>
          <Settings aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}

export function ToolTabs<T extends string>({ label, items, active, onSelect }: {
  label: string; items: readonly T[]; active: T; onSelect: (item: T) => void;
}) {
  return (
    <nav aria-label={label} className="tool-tabs">
      {items.map(item => (
        <button key={item} aria-pressed={active === item} onClick={() => onSelect(item)}>{item}</button>
      ))}
    </nav>
  );
}

// Les indications de source restent dans l’interface, jamais dans le canvas enregistré.
export function EmptyMonitor({ label, icon = <VideoOff /> }: { label: string; icon?: ReactNode }) {
  return (
    <div className="empty-monitor">
      <div aria-hidden="true">{icon}</div>
      <span>{label}</span>
    </div>
  );
}

type SourceProps = {
  name: string;
  description: string;
  program: boolean;
  preview: boolean;
  locked: boolean;
  onPreview: () => void;
  action: string;
  actionIcon?: ReactNode;
  onAction: () => void;
  busy?: boolean;
  connected?: boolean;
  icon: ReactNode;
  children?: ReactNode;
};

export function SourceTile({ name, description, program, preview, locked, onPreview, action, actionIcon, onAction,
  busy, connected, icon, children }: SourceProps) {
  return (
    <div className="source-tile" role="group" aria-label={name} data-bus={program ? 'pgm' : preview ? 'pvw' : undefined}>
      <button className="source-select" aria-label={`${name} vers Preview`} aria-pressed={preview}
        title={description} disabled={locked} onClick={onPreview}>
        {children}
        <span className="source-caption"><b>{name}</b>
          {program && <span className="tally pgm">PGM</span>}
          {preview && <span className="tally pvw">PVW</span>}
        </span>
        {!children && <span className="source-info">{icon}<span>{description}</span></span>}
      </button>
      <button className="source-action" disabled={busy} onClick={onAction} aria-label={action}
        title={`${action} · ${name}`} data-connected={connected || undefined}>
        {actionIcon}<span>{action}</span>
      </button>
    </div>
  );
}
