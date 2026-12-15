import { useState, useRef, useEffect, useCallback, useMemo, type ChangeEvent } from 'react';
import { Capacitor } from '@capacitor/core';
import { DskStreaming } from '@dsk-mv/native-streaming';
import {
  Camera, ChevronRight, Circle, FileAudio, Film, Loader2, Maximize2, MonitorPlay, Move, Network,
  Pause, Play, Power, Radio, RefreshCw, Repeat2, Scissors, Snowflake, Square, Trash2, Video, Wifi, X, Zap
} from 'lucide-react';
import { EmptyMonitor, SourceTile, StudioHeader, ToolTabs, type Workspace } from './StudioControls';
import TBar from './TBar';
import DskPanel, { type DskLayer } from './DskPanel';
import AudioMixerPanel, { type AudioMixerHandle } from './AudioMixerPanel';
import SystemPanel from './SystemPanel';
import { WebmOpusClock } from './audio/WebmOpusClock';
import { mediaPlaybackState, prepareMediaFile } from './audio/mediaFile';
import { createVideoFrameReader } from './video/videoFrames';
import { CameraLanReceiver, type CameraReceiverStatus } from './video/CameraLanReceiver';
import { connectObs, disconnectObs, getSceneList, getObsStreamActive, registerCallbacks, setProgramScene, startObsStream, stopObsStream, type ObsStatus } from './services/obsService';
import { installDiagnosticListeners, recordDiagnostic } from './services/diagnostics';

const PROGRAM_FPS = 30;
const effects = ['DSK', 'Logo', 'PIP', 'Chroma'] as const;
const outputs = ['Sorties', 'OBS', 'Caméras', 'Système'] as const;
// Le récepteur accepte sept caméras. La régie et le PIP partagent la même liste :
// CAM 1 reste locale et le lecteur MEDIA ne prend aucune place dans la banque caméra.
const REMOTE_CAMERA_IDS = [2, 3, 4, 5, 6, 7, 8];
const CAMERA_IDS = [1, ...REMOTE_CAMERA_IDS];
const MEDIA_ID = 9;
const VIDEO_SOURCE_IDS = [...CAMERA_IDS, MEDIA_ID];
const sourceLabel = (id: number) => id === MEDIA_ID ? 'MEDIA' : `CAM ${id}`;
const cameraStates = {
  disconnected: 'Hors ligne', connecting: 'Connexion…', waiting: 'En attente', connected: 'Connectée', error: 'Erreur'
} as const;
const mediaTime = (time: number) => `${Math.floor(time / 60)}:${String(Math.floor(time % 60)).padStart(2, '0')}`;

