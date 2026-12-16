// A File returned by the Android picker may still depend on a provider. A
// blob: URL over that File (or a slice of it) does not own the bytes. Take a
// bounded snapshot of the *encoded* data, not a second decoder or PCM copy.
const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;

export async function prepareMediaFile(file: File, signal: AbortSignal): Promise<Blob> {
  if (!file.size || file.size > MAX_SNAPSHOT_BYTES || !file.stream || typeof TransformStream === 'undefined') return file;
  // Stream into a fresh Blob, rather than retaining the whole file in a JS
  // ArrayBuffer. Abort the provider read if this selection is superseded.
  const bytes = file.stream().pipeThrough(new TransformStream(), { signal });
  const snapshot = await new Response(bytes, { headers: { 'Content-Type': file.type } }).blob();
  if (snapshot.size !== file.size) throw new Error('Lecture incomplète du fichier MEDIA.');
  return snapshot;
}

export function mediaPlaybackState(element: HTMLMediaElement) {
  const player = element as HTMLMediaElement & { webkitAudioDecodedByteCount?: number };
  return {
    currentTime: element.currentTime, duration: element.duration, readyState: element.readyState,
    networkState: element.networkState, paused: element.paused, seeking: element.seeking,
    muted: element.muted, volume: element.volume, ended: element.ended,
    code: element.error?.code, decodedBytes: player.webkitAudioDecodedByteCount
  };
}
