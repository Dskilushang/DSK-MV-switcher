import { Capacitor } from '@capacitor/core';
import { DskStreaming, type NativeRuntimeDiagnostics } from '@dsk-mv/native-streaming';

declare const __DSK_BUILD_RUN__: string | null;
declare const __DSK_BUILD_COMMIT__: string | null;
export const BUILD_RUN = typeof __DSK_BUILD_RUN__ === 'string' ? __DSK_BUILD_RUN__ : null;
export const BUILD_COMMIT = typeof __DSK_BUILD_COMMIT__ === 'string' ? __DSK_BUILD_COMMIT__ : null;

export type DiagnosticLevel = 'debug' | 'info' | 'warning' | 'error' | 'fatal';

export type DiagnosticEntry = {
  id: number;
  timestamp: string;
  level: DiagnosticLevel;
  category: string;
  message: string;
  details?: Record<string, unknown>;
};

const STORAGE_KEY = 'dsk-mv-diagnostics-v1';
const MAX_ENTRIES = 500;
const MAX_STORAGE_CHARS = 450_000;
const DEBUG_FLUSH_MS = 500;
const listeners = new Set<() => void>();
let debugTimer: number | null = null;
let lastNativeSnapshot: NativeRuntimeDiagnostics | null = null;
let entries: DiagnosticEntry[] = loadEntries();
let nextId = entries.reduce((max, entry) => Math.max(max, entry.id), 0) + 1;
let installed = false;
let cleanupListeners: (() => void) | null = null;

function loadEntries(): DiagnosticEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(-MAX_ENTRIES).filter((entry) => entry && Number.isFinite(entry.id)).map((entry) => {
      // Older builds imported the entire mixed native log as a fatal crash.
      if (entry.category === 'android-native' && entry.level === 'fatal' &&
          typeof entry.details?.nativeLog === 'string' && !entry.details.nativeLog.includes('[FATAL]')) {
        return { ...entry, level: 'info' };
      }
      return entry;
    });
  } catch {
    return [];
  }
}

function persist(): void {
  try {
    let serialized = JSON.stringify(entries);
    while (serialized.length > MAX_STORAGE_CHARS && entries.length > 1) {
      entries = entries.slice(Math.ceil(entries.length * 0.1));
      serialized = JSON.stringify(entries);
    }
    localStorage.setItem(STORAGE_KEY, serialized);
  } catch {
    // Diagnostics must never crash or block the production UI.
  }
}

function flush(): void {
  if (debugTimer !== null) {
    window.clearTimeout(debugTimer);
    debugTimer = null;
  }
  persist();
  listeners.forEach((listener) => {
    try { listener(); } catch { /* A diagnostics subscriber must not affect production. */ }
  });
}

function safeDetails(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined;
  try {
    if (value instanceof Error) {
      return { name: value.name, message: value.message, stack: value.stack };
    }
    if (typeof value === 'object') return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
    return { value: String(value) };
  } catch {
    return { value: String(value) };
  }
}

export function recordDiagnostic(
  level: DiagnosticLevel,
  category: string,
  message: string,
  details?: unknown
): void {
  const snapshot = safeDetails(details);
  const entry: DiagnosticEntry = {
    id: nextId++,
    timestamp: new Date().toISOString(),
    level,
    category: category.slice(0, 48),
    message: message.slice(0, 500),
    ...(snapshot ? { details: snapshot } : {})
  };

  // Only batch debug messages. Master pointer markers, lifecycle events and
  // errors always persist immediately with the last value, even mid-gesture.
  const last = entries[entries.length - 1];
  if (level === 'debug' && debugTimer !== null && last?.level === 'debug' &&
      last.category === entry.category && last.message === entry.message) {
    entries[entries.length - 1] = entry;
  } else {
    entries.push(entry);
    if (entries.length > MAX_ENTRIES) entries.shift();
  }
  if (level !== 'debug') flush();
  else if (debugTimer === null) debugTimer = window.setTimeout(flush, DEBUG_FLUSH_MS);
}

export function getDiagnosticEntries(): DiagnosticEntry[] {
  return [...entries];
}