export default function App() {
  useEffect(() => {
    const uninstall = installDiagnosticListeners();
    recordDiagnostic('info', 'app', 'Interface React montée');
    return () => {
      recordDiagnostic('info', 'app', 'Interface React démontée');
      uninstall();
    };
  }, []);
  // --- ÉTATS DU MÉLANGEUR ---
  const [programChannel, setProgramChannel] = useState(1);
  const [previewChannel, setPreviewChannel] = useState(2);
  const [isLive, setIsLive] = useState(false);
  const [isLiveBusy, setIsLiveBusy] = useState(false);
  const [liveMessage, setLiveMessage] = useState('');
  const [isRecording, setIsRecording] = useState(false);
  const [recordingMessage, setRecordingMessage] = useState('');
  const mixerRef = useRef<AudioMixerHandle>(null);
  const [cameraAudioError, setCameraAudioError] = useState('');

  // Une seule destination de navigation. Les sources, le canvas et le mixeur
  // gardent leur identité DOM quand on change d’espace.
  const [workspace, setWorkspace] = useState<Workspace>('video');
  const [effect, setEffect] = useState<typeof effects[number]>('DSK');
  const [output, setOutput] = useState<typeof outputs[number]>('Sorties');
  const isAudioPanelOpen = workspace === 'audio';
  const isMediaPanelOpen = workspace === 'media';
  const [audioOnly, setAudioOnly] = useState(false);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [mediaFileName, setMediaFileName] = useState('');
  const [mediaLoop, setMediaLoop] = useState(false);
  const [mediaDuration, setMediaDuration] = useState(0);
  const [mediaCurrentTime, setMediaCurrentTime] = useState(0);
  const [isMediaPlaying, setIsMediaPlaying] = useState(false);
  // User intent is separate from the HTMLMediaElement pause event: Android/WebView
  // may emit pause while the Activity is backgrounded without an operator pause.
  const [isMediaPlaybackRequested, setIsMediaPlaybackRequested] = useState(false);
  const [mediaAudioChannel, setMediaAudioChannel] = useState(8);
  const [mediaAudioRoutedChannel, setMediaAudioRoutedChannel] = useState<number | null>(null);
  const [mediaAudioError, setMediaAudioError] = useState('');
  const mediaVideoRef = useRef<HTMLVideoElement>(null);
  const mediaFileInputRef = useRef<HTMLInputElement>(null);
  const audioFileInputRef = useRef<HTMLInputElement>(null);
  const mediaSelectionRef = useRef<AbortController | null>(null);
  const mediaActionRef = useRef<AbortController | null>(null);
  const mediaDisconnectedRef = useRef(false);
  const mediaDecodeCheckedRef = useRef(false);

  useEffect(() => () => {
    mediaSelectionRef.current?.abort();
    mediaActionRef.current?.abort();
  }, []);

  const handleMediaFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    event.target.value = '';
    mediaActionRef.current?.abort();
    mediaSelectionRef.current?.abort();
    const selection = new AbortController();
    mediaSelectionRef.current = selection;
    mediaDisconnectedRef.current = false;
    mediaDecodeCheckedRef.current = false;
    mediaVideoRef.current?.pause();
    setMediaUrl(null);
    // Indication pour l’interface, confirmée par les métadonnées du lecteur unique.
    setAudioOnly(file.type.startsWith('audio/'));
    setMediaFileName(file.name);
    setMediaCurrentTime(0);
    setMediaDuration(0);
    setIsMediaPlaying(false);
    setMediaAudioError('');
    try {
      const source = await prepareMediaFile(file, selection.signal);
      if (selection.signal.aborted) return;
      recordDiagnostic('info', 'media', 'Source MEDIA préparée', {
        bytes: source.size, type: source.type, snapshot: source !== file
      });
      setMediaUrl(URL.createObjectURL(source));
    } catch (error) {
      if (selection.signal.aborted) return;
      disconnectMedia();
      setMediaFileName('');
      recordDiagnostic('error', 'media', 'Lecture du fichier MEDIA impossible', error);
      setMediaAudioError('Fichier inaccessible. Rechargez une copie locale du fichier.');
    }
  };

  const disconnectMedia = () => {
    mediaActionRef.current?.abort();
    mediaDisconnectedRef.current = true;
    const video = mediaVideoRef.current;
    if (video) video.muted = true;
    mixerRef.current?.disconnectMedia();
    setMediaAudioRoutedChannel(null);
    setMediaAudioError('Routage audio déconnecté.');
  };

  const pauseMedia = () => {
    mediaActionRef.current?.abort();
    setIsMediaPlaybackRequested(false);
    mediaVideoRef.current?.pause();
  };

  const removeMediaFile = () => {
    mediaSelectionRef.current?.abort();
    pauseMedia();
    disconnectMedia();
    recordDiagnostic('info', 'media', 'Média retiré');
    setMediaUrl(null);
    setMediaAudioError('');
    setMediaFileName('');
    setMediaCurrentTime(0);
    setMediaDuration(0);
    setIsMediaPlaying(false);
  };

  const startMedia = async (command: 'play' | 'route') => {
    const play = command === 'play';
    const video = mediaVideoRef.current;
    const mixer = mixerRef.current;
    if (!video || !mediaUrl || !mixer) return;
    mediaActionRef.current?.abort();
    const action = new AbortController();
    mediaActionRef.current = action;
    // LECTURE routes the file, not the preview. A user's explicit disconnect
    // persists across pause/replay until ROUTER AUDIO or a new file.
    if (!play || !mediaDisconnectedRef.current) {
      try {
        const target = play ? mediaAudioRoutedChannel ?? mediaAudioChannel : mediaAudioChannel;
        const channel = await mixer.connectMedia(target, video, play && mediaAudioRoutedChannel === null, action.signal);
        if (channel === null || action.signal.aborted) return;
        mediaDisconnectedRef.current = false;
        // Only unmute after MediaElementSource has taken ownership of the sink.
        video.muted = false;
        setMediaAudioChannel(channel);
        setMediaAudioRoutedChannel(channel);
        setMediaAudioError('');
      } catch (error) {
        if (action.signal.aborted) return;
        const reason = error instanceof Error ? error.message : 'Routage audio MEDIA impossible.';
        recordDiagnostic('warning', 'media', 'Routage MEDIA refusé', { reason, previous: mediaAudioRoutedChannel });
        setMediaAudioError(mediaAudioRoutedChannel === null ? `MEDIA sans son. ${reason}` : `${reason} CH ${mediaAudioRoutedChannel} conservé.`);
        if (!play || audioOnly) return;
        video.muted = true;
      }
    }
    if (!play) {
      if (!video.paused) mixer.mediaPlaying();
      return;
    }
    setIsMediaPlaybackRequested(true);
    try {
      await syncAndroidBackgroundService({ mediaPlaybackActive: true });
    } catch (error) {
      recordDiagnostic('warning', 'background', 'Service Android MEDIA indisponible ; lecture maintenue au premier plan', error);
    }
    try {
      // play() alone can fire a play event on a failed pipeline with a frozen
      // clock. Reload the same source and keep the single Web Audio patch.
      if (video.error) {
        mediaDecodeCheckedRef.current = false;
        video.load();
      }
      await video.play();
      if (!action.signal.aborted && !video.muted) mixer.mediaPlaying();
    } catch (error) {
      if (action.signal.aborted || video.getAttribute('src') !== mediaUrl || (error instanceof DOMException && error.name === 'AbortError')) return;
      setIsMediaPlaybackRequested(false);
      recordDiagnostic('error', 'media', 'Échec de lecture MEDIA', error);
      if (!video.error) setMediaAudioError(error instanceof Error ? error.message : 'Lecture impossible.');
      void syncAndroidBackgroundService({ mediaPlaybackActive: false }).catch(() => undefined);
    }
  };

  useEffect(() => {
    if (!mediaUrl) return;
    const video = mediaVideoRef.current;
    return () => {
      // Revoking the blob alone leaves the old frames/decoder attached. Do not
      // unload a replacement that React already assigned to this same element.
      if (video && (!video.hasAttribute('src') || video.getAttribute('src') === mediaUrl)) {
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
      URL.revokeObjectURL(mediaUrl);
    };
  }, [mediaUrl]);
  
  // --- EFFETS ---
  const [isChromaActive, setIsChromaActive] = useState(false);
  const [chromaKeyColor, setChromaKeyColor] = useState<'green' | 'blue'>('green');
  const [chromaThreshold, setChromaThreshold] = useState(35);
  const [isPipActive, setIsPipActive] = useState(false);
  const [pipSourceChannel, setPipSourceChannel] = useState(2);
  const [pipScale, setPipScale] = useState(0.28);
  const [pipPosition, setPipPosition] = useState<'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'>('bottom-right');
  const [isLogoActive, setIsLogoActive] = useState(false); // Contrôle l'affichage du logo
  const [dskLayers, setDskLayers] = useState<DskLayer[]>([
    { id: 1, name: 'LOGO', type: 'image', content: '', enabled: false, x: 82, y: 8, opacity: 1, fontSize: 32 },
    { id: 2, name: 'BANDEAU', type: 'text', content: '', enabled: false, x: 5, y: 82, opacity: 1, fontSize: 28 },
    { id: 3, name: 'TEXTE', type: 'text', content: '', enabled: false, x: 5, y: 8, opacity: 1, fontSize: 28 },
    { id: 4, name: 'GRAPHIQUE', type: 'image', content: '', enabled: false, x: 65, y: 68, opacity: 1, fontSize: 24 }
  ]);
  const dskImageCacheRef = useRef<Record<number, { src: string; image: HTMLImageElement }>>({});
  const logoImageCacheRef = useRef<{ src: string; image: HTMLImageElement } | null>(null);
  const [isFrozen, setIsFrozen] = useState(false);

  // --- JOYSTICK & T-BAR ---
  const [transitionSpeed, setTransitionSpeed] = useState(1000);
  const [programZoom, setProgramZoom] = useState(1);
  const tBarProgressRef = useRef(0);
  const [isAutoTransitioning, setIsAutoTransitioning] = useState(false);
  const autoTransitionFrameRef = useRef<number | null>(null);
  const [logoPos, setLogoPos] = useState({ x: 50, y: 10 });
  // 'zoom' ou 'logo'. Contrôle le mode du joystick
  const [joystickMode, setJoystickMode] = useState<'zoom' | 'logo'>('zoom'); 
  const [joystickPos, setJoystickPos] = useState({ x: 0, y: 0 });
  const joystickRef = useRef<HTMLDivElement>(null);

  // --- CAMÉRAS & AUDIO ---
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  // Keep the operator's camera intent even if Android ends a WebView track in background.
  const [isCameraRequested, setIsCameraRequested] = useState(false);
  const [cameraStatus, setCameraStatus] = useState<'idle' | 'requesting' | 'active' | 'error'>('idle');
  const [cameraError, setCameraError] = useState('');
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const [remoteCameraStreams, setRemoteCameraStreams] = useState<Record<number, MediaStream | null>>({});
  const remoteVideoRefs = useRef<{ [key: number]: HTMLVideoElement | null }>({});
  const cameraReceiverRef = useRef<CameraLanReceiver | null>(null);
  const [cameraReceiverHost, setCameraReceiverHost] = useState('');
  const [cameraReceiverPort, setCameraReceiverPort] = useState('8765');
  const [cameraReceiverToken, setCameraReceiverToken] = useState('');
  const [cameraReceiverStatuses, setCameraReceiverStatuses] = useState<Record<number, CameraReceiverStatus>>({});
  const [cameraReceiverMessage, setCameraReceiverMessage] = useState('Non connecté');


  // --- LOGO & RÉGLAGES ---
  const [customLogo, setCustomLogo] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [obsHost, setObsHost] = useState('192.168.1.100');
  const [obsPort, setObsPort] = useState('4455');
  const [obsPassword, setObsPassword] = useState('');
  const [obsStatus, setObsStatus] = useState<ObsStatus>('disconnected');
  const [obsMessage, setObsMessage] = useState('Non connecté');
  const [obsCurrentScene, setObsCurrentScene] = useState('');
  const [obsScenes, setObsScenes] = useState<string[]>([]);
  const [isLoadingObsScenes, setIsLoadingObsScenes] = useState(false);
  const [obsActionMessage, setObsActionMessage] = useState('');

  // --- DIAGNOSTIC ENCODEUR VIDÉO NATIF ANDROID ---
  const [isH264ProbeRunning, setIsH264ProbeRunning] = useState(false);
  const [h264ProbeMessage, setH264ProbeMessage] = useState('');
  const [h264ProbeResult, setH264ProbeResult] = useState<{
    supported: boolean;
    codecName: string | null;
    hardwareAccelerated: boolean;
    width: number;
    height: number;
    frameRate: number;
    inputSurfaceCreated: boolean;
    encodedFrameCount: number;
    encodedBytes: number;
    outputMimeType: string | null;
    detail: string | null;
  } | null>(null);

  const runH264EncoderProbe = async () => {
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') {
      setH264ProbeMessage('Ce diagnostic est disponible uniquement dans l’application Android.');
      return;
    }
    setIsH264ProbeRunning(true);
    setH264ProbeMessage('Test d’encodage H.264 réel en cours…');
    setH264ProbeResult(null);
    try {
      const result = await DskStreaming.probeH264SurfaceEncoder({
        width: 1280,
        height: 720,
        frameRate: 30,
        bitRate: 4_000_000
      });
      setH264ProbeResult(result);
      setH264ProbeMessage(result.supported
        ? 'Test d’encodage H.264 terminé.'
        : 'L’encodage H.264 réel n’a pas abouti.');
    } catch (error) {
      setH264ProbeMessage(error instanceof Error ? error.message : 'Diagnostic H.264 impossible.');
    } finally {
      setIsH264ProbeRunning(false);
    }
  };

  // --- CANVAS & LIVE ---
  const [streamKey, setStreamKey] = useState('');
  const [streamUrl, setStreamUrl] = useState('rtmp://a.rtmp.youtube.com/live2');
  const programCanvasRef = useRef<HTMLCanvasElement>(null);
  const previewMonitorRef = useRef<HTMLVideoElement>(null);
  const [isProgramViewOpen, setIsProgramViewOpen] = useState(false);
  const preparingRecordingRef = useRef(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordingVideoStreamRef = useRef<MediaStream | null>(null);
  const recordedChunks = useRef<Blob[]>([]);
  const nativeRecordingRef = useRef(false);
  const recordingWriteQueueRef = useRef<Promise<void>>(Promise.resolve());
  const recordingErrorRef = useRef<string | null>(null);
  const chromaCanvasRef = useRef<HTMLCanvasElement>(null);
  const chromaAnimationRef = useRef<number | null>(null);

  // Le moniteur et DIRECT affichent le même canvas. Seul REC a besoin d'une
  // piste de capture, dont il est propriétaire (jamais de la piste audio PGM).
  const releaseRecordingVideo = useCallback(() => {
    const capture = recordingVideoStreamRef.current;
    recordingVideoStreamRef.current = null;
    capture?.getVideoTracks().forEach((track) => track.stop());
  }, []);

  useEffect(() => () => {
    const recorder = mediaRecorderRef.current;
    try {
      if (recorder && recorder.state !== 'inactive') recorder.stop();
    } finally {
      releaseRecordingVideo();
    }
  }, [releaseRecordingVideo]);

  // --- CONNEXION OBS ---
  useEffect(() => {
    registerCallbacks(
      (status, message) => {
        setObsStatus(status);
        if (message) setObsMessage(message);
        else if (status === 'connecting') setObsMessage('Connexion à OBS…');
        if (status === 'disconnected') {
          setIsLive(false);
          setLiveMessage('Connexion OBS fermée.');
        } else {
          // Une nouvelle connexion rend caduc le message de la session précédente.
          setLiveMessage('');
        }
      },
      (sceneName) => setObsCurrentScene(sceneName),
      (active) => {
        setIsLive(active);
        setLiveMessage(active ? 'Diffusion OBS active.' : 'Diffusion OBS arrêtée.');
      }
    );
    return () => { void disconnectObs(); };
  }, []);

  const refreshObsScenes = async () => {
    setIsLoadingObsScenes(true);
    setObsActionMessage('');
    try {
      const scenes = await getSceneList();
      setObsScenes(scenes);
      setObsActionMessage(`${scenes.length} scène(s) récupérée(s).`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Impossible de récupérer les scènes.';
      setObsActionMessage(message);
    } finally {
      setIsLoadingObsScenes(false);
    }
  };

  const handleObsSceneSelect = async (sceneName: string) => {
    try {
      await setProgramScene(sceneName);
      setObsCurrentScene(sceneName);
      setObsActionMessage(`Scène active : ${sceneName}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Impossible de changer de scène.';
      setObsActionMessage(message);
    }
  };

  const handleObsConnect = async () => {
    const connected = await connectObs({
      host: obsHost,
      port: Number(obsPort),
      password: obsPassword
    });
    if (connected) {
      await refreshObsScenes();
      try {
        setIsLive(await getObsStreamActive());
      } catch {
        setIsLive(false);
      }
    } else {
      setObsCurrentScene('');
      setObsScenes([]);
    }
  };

  // --- CAMÉRA LOCALE ---
  const cameraSession = useRef<AbortController | null>(null);
  const production = useRef({ appHadLive: isLive, appHadRecording: isRecording });
  production.current = { appHadLive: isLive, appHadRecording: isRecording };

  async function syncAndroidBackgroundService(overrides: {
    cameraActive?: boolean;
    mediaPlaybackActive?: boolean;
    liveActive?: boolean;
  } = {}) {
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return;
    const state = {
      cameraActive: overrides.cameraActive ?? isCameraRequested,
      mediaPlaybackActive: overrides.mediaPlaybackActive ?? isMediaPlaybackRequested,
      liveActive: overrides.liveActive ?? isLive
    };
    if (!state.cameraActive && !state.mediaPlaybackActive && !state.liveActive) {
      await DskStreaming.stopBackgroundService();
      recordDiagnostic('info', 'background', 'Service de production Android arrêté : aucune source active');
      return;
    }
    await DskStreaming.startBackgroundService({
      title: state.liveActive ? 'DSK-MV — LIVE actif' : 'DSK-MV — Production active',
      text: [
        state.cameraActive ? 'CAM1' : '',
        state.mediaPlaybackActive ? 'MEDIA' : '',
        state.liveActive ? 'LIVE OBS' : ''
      ].filter(Boolean).join(' · '),
      ...state
    });
    recordDiagnostic('info', 'background', 'Service de production Android synchronisé', state);
  }

  const backgroundServiceEffectMounted = useRef(false);
  useEffect(() => {
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return;
    if (!backgroundServiceEffectMounted.current) {
      backgroundServiceEffectMounted.current = true;
      return;
    }
    void syncAndroidBackgroundService().catch(error => {
      recordDiagnostic('error', 'background', 'Synchronisation du service Android impossible', error);
    });
  }, [isCameraRequested, isMediaPlaybackRequested, isLive]);

  const releaseCamera = useCallback(() => {
    cameraSession.current?.abort();
    setCameraAudioError('');
    cameraSession.current = null;
  }, []);
  useEffect(() => releaseCamera, [releaseCamera]);

  const startCamera = async () => {
    if (cameraSession.current) return;
    setCameraError('');
    setIsCameraRequested(true);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraStatus('error');
      setCameraError("L'accès caméra n'est pas disponible dans ce contexte Android.");
      return;
    }

    const session = new AbortController();
    cameraSession.current = session;
    const { signal } = session;
    setCameraStatus('requesting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false
      });
      // getUserMedia itself cannot be cancelled during the permission prompt.
      const stopTracks = () => stream.getTracks().forEach((track) => track.stop());
      if (signal.aborted) {
        stopTracks();
        return;
      }
      signal.addEventListener('abort', stopTracks, { once: true });
      if (!stream.active) throw new Error('La caméra a interrompu son flux.');
      try {
        // Start while the Activity is visible: Android 14 does not allow a
        // camera foreground service to be created after the app is backgrounded.
        await syncAndroidBackgroundService({ cameraActive: true });
      } catch (error) {
        recordDiagnostic('warning', 'background', 'Service Android caméra indisponible ; capture limitée au premier plan', error);
      }
      stream.getVideoTracks().forEach((track) => {
        recordDiagnostic('info', 'camera', 'Piste caméra activée', { label: track.label, readyState: track.readyState, settings: track.getSettings() });
        track.addEventListener('ended', () => {
          if (signal.aborted) return;
          recordDiagnostic('error', 'camera', 'Piste caméra terminée', {
            id: track.id, label: track.label, readyState: track.readyState,
            visibilityState: document.visibilityState, ...production.current,
            remainingVideoTracks: stream.getVideoTracks().map((item) => ({ id: item.id, readyState: item.readyState, muted: item.muted, enabled: item.enabled }))
          });
          releaseCamera();
          setCameraStream(null);
          setCameraStatus('error');
          setCameraError('La caméra a interrompu son flux. Appuyez sur Réessayer.');
        }, { signal });
        track.addEventListener('mute', () => recordDiagnostic('warning', 'camera', 'Piste caméra mise en pause par le système', {
          id: track.id, label: track.label, visibilityState: document.visibilityState, ...production.current
        }), { signal });
        track.addEventListener('unmute', () => recordDiagnostic('info', 'camera', 'Piste caméra réactivée', {
          id: track.id, label: track.label, visibilityState: document.visibilityState
        }), { signal });
      });
      setCameraStream(stream);
      setCameraStatus('active');
      // Autorisations successives dans la WebView : un refus du micro ne doit
      // ni annuler la vidéo ni envoyer le son dans le lecteur de prévisualisation.
      await mixerRef.current?.connectCameraMic(signal);
      try {
        // Re-apply the service types after the microphone permission prompt:
        // the camera type can start first, microphone is added only if granted.
        await syncAndroidBackgroundService({ cameraActive: true });
      } catch (error) {
        recordDiagnostic('warning', 'background', 'Type microphone non activé dans le service Android', error);
      }
    } catch (err) {
      if (signal.aborted) return;
      releaseCamera();
      setIsCameraRequested(false);
      const error = err instanceof Error ? err : new Error("Échec de l'activation de la caméra.");
      const messages: Record<string, string> = {
        NotAllowedError: "Accès caméra refusé par Android. Vérifiez l'autorisation Caméra de l'application.",
        NotFoundError: "Aucune caméra compatible n'a été détectée sur cet appareil.",
        NotReadableError: "La caméra est déjà utilisée par une autre application ou n'est pas accessible.",
        OverconstrainedError: "La caméra arrière demandée n'est pas disponible."
      };
      setCameraStatus('error');
      recordDiagnostic('error', 'camera', 'Échec activation caméra', { name: error.name, message: error.message, stack: error.stack });
      setCameraError(messages[error.name] || error.message || "Impossible d'activer la caméra.");
    }
  };

  const stopCamera = () => {
    setIsCameraRequested(false);
    releaseCamera();
    setCameraStream(null);
    void syncAndroidBackgroundService({ cameraActive: false }).catch(error => {
      recordDiagnostic('warning', 'background', 'Arrêt du service caméra Android impossible', error);
    });
    setCameraStatus('idle');
    setCameraError('');
    recordDiagnostic('info', 'camera', 'Caméra locale désactivée manuellement');
  };

  useEffect(() => {
    if (!cameraStream || !localVideoRef.current) return;
    const video = localVideoRef.current;
    const session = cameraSession.current;
    video.srcObject = cameraStream;
    void video.play().catch((error) => {
      if (cameraSession.current !== session || video.srcObject !== cameraStream) return;
      recordDiagnostic('error', 'camera', 'Échec de lecture caméra', error);
      releaseCamera();
      setCameraStream(null);
      setCameraError("Lecture de la caméra impossible. Appuyez sur Réessayer.");
      setCameraStatus('error');
    });
    return () => { video.srcObject = null; };
  }, [cameraStream, releaseCamera]);

  useEffect(() => {
    const restoreProductionAfterForeground = () => {
      if (document.visibilityState !== 'visible') return;
      const media = mediaVideoRef.current;
      if (isMediaPlaybackRequested && media?.paused) {
        void media.play().then(() => {
          recordDiagnostic('info', 'background', 'Lecture MEDIA rétablie au retour au premier plan');
        }).catch(error => {
          recordDiagnostic('warning', 'background', 'Reprise MEDIA refusée au retour au premier plan', error);
        });
      }
      if (isCameraRequested && !cameraStream && !cameraSession.current) {
        recordDiagnostic('warning', 'background', 'CAM1 demandée mais piste absente au retour ; tentative de réactivation');
        void startCamera();
      }
      void syncAndroidBackgroundService().catch(error => {
        recordDiagnostic('error', 'background', 'Réactivation du service Android au retour impossible', error);
      });
    };
    document.addEventListener('visibilitychange', restoreProductionAfterForeground);
    return () => document.removeEventListener('visibilitychange', restoreProductionAfterForeground);
  }, [isMediaPlaybackRequested, isCameraRequested, cameraStream]);

  // --- RÉCEPTION DES CAMÉRAS DISTANTES ---
  const createCameraReceiver = () => new CameraLanReceiver(
    (status) => setCameraReceiverStatuses(current => {
      // Après un refus, le serveur ferme la socket. Garder la cause visible jusqu’au prochain essai.
      if (status.state === 'disconnected' && current[status.cameraId]?.state === 'error') return current;
      return { ...current, [status.cameraId]: status };
    }),
    (cameraId, stream) => setRemoteCameraStreams((current) => ({ ...current, [cameraId]: stream }))
  );

  const connectRemoteCamera = (cameraId: number) => {
    try {
      if (!cameraReceiverHost.trim() || cameraReceiverToken.trim().length < 16) {
        throw new Error('Renseignez l’adresse IP, le port et le code d’association dans les réglages vidéo.');
      }
      let receiver = cameraReceiverRef.current;
      if (!receiver) {
        receiver = createCameraReceiver();
        cameraReceiverRef.current = receiver;
      }
      receiver.connectCamera(cameraId, cameraReceiverHost, Number(cameraReceiverPort), cameraReceiverToken);
      setCameraReceiverMessage(`Connexion de CAM ${cameraId} demandée.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Connexion vidéo impossible.';
      setCameraReceiverStatuses(current => ({ ...current, [cameraId]: { cameraId, state: 'error', message } }));
    }
  };

  const connectRemoteCameras = () => {
    try {
      void cameraReceiverRef.current?.disconnect();
      const receiver = createCameraReceiver();
      cameraReceiverRef.current = receiver;
      setCameraReceiverStatuses({});
      receiver.connect(cameraReceiverHost, Number(cameraReceiverPort), cameraReceiverToken, REMOTE_CAMERA_IDS);
      setCameraReceiverMessage('En attente des téléphones DSK Camera.');
    } catch (error) {
      setCameraReceiverMessage(error instanceof Error ? error.message : 'Connexion vidéo impossible.');
    }
  };

  const disconnectRemoteCamera = (cameraId: number) => {
    cameraReceiverRef.current?.disconnectCamera(cameraId);
    setCameraReceiverMessage(`CAM ${cameraId} déconnectée.`);
  };

  const disconnectRemoteCameras = () => {
    void cameraReceiverRef.current?.disconnect();
    cameraReceiverRef.current = null;
    Object.values(remoteVideoRefs.current).forEach((video) => { if (video) video.srcObject = null; });
    setRemoteCameraStreams({});
    setCameraReceiverStatuses({});
    setCameraReceiverMessage('Réception vidéo arrêtée.');
  };

  useEffect(() => {
    return () => { void cameraReceiverRef.current?.disconnect(); };
  }, []);

  useEffect(() => {
    Object.entries(remoteCameraStreams).forEach(([cameraId, stream]) => {
      const video = remoteVideoRefs.current[Number(cameraId)];
      if (video && video.srcObject !== stream) {
        video.srcObject = stream;
        if (stream) void video.play().catch(() => undefined);
      }
    });
  }, [remoteCameraStreams]);

  // AUDIO occulte toute la prévisualisation. Ne suspendre que le dessin sans
  // destinataire, jamais les sources, le mixage, une sortie active ou DIRECT.
  const coveredByAudio = isAudioPanelOpen && !isRecording && !isLive && !isProgramViewOpen;
  const pauseProgram = isFrozen || coveredByAudio;
  const readVideoFrame = useMemo(createVideoFrameReader, [cameraStream, remoteCameraStreams, mediaUrl]);

  // captureStream n'émet pas d'image si rien n'est dessiné. Pendant un REC
  // figé, réécrire un seul pixel identique suffit, sans relire les vidéos.
  useEffect(() => {
    if (!isFrozen || !isRecording) return;
    const ctx = programCanvasRef.current?.getContext('2d');
    if (!ctx) return;
    const pixel = ctx.getImageData(0, 0, 1, 1);
    const timer = window.setInterval(() => ctx.putImageData(pixel, 0, 0), 1000 / PROGRAM_FPS);
    return () => window.clearInterval(timer);
  }, [isFrozen, isRecording]);

  // --- CHROMA KEY · SOURCE PGM ---
  useEffect(() => {
    if (chromaAnimationRef.current !== null) {
      cancelAnimationFrame(chromaAnimationRef.current);
      chromaAnimationRef.current = null;
    }
    if (pauseProgram || !isChromaActive || !chromaCanvasRef.current) return;

    const video = programChannel === 9
      ? mediaVideoRef.current
      : programChannel === 1
        ? localVideoRef.current
        : remoteVideoRefs.current[programChannel];
    const canvas = chromaCanvasRef.current;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!video || !ctx) {
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    let cancelled = false;
    let lastProcessedAt = 0;
    const processFrame = async (timestamp: number) => {
      if (cancelled) return;
      if (timestamp - lastProcessedAt >= 33 && video.readyState >= 2 && video.videoWidth > 0) {
        lastProcessedAt = timestamp;
        const drawable = await readVideoFrame(video);
        if (cancelled) return;
        if (!drawable || !video.videoWidth) {
          chromaAnimationRef.current = requestAnimationFrame(processFrame);
          return;
        }
        const scale = Math.min(1, 640 / video.videoWidth);
        const width = Math.max(1, Math.round(video.videoWidth * scale));
        const height = Math.max(1, Math.round(video.videoHeight * scale));
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        ctx.drawImage(drawable, 0, 0, width, height);
        const frame = ctx.getImageData(0, 0, width, height);
        for (let i = 0; i < frame.data.length; i += 4) {
          const red = frame.data[i];
          const green = frame.data[i + 1];
          const blue = frame.data[i + 2];
          const dominance = chromaKeyColor === 'green'
            ? green - Math.max(red, blue)
            : blue - Math.max(red, green);
          const keyChannel = chromaKeyColor === 'green' ? green : blue;
          if (keyChannel > 70 && dominance > chromaThreshold) {
            const transparency = Math.min(1, (dominance - chromaThreshold) / 24);
            frame.data[i + 3] = Math.round(frame.data[i + 3] * (1 - transparency));
          }
        }
        ctx.putImageData(frame, 0, 0);
      }
      chromaAnimationRef.current = requestAnimationFrame(processFrame);
    };

    chromaAnimationRef.current = requestAnimationFrame(processFrame);
    return () => {
      cancelled = true;
      if (chromaAnimationRef.current !== null) {
        cancelAnimationFrame(chromaAnimationRef.current);
        chromaAnimationRef.current = null;
      }
    };
  }, [isChromaActive, programChannel, readVideoFrame, pauseProgram, chromaKeyColor, chromaThreshold]);

  // --- MOTEUR DU CANVAS (GÈRE LE FREEZE, LE FONDU ET LE LOGO) ---
  useEffect(() => {
    if (pauseProgram) return;
    let cancelled = false;
    let frameId: number | null = null;
    let lastDrawAt = -Infinity;
    const canvas = programCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const source = (ch: number) => ch === 9 ? mediaVideoRef.current
      : ch === 1 ? localVideoRef.current : remoteVideoRefs.current[ch];

    const targetFrameInterval = 1000 / PROGRAM_FPS;
    const draw = async (timestamp: number) => {
      if (cancelled) return;
      // Les timestamps RAF arrondis à 33,3 ms correspondent déjà à 30 i/s.
      if (timestamp - lastDrawAt >= targetFrameInterval - 0.5) {
        lastDrawAt = timestamp;
        // Préparer toutes les sources avant de modifier le PGM. Aucun dessin
        // partiel, aucune file de copies si le décodeur tarde à rendre la main.
        const progress = tBarProgressRef.current;
        const pipVideo = isPipActive && pipSourceChannel !== programChannel ? source(pipSourceChannel) : null;
        const [program, preview, pip] = await Promise.all([
          isChromaActive ? chromaCanvasRef.current : readVideoFrame(source(programChannel)),
          progress > 0 ? readVideoFrame(source(previewChannel)) : null,
          readVideoFrame(pipVideo)
        ]);
        if (cancelled) return;
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        
        ctx.save();
        const zoomWidth = canvas.width / programZoom;
        const zoomHeight = canvas.height / programZoom;
        const offsetX = (canvas.width - zoomWidth) / 2;
        const offsetY = (canvas.height - zoomHeight) / 2;
        ctx.translate(-offsetX, -offsetY);

        if (program) ctx.drawImage(program, 0, 0, canvas.width, canvas.height);
        if (preview) {
          ctx.globalAlpha = progress;
          ctx.drawImage(preview, 0, 0, canvas.width, canvas.height);
        }
        ctx.restore();

        // PIP : seconde source vidéo composée dans le programme.
        if (pip && pipVideo?.videoWidth && pipVideo.videoHeight) {
          const aspect = pipVideo.videoWidth / pipVideo.videoHeight;
          let pipWidth = canvas.width * pipScale;
          let pipHeight = pipWidth / aspect;
          const maxHeight = canvas.height * 0.42;
          if (pipHeight > maxHeight) {
            pipHeight = maxHeight;
            pipWidth = pipHeight * aspect;
          }
          const margin = Math.round(canvas.width * 0.025);
          const x = pipPosition.endsWith('right') ? canvas.width - pipWidth - margin : margin;
          const y = pipPosition.startsWith('bottom') ? canvas.height - pipHeight - margin : margin;
          ctx.save();
          ctx.shadowColor = 'rgba(0,0,0,0.65)';
          ctx.shadowBlur = 18;
          ctx.fillStyle = '#020617';
          ctx.fillRect(x - 5, y - 5, pipWidth + 10, pipHeight + 10);
          ctx.shadowBlur = 0;
          ctx.drawImage(pip, x, y, pipWidth, pipHeight);
          ctx.strokeStyle = '#f8fafc';
          ctx.lineWidth = 3;
          ctx.strokeRect(x, y, pipWidth, pipHeight);
          ctx.restore();
        }

        if (isLogoActive && customLogo) {
          // Reuse the same image object across frames instead of allocating a new
          // HTMLImageElement on every animation frame.
          let logoCache = logoImageCacheRef.current;
          if (!logoCache || logoCache.src !== customLogo) {
            const image = new Image();
            image.src = customLogo;
            logoCache = { src: customLogo, image };
            logoImageCacheRef.current = logoCache;
          }
          const logoImg = logoCache.image;
          if (logoImg.complete && logoImg.naturalWidth > 0) {
            const lWidth = 120;
            const lHeight = (logoImg.height / logoImg.width) * lWidth;
            const posX = (logoPos.x / 100) * canvas.width;
            const posY = (logoPos.y / 100) * canvas.height;
            ctx.drawImage(logoImg, posX, posY, lWidth, lHeight);
          }
        }

        // DSK: four independent downstream graphic layers, composited over the program.
        dskLayers.forEach((layer) => {
          if (!layer.enabled || !layer.content.trim()) return;
          const x = (layer.x / 100) * canvas.width;
          const y = (layer.y / 100) * canvas.height;
          ctx.save();
          ctx.globalAlpha = layer.opacity;
          if (layer.type === 'text') {
            ctx.font = `700 ${layer.fontSize}px Arial, sans-serif`;
            ctx.textBaseline = 'top';
            ctx.fillStyle = '#ffffff';
            ctx.shadowColor = 'rgba(0,0,0,0.85)';
            ctx.shadowBlur = 5;
            ctx.shadowOffsetX = 2;
            ctx.shadowOffsetY = 2;
            ctx.fillText(layer.content.slice(0, 120), x, y, canvas.width * 0.9);
          } else {
            let cached = dskImageCacheRef.current[layer.id];
            if (!cached || cached.src !== layer.content) {
              const image = new Image();
              image.src = layer.content;
              cached = { src: layer.content, image };
              dskImageCacheRef.current[layer.id] = cached;
            }
            const image = cached.image;
            if (image.complete && image.naturalWidth > 0) {
              const maxWidth = canvas.width * 0.28;
              const maxHeight = canvas.height * 0.24;
              const scale = Math.min(maxWidth / image.naturalWidth, maxHeight / image.naturalHeight, 1);
              const width = image.naturalWidth * scale;
              const height = image.naturalHeight * scale;
              ctx.drawImage(image, x, y, width, height);
            }
          }
          ctx.restore();
        });
      }
      frameId = requestAnimationFrame(draw);
    };
    frameId = requestAnimationFrame(draw);
    return () => {
      cancelled = true;
      if (frameId !== null) cancelAnimationFrame(frameId);
    };
  }, [programChannel, previewChannel, readVideoFrame, programZoom, isLogoActive, customLogo, logoPos, pauseProgram, isChromaActive, isPipActive, pipSourceChannel, pipScale, pipPosition, dskLayers]);

  useEffect(() => {
    const video = previewMonitorRef.current;
    if (!video) return;
    if (previewChannel === 9) {
      video.pause();
      video.srcObject = null;
      return;
    }
    const stream = previewChannel === 1 ? cameraStream : remoteCameraStreams[previewChannel] || null;
    video.srcObject = stream;
    if (stream) void video.play().catch(() => undefined);
    else video.pause();
  }, [previewChannel, cameraStream, remoteCameraStreams]);

  // --- TRANSITIONS ---
  // CUT / fin de T-Bar : bascule immédiate PGM ↔ PVW.
  const handleTransition = () => {
    if (isFrozen) return;
    setProgramChannel(previewChannel);
    setPreviewChannel(programChannel);
    tBarProgressRef.current = 0;
  };

  // AUTO : fondu progressif piloté par la durée réglée au joystick.
  const handleAutoTransition = () => {
    if (isFrozen || isAutoTransitioning) return;
    if (autoTransitionFrameRef.current !== null) {
      cancelAnimationFrame(autoTransitionFrameRef.current);
    }

    setIsAutoTransitioning(true);
    const duration = Math.max(300, Math.min(3000, transitionSpeed));
    let startedAt: number | null = null;

    const animate = (timestamp: number) => {
      if (startedAt === null) startedAt = timestamp;
      const progress = Math.min(1, (timestamp - startedAt) / duration);
      tBarProgressRef.current = progress;

      if (progress >= 1) {
        autoTransitionFrameRef.current = null;
        tBarProgressRef.current = 0;
        setProgramChannel(previewChannel);
        setPreviewChannel(programChannel);
        setIsAutoTransitioning(false);
        return;
      }

      autoTransitionFrameRef.current = requestAnimationFrame(animate);
    };

    autoTransitionFrameRef.current = requestAnimationFrame(animate);
  };

  useEffect(() => {
    return () => {
      if (autoTransitionFrameRef.current !== null) {
        cancelAnimationFrame(autoTransitionFrameRef.current);
      }
    };
  }, []);

  // --- JOYSTICK ---
  const handleJoystickMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!joystickRef.current) return;
    
    // Si on est en mode logo mais que le logo est désactivé, on ne fait rien.
    if (joystickMode === 'logo' && !isLogoActive) return;

    const rect = joystickRef.current.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    
    let x = (e.clientX - centerX) / (rect.width / 2);
    let y = (e.clientY - centerY) / (rect.height / 2);
    
    const dist = Math.sqrt(x*x + y*y);
    if (dist > 1) { x /= dist; y /= dist; }
    
    setJoystickPos({ x, y });

    if (joystickMode === 'zoom') {
      if (Math.abs(x) > 0.3) {
        const speed = 300 + ((x + 1) / 2) * 2700;
        setTransitionSpeed(Math.round(speed));
      }
      if (Math.abs(y) > 0.3) {
        const zoom = 1 + ((y + 1) / 2) * 1.5;
        setProgramZoom(zoom);
      }
    } else if (joystickMode === 'logo') {
      if (Math.abs(x) > 0.1 || Math.abs(y) > 0.1) {
        const newX = Math.max(0, Math.min(90, logoPos.x + x * 1.5));
        const newY = Math.max(0, Math.min(90, logoPos.y + y * 1.5));
        setLogoPos({ x: newX, y: newY });
      }
    }
  };

  const handleJoystickEnd = () => {
    setJoystickPos({ x: 0, y: 0 });
    if (joystickMode === 'zoom') setProgramZoom(1);
  };

  // --- ENREGISTREMENT PGM VIDÉO + AUDIO STÉRÉO ---
  const toggleRecording = async () => {
    if (isRecording) {
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch (error) {
          recordDiagnostic('error', 'recording', 'Échec de l’arrêt REC', error);
          setRecordingMessage(error instanceof Error ? error.message : 'Impossible d’arrêter REC.');
        }
      }
      return;
    }

    // Android peut encore préparer le fichier après le premier appui.
    if (preparingRecordingRef.current || recordingVideoStreamRef.current || mediaRecorderRef.current) return;
    const canvas = programCanvasRef.current;
    if (!canvas) {
      setRecordingMessage('Canvas PGM indisponible.');
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      setRecordingMessage('MediaRecorder non pris en charge sur cet appareil.');
      return;
    }

    const isAndroidNative = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
    let nativeSaveStarted = false;
    preparingRecordingRef.current = true;
    try {
      // MediaRecorder cannot add an audio track after start(). Always attach
      // the same PGM, even if its first input arrives during the recording.
      const program = await mixerRef.current?.prepareRecording();
      if (!program || programCanvasRef.current !== canvas) throw new Error('Mixeur PGM indisponible.');
      const connectedAudioInputs = program.connectedInputs;
      const availableAudioTracks = program.stream.getAudioTracks();
      const audioTracks = availableAudioTracks.filter(track => track.readyState === 'live' && track.enabled && !track.muted);
      if (audioTracks.length !== 1) {
        recordDiagnostic('error', 'recording', 'REC refusé : piste PGM indisponible', {
          connectedAudioInputs,
          availableTracks: availableAudioTracks.map(({ enabled, muted, readyState }) => ({ enabled, muted, readyState }))
        });
        throw new Error('REC annulé : vérifiez la piste audio PGM dans AUDIO.');
      }

      const capture = canvas.captureStream(PROGRAM_FPS);
      recordingVideoStreamRef.current = capture;
      const videoTracks = capture.getVideoTracks().filter((track) => track.readyState === 'live');
      if (videoTracks.length === 0) throw new Error('Aucune piste vidéo PGM active.');

      recordDiagnostic('info', 'recording', 'Démarrage REC demandé', {
        platform: Capacitor.getPlatform(),
        nativeSave: isAndroidNative,
        connectedAudioInputs,
        programAudioTracks: availableAudioTracks.map((track) => ({
          label: track.label, enabled: track.enabled, muted: track.muted, readyState: track.readyState,
          settings: track.getSettings()
        })),
        selectedAudioTrackCount: audioTracks.length,
        masterSignalAtStart: program.signalDetected,
        videoTracks: videoTracks.map((track) => ({
          readyState: track.readyState, settings: track.getSettings()
        }))
      });

      const recordingStream = new MediaStream([...videoTracks, ...audioTracks]);
      const supportedMimeType = [
        'video/webm;codecs=vp9,opus',
        'video/webm;codecs=vp8,opus',
        'video/webm'
      ].find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = supportedMimeType
        ? new MediaRecorder(recordingStream, { mimeType: supportedMimeType })
        : new MediaRecorder(recordingStream);
      const filename = `DSK-MV_${new Date().toISOString().replace(/[:.]/g, '-')}.webm`;

      recordedChunks.current = [];
      recordingErrorRef.current = null;
      recordingWriteQueueRef.current = Promise.resolve();
      nativeRecordingRef.current = false;

      if (isAndroidNative) {
        const result = await DskStreaming.beginVideoRecording({
          filename,
          mimeType: recorder.mimeType || supportedMimeType || 'video/webm'
        });
        if (!result.started) throw new Error('Android n’a pas pu préparer le fichier REC.');
        nativeSaveStarted = true;
        nativeRecordingRef.current = true;
        recordDiagnostic('info', 'recording', 'Fichier REC Android préparé dans Movies/DSK-MV', {
          filename: result.filename, mimeType: recorder.mimeType
        });
      }

      if (recordingVideoStreamRef.current !== capture || !capture.active) {
        throw new Error('Capture PGM interrompue avant le démarrage REC.');
      }
      if (audioTracks[0].readyState !== 'live') throw new Error('Piste audio PGM interrompue avant le démarrage REC.');
      mediaRecorderRef.current = recorder;
      videoTracks.forEach((track) => track.addEventListener('ended', () => {
        if (recordingVideoStreamRef.current !== capture || recorder.state === 'inactive') return;
        // MediaRecorder ne permet pas de remplacer une piste en cours de REC.
        // Sauver le segment reçu plutôt que de continuer avec le son seul.
        recordDiagnostic('error', 'recording', 'Piste vidéo PGM interrompue : arrêt REC');
        recorder.stop();
      }, { once: true }));
      const clock = isAndroidNative ? new WebmOpusClock() : null;
      const appendAndroid = async (bytes: Uint8Array) => {
        if (!bytes.length) return;
        let binary = '';
        const segmentSize = 0x8000;
        for (let offset = 0; offset < bytes.length; offset += segmentSize) {
          binary += String.fromCharCode(...bytes.subarray(offset, offset + segmentSize));
        }
        await DskStreaming.appendVideoRecordingChunk({ base64: btoa(binary) });
      };
      recorder.ondataavailable = (event) => {
        if (event.data.size <= 0) return;
        if (!clock) {
          recordedChunks.current.push(event.data);
          return;
        }

        // Transfert par petits blocs : ne jamais convertir le Blob complet en base64.
        recordingWriteQueueRef.current = recordingWriteQueueRef.current.then(async () => {
          await appendAndroid(clock.push(new Uint8Array(await event.data.arrayBuffer())));
        }).catch((error) => {
          const message = error instanceof Error ? error.message : String(error);
          recordingErrorRef.current = message;
          recordDiagnostic('error', 'recording', 'Échec d’écriture d’un bloc REC dans MediaStore', { message, chunkSize: event.data.size });
          const activeRecorder = mediaRecorderRef.current;
          if (activeRecorder && activeRecorder.state !== 'inactive') {
            try { activeRecorder.stop(); } catch { /* onstop nettoiera les ressources */ }
          }
        });
      };

      recorder.onerror = (event) => {
        const message = event instanceof Event ? event.type : String(event);
        recordingErrorRef.current = message;
        recordDiagnostic('error', 'recording', 'Erreur MediaRecorder pendant la capture', {
          error: message, state: recorder.state, mimeType: recorder.mimeType
        });
        setRecordingMessage('Erreur MediaRecorder. Fermeture sécurisée de REC…');
        if (recorder.state !== 'inactive') {
          try { recorder.stop(); } catch (error) {
            recordDiagnostic('error', 'recording', 'Impossible de fermer MediaRecorder après erreur', error);
          }
        }
      };

      const onProgramEnded = () => {
        if (recorder.state === 'inactive') return;
        recordDiagnostic('error', 'recording', 'Piste audio PGM interrompue : sauvegarde du segment REC');
        recorder.stop();
      };
      recorder.onstop = () => {
        audioTracks[0].removeEventListener('ended', onProgramEnded);
        releaseRecordingVideo();
        void (async () => {
          let saved = false;
          try {
            if (clock) {
              await recordingWriteQueueRef.current;
              if (recordingErrorRef.current) throw new Error(recordingErrorRef.current);
              await appendAndroid(clock.finish());
              const result = await DskStreaming.finishVideoRecording();
              nativeRecordingRef.current = false;
              saved = result.saved && result.bytes > 0;
              recordDiagnostic(saved ? 'info' : 'error', 'recording', 'Finalisation REC Android terminée', {
                saved: result.saved, uri: result.uri, filename: result.filename, bytes: result.bytes,
                audioTrackCount: audioTracks.length, mimeType: recorder.mimeType, opusClock: clock.stats
              });
              if (!saved) throw new Error('Android n’a pas confirmé une écriture vidéo non vide.');
              setRecordingMessage(`REC sauvegardé · Movies/DSK-MV · ${result.filename}`);
            } else {
              const blob = new Blob(recordedChunks.current, { type: recorder.mimeType || 'video/webm' });
              recordDiagnostic(blob.size > 0 ? 'info' : 'error', 'recording', 'Enregistrement REC terminé', {
                blobSize: blob.size, chunkCount: recordedChunks.current.length, mimeType: recorder.mimeType,
                audioTrackCount: audioTracks.length, finalState: recorder.state
              });
              if (blob.size <= 0) throw new Error('Enregistrement vide : aucune donnée reçue.');
              const url = URL.createObjectURL(blob);
              const anchor = document.createElement('a');
              anchor.href = url;
              anchor.download = filename;
              anchor.click();
              window.setTimeout(() => URL.revokeObjectURL(url), 30000);
              saved = true;
              setRecordingMessage('Enregistrement terminé · téléchargement WebM demandé au navigateur.');
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            recordDiagnostic('error', 'recording', 'Échec de finalisation ou de sauvegarde REC', { message });
            if (nativeRecordingRef.current || nativeSaveStarted) {
              try { await DskStreaming.abortVideoRecording(); } catch (abortError) {
                recordDiagnostic('error', 'recording', 'Échec du nettoyage du fichier REC temporaire', abortError);
              }
            }
            nativeRecordingRef.current = false;
            setRecordingMessage(`Échec REC : ${message}`);
          } finally {
            mediaRecorderRef.current = null;
            recordedChunks.current = [];
            recordingWriteQueueRef.current = Promise.resolve();
            recordingErrorRef.current = null;
            nativeRecordingRef.current = false;
            setIsRecording(false);
            if (!saved) recordDiagnostic('warning', 'recording', 'REC terminé sans confirmation de sauvegarde');
          }
        })();
      };

      recorder.start(1000);
      audioTracks[0].addEventListener('ended', onProgramEnded);
      setIsRecording(true);
      setRecordingMessage(program.signalDetected
        ? 'REC en cours · signal PGM détecté au démarrage.'
        : 'REC en cours · aucun signal PGM détecté au démarrage.');
      recordDiagnostic('info', 'recording', 'MediaRecorder démarré', {
        mimeType: recorder.mimeType, state: recorder.state, audioTrackCount: audioTracks.length,
        nativeSave: isAndroidNative
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Impossible de démarrer l’enregistrement.';
      if (nativeSaveStarted) {
        try { await DskStreaming.abortVideoRecording(); } catch (abortError) {
          recordDiagnostic('error', 'recording', 'Échec nettoyage après démarrage REC avorté', abortError);
        }
      }
      nativeRecordingRef.current = false;
      releaseRecordingVideo();
      mediaRecorderRef.current = null;
      setIsRecording(false);
      setRecordingMessage(message);
      recordDiagnostic('error', 'recording', 'Démarrage REC impossible', { message });
    } finally {
      preparingRecordingRef.current = false;
    }
  };

  const applySystemProfile = (profile: { obsHost: string; obsPort: string; cameraHost: string; cameraPort: string }) => {
    setObsHost(profile.obsHost);
    setObsPort(profile.obsPort);
    setCameraReceiverHost(profile.cameraHost);
    setCameraReceiverPort(profile.cameraPort);
    // Les secrets ne sont jamais enregistrés dans les profils : ils doivent être ressaisis pour le nouvel hôte.
    setObsPassword('');
    setCameraReceiverToken('');
    setObsMessage('Profil chargé. Vérifiez les identifiants puis reconnectez OBS.');
    setCameraReceiverMessage('Profil chargé. Vérifiez le code d’association puis reconnectez les caméras.');
  };

  const selectWorkspace = (next: Workspace, tab: typeof outputs[number] = 'Sorties') => {
    if (next === 'media') setMediaCurrentTime(mediaVideoRef.current?.currentTime ?? 0);
    if (next === 'broadcast') setOutput(tab);
    setIsProgramViewOpen(false);
    setWorkspace(next);
  };

  const showOutput = (tab: typeof outputs[number]) => selectWorkspace('broadcast', tab);

  // LIVE pilote OBS et, sur Android natif, le service de maintien en arrière-plan.
  const toggleLive = async () => {
    if (obsStatus !== 'connected') {
      setLiveMessage('Connectez d’abord DSK à OBS dans les réglages.');
      showOutput('OBS');
      return;
    }

    const isAndroid = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
    setIsLiveBusy(true);
    setLiveMessage('');
    try {
      const streamActive = await getObsStreamActive();
      if (streamActive) {
        recordDiagnostic('info', 'live', 'Arrêt du LIVE demandé');
        await stopObsStream();
        setIsLive(false);
        if (isAndroid) {
          await syncAndroidBackgroundService({ liveActive: false });
          recordDiagnostic('info', 'live', 'Service Android recalculé après arrêt LIVE');
        }
        setLiveMessage('Diffusion OBS arrêtée.');
      } else {
        if (isAndroid) {
          recordDiagnostic('info', 'live', 'Démarrage du service Android LIVE demandé');
          await syncAndroidBackgroundService({ liveActive: true });
          recordDiagnostic('info', 'live', 'Service Android LIVE démarré');
        }

        try {
          await startObsStream();
          const confirmed = await getObsStreamActive();
          setIsLive(confirmed);
          if (confirmed) {
            recordDiagnostic('info', 'live', 'Diffusion OBS confirmée active');
            setLiveMessage('Diffusion OBS active.');
          } else {
            if (isAndroid) await syncAndroidBackgroundService({ liveActive: false });
            setLiveMessage('OBS n’a pas confirmé le démarrage du direct.');
          }
        } catch (error) {
          if (isAndroid) {
            try {
              await syncAndroidBackgroundService({ liveActive: false });
            } catch {
              setLiveMessage('Échec du démarrage OBS ; le service Android doit être arrêté manuellement.');
              return;
            }
          }
          throw error;
        }
      }
    } catch (error) {
      recordDiagnostic('error', 'live', 'Échec de la commande LIVE OBS', error);
      setLiveMessage(error instanceof Error ? error.message : 'Commande LIVE OBS impossible.');
    } finally {
      setIsLiveBusy(false);
    }
  };

  const showOutputs = workspace === 'broadcast' && output === 'Sorties';
  const canSwitch = !isFrozen && !isAutoTransitioning;
  const remoteConfigured = !!cameraReceiverHost.trim() && cameraReceiverToken.trim().length >= 16;
  const remoteStatuses = Object.values(cameraReceiverStatuses);
  const remoteCount = remoteStatuses.filter(status => status.state === 'connected').length;
  const failedCamera = remoteStatuses.find(status => status.state === 'error');
  const remoteError = failedCamera && `${sourceLabel(failedCamera.cameraId)} : ${failedCamera.message || 'Erreur vidéo.'}`;
  const previewAvailable = previewChannel === 1 ? cameraStream : remoteCameraStreams[previewChannel];
  const pipAvailable = pipSourceChannel === MEDIA_ID ? mediaUrl && !audioOnly
    : pipSourceChannel === 1 ? cameraStream : remoteCameraStreams[pipSourceChannel];
  const showMedia = isMediaPanelOpen || previewChannel === MEDIA_ID;
  const emptyProgram = !cameraStream && !Object.values(remoteCameraStreams).some(Boolean) && (!mediaUrl || audioOnly)
    && !isFrozen && !(isLogoActive && customLogo) && !dskLayers.some(layer => layer.enabled && layer.content.trim());

  const outputMessage = recordingMessage || liveMessage;

  // Une commande par sortie : raccourcis dans la barre ou commandes détaillées dans Diffusion.
  const recordButton = (
    <button className="transport-button" aria-label={isRecording ? 'REC ●' : 'REC OFF'} aria-pressed={isRecording}
      onClick={toggleRecording} title={recordingMessage || 'Enregistrer la sortie PGM'}>
      {isRecording ? <Square fill="currentColor" /> : <Circle fill="currentColor" />}
      {showOutputs ? (isRecording ? 'Arrêter REC' : 'Démarrer REC') : 'REC'}
    </button>
  );
  const liveButton = (
    <button className="transport-button" aria-pressed={isLive} disabled={isLiveBusy} onClick={() => void toggleLive()}
      aria-label={isLiveBusy ? 'LIVE…' : isLive ? 'LIVE ON' : obsStatus === 'connected' ? 'LIVE OFF' : 'LIVE · OBS'}
      title={liveMessage || 'Démarrer ou arrêter le direct via OBS'}>
      <Radio />{isLiveBusy ? 'LIVE…' : !showOutputs ? 'LIVE' : isLive ? 'Arrêter LIVE' : obsStatus === 'connected' ? 'Démarrer LIVE' : 'Configurer OBS'}
    </button>
  );

  return (
    <div className="studio">
      <StudioHeader active={workspace} onSelect={selectWorkspace} onSystem={() => showOutput('Système')}>
        {showOutputs ? (
          <span className="connection-state" data-ready={obsStatus === 'connected'}>
            {obsStatus === 'connected' ? 'OBS connecté' : obsStatus === 'connecting' ? 'Connexion…' : 'OBS hors ligne'}
          </span>
        ) : <>{recordButton}{liveButton}</>}
      </StudioHeader>

      <main className="stage" data-space={workspace} data-outputs={showOutputs || undefined}>
        {/* Un seul moniteur PGM, y compris dans le volet des effets et en DIRECT. */}
        <section className={`monitor program ${isProgramViewOpen ? 'expanded' : ''}`} aria-label="Programme"
          hidden={workspace !== 'video' && workspace !== 'effects' && !showOutputs}>
          <header className="monitor-label">
            <span className="tally pgm">PGM</span>
            {workspace === 'video' && outputMessage && !isProgramViewOpen ? (
              <span className="production-message" role="status" title={outputMessage}>{outputMessage}</span>
            ) : <strong>{isProgramViewOpen ? 'Direct' : 'Programme'}</strong>}
            <span className="monitor-source">{sourceLabel(programChannel)}</span>
            {isFrozen && <Snowflake className="text-sky-300" size={16} aria-label="Image figée" />}
            <button onClick={() => setIsProgramViewOpen(!isProgramViewOpen)}
              aria-label={isProgramViewOpen ? 'Fermer DIRECT' : 'DIRECT'} title={isProgramViewOpen ? 'Réduire' : 'Agrandir le programme'}>
              {isProgramViewOpen ? <X /> : <Maximize2 />}
            </button>
          </header>
          <div className="screen">
            <canvas
              id="program-canvas" ref={programCanvasRef} width={1280} height={720} aria-label="Programme PGM"
              data-mode={isFrozen ? 'freeze' : coveredByAudio ? 'covered' : isRecording ? 'recording' : isProgramViewOpen ? 'direct' : 'monitor'}
            />
            {emptyProgram && !isProgramViewOpen && <EmptyMonitor label="Aucun signal" />}
          </div>
        </section>

        {/* Le lecteur MEDIA est aussi la source 9 : ne pas créer un second décodeur. */}
        <section className="monitor preview" aria-label={isMediaPanelOpen ? 'Lecteur Media' : 'Preview'}
          hidden={workspace !== 'video' && !isMediaPanelOpen}>
          <header className="monitor-label">
            {isMediaPanelOpen ? (
              <><span className="tally media">MEDIA</span><strong>Source {MEDIA_ID}</strong><span className="monitor-source">{isMediaPlaying ? 'Lecture' : mediaUrl ? 'Prêt' : 'Vide'}</span></>
            ) : (
              <><span className="tally pvw">PVW</span><strong>Preview</strong><span className="monitor-source">{sourceLabel(previewChannel)}</span></>
            )}
          </header>
          <div className="screen">
            <video ref={previewMonitorRef} autoPlay playsInline muted hidden={showMedia} />
            <video
              id="media-player"
              ref={mediaVideoRef}
              src={mediaUrl || undefined}
              loop={mediaLoop}
              preload="metadata"
              playsInline
              muted={mediaAudioRoutedChannel === null}
              onError={(event) => {
                if (!mediaUrl) return;
                const player = event.currentTarget;
                recordDiagnostic('error', 'media', 'Erreur du lecteur MEDIA', {
                  ...mediaPlaybackState(player), pipeline: player.error?.message.match(/PIPELINE_ERROR_[A-Z_]+/)?.[0]
                });
                setIsMediaPlaying(false);
                setIsMediaPlaybackRequested(false);
                void syncAndroidBackgroundService({ mediaPlaybackActive: false }).catch(() => undefined);
                setMediaAudioError(player.error?.code === MediaError.MEDIA_ERR_NETWORK
                  ? 'Lecture interrompue. Réessayez ou rechargez une copie locale du fichier.'
                  : 'Lecture impossible. Vérifiez le fichier et son format.');
              }}
              onLoadedMetadata={({ currentTarget: video }) => {
                setAudioOnly(video.videoWidth === 0);
                setMediaDuration(Number.isFinite(video.duration) ? video.duration : 0);
                recordDiagnostic('info', 'media', 'Média chargé', { width: video.videoWidth, height: video.videoHeight });
              }}
              onTimeUpdate={(event) => {
                const video = event.currentTarget;
                if (isMediaPanelOpen) setMediaCurrentTime(video.currentTime);
                if (!mediaDecodeCheckedRef.current && !video.muted && video.currentTime >= 1) {
                  mediaDecodeCheckedRef.current = true;
                  const state = mediaPlaybackState(video);
                  recordDiagnostic(state.decodedBytes === 0 ? 'warning' : 'info', 'media', 'Contrôle du décodage audio MEDIA', {
                    channel: mediaAudioRoutedChannel, ...state, audioOnly
                  });
                  if (state.decodedBytes === 0) setMediaAudioError('Décodage audio non confirmé. Vérifiez la piste et le codec du fichier.');
                }
              }}
              onPlay={() => {
                recordDiagnostic('info', 'media', 'Lecture MEDIA', { loop: mediaLoop, channel: mediaAudioRoutedChannel });
                setIsMediaPlaying(true);
                setIsMediaPlaybackRequested(true);
              }}
              onPause={() => {
                // Do not clear operator intent here: Android may pause the
                // WebView element transiently while the app is backgrounded.
                if (mediaUrl) recordDiagnostic('info', 'media', 'Événement pause MEDIA', {
                  visibilityState: document.visibilityState,
                  playbackRequested: isMediaPlaybackRequested
                });
                setIsMediaPlaying(false);
              }}
              onEnded={() => {
                setIsMediaPlaying(false);
                setIsMediaPlaybackRequested(false);
                void syncAndroidBackgroundService({ mediaPlaybackActive: false }).catch(() => undefined);
              }}
              hidden={!showMedia}
            />
            {showMedia && !mediaUrl && <EmptyMonitor icon={<Film />} label="Aucun média chargé" />}
            {showMedia && mediaUrl && audioOnly && <EmptyMonitor icon={<FileAudio />} label="Fichier audio" />}
            {!showMedia && !previewAvailable && <EmptyMonitor label="Aucun signal" />}
          </div>
        </section>

        <section className="source-bank" aria-label="Sources vidéo" hidden={workspace !== 'video'}>
          <header className="bank-heading">
            <h2>Sources · CAM 1–8 + MEDIA</h2>
            <button onClick={() => showOutput('Caméras')}><Network /> Caméras réseau <ChevronRight /></button>
          </header>
          <div className="source-grid">
            {CAMERA_IDS.map(channel => {
              const local = channel === 1;
              const stream = local ? cameraStream : remoteCameraStreams[channel];
              const status = local ? cameraStatus : cameraReceiverStatuses[channel]?.state;
              const busy = status === 'requesting' || status === 'connecting';
              const waiting = status === 'waiting';
              const action = stream ? 'Désactiver' : busy ? (local ? 'Activation…' : 'Connexion…')
                : waiting ? 'Annuler' : status === 'error' ? 'Réessayer' : !local && !remoteConfigured ? 'Configurer' : 'Activer';
              const ActionIcon = stream ? Power : busy ? Loader2 : waiting ? X : status === 'error' ? RefreshCw
                : local ? Camera : remoteConfigured ? Video : Wifi;
              return (
                <SourceTile key={channel} name={sourceLabel(channel)} icon={local ? <Camera /> : <Wifi />}
                  actionIcon={<ActionIcon aria-hidden="true" />}
                  description={status === 'error' ? 'Erreur de liaison' : local ? 'Caméra locale + micro sur CH 1' : waiting ? 'En attente' : 'Caméra distante'}
                  program={programChannel === channel} preview={previewChannel === channel} locked={!canSwitch}
                  onPreview={() => setPreviewChannel(channel)} action={action} connected={!!stream} busy={busy}
                  onAction={() => {
                    if (local) return stream ? stopCamera() : void startCamera();
                    if (stream || waiting) return disconnectRemoteCamera(channel);
                    if (!remoteConfigured) return showOutput('Caméras');
                    connectRemoteCamera(channel);
                  }}>
                  {stream && (local ? (
                    <video id="local-camera" ref={localVideoRef} autoPlay playsInline muted />
                  ) : (
                    <video ref={el => { remoteVideoRefs.current[channel] = el; }} autoPlay playsInline muted />
                  ))}
                </SourceTile>
              );
            })}
            <SourceTile name="MEDIA" description={mediaFileName || 'Aucun fichier'} icon={audioOnly && mediaUrl ? <FileAudio /> : <Film />}
              program={programChannel === MEDIA_ID} preview={previewChannel === MEDIA_ID} locked={!canSwitch || !mediaUrl || audioOnly}
              onPreview={() => setPreviewChannel(MEDIA_ID)} action={mediaUrl ? 'Lecteur' : 'Charger'} onAction={() => selectWorkspace('media')} />
          </div>
          {(cameraError || cameraAudioError || remoteError) && (
            <div className="source-error" role="alert">
              {cameraError && <p>{cameraError}</p>}
              {cameraAudioError && <p>{cameraAudioError}</p>}
              {remoteError && <p>{remoteError}</p>}
            </div>
          )}
        </section>

        <section className="production-tools" aria-label="Commandes de réalisation" hidden={workspace !== 'video'}>
          <h2>Transitions</h2>
          <div className="switch-tools">
            <div className="switch-actions">
              <button onClick={handleTransition} disabled={!canSwitch}><Scissors /> CUT</button>
              <button className="auto" onClick={handleAutoTransition} disabled={!canSwitch} aria-label={isAutoTransitioning ? 'AUTO…' : 'AUTO'}>
                <span><Zap /> {isAutoTransitioning ? 'AUTO…' : 'AUTO'}</span><small>{transitionSpeed} ms</small>
              </button>
              <button onClick={() => setIsFrozen(!isFrozen)} disabled={isAutoTransitioning} aria-pressed={isFrozen}><Snowflake /> FREEZE</button>
            </div>
            <TBar onTransition={handleTransition} onProgress={progress => { tBarProgressRef.current = progress; }} disabled={!canSwitch} />
          </div>
          <div className="motion-controls">
            <div>
              <h3>Joystick</h3>
              <button aria-label="Changer le mode du joystick" title="Zoom / vitesse du fondu ou position du logo"
                onClick={() => setJoystickMode(joystickMode === 'zoom' ? 'logo' : 'zoom')}>
                <Move />{joystickMode === 'zoom' ? 'Zoom' : 'Logo'}
              </button>
            </div>
            <div ref={joystickRef} className="motion-pad" aria-label="Joystick" role="group"
              onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); handleJoystickMove(e); }}
              onPointerMove={e => { if (e.buttons > 0 || e.pointerType === 'touch') handleJoystickMove(e); }}
              onPointerUp={handleJoystickEnd} onPointerCancel={handleJoystickEnd}>
              <div style={{ transform: `translate(${joystickPos.x * 12}px, ${joystickPos.y * 12}px)` }} />
            </div>
          </div>
          <p className="motion-help">{joystickMode === 'zoom' ? '↕ Zoom · ↔ Durée du fondu' : isLogoActive ? 'Déplacer le logo' : 'Logo désactivé'}</p>
        </section>

        <AudioMixerPanel
          ref={mixerRef}
          onCameraAudioError={setCameraAudioError}
          open={isAudioPanelOpen}
          onClose={() => selectWorkspace('video')}
          recording={isRecording}
        />

        {isMediaPanelOpen && <>
          <section className="file-commands" aria-label="Fichier Media">
            <input ref={mediaFileInputRef} type="file" accept="video/*" onChange={handleMediaFileChange} hidden />
            <input ref={audioFileInputRef} type="file" accept="audio/*" onChange={handleMediaFileChange} hidden />
            <div className="file-name" title={mediaFileName}>{mediaFileName || 'Aucun fichier sélectionné'}</div>
            <button className="action primary" aria-label="Charger une vidéo" onClick={() => mediaFileInputRef.current?.click()}><Video /> Vidéo</button>
            <button className="action" aria-label="Charger un fichier audio" onClick={() => audioFileInputRef.current?.click()}><FileAudio /> Audio</button>
            <button className="action" aria-label="RETIRER" title="Retirer le fichier" onClick={removeMediaFile} disabled={!mediaUrl}><Trash2 /></button>
          </section>
          <section className="tool-pane media-pane" aria-label="Commandes Media">
            <div className="tool-body">
              <div className="tool-box">
                <div className="tool-heading"><h2>Lecteur</h2><span className="tabular-nums">{mediaTime(mediaCurrentTime)} / {mediaTime(mediaDuration)}</span></div>
                <input type="range" aria-label="Position de lecture" min="0" max={Math.max(0, mediaDuration)} step="0.1"
                  value={Math.min(mediaCurrentTime, mediaDuration || 0)} disabled={!mediaUrl || mediaDuration <= 0}
                  onChange={event => {
                    const nextTime = Number(event.target.value);
                    if (mediaVideoRef.current) mediaVideoRef.current.currentTime = nextTime;
                    setMediaCurrentTime(nextTime);
                  }} />
                <div className="playback-row">
                  <button className="action primary" onClick={() => void startMedia('play')} disabled={!mediaUrl}>
                    <Play />{isMediaPlaying ? 'EN COURS' : 'LECTURE'}
                  </button>
                  <button className="action" aria-label="PAUSE" title="Pause" onClick={pauseMedia} disabled={!mediaUrl}><Pause /></button>
                  <button className="action" aria-label="STOP" title="Stop" disabled={!mediaUrl} onClick={() => {
                    const video = mediaVideoRef.current;
                    if (video) { pauseMedia(); video.currentTime = 0; setMediaCurrentTime(0); }
                  }}><Square /></button>
                  <button className="action" aria-pressed={mediaLoop} disabled={!mediaUrl} onClick={() => setMediaLoop(value => !value)}>
                    <Repeat2 />BOUCLE {mediaLoop ? 'ON' : 'OFF'}
                  </button>
                </div>
              </div>
              <div className="tool-box">
                <div className="tool-heading"><h2>Routage audio</h2>
                  <span className={mediaAudioRoutedChannel !== null ? 'text-emerald-300' : ''}>
                    {mediaAudioRoutedChannel !== null ? `CH ${mediaAudioRoutedChannel} CONNECTÉ` : 'Non routé'}
                  </span>
                </div>
                <div className="routing-row">
                  <select aria-label="Canal audio Media" value={mediaAudioChannel} onChange={event => setMediaAudioChannel(Number(event.target.value))}>
                    {[1,2,3,4,5,6,7,8].map(channel => <option key={channel} value={channel}>CH {channel}</option>)}
                  </select>
                  <button className="action" onClick={() => void startMedia('route')} disabled={!mediaUrl}>ROUTER AUDIO</button>
                  <button className="action" onClick={disconnectMedia} disabled={mediaAudioRoutedChannel === null}>DÉCONNECTER</button>
                </div>
                {mediaAudioError ? <p role="status" className="text-amber-300">{mediaAudioError}</p> : (
                  <p>{mediaAudioRoutedChannel === null ? 'Lecture : affectation automatique à une tranche libre.' : 'Niveau et écoute dans AUDIO.'}</p>
                )}
              </div>
              {audioOnly && mediaUrl ? (
                <p>Fichier audio seul · utilisez le mixeur pour l’écoute et le niveau.</p>
              ) : (
                <button className="action send-preview" disabled={!mediaUrl || !canSwitch}
                  onClick={() => { setPreviewChannel(MEDIA_ID); selectWorkspace('video'); }}>
                  <MonitorPlay /> ENVOYER MEDIA VERS PVW
                </button>
              )}
            </div>
          </section>
        </>}

        {workspace === 'effects' && (
          <section className="tool-pane effects-pane" aria-label="Overlays et effets">
            <ToolTabs label="Effets du programme" items={effects} active={effect} onSelect={setEffect} />
            {effect === 'DSK' && <DskPanel layers={dskLayers} onChange={setDskLayers} />}
            {effect === 'Logo' && (
              <div className="tool-body">
                <div className="tool-box">
                  <div className="tool-heading"><h2>Logo personnalisé</h2><span>{isLogoActive ? 'Activé' : 'Désactivé'}</span></div>
                  <input type="file" accept="image/*" ref={fileInputRef} hidden onChange={e => {
                    const file = e.target.files?.[0];
                    if (file) setCustomLogo(URL.createObjectURL(file));
                  }} />
                  {customLogo && <img src={customLogo} alt="Logo" className="mx-auto h-16 max-w-full object-contain" />}
                  <button className="action" onClick={() => fileInputRef.current?.click()}>Importer un fichier</button>
                  <button className="action primary" aria-pressed={isLogoActive} disabled={!customLogo} onClick={() => setIsLogoActive(!isLogoActive)}>
                    {isLogoActive ? 'Désactiver le logo' : 'Activer le logo'}
                  </button>
                </div>
                <button className="inline-link" disabled={!isLogoActive} onClick={() => { setJoystickMode('logo'); selectWorkspace('video'); }}>
                  Positionner au joystick en régie <ChevronRight />
                </button>
              </div>
            )}
            {effect === 'PIP' && (
              <div className="tool-body">
                <div className="tool-box">
                  <div className="tool-heading"><h2>Image dans l’image</h2>
                    <button className="action" onClick={() => setIsPipActive(!isPipActive)} aria-pressed={isPipActive}>
                      {isPipActive ? 'DÉSACTIVER PIP' : 'ACTIVER PIP'}
                    </button>
                  </div>
                  <div className="control-pair">
                    <label>Source secondaire
                      <select value={pipSourceChannel} onChange={event => setPipSourceChannel(Number(event.target.value))}>
                        {VIDEO_SOURCE_IDS.map(channel => <option key={channel} value={channel}>{sourceLabel(channel)}</option>)}
                      </select>
                    </label>
                    <label>Position
                      <select value={pipPosition} onChange={event => setPipPosition(event.target.value as typeof pipPosition)}>
                        <option value="top-left">Haut gauche</option><option value="top-right">Haut droite</option>
                        <option value="bottom-left">Bas gauche</option><option value="bottom-right">Bas droite</option>
                      </select>
                    </label>
                  </div>
                  <label>Taille de la fenêtre · {Math.round(pipScale * 100)} %
                    <input type="range" min="0.18" max="0.42" step="0.01" value={pipScale} onChange={event => setPipScale(Number(event.target.value))} />
                  </label>
                  {pipSourceChannel === programChannel ? (
                    <p className="text-amber-300">Choisissez une source différente du PGM.</p>
                  ) : !pipAvailable && <p>En attente d’un signal vidéo sur {sourceLabel(pipSourceChannel)}.</p>}
                </div>
              </div>
            )}
            {effect === 'Chroma' && (
              <div className="tool-body">
                <div className="tool-box">
                  <div className="tool-heading"><h2>Chroma Key</h2>
                    <button className="action" onClick={() => setIsChromaActive(!isChromaActive)} aria-pressed={isChromaActive}>
                      {isChromaActive ? 'DÉSACTIVER' : 'ACTIVER CHROMA'}
                    </button>
                  </div>
                  <p>Détourage du PGM · {sourceLabel(programChannel)}. Utilisez un fond uni et un éclairage régulier.</p>
                  <label>Couleur à supprimer
                    <select value={chromaKeyColor} onChange={event => setChromaKeyColor(event.target.value as 'green' | 'blue')}>
                      <option value="green">Vert (Green Screen)</option><option value="blue">Bleu (Blue Screen)</option>
                    </select>
                  </label>
                  <label>Seuil de tolérance · {chromaThreshold}
                    <input type="range" min="10" max="100" step="1" value={chromaThreshold} onChange={event => setChromaThreshold(Number(event.target.value))} />
                  </label>
                </div>
              </div>
            )}
          </section>
        )}

        <section className="tool-pane broadcast-pane" aria-label="Diffusion" hidden={workspace !== 'broadcast'}>
          <ToolTabs label="Réglages de diffusion" items={outputs} active={output} onSelect={setOutput} />
          {showOutputs && <div className="tool-body">
            <div className="tool-box">
              <div className="tool-heading"><h2>Enregistrement PGM</h2>{recordButton}</div>
              <p role="status">{recordingMessage || 'Vidéo WebM · 1 280 × 720 · cible 30 i/s'}</p>
            </div>
            <div className="tool-box">
              <div className="tool-heading"><h2>Direct via OBS</h2>{liveButton}</div>
              <p role="status">{isLive ? 'Diffusion OBS active.' : liveMessage || obsMessage}{obsCurrentScene ? ` · Scène : ${obsCurrentScene}` : ''}</p>
            </div>
            {Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android' && (
              <div className="tool-box space-y-2">
                <p className="text-xs font-bold text-amber-300">DIAGNOSTIC VIDÉO NATIF ANDROID</p>
                <p className="text-xs text-slate-400">Vérifie l’encodage réel de 12 images de test en H.264 à 1280 × 720 et 30 images/s. Aucune caméra ni diffusion n’est démarrée.</p>
                <button
                  onClick={() => void runH264EncoderProbe()}
                  disabled={isH264ProbeRunning}
                  className="w-full bg-amber-700 hover:bg-amber-600 disabled:opacity-50 text-white py-2 rounded text-xs font-bold"
                >
                  {isH264ProbeRunning ? 'ANALYSE…' : 'TESTER L’ENCODAGE H.264'}
                </button>
                {h264ProbeMessage && <p className="text-xs text-slate-300">{h264ProbeMessage}</p>}
                {h264ProbeResult && (
                  <div className="rounded bg-slate-800 p-2 space-y-1">
                    <p className={`text-xs font-bold ${h264ProbeResult.supported ? 'text-emerald-400' : 'text-red-400'}`}>
                      {h264ProbeResult.supported ? 'COMPATIBLE' : 'NON COMPATIBLE'}
                    </p>
                    <p className="text-xs text-slate-300">Encodeur : {h264ProbeResult.codecName || 'Aucun'}</p>
                    <p className="text-xs text-slate-300">Accélération matérielle : {h264ProbeResult.hardwareAccelerated ? 'Oui' : 'Non / non confirmée'}</p>
                    <p className="text-xs text-slate-300">Surface d’entrée : {h264ProbeResult.inputSurfaceCreated ? 'Créée' : 'Non créée'}</p>
                    <p className="text-xs text-slate-300">Images H.264 produites : {h264ProbeResult.encodedFrameCount}</p>
                    <p className="text-xs text-slate-300">Données encodées : {h264ProbeResult.encodedBytes} octets</p>
                    <p className="text-xs text-slate-300">Format de sortie : {h264ProbeResult.outputMimeType || 'Non détecté'}</p>
                    <p className="text-xs text-slate-400">{h264ProbeResult.detail}</p>
                  </div>
                )}
              </div>
            )}
          </div>}
          {workspace === 'broadcast' && output === 'OBS' && (
            <div className="tool-body">
              <div className="tool-box">
                <div className="tool-heading"><h2>Connexion OBS Studio</h2>
                  <span className="connection-state" data-ready={obsStatus === 'connected'}>
                    {obsStatus === 'connected' ? 'Connecté' : obsStatus === 'connecting' ? 'Connexion…' : obsStatus === 'error' ? 'Erreur' : 'Hors ligne'}
                  </span>
                </div>
                <div className="host-fields">
                  <label>Adresse IP / hôte OBS<input value={obsHost} onChange={e => setObsHost(e.target.value)} placeholder="192.168.1.100" /></label>
                  <label>Port WebSocket<input type="number" min="1" max="65535" value={obsPort} onChange={e => setObsPort(e.target.value)} /></label>
                  <label>Mot de passe OBS (facultatif)<input type="password" value={obsPassword} onChange={e => setObsPassword(e.target.value)} placeholder="Mot de passe WebSocket" /></label>
                </div>
                <div className="control-pair">
                  <button className="action primary" onClick={handleObsConnect} disabled={obsStatus === 'connecting'}>CONNECTER</button>
                  <button className="action" disabled={obsStatus !== 'connected'} onClick={() => {
                    void disconnectObs(); setIsLive(false); setObsScenes([]); setObsCurrentScene(''); setObsActionMessage('');
                  }}>DÉCONNECTER</button>
                </div>
                <p role="status">{obsMessage}{obsCurrentScene ? ` · Scène : ${obsCurrentScene}` : ''}</p>
                {obsStatus !== 'connected' && <p>Dans OBS Studio, activez le serveur WebSocket (port par défaut : 4455).</p>}
              </div>
              {obsStatus === 'connected' && (
                <div className="tool-box">
                  <div className="tool-heading"><h2>Scènes OBS</h2>
                    <button className="action" onClick={() => void refreshObsScenes()} disabled={isLoadingObsScenes}>
                      {isLoadingObsScenes ? 'CHARGEMENT…' : 'ACTUALISER'}
                    </button>
                  </div>
                  {obsScenes.length ? (
                    <div className="control-pair">
                      {obsScenes.map(scene => <button key={scene} className="action" aria-pressed={obsCurrentScene === scene}
                        onClick={() => void handleObsSceneSelect(scene)} disabled={isLoadingObsScenes}>{scene}</button>)}
                    </div>
                  ) : <p>Aucune scène chargée. Actualisez la liste.</p>}
                  {obsActionMessage && <p>{obsActionMessage}</p>}
                </div>
              )}
            </div>
          )}
          {workspace === 'broadcast' && output === 'Caméras' && (
            <div className="tool-body">
              <div className="tool-box">
                <div className="tool-heading">
                  <h2>DSK Receiver · CAM 2 à CAM 8</h2>
                  <span>{remoteCount}/{REMOTE_CAMERA_IDS.length} reçues</span>
                </div>
                <div className="host-fields">
                  <label>IP du PC DSK Receiver<input value={cameraReceiverHost} onChange={e => setCameraReceiverHost(e.target.value)} placeholder="192.168.1.100" /></label>
                  <label>Port vidéo<input type="number" min="1" max="65535" value={cameraReceiverPort} onChange={e => setCameraReceiverPort(e.target.value)} /></label>
                  <label>Code d’association<input type="password" autoComplete="off" value={cameraReceiverToken} onChange={e => setCameraReceiverToken(e.target.value)} placeholder="Code affiché sur le PC" /></label>
                </div>
                <div className="control-pair">
                  <button className="action primary" onClick={connectRemoteCameras} disabled={!remoteConfigured}>CONNECTER CAM 2–8</button>
                  <button className="action" onClick={disconnectRemoteCameras}>DÉCONNECTER</button>
                </div>
                <ul className="camera-states" aria-label="État des caméras distantes">
                  {REMOTE_CAMERA_IDS.map(id => {
                    const state = cameraReceiverStatuses[id]?.state ?? 'disconnected';
                    return (
                      <li key={id}>
                        <span className="connection-state" data-ready={state === 'connected'} data-error={state === 'error'}>{sourceLabel(id)}</span>
                        <span>{cameraStates[state]}</span>
                      </li>
                    );
                  })}
                </ul>
                <p role="status">
                  {remoteError || (remoteCount === REMOTE_CAMERA_IDS.length
                    ? 'Toutes les caméras distantes sont connectées.' : cameraReceiverMessage)}
                </p>
                <p>CAM 1 utilise la caméra locale. Dans DSK Camera, choisissez un numéro différent de CAM 2 à CAM 8 sur chaque téléphone et entrez le code du PC. Pour une seule connexion, activez la caméra voulue en régie.</p>
              </div>
            </div>
          )}
          <SystemPanel
            open={workspace === 'broadcast' && output === 'Système'}
            onClose={() => setOutput('Sorties')}
            obsHost={obsHost}
            obsPort={obsPort}
            cameraHost={cameraReceiverHost}
            cameraPort={cameraReceiverPort}
            obsStatus={obsStatus}
            connectedCameras={remoteCount}
            totalRemoteCameras={REMOTE_CAMERA_IDS.length}
            isRecording={isRecording}
            isLive={isLive}
            onApplyProfile={applySystemProfile}
          />
        </section>
        <canvas ref={chromaCanvasRef} className="hidden" />
      </main>
    </div>
  );
}
