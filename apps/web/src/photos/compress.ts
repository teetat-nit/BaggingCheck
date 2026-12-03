import { MAX_PHOTO_BYTES, PHOTO_JPEG_QUALITY, PHOTO_MAX_LONG_EDGE_PX } from '@bagcheck/contracts';

/**
 * Spec section 6: resize to a 1600 px long edge, JPEG quality 0.8. Re-encoding through a
 * canvas drops all EXIF (GPS, device, ...); the capture time is kept separately as `takenAt`
 * and sent with the presign request. Photos stay in memory only (PDPA, SEC-14).
 */
export interface EncodedPhoto {
  blob: Blob;
  width: number;
  height: number;
  /** ISO 8601 capture time. */
  takenAt: string;
}

export class PhotoTooLargeError extends Error {
  constructor() {
    super('photo too large after compression');
    this.name = 'PhotoTooLargeError';
  }
}

/** Scales (w, h) down so the long edge is at most `max`; never scales up. */
export const fitWithin = (w: number, h: number, max = PHOTO_MAX_LONG_EDGE_PX) => {
  const scale = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
};

/** Lower qualities tried only if a busy scene still exceeds the 2 MB upload limit. */
const QUALITIES = [PHOTO_JPEG_QUALITY, 0.7, 0.6, 0.5];

const toBlob = (canvas: HTMLCanvasElement, quality: number) =>
  new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, 'image/jpeg', quality);
  });

export const encodeJpeg = async (
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  takenAt: Date = new Date(),
): Promise<EncodedPhoto> => {
  const { width, height } = fitWithin(srcWidth, srcHeight);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas 2d context unavailable');
    ctx.drawImage(source, 0, 0, width, height);
    for (const q of QUALITIES) {
      const blob = await toBlob(canvas, q);
      if (blob && blob.size <= MAX_PHOTO_BYTES) {
        return { blob, width, height, takenAt: takenAt.toISOString() };
      }
    }
    throw new PhotoTooLargeError();
  } finally {
    // Free the bitmap memory now (iOS Safari limits total canvas memory per page).
    canvas.width = 0;
    canvas.height = 0;
  }
};

/** The current frame of a live camera preview. */
export const captureFrame = (video: HTMLVideoElement): Promise<EncodedPhoto> =>
  encodeJpeg(video, video.videoWidth, video.videoHeight);
