import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { AudioEngine, type AudioChannelSnapshot, type AudioInputDevice, type AudioMeterReading } from './audio/AudioEngine';
import AudioNetworkPanel from './AudioNetworkPanel';
import { recordDiagnostic } from './services/diagnostics';

export type MediaAudioRoute = {
  connect: (channelId: number, element: HTMLMediaElement) => void;
  disconnect: (channelId: number) => void;
};

type AudioMixerPanelProps = {
  open: boolean;
  onClose: () => void;
  onProgramStreamChange?: (stream: MediaStream | null) => void;
  onConnectedInputsChange?: (count: number) => void;
  onMediaAudioRouteReady?: (route: MediaAudioRoute | null) => void;
};

const CHANNEL_COUNT = 8;

function formatDb(value: number): string {
  return Number.isFinite(value) ? `${value.toFixed(1)} dB` : '-∞ dB';
}

function meterWidth(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, ((value + 60) / 60) * 100));
}

function Meter({ reading }: { reading: AudioMeterReading }) {
  return (
    <div className="space-y-1">
      <div className="h-1.5 overflow-hidden rounded bg-slate-950 border border-slate-700">
        <div
          className="h-full bg-emerald-500 transition-[width] duration-100"
          style={{ width: `${meterWidth(reading.rmsDb)}%` }}
        />
      </div>
      <div className="flex justify-between text-[8px] tabular-nums text-slate-400">
        <span>{formatDb(reading.rmsDb)}</span>
        <span>PK {formatDb(reading.peakDb)}</span>
      </div>
    </div>
  );
}

