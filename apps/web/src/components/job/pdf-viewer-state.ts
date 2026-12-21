export const MIN_ZOOM = 0.75;
export const MAX_ZOOM = 2.5;
export const RENDER_MARGIN_PAGES = 1;
export const MAX_THUMBNAIL_PAGES = 5;
export const PDF_DOCUMENT_SECURITY_OPTIONS = {
  isEvalSupported: false,
  enableXfa: false,
  disableAutoFetch: true,
  disableStream: true
} as const;
export const PDF_RENDER_ANNOTATION_MODE_DISABLED = 0;

export function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

export function visiblePageRange(currentPage: number, totalPages: number, margin = RENDER_MARGIN_PAGES): number[] {
  if (!Number.isInteger(totalPages) || totalPages < 1) return [];
  const safePage = Math.min(totalPages, Math.max(1, Math.trunc(currentPage)));
  const safeMargin = Math.max(0, Math.trunc(margin));
  const first = Math.max(1, safePage - safeMargin);
  const last = Math.min(totalPages, safePage + safeMargin);
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

export function thumbnailPageRange(currentPage: number, totalPages: number, maxPages = MAX_THUMBNAIL_PAGES): number[] {
  if (!Number.isInteger(totalPages) || totalPages < 1 || maxPages < 1) return [];
  if (totalPages <= maxPages) return Array.from({ length: totalPages }, (_, index) => index + 1);
  const radius = Math.floor((maxPages - 1) / 2);
  const first = Math.min(Math.max(1, Math.trunc(currentPage) - radius), totalPages - maxPages + 1);
  return Array.from({ length: maxPages }, (_, index) => first + index);
}
