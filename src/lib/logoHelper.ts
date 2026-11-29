const logoImage = '/logo.png';

const imageDataUrlCache = new Map<string, string>();

function inferMimeFromUrl(url: string): 'image/png' | 'image/jpeg' {
  const lower = url.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
    return 'image/jpeg';
  }
  return 'image/png';
}

/**
 * Loads an image URL or path (such as '/logo.png', external HTTPS URL, or data URI)
 * and converts it into a base64 DataURL usable by jsPDF.addImage in both Browser and Node.
 * Returns null safely if the asset is missing, unreadable, or invalid.
 */
export const loadTemplateImageAsDataUrl = async (src?: string | null): Promise<string | null> => {
  const cleanSrc = typeof src === 'string' ? src.trim() : '';
  if (!cleanSrc) return null;

  if (cleanSrc.startsWith('data:image/')) {
    return cleanSrc;
  }

  const cached = imageDataUrlCache.get(cleanSrc);
  if (cached) {
    return cached;
  }

  // Strategy 0: Node.js environment fallback (reads local files under public/ safely)
  if (typeof window === 'undefined') {
    try {
      const fs = await import('fs');
      const path = await import('path');
      if (!/^https?:\/\//i.test(cleanSrc)) {
        const relPath = cleanSrc.replace(/^\/+/, '');
        const candidatePaths = [
          path.resolve(process.cwd(), 'public', relPath),
          path.resolve(process.cwd(), relPath),
        ];
        for (const filePath of candidatePaths) {
          if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
            const buf = fs.readFileSync(filePath);
            if (buf.length > 0) {
              const mime = inferMimeFromUrl(filePath);
              const b64 = `data:${mime};base64,${buf.toString('base64')}`;
              imageDataUrlCache.set(cleanSrc, b64);
              return b64;
            }
          }
        }
      }
    } catch {
      // Continue cleanly to fetch fallback
    }
  }

  // Strategy 1: Browser HTML Image + Canvas rasterization (handles PNG, JPEG, SVG, WebP -> PNG)
  if (typeof document !== 'undefined') {
    try {
      const base64 = await new Promise<string | null>((resolve) => {
        const img = document.createElement('img');
        img.crossOrigin = 'anonymous';
        img.src = cleanSrc;

        const timer = setTimeout(() => resolve(null), 2000);

        img.onload = () => {
          clearTimeout(timer);
          try {
            const canvas = document.createElement('canvas');
            canvas.width = img.naturalWidth || 240;
            canvas.height = img.naturalHeight || 240;
            const ctx = canvas.getContext('2d');
            if (!ctx) {
              resolve(null);
              return;
            }
            ctx.drawImage(img, 0, 0);
            resolve(canvas.toDataURL('image/png'));
          } catch {
            resolve(null);
          }
        };

        img.onerror = () => {
          clearTimeout(timer);
          resolve(null);
        };
      });

      if (base64) {
        imageDataUrlCache.set(cleanSrc, base64);
        return base64;
      }
    } catch {
      // Continue to fetch fallback
    }
  }

  // Strategy 2: Fetch + ArrayBuffer/FileReader
  try {
    const resp = await fetch(cleanSrc);
    if (resp.ok) {
      if (typeof FileReader !== 'undefined') {
        const blob = await resp.blob();
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(reader.result as string);
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
        if (base64 && base64.startsWith('data:image/')) {
          imageDataUrlCache.set(cleanSrc, base64);
          return base64;
        }
      } else {
        const arrBuf = await resp.arrayBuffer();
        const buf = Buffer.from(arrBuf);
        if (buf.length > 0) {
          const contentType = resp.headers.get('content-type') || inferMimeFromUrl(cleanSrc);
          if (contentType.startsWith('image/')) {
            const b64 = `data:${contentType.split(';')[0]};base64,${buf.toString('base64')}`;
            imageDataUrlCache.set(cleanSrc, b64);
            return b64;
          }
        }
      }
    }
  } catch {
    // Missing or blocked network image safely degrades to null
  }

  return null;
};

/**
 * Loads the official school logo and converts it to a base64 DataURL
 * suitable for embedding directly into jsPDF instances via pdf.addImage(...)
 */
export const getSchoolLogoBase64 = async (): Promise<string | null> => {
  return (await loadTemplateImageAsDataUrl(logoImage)) ?? (await loadTemplateImageAsDataUrl('/logo.png'));
};
