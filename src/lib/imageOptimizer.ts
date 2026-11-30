/**
 * Image optimization helpers for mobile performance, responsive delivery,
 * and client-side pre-upload compression.
 *
 * Safe by design: URLs from hosts that do not support query/path-based resizing
 * (e.g., Firebase Storage signed URLs, local bundled assets, data/blob URLs)
 * are returned untouched so no existing image source can break.
 */

export interface ImageOptimizationOptions {
  width?: number;
  quality?: number;
  format?: 'auto' | 'webp' | 'jpg';
}

const DEFAULT_QUALITY = 78;

function isNonTransformableUrl(url: string): boolean {
  if (!url || typeof url !== 'string') return true;
  const trimmed = url.trim();
  if (!trimmed) return true;
  if (
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../')
  ) {
    return true;
  }
  return false;
}

/**
 * Optimizes supported external image CDN URLs (Unsplash, Cloudinary) with
 * mobile-friendly width, quality, and modern format parameters.
 * Leaves all other URLs (Firebase Storage, local assets, data URLs, etc.) unchanged.
 */
export function optimizeImageUrl(
  url: string,
  options: ImageOptimizationOptions = {}
): string {
  if (isNonTransformableUrl(url)) return url;

  const { width, quality = DEFAULT_QUALITY, format = 'auto' } = options;

  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();

    // Unsplash CDN supports ?auto=format&fit=crop&w=<width>&q=<quality>
    if (host === 'images.unsplash.com' || host.endsWith('.unsplash.com')) {
      if (format === 'webp') {
        parsed.searchParams.set('fm', 'webp');
      } else {
        parsed.searchParams.set('auto', 'format');
      }
      if (!parsed.searchParams.has('fit')) {
        parsed.searchParams.set('fit', 'crop');
      }
      parsed.searchParams.set('q', String(Math.min(Math.max(quality, 40), 90)));
      if (width && width > 0) {
        parsed.searchParams.set('w', String(Math.round(width)));
      }
      return parsed.toString();
    }

    // Cloudinary CDN supports /image/upload/f_auto,q_auto,w_<width>,c_limit/
    if (host === 'res.cloudinary.com' && parsed.pathname.includes('/image/upload/')) {
      const transforms: string[] = [
        format === 'webp' ? 'f_webp' : 'f_auto',
        `q_${quality ? Math.min(Math.max(quality, 40), 90) : 'auto'}`,
      ];
      if (width && width > 0) {
        transforms.push(`w_${Math.round(width)}`, 'c_limit');
      }
      const transformSegment = transforms.join(',');
      // Only inject transforms if not already transformed immediately after /upload/
      const alreadyHasTransform = /\/image\/upload\/(?:[a-z]+_[^/]+,)*[a-z]+_[^/]+\//.test(
        parsed.pathname
      );
      if (!alreadyHasTransform) {
        parsed.pathname = parsed.pathname.replace(
          '/image/upload/',
          `/image/upload/${transformSegment}/`
        );
      }
      return parsed.toString();
    }

    return url;
  } catch {
    return url;
  }
}

/**
 * Generates a valid responsive `srcSet` string ONLY for external CDNs that
 * actually support width-based resizing. Returns `undefined` for static assets,
 * data URLs, or Firebase URLs to avoid redundant browser hints.
 */
export function buildResponsiveSrcSet(
  url: string,
  widths: number[] = [400, 800, 1200],
  quality: number = DEFAULT_QUALITY
): string | undefined {
  if (isNonTransformableUrl(url)) return undefined;

  try {
    const host = new URL(url).hostname.toLowerCase();
    const supportsResize =
      host === 'images.unsplash.com' ||
      host.endsWith('.unsplash.com') ||
      (host === 'res.cloudinary.com' && url.includes('/image/upload/'));

    if (!supportsResize) return undefined;

    return widths
      .map((w) => `${optimizeImageUrl(url, { width: w, quality })} ${w}w`)
      .join(', ');
  } catch {
    return undefined;
  }
}

export interface CompressUploadOptions {
  maxWidth?: number;
  maxHeight?: number;
  quality?: number;
  maxSkipBytes?: number;
}

/**
 * Compresses large uploaded images in the browser using Canvas (preferring WebP,
 * falling back to JPEG) before saving to Firestore/Firebase Storage.
 * If compression fails or does not save bytes, safely returns the original File.
 */
export async function compressImageFileForUpload(
  file: File,
  options: CompressUploadOptions = {}
): Promise<File> {
  const {
    maxWidth = 1600,
    maxHeight = 1600,
    quality = 0.82,
    maxSkipBytes = 120 * 1024,
  } = options;

  // Never alter videos, SVGs, GIFs (to preserve animation), or tiny images
  if (
    !file ||
    !file.type.startsWith('image/') ||
    file.type === 'image/svg+xml' ||
    file.type === 'image/gif' ||
    file.size <= maxSkipBytes
  ) {
    return file;
  }

  let objectUrl: string | null = null;
  try {
    objectUrl = URL.createObjectURL(file);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = objectUrl!;
    });

    const naturalW = img.naturalWidth || img.width;
    const naturalH = img.naturalHeight || img.height;
    if (!naturalW || !naturalH) return file;

    const scale = Math.min(1, maxWidth / naturalW, maxHeight / naturalH);
    const targetW = Math.max(1, Math.round(naturalW * scale));
    const targetH = Math.max(1, Math.round(naturalH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, targetW, targetH);

    // Prefer WebP when browser supports encoding it; fallback to JPEG
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(
        (webpBlob) => {
          if (webpBlob && webpBlob.type === 'image/webp') {
            resolve(webpBlob);
          } else {
            canvas.toBlob((jpegBlob) => resolve(jpegBlob), 'image/jpeg', quality);
          }
        },
        'image/webp',
        quality
      );
    });

    if (!blob || blob.size >= file.size) {
      return file;
    }

    const ext = blob.type === 'image/webp' ? 'webp' : 'jpg';
    const baseName = file.name.replace(/\.[^/.]+$/, '') || 'upload';
    return new File([blob], `${baseName}.${ext}`, {
      type: blob.type,
      lastModified: Date.now(),
    });
  } catch {
    return file;
  } finally {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

export interface CompressedImageResult {
  blob: Blob;
  dataUrl: string;
  width: number;
  height: number;
}

/**
 * High-speed in-browser image compressor returning both a Blob (for Storage upload)
 * and a Data URL fallback (used by NoticeBoard attachment uploads).
 */
export async function compressImage(
  file: File,
  maxWidth: number = 1600,
  maxHeight: number = 1600,
  quality: number = 0.85
): Promise<CompressedImageResult> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to load image for compression'));
      el.src = objectUrl;
    });

    const naturalW = img.naturalWidth || img.width;
    const naturalH = img.naturalHeight || img.height;
    const scale = Math.min(1, maxWidth / naturalW, maxHeight / naturalH);
    const width = Math.max(1, Math.round(naturalW * scale));
    const height = Math.max(1, Math.round(naturalH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable');
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, width, height);

    const outputType = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    const dataUrl = canvas.toDataURL(outputType, quality);
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Canvas toBlob returned null'))),
        outputType,
        quality
      );
    });

    return { blob, dataUrl, width, height };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
