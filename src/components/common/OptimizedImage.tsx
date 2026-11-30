import React, { useState, useEffect, useRef } from 'react';
import { optimizeImageUrl, buildResponsiveSrcSet } from '../../lib/imageOptimizer';

export interface OptimizedImageProps
  extends Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src' | 'loading' | 'decoding'> {
  src: string;
  /** Optional modern WebP counterpart rendered via <picture><source type="image/webp" /></picture>. */
  webpSrc?: string;
  /** Optional fallback URL used if the primary image fails to load. */
  fallbackSrc?: string;
  /** Mark above-the-fold LCP hero images as priority to load eagerly with high fetchPriority. */
  priority?: boolean;
  /** Target display width in pixels for CDN optimization (Unsplash/Cloudinary). */
  optimizeWidth?: number;
  /** Quality hint (40–90) for CDN optimization. */
  quality?: number;
  /** Responsive widths used when CDN resizing is supported. */
  srcSetWidths?: number[];
  /** Optional wrapper className applied when `<picture>` is rendered. */
  pictureClassName?: string;
}

/**
 * Mobile-optimized image component with native lazy-loading, async decoding,
 * optional WebP <picture> delivery, safe fallback handling, and smooth reveal.
 */
export const OptimizedImage: React.FC<OptimizedImageProps> = ({
  src,
  webpSrc,
  fallbackSrc,
  priority = false,
  optimizeWidth,
  quality = 78,
  srcSetWidths,
  sizes,
  className = '',
  pictureClassName = 'contents',
  onError,
  onLoad,
  alt = '',
  ...rest
}) => {
  const [resolvedSrc, setResolvedSrc] = useState<string>(() =>
    optimizeImageUrl(src, { width: optimizeWidth, quality })
  );
  const [useWebp, setUseWebp] = useState<boolean>(Boolean(webpSrc));
  const [isLoaded, setIsLoaded] = useState<boolean>(priority);
  const fallbackAppliedRef = useRef<boolean>(false);
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    const nextSrc = optimizeImageUrl(src, { width: optimizeWidth, quality });
    setResolvedSrc(nextSrc);
    setUseWebp(Boolean(webpSrc));
    fallbackAppliedRef.current = false;

    if (priority) {
      setIsLoaded(true);
    } else if (imgRef.current && imgRef.current.complete && imgRef.current.naturalWidth > 0) {
      setIsLoaded(true);
    } else {
      setIsLoaded(false);
    }
  }, [src, webpSrc, optimizeWidth, quality, priority]);

  const computedSrcSet = srcSetWidths
    ? buildResponsiveSrcSet(src, srcSetWidths, quality)
    : undefined;

  const handleLoad: React.ReactEventHandler<HTMLImageElement> = (e) => {
    setIsLoaded(true);
    onLoad?.(e);
  };

  const handleError: React.ReactEventHandler<HTMLImageElement> = (e) => {
    // If WebP source failed, drop <source> first and retry base image
    if (useWebp) {
      setUseWebp(false);
      return;
    }

    if (fallbackSrc && !fallbackAppliedRef.current && resolvedSrc !== fallbackSrc) {
      fallbackAppliedRef.current = true;
      setResolvedSrc(fallbackSrc);
      return;
    }

    setIsLoaded(true);
    onError?.(e);
  };

  const mergedClassName = priority
    ? className
    : `${className} transition-opacity duration-300 ${isLoaded ? 'opacity-100' : 'opacity-0'}`.trim();

  const imgProps: React.ImgHTMLAttributes<HTMLImageElement> & {
    fetchPriority?: 'high' | 'low' | 'auto';
  } = {
    ...rest,
    src: resolvedSrc,
    srcSet: computedSrcSet,
    sizes: computedSrcSet ? sizes : undefined,
    alt,
    loading: priority ? 'eager' : 'lazy',
    decoding: priority ? 'sync' : 'async',
    fetchPriority: priority ? 'high' : 'auto',
    className: mergedClassName,
    onLoad: handleLoad,
    onError: handleError,
  };

  if (useWebp && webpSrc) {
    return (
      <picture className={pictureClassName}>
        <source srcSet={webpSrc} type="image/webp" />
        <img ref={imgRef} {...imgProps} />
      </picture>
    );
  }

  return <img ref={imgRef} {...imgProps} />;
};

export default OptimizedImage;