export function subscribeDiagnostics(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function clearDiagnostics(): void {
  entries = [];
  lastNativeSnapshot = null;
  recordDiagnostic('info', 'diagnostics', 'Journal effacé par l’utilisateur');
}

export function getAndroidProcessReport() {
  const native = lastNativeSnapshot;
  if (!native?.pid) return null;
  const { pid, processName, processObservedAt, previousPid, previousObservedAt } = native;
  const historyAvailable = native.historicalProcessExitInfoAvailable === true &&
    !native.historicalProcessExitReadFailed && Array.isArray(native.historicalProcessExits);
  // Android can also report subprocesses and reuse PIDs. Never attribute an
  // arbitrary recent exit (or a renderer loss) to the previous host session.
  const previousExit = historyAvailable && previousPid > 0 && previousObservedAt > 0
    ? native.historicalProcessExits.find((exit) => exit.pid === previousPid && exit.processName === processName &&
        exit.timestamp >= previousObservedAt && exit.timestamp <= processObservedAt)
    : undefined;
  return { pid, processName, processObservedAt, previousPid, previousObservedAt, historyAvailable, previousExit: previousExit ?? null };
}

export function exportDiagnostics(nativeLog?: { nativeAndroidLog: string | null; nativeAndroidLogReadError?: string }): string {
  return JSON.stringify({
    product: 'DSK-MV',
    buildRun: BUILD_RUN,
    buildCommit: BUILD_COMMIT,
    exportedAt: new Date().toISOString(),
    sessionStartedAt,
    androidProcess: getAndroidProcessReport(),
    ...(nativeLog && { ...nativeLog, nativeAndroidLogIncluded: nativeLog.nativeAndroidLog !== null }),
    environment: {
      userAgent: navigator.userAgent,
      platform: navigator.platform,
      language: navigator.language,
      online: navigator.onLine,
      secureContext: window.isSecureContext,
      viewport: { width: window.innerWidth, height: window.innerHeight, pixelRatio: window.devicePixelRatio },
      memory: getMemorySnapshot()
    },
    entries
  }, null, 2);
}

const sessionStartedAt = new Date().toISOString();

function getMemorySnapshot(): Record<string, unknown> {
  const performanceWithMemory = performance as Performance & {
    memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number };
  };
  const memory = performanceWithMemory.memory;
  return memory ? {
    usedJSHeapSize: memory.usedJSHeapSize,
    totalJSHeapSize: memory.totalJSHeapSize,
    jsHeapSizeLimit: memory.jsHeapSizeLimit
  } : { available: false };
}

