import {
  PORTRAIT,
  checkPortraitDimensions,
  checkPortraitFile,
  portraitCrop,
  sniffImageType,
  type PortraitFormat,
} from './model';

/**
 * Browser-only portrait processing. The chosen file is checked by its bytes, decoded, cropped to
 * 4:5 and redrawn at a fixed size. Only the redrawn image is uploaded, so the original file, its
 * EXIF and GPS data, and anything else embedded in it never leave the device.
 */

export class PortraitError extends Error {
  readonly code = 'portrait-invalid';
}

export interface PortraitSource {
  bitmap: ImageBitmap;
  width: number;
  height: number;
}

export interface PortraitFraming {
  focusX: number;
  focusY: number;
  zoom: number;
}

export const defaultFraming: PortraitFraming = { focusX: 0.5, focusY: 0.4, zoom: 1 };

export async function readPortraitSource(file: File): Promise<PortraitSource> {
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const check = checkPortraitFile(file, sniffImageType(head));
  if (!check.ok) throw new PortraitError(check.message);
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new PortraitError('That photo could not be read. Choose a different JPEG, PNG or WebP photo.');
  }
  const size = checkPortraitDimensions(bitmap.width, bitmap.height);
  if (!size.ok) {
    bitmap.close();
    throw new PortraitError(size.message);
  }
  return { bitmap, width: bitmap.width, height: bitmap.height };
}

/** Draws the framed portrait at the published size. */
export function drawPortrait(canvas: HTMLCanvasElement, source: PortraitSource, framing: PortraitFraming): void {
  canvas.width = PORTRAIT.width;
  canvas.height = PORTRAIT.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new PortraitError('This browser cannot prepare photos.');
  const crop = portraitCrop(source.width, source.height, framing.focusX, framing.focusY, framing.zoom);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source.bitmap, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, canvas.width, canvas.height);
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/** WebP where the browser can encode it, otherwise JPEG; quality steps down to stay under the cap. */
export async function encodePortrait(canvas: HTMLCanvasElement): Promise<{ blob: Blob; format: PortraitFormat }> {
  for (const quality of [0.85, 0.75, 0.6]) {
    const webp = await toBlob(canvas, 'image/webp', quality);
    if (webp && webp.type === 'image/webp' && webp.size <= PORTRAIT.maxStoredBytes) return { blob: webp, format: 'webp' };
    const jpeg = await toBlob(canvas, 'image/jpeg', quality);
    if (jpeg && jpeg.type === 'image/jpeg' && jpeg.size <= PORTRAIT.maxStoredBytes) return { blob: jpeg, format: 'jpeg' };
  }
  throw new PortraitError('That photo could not be prepared. Try a different photo.');
}
