import { useCallback, useEffect, useMemo, useState } from 'react';
import { BUILD_COMMIT, BUILD_RUN, clearDiagnostics, exportDiagnostics, getAndroidProcessReport, getDiagnosticEntries, recordDiagnostic, subscribeDiagnostics, type DiagnosticEntry } from './services/diagnostics';
import { Capacitor } from '@capacitor/core';
import { DskStreaming } from '@dsk-mv/native-streaming';

type ObsStatus = 'connected' | 'connecting' | 'disconnected' | 'error' | string;

type SystemProfile = {
  id: string;
  name: string;
  obsHost: string;
  obsPort: string;
  cameraHost: string;
  cameraPort: string;
};

type DeviceItem = {
  kind: MediaDeviceKind;
  label: string;
  deviceId: string;
};

type CheckState = 'ok' | 'warning' | 'unavailable';

type CheckItem = {
  label: string;
  detail: string;
  state: CheckState;
};

type SystemPanelProps = {
  open: boolean;
  onClose: () => void;
  obsHost: string;
  obsPort: string;
  cameraHost: string;
  cameraPort: string;
  obsStatus: ObsStatus;
  connectedCameras: number;
  totalRemoteCameras: number;
  isRecording: boolean;
  isLive: boolean;
  onApplyProfile: (profile: Pick<SystemProfile, 'obsHost' | 'obsPort' | 'cameraHost' | 'cameraPort'>) => void;
};

const PROFILE_STORAGE_KEY = 'dsk-mv-system-profiles-v1';

function readProfiles(): SystemProfile[] {
  try {
    const raw = window.localStorage.getItem(PROFILE_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is SystemProfile =>
      !!item &&
      typeof item.id === 'string' &&
      typeof item.name === 'string' &&
      typeof item.obsHost === 'string' &&
      typeof item.obsPort === 'string' &&
      typeof item.cameraHost === 'string' &&
      typeof item.cameraPort === 'string'
    );
  } catch {
    return [];
  }
}

function statusLabel(state: CheckState): string {
  if (state === 'ok') return 'DISPONIBLE';
  if (state === 'warning') return 'À VÉRIFIER';
  return 'INDISPONIBLE';
}

function CheckRow({ item }: { item: CheckItem }) {
  const color = item.state === 'ok'
    ? 'text-emerald-400'
    : item.state === 'warning'
      ? 'text-amber-300'
      : 'text-red-400';
  const dot = item.state === 'ok'
    ? 'bg-emerald-400'
    : item.state === 'warning'
      ? 'bg-amber-300'
      : 'bg-red-400';

  return (
    <div className="flex items-start justify-between gap-3 border-b border-slate-800 py-2 last:border-0">
      <div className="min-w-0">
        <p className="text-[11px] font-bold text-slate-200">{item.label}</p>
        <p className="mt-0.5 text-[10px] text-slate-500">{item.detail}</p>
      </div>
      <span className={`flex shrink-0 items-center gap-1 text-[9px] font-black ${color}`}>
        <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
        {statusLabel(item.state)}
      </span>
    </div>
  );
}