/** Installs app-wide fault and lifecycle capture once per WebView session. */
export function installDiagnosticListeners(): () => void {
  if (installed) return () => undefined;
  installed = true;

  const onError = (event: ErrorEvent) => {
    recordDiagnostic('fatal', 'javascript', event.message || 'Erreur JavaScript non interceptée', {
      filename: event.filename, line: event.lineno, column: event.colno,
      error: safeDetails(event.error)
    });
  };
  const onUnhandledRejection = (event: PromiseRejectionEvent) => {
    recordDiagnostic('fatal', 'promise', 'Promesse rejetée sans gestionnaire', event.reason);
  };
  const onVisibility = () => recordDiagnostic('info', 'lifecycle',
    document.visibilityState === 'hidden' ? 'Application passée en arrière-plan' : 'Application revenue au premier plan',
    { visibilityState: document.visibilityState, audioContextStates: getAudioContextStates() });
  const onPageHide = (event: PageTransitionEvent) => recordDiagnostic('warning', 'lifecycle', 'WebView pagehide', { persisted: event.persisted });
  const onPageShow = (event: PageTransitionEvent) => recordDiagnostic('info', 'lifecycle', 'WebView pageshow', { restoredFromCache: event.persisted });
  const onOnline = () => recordDiagnostic('info', 'network', 'Connexion réseau rétablie');
  const onOffline = () => recordDiagnostic('warning', 'network', 'Connexion réseau perdue');
  const onRejectionHandled = () => recordDiagnostic('debug', 'promise', 'Promesse rejetée ensuite prise en charge');

  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onUnhandledRejection);
  window.addEventListener('rejectionhandled', onRejectionHandled);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('pageshow', onPageShow);
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);

  recordDiagnostic('info', 'session', 'Session DSK-MV démarrée', {
    buildRun: BUILD_RUN, buildCommit: BUILD_COMMIT, sessionStartedAt, userAgent: navigator.userAgent, platform: navigator.platform,
    viewport: { width: window.innerWidth, height: window.innerHeight, pixelRatio: window.devicePixelRatio },
    online: navigator.onLine, secureContext: window.isSecureContext,
    previousSessionEntries: entries.length
  });

  let nativeProbeFailed = false;
  let disposed = false;
  let probeInFlight = false;
  const captureRuntimeSnapshot = () => {
    if (probeInFlight) return;
    const canvas = document.querySelector<HTMLCanvasElement>('#program-canvas');
    const programCanvas = canvas ? { width: canvas.width, height: canvas.height, mode: canvas.dataset.mode } : null;
    const mediaElements = Array.from(document.querySelectorAll('video, audio')).map((element, index) => {
      const media = element as HTMLMediaElement;
      const stream = media.srcObject instanceof MediaStream ? media.srcObject : null;
      return {
        index,
        tag: media.tagName.toLowerCase(),
        id: media.id || null,
        paused: media.paused,
        muted: media.muted,
        readyState: media.readyState,
        networkState: media.networkState,
        width: media instanceof HTMLVideoElement ? media.videoWidth : undefined,
        height: media instanceof HTMLVideoElement ? media.videoHeight : undefined,
        tracks: stream ? stream.getTracks().map((track) => ({
          kind: track.kind,
          enabled: track.enabled,
          muted: track.muted,
          readyState: track.readyState,
          settings: track.getSettings()
        })) : []
      };
    });
    probeInFlight = true;
    void DskStreaming.getRuntimeDiagnostics().then((native) => {
      if (disposed) return;
      lastNativeSnapshot = native;
      recordDiagnostic('info', 'runtime-snapshot', 'Instantané des ressources WebView et Android', {
        visibilityState: document.visibilityState,
        programCanvas,
        mediaElementCount: mediaElements.length,
        mediaElements,
        javascriptMemory: getMemorySnapshot(),
        native
      });
    }).catch((error) => {
      if (!disposed && !nativeProbeFailed) {
        nativeProbeFailed = true;
        recordDiagnostic('warning', 'runtime-snapshot', 'Mesure mémoire Android indisponible', error);
      }
    }).finally(() => { probeInFlight = false; });
  };
  const runtimeTimer = Capacitor.isNativePlatform()
    ? window.setInterval(captureRuntimeSnapshot, 15_000)
    : null;
  if (Capacitor.isNativePlatform()) captureRuntimeSnapshot();

  const memoryTimer = window.setInterval(() => {
    const memory = getMemorySnapshot();
    if (memory.available === false) return;
    const used = Number(memory.usedJSHeapSize);
    const limit = Number(memory.jsHeapSizeLimit);
    if (limit > 0 && used / limit > 0.85) {
      recordDiagnostic('warning', 'memory', 'Utilisation mémoire JavaScript supérieure à 85 %', memory);
    }
  }, 30_000);

  cleanupListeners = () => {
    disposed = true;
    if (debugTimer !== null) flush();
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onUnhandledRejection);
    window.removeEventListener('rejectionhandled', onRejectionHandled);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('pageshow', onPageShow);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
    window.clearInterval(memoryTimer);
    if (runtimeTimer !== null) window.clearInterval(runtimeTimer);
    installed = false;
    cleanupListeners = null;
  };
  return () => cleanupListeners?.();
}

function getAudioContextStates(): string[] {
  return Array.from(document.querySelectorAll('audio,video')).map((element) => {
    const media = element as HTMLMediaElement;
    return `${media.tagName.toLowerCase()}:paused=${media.paused},muted=${media.muted},readyState=${media.readyState}`;
  });
}
