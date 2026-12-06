const STORAGE_OBJECT = '/storage/v1/object/public/';
const STORAGE_RENDER = '/storage/v1/render/image/public/';

// Gallery uploads are stored at full resolution (some are 3MB+ PNGs). Supabase
// serves cached WebP derivatives from those originals, so the grid does not
// download multi-megabyte files per card.
function toRenderUrl(imageUrl: string) {
  if (!imageUrl) return imageUrl;
  const index = imageUrl.indexOf(STORAGE_OBJECT);
  if (index === -1) return imageUrl;
  return imageUrl.slice(0, index) + STORAGE_RENDER + imageUrl.slice(index + STORAGE_OBJECT.length);
}

/**
 * Aspect-ratio-preserving derivative. The width is capped rather than forced,
 * so wide images stay sharp and tall/long images keep their full height instead
 * of being cropped into a square. Images narrower than the cap are not upscaled.
 */
export function getGalleryThumbUrl(imageUrl: string, originalWidth?: number | null, maxWidth = 640) {
  const url = toRenderUrl(imageUrl);
  if (url === imageUrl) return imageUrl;
  const width = originalWidth && originalWidth > 0 ? Math.min(maxWidth, originalWidth) : maxWidth;
  const join = url.includes('?') ? '&' : '?';
  return `${url}${join}width=${width}&quality=68&format=webp`;
}