export default function SystemPanel(props: SystemPanelProps) {
  const {
    open, onClose, obsHost, obsPort, cameraHost, cameraPort,
    obsStatus, connectedCameras, totalRemoteCameras, isRecording, isLive, onApplyProfile
  } = props;
  const [profiles, setProfiles] = useState<SystemProfile[]>([]);
  const [profileName, setProfileName] = useState('');
  const [deviceItems, setDeviceItems] = useState<DeviceItem[]>([]);
  const [deviceMessage, setDeviceMessage] = useState('Actualisez la liste pour détecter les périphériques.');
  const [isRefreshingDevices, setIsRefreshingDevices] = useState(false);
  const [activeTab, setActiveTab] = useState<'overview' | 'profiles' | 'devices' | 'diagnostics'>('overview');
  const [online, setOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [orientation, setOrientation] = useState('Non détectée');
  const [diagnosticEntries, setDiagnosticEntries] = useState<DiagnosticEntry[]>([]);
  const [isExportingDiagnostics, setIsExportingDiagnostics] = useState(false);
  const [isCopyingDiagnostics, setIsCopyingDiagnostics] = useState(false);
  const [diagnosticsExportMessage, setDiagnosticsExportMessage] = useState('');
  const [nativeLog, setNativeLog] = useState('');
  const showDiagnostics = open && activeTab === 'diagnostics';

  useEffect(() => {
    if (!showDiagnostics) return;
    const refresh = () => setDiagnosticEntries(getDiagnosticEntries());
    refresh();
    return subscribeDiagnostics(refresh);
  }, [showDiagnostics]);

  useEffect(() => {
    if (!showDiagnostics || Capacitor.getPlatform() !== 'android') return;
    let cancelled = false;
    // Keep the bounded native journal separate. It contains INFO messages from
    // the current process too, not necessarily a crash in the previous session.
    void DskStreaming.getNativeCrashLog().then(({ content }) => {
      if (!cancelled) setNativeLog(content);
    }).catch((error) => {
      if (!cancelled) recordDiagnostic('warning', 'android-native', 'Lecture du journal natif Android impossible', error);
    });
    return () => { cancelled = true; };
  }, [showDiagnostics]);

  const copyDiagnostics = async () => {
    if (isCopyingDiagnostics) return;
    setIsCopyingDiagnostics(true);
    setDiagnosticsExportMessage('');
    try {
      let latestNativeLog = nativeLog;
      if (Capacitor.getPlatform() === 'android') {
        const result = await DskStreaming.getNativeCrashLog();
        latestNativeLog = result.content;
        setNativeLog(result.content);
      }
      const report = [
        'DSK-MV — RAPPORT DE DIAGNOSTIC',
        `Généré le : ${new Date().toISOString()}`,
        `Build : ${BUILD_RUN || 'inconnu'} · Commit : ${BUILD_COMMIT || 'inconnu'}`,
        '',
        'ÉTAT ANDROID',
        JSON.stringify(getAndroidProcessReport(), null, 2),
        '',
        'JOURNAL NATIF ANDROID',
        latestNativeLog || '(aucun événement natif conservé)',
        '',
        'ÉVÉNEMENTS WEB / APPLICATION',
        ...getDiagnosticEntries().map((entry) => [
          `${entry.timestamp} [${entry.level.toUpperCase()}] ${entry.category} — ${entry.message}`,
          entry.details ? `  Détails: ${JSON.stringify(entry.details)}` : ''
        ].filter(Boolean).join('\n'))
      ].join('\n');
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(report);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = report;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        const copied = document.execCommand('copy');
        textarea.remove();
        if (!copied) throw new Error('Le presse-papiers Android a refusé la copie.');
      }
      setDiagnosticsExportMessage('Rapport texte complet copié. Collez-le directement dans ChatGPT.');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setDiagnosticsExportMessage('Échec de la copie : ' + message);
    } finally {
      setIsCopyingDiagnostics(false);
    }
  };

  const downloadDiagnostics = async () => {
    if (isExportingDiagnostics) return;
    setIsExportingDiagnostics(true);
    setDiagnosticsExportMessage('');
    const filename = 'DSK-MV-diagnostics-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
    try {
      if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
        const log = await DskStreaming.getNativeCrashLog().then(({ content }) => ({ nativeAndroidLog: content }))
          .catch((error) => ({ nativeAndroidLog: null, nativeAndroidLogReadError: error instanceof Error ? error.message : String(error) }));
        const result = await DskStreaming.saveDiagnosticsReport({ filename, content: exportDiagnostics(log) });
        if (!result.saved || !result.uri) throw new Error('Android n’a pas confirmé l’enregistrement du fichier.');
        setDiagnosticsExportMessage('Rapport enregistré : Téléchargements/DSK-MV/' + result.filename);
        recordDiagnostic('info', 'diagnostics-export', 'Rapport JSON enregistré dans Téléchargements/DSK-MV', { uri: result.uri, filename: result.filename });
      } else {
        const blob = new Blob([exportDiagnostics()], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        anchor.style.display = 'none';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
        setDiagnosticsExportMessage('Téléchargement du rapport demandé au navigateur.');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setDiagnosticsExportMessage('Échec de l’export : ' + message);
      recordDiagnostic('error', 'diagnostics-export', 'Échec de l’export du rapport JSON', { message });
    } finally {
      setIsExportingDiagnostics(false);
      setDiagnosticEntries(getDiagnosticEntries());
    }
  };

  useEffect(() => {
    if (!open) return;
    setProfiles(readProfiles());
    setOnline(navigator.onLine);
    const updateOnline = () => setOnline(navigator.onLine);
    window.addEventListener('online', updateOnline);
    window.addEventListener('offline', updateOnline);
    const updateOrientation = () => {
      const orientationType = window.screen?.orientation?.type;
      setOrientation(orientationType || (window.innerWidth >= window.innerHeight ? 'Paysage détecté' : 'Portrait détecté'));
    };
    updateOrientation();
    window.addEventListener('resize', updateOrientation);
    return () => {
      window.removeEventListener('online', updateOnline);
      window.removeEventListener('offline', updateOnline);
      window.removeEventListener('resize', updateOrientation);
    };
  }, [open]);

  const checks = useMemo<CheckItem[]>(() => {
    const mediaDevices = !!navigator.mediaDevices;
    const audioContextAvailable = typeof window !== 'undefined' &&
      (!!window.AudioContext || !!(window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext);
    const canvasCapture = typeof HTMLCanvasElement !== 'undefined' &&
      typeof HTMLCanvasElement.prototype.captureStream === 'function';
    const mediaRecorder = typeof MediaRecorder !== 'undefined';
    const webRtc = typeof RTCPeerConnection !== 'undefined';
    const secureContext = typeof window !== 'undefined' && window.isSecureContext;
    return [
      { label: 'Réseau local', detail: online ? 'Connexion réseau active.' : 'Appareil hors ligne.', state: online ? 'ok' : 'warning' },
      { label: 'Contexte sécurisé', detail: secureContext ? 'Contexte sécurisé actif.' : 'Certaines fonctions caméra/micro peuvent exiger HTTPS ou une application native.', state: secureContext ? 'ok' : 'warning' },
      { label: 'Capture caméra / audio', detail: mediaDevices ? 'API MediaDevices détectée.' : 'API MediaDevices absente.', state: mediaDevices ? 'ok' : 'unavailable' },
      { label: 'Moteur audio Web', detail: audioContextAvailable ? 'Web Audio API détectée.' : 'Web Audio API absente.', state: audioContextAvailable ? 'ok' : 'unavailable' },
      { label: 'Transport WebRTC', detail: webRtc ? 'RTCPeerConnection détecté.' : 'WebRTC absent.', state: webRtc ? 'ok' : 'unavailable' },
      { label: 'Enregistrement local', detail: mediaRecorder ? 'MediaRecorder détecté.' : 'MediaRecorder absent.', state: mediaRecorder ? 'ok' : 'unavailable' },
      { label: 'Capture PGM', detail: canvasCapture ? 'Canvas captureStream détecté.' : 'Capture vidéo Canvas absente.', state: canvasCapture ? 'ok' : 'unavailable' },
      { label: 'Orientation', detail: orientation, state: orientation.toLowerCase().includes('paysage') || orientation.toLowerCase().includes('landscape') ? 'ok' : 'warning' }
    ];
  }, [online, orientation]);

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) {
      setDeviceItems([]);
      setDeviceMessage('Énumération des périphériques non prise en charge par cet appareil.');
      return;
    }
    setIsRefreshingDevices(true);
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setDeviceItems(devices.map((device) => ({
        kind: device.kind,
        label: device.label || 'Nom masqué (autorisation non accordée)',
        deviceId: device.deviceId ? `${device.deviceId.slice(0, 6)}…` : 'ID indisponible'
      })));
      setDeviceMessage(`${devices.length} périphérique(s) détecté(s). Cette opération ne demande aucune autorisation.`);
    } catch (error) {
      setDeviceMessage(error instanceof Error ? error.message : 'Impossible de lire la liste des périphériques.');
    } finally {
      setIsRefreshingDevices(false);
    }
  }, []);

  const saveProfile = () => {
    const name = profileName.trim();
    if (!name) return;
    const profile: SystemProfile = {
      id: typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}`,
      name,
      obsHost,
      obsPort,
      cameraHost,
      cameraPort
    };
    const next = [...profiles, profile];
    try {
      window.localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(next));
      setProfiles(next);
      setProfileName('');
    } catch {
      setDeviceMessage('Stockage local indisponible : impossible de sauvegarder ce profil.');
    }
  };

  const applyProfile = (profile: SystemProfile) => {
    onApplyProfile({
      obsHost: profile.obsHost,
      obsPort: profile.obsPort,
      cameraHost: profile.cameraHost,
      cameraPort: profile.cameraPort
    });
  };

  const deleteProfile = (id: string) => {
    const next = profiles.filter((profile) => profile.id !== id);
    setProfiles(next);
    try {
      window.localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(next));
    } catch {
      setDeviceMessage('Impossible de mettre à jour le stockage local.');
    }
  };

  if (!open) return null;
  const process = showDiagnostics ? getAndroidProcessReport() : null;

  return (
    <section className="system-pane" aria-label="DSK System">
      <nav aria-label="Outils du système" className="tool-tabs">
        {([
          ['overview', 'ÉTAT SYSTÈME'],
          ['profiles', 'PROFILS'],
          ['devices', 'PÉRIPHÉRIQUES'],
          ['diagnostics', 'JOURNAL LOGS']
        ] as const).map(([tab, label]) => (
          <button key={tab} aria-pressed={activeTab === tab} onClick={() => setActiveTab(tab)}>{label}</button>
        ))}
        <button onClick={onClose} aria-label="Fermer le système">✕</button>
      </nav>
      <div className="tool-body" key={activeTab}>
          {activeTab === 'overview' && (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded border border-slate-800 bg-slate-900 p-3">
                  <p className="text-[9px] text-slate-500">RÉSEAU</p>
                  <p className={`mt-1 text-xs font-black ${online ? 'text-emerald-400' : 'text-amber-300'}`}>{online ? 'EN LIGNE' : 'HORS LIGNE'}</p>
                </div>
                <div className="rounded border border-slate-800 bg-slate-900 p-3">
                  <p className="text-[9px] text-slate-500">OBS</p>
                  <p className={`mt-1 text-xs font-black ${obsStatus === 'connected' ? 'text-emerald-400' : 'text-slate-300'}`}>{obsStatus === 'connected' ? 'CONNECTÉ' : obsStatus === 'connecting' ? 'CONNEXION' : 'DÉCONNECTÉ'}</p>
                </div>
                <div className="rounded border border-slate-800 bg-slate-900 p-3">
                  <p className="text-[9px] text-slate-500">CAMÉRAS DISTANTES</p>
                  <p className="mt-1 text-xs font-black text-slate-100">{connectedCameras}/{totalRemoteCameras}</p>
                </div>
                <div className="rounded border border-slate-800 bg-slate-900 p-3">
                  <p className="text-[9px] text-slate-500">PRODUCTION</p>
                  <p className={`mt-1 text-xs font-black ${isLive ? 'text-red-400' : isRecording ? 'text-amber-300' : 'text-slate-300'}`}>{isLive ? 'LIVE' : isRecording ? 'REC' : 'VEILLE'}</p>
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-900 p-3">
                <h3 className="mb-2 text-[10px] font-black tracking-widest text-slate-300">CONTRÔLES DE STABILITÉ</h3>
                {checks.map((item) => <CheckRow key={item.label} item={item} />)}
              </div>
              <p className="text-[10px] text-slate-500">Ces contrôles vérifient la présence des API du navigateur et l’état réseau. Ils ne remplacent pas les essais réels des caméras, interfaces audio ou sorties vidéo.</p>
            </>
          )}

          {activeTab === 'profiles' && (
            <>
              <div className="rounded-lg border border-slate-800 bg-slate-900 p-3">
                <h3 className="mb-2 text-[10px] font-black tracking-widest text-sky-300">ENREGISTRER LA CONFIGURATION ACTUELLE</h3>
                <input value={profileName} onChange={(event) => setProfileName(event.target.value)} placeholder="Nom du profil (ex. Studio principal)" maxLength={40} className="mb-2 w-full rounded border border-slate-700 bg-slate-800 px-3 py-3 text-xs text-white" />
                <button onClick={saveProfile} disabled={!profileName.trim()} className="w-full rounded bg-sky-700 py-3 text-xs font-black text-white disabled:opacity-40">ENREGISTRER LE PROFIL</button>
                <p className="mt-2 text-[9px] text-slate-500">Le profil mémorise uniquement les hôtes et ports OBS/DSK Receiver. Les mots de passe et codes d’association ne sont jamais enregistrés.</p>
              </div>
              <div className="space-y-2">
                <h3 className="text-[10px] font-black tracking-widest text-slate-300">PROFILS DISPONIBLES · {profiles.length}</h3>
                {profiles.length === 0 && <p className="rounded border border-slate-800 bg-slate-900 p-4 text-xs text-slate-500">Aucun profil enregistré.</p>}
                {profiles.map((profile) => (
                  <div key={profile.id} className="flex items-center gap-2 rounded border border-slate-800 bg-slate-900 p-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-black text-white">{profile.name}</p>
                      <p className="mt-1 text-[9px] text-slate-500">OBS {profile.obsHost}:{profile.obsPort} · DSK {profile.cameraHost || 'non défini'}:{profile.cameraPort}</p>
                    </div>
                    <button onClick={() => applyProfile(profile)} className="rounded bg-emerald-700 px-3 py-2 text-[9px] font-black text-white">CHARGER</button>
                    <button onClick={() => deleteProfile(profile.id)} aria-label={`Supprimer le profil ${profile.name}`} className="rounded bg-slate-800 px-3 py-2 text-[9px] font-bold text-red-300">SUPPR.</button>
                  </div>
                ))}
              </div>
            </>
          )}

          {activeTab === 'diagnostics' && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900 p-3">
                <div>
                  <h3 className="text-[10px] font-black tracking-widest text-amber-300">JOURNAL DE DIAGNOSTIC</h3>
                  {BUILD_RUN && <p className="mt-1 text-[9px] text-sky-300">BUILD · {BUILD_RUN}</p>}
                  {BUILD_COMMIT && <p className="text-[9px] text-sky-300" title={BUILD_COMMIT}>COMMIT · {BUILD_COMMIT.slice(0, 12)}</p>}
                  <p className="mt-1 text-[9px] text-slate-400">{diagnosticEntries.length} événement(s) conservé(s) localement · erreurs et cycle de vie inclus</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button onClick={() => void copyDiagnostics()} disabled={isCopyingDiagnostics} className="rounded bg-emerald-700 px-3 py-2 text-[9px] font-black text-white disabled:cursor-wait disabled:opacity-50">{isCopyingDiagnostics ? "COPIE…" : "COPIER LES LOGS"}</button>
                  <button onClick={() => void downloadDiagnostics()} disabled={isExportingDiagnostics} className="rounded bg-sky-700 px-3 py-2 text-[9px] font-black text-white disabled:cursor-wait disabled:opacity-50">{isExportingDiagnostics ? "EXPORT…" : "EXPORTER JSON"}</button>
                  <button onClick={() => {
                    clearDiagnostics();
                    setNativeLog('');
                    if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
                      void DskStreaming.clearNativeCrashLog().catch((error) => recordDiagnostic('warning', 'android-native', 'Impossible d’effacer le journal natif', error));
                    }
                    setDiagnosticEntries(getDiagnosticEntries());
                  }} className="rounded bg-slate-700 px-3 py-2 text-[9px] font-black text-white">EFFACER</button>
                </div>
              </div>
              {process && (
                <div className="rounded-lg border border-slate-700 bg-slate-900 p-3 text-[10px] text-slate-300">
                  <strong>ANDROID · PID {process.pid}</strong>
                  <p>{!process.historyAvailable ? 'Historique Android indisponible.'
                    : !process.previousPid ? 'Pas encore de processus précédent identifié.'
                    : process.previousExit
                      ? `PID précédent ${process.previousPid} · ${process.previousExit.reason} · statut ${process.previousExit.status} · ${new Date(process.previousExit.timestamp).toLocaleString()}`
                      : `PID précédent ${process.previousPid} · aucune sortie correspondante dans l’historique Android.`}</p>
                </div>
              )}
              {nativeLog && (
                <details className="rounded-lg border border-slate-800 bg-slate-900 p-2 text-[10px] text-slate-300">
                  <summary className="cursor-pointer">Journal natif Android · activité, mémoire, WebView et exceptions</summary>
                  <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words">{nativeLog}</pre>
                </details>
              )}
              <p className="text-[9px] text-slate-500">Après une fermeture inattendue, exportez le rapport avant d’effacer les traces. L’historique Android (11 et supérieur) ne couvre pas toutes les interruptions.</p>
              {diagnosticsExportMessage && <p role="status" className={`rounded border px-3 py-2 text-[10px] ${diagnosticsExportMessage.startsWith("Échec") ? "border-red-800 bg-red-950/40 text-red-300" : "border-emerald-800 bg-emerald-950/30 text-emerald-300"}`}>{diagnosticsExportMessage}</p>}
              <div className="max-h-[48dvh] space-y-1 overflow-y-auto rounded-lg border border-slate-800 bg-black/40 p-2">
                {diagnosticEntries.slice().reverse().slice(0, 100).map((entry) => (
                  <details key={entry.id} className="rounded border border-slate-800 bg-slate-900/80 px-2 py-1">
                    <summary className="cursor-pointer list-none">
                      <span className={`mr-2 text-[8px] font-black uppercase ${entry.level === 'fatal' || entry.level === 'error' ? 'text-red-400' : entry.level === 'warning' ? 'text-amber-300' : 'text-sky-300'}`}>{entry.level}</span>
                      <span className="mr-2 text-[8px] text-slate-500">{new Date(entry.timestamp).toLocaleTimeString()}</span>
                      <span className="mr-2 text-[8px] text-slate-400">[{entry.category}]</span>
                      <span className="text-[9px] text-slate-100">{entry.message}</span>
                    </summary>
                    {entry.details && <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words text-[8px] text-slate-400">{JSON.stringify(entry.details, null, 2)}</pre>}
                  </details>
                ))}
                {diagnosticEntries.length === 0 && <p className="p-4 text-center text-[10px] text-slate-500">Aucun événement enregistré pour le moment.</p>}
              </div>
            </>
          )}

          {activeTab === 'devices' && (
            <>
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-[10px] font-black tracking-widest text-slate-200">PÉRIPHÉRIQUES DISPONIBLES</h3>
                  <p className="mt-1 text-[9px] text-slate-500">Caméras, microphones et sorties audio visibles par Android/WebView.</p>
                </div>
                <button onClick={() => void refreshDevices()} disabled={isRefreshingDevices} className="rounded bg-sky-700 px-3 py-3 text-[9px] font-black text-white disabled:opacity-40">{isRefreshingDevices ? 'LECTURE…' : 'ACTUALISER'}</button>
              </div>
              <p className="text-[10px] text-slate-400">{deviceMessage}</p>
              <div className="space-y-2">
                {deviceItems.map((device, index) => (
                  <div key={`${device.kind}-${device.deviceId}-${index}`} className="flex items-center gap-3 rounded border border-slate-800 bg-slate-900 p-3">
                    <span className="w-20 shrink-0 text-[9px] font-black text-sky-300">{device.kind === 'audioinput' ? 'ENTRÉE AUDIO' : device.kind === 'audiooutput' ? 'SORTIE AUDIO' : 'CAMÉRA'}</span>
                    <span className="min-w-0 flex-1 break-words text-[10px] text-slate-200">{device.label}</span>
                    <span className="text-[8px] text-slate-600">{device.deviceId}</span>
                  </div>
                ))}
                {deviceItems.length === 0 && <p className="rounded border border-slate-800 bg-slate-900 p-4 text-xs text-slate-500">Aucun périphérique listé. Actualisez la liste ou vérifiez les autorisations déjà accordées.</p>}
              </div>
            </>
          )}
      </div>
    </section>
  );
}