const VerticalMeter = memo(function VerticalMeter({ reading }: { reading: AudioMeterReading }) {
  return (
    <div
      className="flex min-h-0 w-3 flex-col items-center justify-end overflow-hidden rounded border border-slate-700 bg-slate-950"
      role="meter"
      aria-label={`Niveau audio : RMS ${formatDb(reading.rmsDb)}, peak ${formatDb(reading.peakDb)}`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={meterWidth(reading.rmsDb)}
      title={`RMS ${formatDb(reading.rmsDb)} · Peak ${formatDb(reading.peakDb)}`}
    >
      <div
        className="mt-auto w-full bg-emerald-500 transition-[height] duration-100"
        style={{ height: `${meterWidth(reading.rmsDb)}%` }}
      />
    </div>
  );
});

type RotaryKnobProps = {
  label: string; min: number; max: number; step?: number;
  defaultValue: number; disabled?: boolean; colorClass?: string;
  formatValue: (value: number) => string; onChange: (value: number) => void;
};

/** Rotary control operated by touch, mouse drag, wheel and keyboard. */
function RotaryKnob({
  label, min, max, step = 0.01, defaultValue, disabled = false,
  colorClass = 'text-sky-400', formatValue, onChange
}: RotaryKnobProps) {
  const [value, setValue] = useState(defaultValue);
  const valueRef = useRef(defaultValue);
  const dragY = useRef<number | null>(null);
  const normalized = Math.max(0, Math.min(1, (value - min) / (max - min)));
  const angle = -135 + normalized * 270;
  const adjust = (next: number) => {
    const precision = Math.max(0, (String(step).split('.')[1] || '').length);
    const bounded = Math.max(min, Math.min(max, next));
    const rounded = Number((Math.round((bounded - min) / step) * step + min).toFixed(precision));
    onChange(rounded);
    valueRef.current = rounded;
    setValue(rounded);
  };

  return (
    <div className="flex min-w-0 flex-col items-center gap-0.5 select-none">
      <span className="text-[9px] font-bold tracking-wide text-slate-300">{label}</span>
      <div
        role="slider" tabIndex={disabled ? -1 : 0} aria-label={label}
        aria-valuemin={min} aria-valuemax={max} aria-valuenow={value}
        aria-valuetext={formatValue(value)} aria-disabled={disabled}
        onPointerDown={(event) => {
          if (disabled) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          dragY.current = event.clientY;
        }}
        onPointerMove={(event) => {
          if (disabled || dragY.current === null) return;
          const delta = dragY.current - event.clientY;
          dragY.current = event.clientY;
          if (delta !== 0) adjust(valueRef.current + delta * ((max - min) / 180));
        }}
        onPointerUp={() => { dragY.current = null; }}
        onPointerCancel={() => { dragY.current = null; }}
        onWheel={(event) => {
          if (disabled) return;
          event.preventDefault();
          adjust(valueRef.current + (event.deltaY < 0 ? step : -step) * 5);
        }}
        onKeyDown={(event) => {
          if (disabled) return;
          if (event.key === 'ArrowUp' || event.key === 'ArrowRight') { event.preventDefault(); adjust(valueRef.current + step); }
          if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') { event.preventDefault(); adjust(valueRef.current - step); }
          if (event.key === 'Home') { event.preventDefault(); adjust(min); }
          if (event.key === 'End') { event.preventDefault(); adjust(max); }
        }}
        onDoubleClick={() => { if (!disabled) adjust(defaultValue); }}
        title="Glisser verticalement · molette · double-clic pour réinitialiser"
        className={`relative flex h-8 w-8 touch-none items-center justify-center rounded-full border-2 border-slate-600 bg-gradient-to-br from-slate-500 via-slate-800 to-black shadow-[inset_0_2px_5px_rgba(255,255,255,0.18),0_3px_6px_rgba(0,0,0,0.55)] outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${disabled ? 'cursor-not-allowed opacity-40' : 'cursor-ns-resize'}`}
      >
        <svg viewBox="0 0 48 48" className="h-full w-full" aria-hidden="true">
          <circle cx="24" cy="24" r="17.5" fill="#171d26" stroke="#64748b" strokeWidth="1.2" />
          <circle cx="24" cy="24" r="13.5" fill="#303946" stroke="#0b1018" strokeWidth="1" />
          <g transform={`rotate(${angle} 24 24)`}>
            <line x1="24" y1="24" x2="24" y2="8" stroke="currentColor" strokeWidth="3" strokeLinecap="round" className={colorClass} />
          </g>
          <circle cx="24" cy="24" r="3" fill="#94a3b8" />
        </svg>
      </div>
      <span className="text-[9px] font-semibold tabular-nums text-white">{formatValue(value)}</span>
    </div>
  );
}

// Les potentiomètres, comme le Master, appliquent chaque valeur au moteur sans
// relire les analyseurs. Le rafraîchissement des niveaux ne les redessine pas.
const ChannelKnobs = memo(function ChannelKnobs({ channelId, engine }: { channelId: number; engine: AudioEngine | null }) {
  return (
    <div className="grid min-h-[66px] grid-cols-2 items-center gap-0.5 rounded-lg border border-slate-700/80 bg-slate-950/70 px-1 py-1">
      <RotaryKnob
        label="GAIN" min={0} max={2} step={0.01}
        defaultValue={1} disabled={!engine} colorClass="text-rose-400"
        formatValue={(value) => `${Math.round(value * 100)}%`}
        onChange={(value) => engine?.setChannelGain(channelId, value)}
      />
      <RotaryKnob
        label="PAN" min={-1} max={1} step={0.01}
        defaultValue={0} disabled={!engine} colorClass="text-sky-400"
        formatValue={(value) => value < -0.02 ? `L ${Math.round(Math.abs(value) * 100)}` : value > 0.02 ? `R ${Math.round(value * 100)}` : 'CENTRE'}
        onChange={(value) => engine?.setChannelPan(channelId, value)}
      />
    </div>
  );
});

// Le curseur suit chaque mouvement sans redessiner les huit tranches.
// Seul le curseur réserve le geste tactile ; le reste du mixeur défile librement.
function MasterFader({ disabled, initialGain, onChange }: {
  disabled: boolean;
  initialGain: number;
  onChange: (value: number) => void;
}) {
  const [masterGain, setMasterGain] = useState(initialGain);
  return (
    <label className="flex h-full flex-col items-center justify-center gap-2 text-[9px] font-bold text-slate-300">
      <span className="text-amber-300">{Math.round(masterGain * 100)}%</span>
      <input
        aria-label="Fader vertical PGM master"
        type="range"
        min="0"
        max="2"
        step="0.01"
        value={masterGain}
        disabled={disabled}
        onPointerDown={(event) => recordDiagnostic('info', 'audio-master-gesture', 'Début du réglage tactile Master PGM', {
          pointerType: event.pointerType,
          value: Number(event.currentTarget.value)
        })}
        onPointerUp={(event) => recordDiagnostic('info', 'audio-master-gesture', 'Fin du réglage tactile Master PGM', {
          pointerType: event.pointerType,
          value: Number(event.currentTarget.value)
        })}
        onPointerCancel={(event) => recordDiagnostic('warning', 'audio-master-gesture', 'Réglage tactile Master PGM annulé', {
          pointerType: event.pointerType,
          value: Number(event.currentTarget.value)
        })}
        onChange={(event) => {
          const value = Number(event.currentTarget.value);
          onChange(value);
          setMasterGain(value);
        }}
        className="h-36 w-8 touch-none accent-amber-400"
        style={{ writingMode: 'vertical-lr', direction: 'rtl' }}
      />
      <span>MASTER</span>
    </label>
  );
}

export default function AudioMixerPanel({ open, onClose, onProgramStreamChange, onConnectedInputsChange, onMediaAudioRouteReady }: AudioMixerPanelProps) {
  const engineRef = useRef<AudioEngine | null>(null);
  const streamsRef = useRef<Map<number, MediaStream>>(new Map());
  const mediaChannelsRef = useRef<Set<number>>(new Set());
  const [engineReady, setEngineReady] = useState(false);
  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [selectedDevices, setSelectedDevices] = useState<Record<number, string>>({});
  const [multiChannelDevice, setMultiChannelDevice] = useState('');
  const [multiChannelStart, setMultiChannelStart] = useState(1);
  const [multiChannelCount, setMultiChannelCount] = useState(1);
  const [multiChannelGroup, setMultiChannelGroup] = useState<{ stream: MediaStream; channelIds: number[] } | null>(null);
  const [channels, setChannels] = useState<AudioChannelSnapshot[]>([]);
  const silentMeter: AudioMeterReading = { rmsDb: Number.NEGATIVE_INFINITY, peakDb: Number.NEGATIVE_INFINITY };
  const [masterStereoMeters, setMasterStereoMeters] = useState<{ left: AudioMeterReading; right: AudioMeterReading }>({ left: silentMeter, right: silentMeter });
  const masterGainRef = useRef(1);
  const lastMixerScrollDiagnosticAtRef = useRef(0);
  const [monitorEnabled, setMonitorEnabled] = useState(false);
  const [monitorLevel, setMonitorLevel] = useState(0.18);
  const [busyChannel, setBusyChannel] = useState<number | null>(null);
  const captureOperationRef = useRef(false);
  const engineActivationRef = useRef(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('Moteur audio arrêté');
  const lastMeterDiagnosticAtRef = useRef(0);
  const lastConnectedCountRef = useRef(0);

  const refreshMeters = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    try {
      const snapshots = engine.getAllChannelSnapshots();
      const connectedCount = snapshots.reduce((count, channel) => count + Number(channel.connected), 0);
      const masterMeters = engine.getMasterStereoMeters();
      setChannels(snapshots);
      setMasterStereoMeters(masterMeters);
      if (lastConnectedCountRef.current !== connectedCount) {
        lastConnectedCountRef.current = connectedCount;
        onConnectedInputsChange?.(connectedCount);
      }

      // Capture un instantané de bout en bout toutes les 5 s, sans journaliser
      // chaque rafraîchissement UI (120 ms).
      if (connectedCount > 0 && Date.now() - lastMeterDiagnosticAtRef.current > 5000) {
        lastMeterDiagnosticAtRef.current = Date.now();
        const toDb = (value: number) => Number.isFinite(value) ? Number(value.toFixed(1)) : -120;
        const active = snapshots.filter((channel) => channel.connected);
        const inputSignal = active.some((channel) => channel.inputMeter.rmsDb > -60);
        const postFaderSignal = active.some((channel) => channel.meter.rmsDb > -60);
        const masterSignal = masterMeters.left.rmsDb > -60 || masterMeters.right.rmsDb > -60;
        const warnings: string[] = [];
        if (!inputSignal) warnings.push('Aucun signal détecté aux entrées pré-fader');
        if (inputSignal && !postFaderSignal) warnings.push('Signal présent avant fader mais absent après fader');
        if (postFaderSignal && !masterSignal) warnings.push('Signal présent sur les canaux mais absent au Master PGM');
        recordDiagnostic(warnings.length ? 'warning' : 'info', 'audio-meter', 'Échantillon diagnostic de la chaîne audio', {
          contextState: engine.state,
          sampleRate: engine.sampleRate,
          connectedCount,
          masterGain: masterGainRef.current,
          master: {
            left: { rmsDb: toDb(masterMeters.left.rmsDb), peakDb: toDb(masterMeters.left.peakDb) },
            right: { rmsDb: toDb(masterMeters.right.rmsDb), peakDb: toDb(masterMeters.right.peakDb) }
          },
          channels: active.map((channel) => ({
            id: channel.id,
            name: channel.name,
            gain: channel.gain,
            pan: channel.pan,
            muted: channel.muted,
            input: { rmsDb: toDb(channel.inputMeter.rmsDb), peakDb: toDb(channel.inputMeter.peakDb) },
            postFader: { rmsDb: toDb(channel.meter.rmsDb), peakDb: toDb(channel.meter.peakDb) }
          })),
          warnings
        });
      }
    } catch (cause) {
      recordDiagnostic('error', 'audio-meter', 'Échec de lecture des niveaux audio', cause);
      setError(cause instanceof Error ? cause.message : 'Lecture des niveaux audio impossible.');
    }
  }, [onConnectedInputsChange]);

  useEffect(() => {
    if (!engineReady || !engineRef.current) {
      onMediaAudioRouteReady?.(null);
      return;
    }
    const engine = engineRef.current;
    const route: MediaAudioRoute = {
      connect: (channelId, element) => {
        if (streamsRef.current.has(channelId) && !mediaChannelsRef.current.has(channelId)) {
          throw new Error(`CH ${channelId} est déjà occupé par une entrée audio. Choisissez une tranche libre.`);
        }
        engine.connectMediaElement(channelId, element);
        mediaChannelsRef.current.add(channelId);
        engine.setChannelName(channelId, 'MEDIA');
        refreshMeters();
      },
      disconnect: (channelId) => {
        if (!mediaChannelsRef.current.has(channelId)) return;
        engine.disconnectInput(channelId);
        mediaChannelsRef.current.delete(channelId);
        engine.setChannelName(channelId, `CH ${channelId}`);
        refreshMeters();
      }
    };
    onMediaAudioRouteReady?.(route);
    return () => onMediaAudioRouteReady?.(null);
  }, [engineReady, onMediaAudioRouteReady, refreshMeters]);

  useEffect(() => {
    recordDiagnostic('info', 'audio-mixer', open ? 'Mixeur audio ouvert' : 'Mixeur audio fermé', {
      engineReady,
      connectedChannels: engineRef.current?.getConnectedChannelCount() ?? 0
    });
  }, [open, engineReady]);

  useEffect(() => {
    // The mixer component stays mounted while its modal is hidden. Stop the
    // high-frequency meter loop when closed so it cannot consume CPU in the
    // background while cameras, media or recording are active.
    if (!engineReady || !open) return;
    const timer = window.setInterval(refreshMeters, 120);
    refreshMeters();
    return () => window.clearInterval(timer);
  }, [engineReady, open, refreshMeters]);

  useEffect(() => {
    return () => {
      for (const stream of streamsRef.current.values()) {
        stream.getTracks().forEach((track) => track.stop());
      }
      streamsRef.current.clear();
      const engine = engineRef.current;
      engineRef.current = null;
      onProgramStreamChange?.(null);
      onConnectedInputsChange?.(0);
      if (engine) void engine.dispose();
    };
  }, []);

  const refreshInputDevices = async () => {
    const engine = engineRef.current;
    if (!engine || captureOperationRef.current) return;
    captureOperationRef.current = true;
    setError('');
    let permissionError: unknown = null;
    try {
      const permissionStream = await engine.requestInputStream();
      permissionStream.getTracks().forEach((track) => track.stop());
    } catch (cause) {
      permissionError = cause;
    }

    try {
      const inputDevices = await engine.listInputDevices();
      setDevices(inputDevices);
      setStatus(`Moteur actif · ${inputDevices.length} entrée(s)`);
      if (permissionError) {
        setError(permissionError instanceof Error ? permissionError.message : 'Autorisation du microphone non accordée.');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de récupérer les entrées audio.');
    } finally {
      captureOperationRef.current = false;
    }
  };

  const activateEngine = async () => {
    if (engineRef.current || engineActivationRef.current) return;
    engineActivationRef.current = true;
    setError('');
    setStatus('Initialisation du moteur audio…');
    let engine: AudioEngine | null = null;
    try {
      engine = new AudioEngine({ channelCount: CHANNEL_COUNT });
      engineRef.current = engine;
      await engine.resume();
      if (engineRef.current !== engine) return;
      onProgramStreamChange?.(engine.getProgramStream());
      setChannels(engine.getAllChannelSnapshots());
      setEngineReady(true);
      setMonitorEnabled(false);
      recordDiagnostic('info', 'audio', 'Moteur audio activé dans le mixeur', { state: engine.state, sampleRate: engine.sampleRate, channels: engine.channelCount });
      await refreshInputDevices();
    } catch (cause) {
      if (engineRef.current !== engine) return;
      if (engine) await engine.dispose();
      engineRef.current = null;
      onProgramStreamChange?.(null);
      setEngineReady(false);
      setStatus('Moteur audio indisponible');
      recordDiagnostic('fatal', 'audio', 'Impossible de démarrer le moteur audio', cause);
      setError(cause instanceof Error ? cause.message : 'Impossible de démarrer le moteur audio.');
    } finally {
      engineActivationRef.current = false;
    }
  };

  // A device can disappear while the panel is hidden. Only detach routes that
  // still belong to this capture, including every channel of a shared USB input.
  const trackInput = (stream: MediaStream, channelIds: number[]) => {
    for (const id of channelIds) streamsRef.current.set(id, stream);
    const onEnded = () => {
      const engine = engineRef.current;
      if (!engine) return;
      const lost = channelIds.filter((id) => streamsRef.current.get(id) === stream);
      if (!lost.length) return;
      for (const id of lost) {
        engine.disconnectInput(id);
        streamsRef.current.delete(id);
      }
      stream.getTracks().forEach((track) => track.stop());
      setMultiChannelGroup((group) => group?.stream === stream ? null : group);
      setStatus(`Entrée interrompue · CH ${lost.join(', ')}`);
      setError('Périphérique audio déconnecté. Vérifiez la source puis reconnectez-la.');
      refreshMeters();
    };
    stream.getAudioTracks().forEach((track) => track.addEventListener('ended', onEnded, { once: true }));
  };

  const connectChannel = async (channelId: number) => {
    if (captureOperationRef.current) {
      setError('Une opération de capture audio est déjà en cours. Attendez sa fin avant de changer de source.');
      return;
    }
    captureOperationRef.current = true;
    let pendingStream: MediaStream | null = null;
    const engine = engineRef.current;
    const deviceId = selectedDevices[channelId];
    if (!engine) {
      captureOperationRef.current = false;
      setError('Démarrez d’abord le moteur audio.');
      return;
    }
    if (mediaChannelsRef.current.has(channelId)) {
      captureOperationRef.current = false;
      setError(`CH ${channelId} est réservé à MEDIA. Déconnectez MEDIA avant d’utiliser cette tranche.`);
      return;
    }
    if (!deviceId) {
      captureOperationRef.current = false;
      setError(`Sélectionnez une entrée audio pour CH ${channelId}.`);
      return;
    }

    setBusyChannel(channelId);
    setError('');
    try {
      pendingStream = await engine.requestInputStream(deviceId);
      if (engineRef.current !== engine) throw new Error('Le moteur audio a changé pendant la capture.');
      if (mediaChannelsRef.current.has(channelId)) throw new Error(`CH ${channelId} est désormais utilisé par MEDIA.`);
      if (!pendingStream.active) throw new Error('Le périphérique audio a été déconnecté.');
      const previous = streamsRef.current.get(channelId);
      engine.connectInput(channelId, pendingStream);
      trackInput(pendingStream, [channelId]);
      pendingStream = null;
      previous?.getTracks().forEach((track) => track.stop());
      refreshMeters();
      setStatus(`CH ${channelId} connecté`);
    } catch (cause) {
      pendingStream?.getTracks().forEach((track) => track.stop());
      setError(cause instanceof Error ? cause.message : `Connexion de CH ${channelId} impossible.`);
      recordDiagnostic('error', 'audio-input', 'Connexion de source audio échouée', { channelId, error: String(cause) });
    } finally {
      captureOperationRef.current = false;
      setBusyChannel(null);
    }
  };

  const connectMultichannelDevice = async () => {
    if (captureOperationRef.current) {
      setError('Une opération de capture audio est déjà en cours. Attendez sa fin.');
      return;
    }
    captureOperationRef.current = true;
    const engine = engineRef.current;
    if (!engine) {
      captureOperationRef.current = false;
      setError('Démarrez d’abord le moteur audio.');
      return;
    }
    if (!multiChannelDevice) {
      captureOperationRef.current = false;
      setError('Sélectionnez une interface USB multicanale.');
      return;
    }

    const channelIds = Array.from({ length: multiChannelCount }, (_, index) => multiChannelStart + index);
    if (channelIds.some((channelId) => streamsRef.current.has(channelId) || mediaChannelsRef.current.has(channelId))) {
      captureOperationRef.current = false;
      setError('Une ou plusieurs tranches choisies sont déjà occupées. Libérez-les avant le raccordement USB.');
      return;
    }

    setBusyChannel(multiChannelStart);
    setError('');
    let stream: MediaStream | null = null;
    try {
      stream = await engine.requestInputStream(multiChannelDevice, multiChannelCount);
      if (engineRef.current !== engine || !stream.active) throw new Error('Capture USB interrompue.');
      if (channelIds.some((id) => mediaChannelsRef.current.has(id))) throw new Error('Une tranche est désormais utilisée par MEDIA.');
      const actualCount = engine.connectMultichannelInput(multiChannelStart, stream, multiChannelCount);
      const connectedIds = channelIds.slice(0, actualCount);
      trackInput(stream, connectedIds);
      setMultiChannelGroup({ stream, channelIds: connectedIds });
      refreshMeters();
      setStatus(`USB multicanal connecté · CH ${multiChannelStart} à CH ${multiChannelStart + actualCount - 1} · ${actualCount} canal(aux)`);
      if (actualCount < multiChannelCount) {
        // Many phone microphones and default Android routes expose one mono channel.
        // Keep the successfully connected input and reflect the real device capability.
        setMultiChannelCount(actualCount);
        setStatus(`USB connecté · ${actualCount} canal(aux) réellement disponible(s) (sur ${multiChannelCount} demandé(s))`);
      }
    } catch (cause) {
      stream?.getTracks().forEach((track) => track.stop());
      setError(cause instanceof Error ? cause.message : 'Connexion USB multicanale impossible.');
    } finally {
      captureOperationRef.current = false;
      setBusyChannel(null);
    }
  };

  const disconnectMultichannelDevice = () => {
    const engine = engineRef.current;
    if (!engine || !multiChannelGroup) return;
    multiChannelGroup.channelIds.forEach((channelId) => {
      engine.disconnectInput(channelId);
      streamsRef.current.delete(channelId);
    });
    multiChannelGroup.stream.getTracks().forEach((track) => track.stop());
    setMultiChannelGroup(null);
    refreshMeters();
    setStatus('Interface USB multicanale déconnectée');
  };

  const disconnectChannel = (channelId: number) => {
    const engine = engineRef.current;
    if (!engine) return;
    if (mediaChannelsRef.current.has(channelId)) {
      setError('Cette tranche est utilisée par MEDIA. Déconnectez-la depuis le panneau MEDIA.');
      return;
    }
    if (multiChannelGroup?.channelIds.includes(channelId)) {
      setError('Cette tranche appartient au groupe USB. Utilisez le bouton de déconnexion du groupe.');
      return;
    }
    try {
      engine.disconnectInput(channelId);
      streamsRef.current.get(channelId)?.getTracks().forEach((track) => track.stop());
      streamsRef.current.delete(channelId);
      refreshMeters();
      setStatus(`CH ${channelId} déconnecté`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Déconnexion audio impossible.');
    }
  };

  const toggleMute = (channelId: number, muted: boolean) => {
    engineRef.current?.setChannelMuted(channelId, muted);
    refreshMeters();
  };

  const updateMasterGain = (value: number) => {
    engineRef.current?.setMasterGain(value);
    masterGainRef.current = value;
    // The open mixer already refreshes its meters every 120 ms. Avoid a second
    // full snapshot and React update for every native range-input event.
  };

  const toggleLocalMonitor = async () => {
    const engine = engineRef.current;
    if (!engine) return;
    try {
      if (!monitorEnabled) await engine.resume();
      engine.setMonitorEnabled(!monitorEnabled);
      setMonitorEnabled(!monitorEnabled);
      recordDiagnostic('info', 'audio-monitor', 'Commande de monitoring locale', { enabled: !monitorEnabled, level: monitorLevel });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Sortie de monitoring indisponible.');
      recordDiagnostic('error', 'audio-monitor', 'Échec activation monitoring local', cause);
    }
  };

  const updateMonitorLevel = (value: number) => {
    const safeLevel = Math.max(0, Math.min(0.5, value));
    engineRef.current?.setMonitorLevel(safeLevel);
    setMonitorLevel(safeLevel);
  };

  return (
    <div className={open ? 'fixed inset-0 z-[120] flex items-center justify-center bg-black p-2' : 'hidden'}>
      <section className="flex h-full max-h-full w-full max-w-[1500px] flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-2xl">
        <header className="flex shrink-0 items-center justify-between border-b border-slate-700 bg-slate-950 px-3 py-2">
          <div>
            <h2 className="text-sm font-black tracking-wider text-amber-400">MIXEUR AUDIO</h2>
            <p className="text-[10px] text-slate-400">{status}</p>
          </div>
          <div className="flex items-center gap-2">
            {!engineReady ? (
              <button onClick={() => void activateEngine()} className="rounded bg-emerald-700 px-2 py-1.5 text-[9px] font-bold text-white">
                ACTIVER LE MOTEUR
              </button>
            ) : (
              <button onClick={() => void refreshInputDevices()} className="rounded bg-slate-700 px-2 py-1.5 text-[9px] font-bold text-white">
                ACTUALISER ENTRÉES
              </button>
            )}
            <button onClick={onClose} className="min-h-8 min-w-8 rounded bg-slate-800 px-2 text-base text-white" aria-label="Fermer le mixeur">×</button>
          </div>
        </header>

        {error && <div role="alert" className="border-b border-red-900 bg-red-950/70 px-3 py-2 text-[10px] text-red-200">{error}</div>}

        {engineReady && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-700 bg-slate-900 px-3 py-2">
            <button
              onClick={() => void toggleLocalMonitor()}
              className={`rounded px-3 py-2 text-[10px] font-black text-white ${monitorEnabled ? 'bg-emerald-700' : 'bg-slate-700'}`}
            >
              ÉCOUTE LOCALE · {monitorEnabled ? 'ON' : 'OFF'}
            </button>
            <label className="flex min-w-[130px] flex-1 items-center gap-2 text-[9px] text-slate-300">
              <span>NIVEAU</span>
              <input aria-label="Niveau de monitoring local" type="range" min="0" max="0.5" step="0.01" value={monitorLevel} onChange={(event) => updateMonitorLevel(Number(event.target.value))} className="min-w-0 flex-1" />
              <span className="w-8 text-right tabular-nums">{Math.round(monitorLevel * 100)}%</span>
            </label>
            <span className="w-full text-[9px] text-amber-300">Casque recommandé. Le haut-parleur du téléphone peut créer un Larsen avec les microphones.</span>
          </div>
        )}

        <AudioNetworkPanel engine={engineRef.current} enabled={engineReady} />

        <details className="shrink-0 border-b border-slate-700 bg-slate-800/70 px-3 py-2"><summary className="cursor-pointer list-none text-[10px] font-bold text-slate-200">ENTRÉE USB {multiChannelGroup ? "· CONNECTÉE" : "· CONFIGURATION"}</summary><div className="grid grid-cols-[1.4fr_0.7fr_0.7fr_auto] items-end gap-2 pt-2">
          <label className="min-w-0 space-y-1 text-[9px] text-slate-400">
            <span>INTERFACE USB MULTICANALE</span>
            <select
              aria-label="Interface USB multicanale"
              value={multiChannelDevice}
              onChange={(event) => setMultiChannelDevice(event.target.value)}
              disabled={!engineReady || !!multiChannelGroup}
              className="h-8 w-full min-w-0 rounded border border-slate-600 bg-slate-950 px-2 text-[10px] text-white"
            >
              <option value="">Choisir une interface…</option>
              {devices.map((device) => <option key={device.deviceId} value={device.deviceId}>{device.label}</option>)}
            </select>
          </label>
          <label className="space-y-1 text-[9px] text-slate-400">
            <span>PREMIÈRE TRANCHE</span>
            <select
              value={multiChannelStart}
              onChange={(event) => {
                const nextStart = Number(event.target.value);
                setMultiChannelStart(nextStart);
                setMultiChannelCount((current) => Math.min(current, CHANNEL_COUNT - nextStart + 1));
              }}
              disabled={!engineReady || !!multiChannelGroup}
              className="h-8 w-full rounded border border-slate-600 bg-slate-950 px-2 text-[10px] text-white"
            >
              {Array.from({ length: CHANNEL_COUNT }, (_, index) => index + 1).map((value) => <option key={value} value={value}>CH {value}</option>)}
            </select>
          </label>
          <label className="space-y-1 text-[9px] text-slate-400">
            <span>NOMBRE DE CANAUX</span>
            <select
              value={multiChannelCount}
              onChange={(event) => setMultiChannelCount(Number(event.target.value))}
              disabled={!engineReady || !!multiChannelGroup}
              className="h-8 w-full rounded border border-slate-600 bg-slate-950 px-2 text-[10px] text-white"
            >
              {Array.from({ length: CHANNEL_COUNT - multiChannelStart + 1 }, (_, index) => index + 1).map((value) => <option key={value} value={value}>{value} {value === 1 ? 'canal' : 'canaux'}</option>)}
            </select>
          </label>
          {multiChannelGroup ? (
            <button onClick={disconnectMultichannelDevice} className="h-8 rounded bg-red-800 px-2 text-[9px] font-bold text-white">DÉCONNECTER USB</button>
          ) : (
            <button
              onClick={() => void connectMultichannelDevice()}
              disabled={!engineReady || !multiChannelDevice || busyChannel !== null}
              className="h-8 rounded bg-amber-700 px-2 text-[9px] font-bold text-white disabled:opacity-40"
            >
              {busyChannel === multiChannelStart ? 'CONNEXION…' : 'CONNECTER USB'}
            </button>
          )}
        </div></details>

        <div
          className="min-h-0 flex-1 overflow-auto overscroll-contain touch-pan-x touch-pan-y p-1.5"
          onTouchStart={(event) => recordDiagnostic('info', 'audio-mixer-gesture', 'Début du geste tactile dans les tranches audio', {
            touches: event.touches.length,
            target: (event.target as HTMLElement)?.tagName?.toLowerCase(),
            scrollLeft: event.currentTarget.scrollLeft,
            scrollTop: event.currentTarget.scrollTop
          })}
          onTouchEnd={(event) => recordDiagnostic('debug', 'audio-mixer-gesture', 'Fin du geste tactile dans les tranches audio', {
            remainingTouches: event.touches.length,
            scrollLeft: event.currentTarget.scrollLeft,
            scrollTop: event.currentTarget.scrollTop
          })}
          onTouchCancel={(event) => recordDiagnostic('warning', 'audio-mixer-gesture', 'Geste tactile annulé dans les tranches audio', {
            remainingTouches: event.touches.length,
            scrollLeft: event.currentTarget.scrollLeft,
            scrollTop: event.currentTarget.scrollTop
          })}
          onScroll={(event) => {
            const now = Date.now();
            if (now - lastMixerScrollDiagnosticAtRef.current < 750) return;
            lastMixerScrollDiagnosticAtRef.current = now;
            recordDiagnostic('debug', 'audio-mixer-scroll', 'Défilement des tranches audio', {
              scrollLeft: event.currentTarget.scrollLeft,
              scrollTop: event.currentTarget.scrollTop,
              clientWidth: event.currentTarget.clientWidth,
              scrollWidth: event.currentTarget.scrollWidth
            });
          }}
        >
          <div className="flex min-h-[190px] min-w-max items-stretch gap-1 pb-1">
          {Array.from({ length: CHANNEL_COUNT }, (_, index) => index + 1).map((channelId) => {
            const channel = channels.find((item) => item.id === channelId);
            const isMediaChannel = mediaChannelsRef.current.has(channelId);
            const connected = streamsRef.current.has(channelId) || isMediaChannel;
            const belongsToUsbGroup = multiChannelGroup?.channelIds.includes(channelId) ?? false;
            return (
              <article key={channelId} className="grid min-h-[190px] w-[120px] shrink-0 grid-cols-[minmax(0,1fr)_10px] items-stretch gap-1 rounded-lg border border-slate-700 bg-gradient-to-b from-slate-800 to-slate-900 p-1.5 shadow-lg">
                <div className="flex min-w-0 flex-col gap-1.5">
                <div className="flex items-center justify-between gap-1">
                  <strong className="text-xs text-white">{channel?.name || `CH ${channelId}`}</strong>
                  <span className={`h-2 w-2 rounded-full ${connected ? 'bg-emerald-400' : 'bg-slate-600'}`} />
                </div>

                <select
                  aria-label={`Entrée audio du canal ${channelId}`}
                  value={selectedDevices[channelId] || ''}
                  onChange={(event) => setSelectedDevices((current) => ({ ...current, [channelId]: event.target.value }))}
                  disabled={!engineReady || connected}
                  className="h-8 w-full min-w-0 rounded-md border border-slate-600 bg-slate-950 px-1.5 text-[9px] text-white disabled:opacity-50"
                >
                  <option value="">Entrée audio…</option>
                  {devices.map((device) => (
                    <option key={device.deviceId} value={device.deviceId}>{device.label}</option>
                  ))}
                </select>

                {connected ? (
                  isMediaChannel ? (
                    <div className="rounded bg-sky-900/70 px-1 py-2 text-center text-[9px] font-bold text-sky-200">MEDIA · PLAYER</div>
                  ) : belongsToUsbGroup ? (
                    <div className="rounded bg-amber-900/70 px-1 py-2 text-center text-[9px] font-bold text-amber-200">USB · CH {multiChannelGroup?.channelIds.indexOf(channelId)! + 1}</div>
                  ) : (
                    <button onClick={() => disconnectChannel(channelId)} className="min-h-7 w-full whitespace-normal rounded-md bg-red-800 px-1 py-1 text-center text-[9px] font-bold leading-tight text-white">DÉCONNECTER</button>
                  )
                ) : (
                  <button
                    onClick={() => void connectChannel(channelId)}
                    disabled={!engineReady || busyChannel !== null}
                    className="min-h-7 w-full whitespace-normal rounded-md bg-emerald-800 px-1 py-1 text-center text-[9px] font-bold leading-tight text-white disabled:opacity-40"
                  >
                    {busyChannel === channelId ? 'CONNEXION…' : 'CONNECTER'}
                  </button>
                )}

                <ChannelKnobs channelId={channelId} engine={engineReady ? engineRef.current : null} />

                <button
                  onClick={() => toggleMute(channelId, !(channel?.muted ?? false))}
                  disabled={!engineReady}
                  className={`rounded px-1.5 py-1 text-[8px] font-black disabled:opacity-40 ${channel?.muted ? 'bg-red-600 text-white' : 'bg-slate-700 text-slate-200'}`}
                >
                  {channel?.muted ? 'MUTED' : 'MUTE'}
                </button>
                </div>
                <VerticalMeter reading={channel?.meter ?? silentMeter} />
              </article>
            );
          })}

            <aside className="flex min-h-[190px] w-[120px] shrink-0 flex-col items-center gap-1.5 rounded-xl border border-amber-400/70 bg-gradient-to-b from-amber-950/40 to-slate-950 p-2 shadow-[0_0_18px_rgba(245,158,11,0.10)]">
              <div className="w-full text-center">
                <strong className="block text-xs font-black tracking-wide text-amber-300">PGM MASTER</strong>
                <span className="text-[10px] tabular-nums text-slate-400">L {formatDb(masterStereoMeters.left.rmsDb)} · R {formatDb(masterStereoMeters.right.rmsDb)}</span>
              </div>
              <div className="flex min-h-0 flex-1 items-center justify-center gap-3">
                <div className="flex h-full items-end gap-1.5">
                  {([
                    ['L', masterStereoMeters.left],
                    ['R', masterStereoMeters.right]
                  ] as const).map(([side, reading]) => (
                    <div key={side} className="flex h-full items-center gap-1">
                      <span className="text-[9px] font-bold text-slate-400">{side}</span>
                      <div className="flex h-full max-h-64 w-4 flex-col justify-end overflow-hidden rounded border border-slate-700 bg-black p-0.5" role="meter" aria-label={`Niveau PGM ${side} : RMS ${formatDb(reading.rmsDb)}, peak ${formatDb(reading.peakDb)}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={meterWidth(reading.rmsDb)}>
                        <div className="w-full rounded-sm bg-emerald-500 transition-[height] duration-100" style={{ height: `${meterWidth(reading.rmsDb)}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
                <MasterFader disabled={!engineReady} initialGain={masterGainRef.current} onChange={updateMasterGain} />
              </div>
              <span className="text-[9px] text-slate-500">SORTIE PGM</span>
            </aside>
          </div>
        </div>

      </section>
    </div>
  );
}
