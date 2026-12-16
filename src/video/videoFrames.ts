import { recordDiagnostic } from '../services/diagnostics';

type Drawable = HTMLVideoElement | HTMLCanvasElement;

// A fresh video image passed to drawImage on every tick can grow Chromium's
// converted-frame cache substantially. Stage pixels in one reusable surface per
// source instead. Never reserve an unbounded RGBA buffer for a large file.
const MAX_BUFFER_PIXELS = 1920 * 1080;

class FrameBuffer {
  private surface: { context: CanvasRenderingContext2D; pixels: ImageData } | null = null;
  private pending: Promise<Drawable> | null = null;
  private useNative = false;

  read(video: HTMLVideoElement): Drawable | Promise<Drawable> {
    if (this.useNative) return video;
    if (typeof VideoFrame === 'undefined') return this.fallback(video, 'WebCodecs indisponible');
    if (video.videoWidth * video.videoHeight > MAX_BUFFER_PIXELS) return this.fallback(video, 'Grande source');
    // A transition and PIP may need the same frame. Don't queue copies if
    // another consumer (or a restarted render effect) is still waiting for it.
    this.pending ??= this.copy(video).finally(() => { this.pending = null; });
    return this.pending;
  }

  private fallback(video: HTMLVideoElement, reason: string) {
    this.useNative = true;
    this.surface = null;
    recordDiagnostic('debug', 'video', 'Rendu vidéo natif conservé', { source: video.id, reason });
    return video;
  }

  private async copy(video: HTMLVideoElement): Promise<Drawable> {
    let frame: VideoFrame | undefined;
    try {
      frame = new VideoFrame(video);
      const { videoWidth: width, videoHeight: height } = video;
      // copyTo returns the raw visible rectangle, not necessarily the oriented
      // image the player shows. Let the browser draw transformed video itself.
      if (frame.visibleRect?.width !== width || frame.visibleRect.height !== height ||
          ('rotation' in frame && frame.rotation) || ('flip' in frame && frame.flip)) {
        return this.fallback(video, 'Image transformée');
      }
      const first = !this.surface;
      if (!this.surface || this.surface.pixels.width !== width || this.surface.pixels.height !== height) {
        const context = this.surface?.context ?? document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        if (!context) throw new Error('Canvas 2D indisponible');
        context.canvas.width = width;
        context.canvas.height = height;
        this.surface = { context, pixels: context.createImageData(width, height) };
      }
      const { context, pixels } = this.surface;
      // WebView 113 can ignore the conversion option yet return one apparently
      // valid RGBA plane with incorrect pixels. Check WebIDL support on the
      // first copy, before painting anything. Keep the reusable path elsewhere.
      let formatRead = false;
      const layout = await frame.copyTo(pixels.data, first ? {
        get format() { formatRead = true; return 'RGBA' as const; }
      } : { format: 'RGBA' });
      if (first && !formatRead) return this.fallback(video, 'Option RGBA ignorée par copyTo');
      if (layout.length !== 1 || layout[0].stride !== width * 4 || layout[0].offset !== 0) {
        throw new Error('Conversion RGBA indisponible');
      }
      context.putImageData(pixels, 0, 0);
      if (first) recordDiagnostic('debug', 'video', 'Tampon vidéo réutilisable actif', { source: video.id, width, height });
      return context.canvas;
    } catch (error) {
      // Unsupported WebCodecs/conversion: retain the original rendering path.
      return this.fallback(video, String(error));
    } finally {
      frame?.close();
    }
  }
}

export function createVideoFrameReader() {
  const buffers = new WeakMap<HTMLVideoElement, FrameBuffer>();
  return (video: HTMLVideoElement | null | undefined) => {
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
    let buffer = buffers.get(video);
    if (!buffer) {
      buffer = new FrameBuffer();
      buffers.set(video, buffer);
    }
    return buffer.read(video);
  };
}
