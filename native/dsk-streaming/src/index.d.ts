import type { Plugin } from '@capacitor/core';

export interface BackgroundStreamOptions {
  title?: string;
  text?: string;
}

export interface H264EncoderProbeOptions {
  /** Requested encoder width. Defaults to 1280. */
  width?: number;
  /** Requested encoder height. Defaults to 720. */
  height?: number;
  /** Requested frame rate. Defaults to 30. */
  frameRate?: number;
  /** Requested video bitrate in bits per second. Defaults to 4,000,000. */
  bitRate?: number;
}

export interface H264EncoderProbeResult {
  /** True when an H.264 encoder was configured and its input Surface created. */
  supported: boolean;
  codecName: string | null;
  hardwareAccelerated: boolean;
  width: number;
  height: number;
  frameRate: number;
  inputSurfaceCreated: boolean;
  /** Number of encoded H.264 samples recovered from generated test frames. */
  encodedFrameCount: number;
  /** Total encoded output bytes recovered from the codec. */
  encodedBytes: number;
  /** Actual output MIME type reported by MediaCodec. */
  outputMimeType: string | null;
  /** Explains the probe result. Generated GPU frames are used; no camera or stream is started. */
  detail: string | null;
}

export interface VideoRecordingStartOptions {
  filename: string;
  mimeType: string;
}

export interface VideoRecordingStartResult {
  started: boolean;
  filename: string;
}

export interface VideoRecordingChunkOptions {
  /** Base64-encoded bytes for one MediaRecorder dataavailable chunk. */
  base64: string;
}

export interface VideoRecordingFinishResult {
  saved: boolean;
  uri: string;
  filename: string;
  bytes: number;
}

type StreamVolume = { value: number; max: number; muted?: boolean };

export interface NativeRuntimeDiagnostics {
  /** Runtime CAMERA permission at snapshot time. */
  cameraPermission?: boolean;
  /** Runtime RECORD_AUDIO permission at snapshot time. */
  microphonePermission?: boolean;
  /** Service visibility from ActivityManager plus its process-local running flag. */
  streamingServiceRunning?: boolean;
  audioReadFailed?: boolean;
  audio?: {
    recordPermission: boolean;
    micMuted: boolean;
    mode: number;
    music: StreamVolume;
    voiceCall: StreamVolume;
    /** AudioDeviceInfo types only; no device names or inferred active route. */
    availableOutputTypes?: number[];
  };
  pid: number;
  processName: string;
  /** When the plugin first observed this host process (Unix milliseconds). */
  processObservedAt: number;
  /** Zero until a previous host process has been observed on this device. */
  previousPid: number;
  previousObservedAt: number;
  sdkInt: number;
  processPssKb: number;
  dalvikPssKb: number;
  nativePssKb: number;
  otherPssKb: number;
  privateDirtyKb: number;
  javaHeapUsedBytes: number;
  javaHeapTotalBytes: number;
  javaHeapMaxBytes: number;
  systemTotalMemoryBytes: number;
  systemAvailableMemoryBytes: number;
  systemLowMemory: boolean;
  systemThresholdBytes: number;
  /** Whether Android exposes historical process-exit reasons (API 30+). */
  historicalProcessExitInfoAvailable: boolean;
  historicalProcessExitReadFailed?: boolean;
  /** Recent Android process exits, including native crashes, ANRs and low-memory kills. */
  historicalProcessExits: Array<{
    timestamp: number;
    pid: number;
    processName: string;
    reasonCode: number;
    reason: string;
    status: number;
    importance: number;
    pssKb: number;
    rssKb: number;
    description: string;
    /** Bounded Android tombstone/ANR trace when the OS provides it. */
    traceAvailable?: boolean;
    stackTrace?: string;
  }>;
}

export interface DskStreamingPlugin extends Plugin {
  /** Snapshot of Android process PSS, Java heap and system memory. */
  getRuntimeDiagnostics(): Promise<NativeRuntimeDiagnostics>;
  /** Create a pending WebM entry in Movies/DSK-MV on Android 10+. */
  beginVideoRecording(options: VideoRecordingStartOptions): Promise<VideoRecordingStartResult>;
  /** Append one small MediaRecorder chunk to the pending native file. */
  appendVideoRecordingChunk(options: VideoRecordingChunkOptions): Promise<{ written: number }>;
  /** Finalize the MediaStore entry and confirm its persisted size. */
  finishVideoRecording(): Promise<VideoRecordingFinishResult>;
  /** Delete an unfinished pending recording after an error. */
  abortVideoRecording(): Promise<{ aborted: boolean }>;
  /** Request/check Android runtime permissions in direct response to the CAM1 user action. */
  requestCam1Permissions(): Promise<{ cameraGranted: boolean; microphoneGranted: boolean }>;
  startBackgroundService(options?: BackgroundStreamOptions & {
    cameraActive?: boolean;
    mediaPlaybackActive?: boolean;
    liveActive?: boolean;
  }): Promise<{ started: boolean; cameraPermission?: boolean; microphonePermission?: boolean }>;
  stopBackgroundService(): Promise<{ stopped: boolean }>;
  getBackgroundServiceStatus(): Promise<{ running: boolean }>;
  probeH264SurfaceEncoder(options?: H264EncoderProbeOptions): Promise<H264EncoderProbeResult>;
  /** Save a complete JSON diagnostics report to the public Downloads/DSK-MV folder on Android 10+. */
  saveDiagnosticsReport(options: { filename: string; content: string }): Promise<{ saved: boolean; uri: string; filename: string }>;
  /** Read the bounded native journal (lifecycle events and exceptions across processes). */
  getNativeCrashLog(): Promise<{ content: string }>;
  /** Clear the persisted native Android exception log after it has been exported. */
  clearNativeCrashLog(): Promise<{ cleared: boolean }>;
}

export declare const DskStreaming: DskStreamingPlugin;
