export const MIN_IMAGE_ZOOM = 1;
export const MAX_IMAGE_ZOOM = 4;
export const IMAGE_ZOOM_STEP = 0.25;

export function clampImageZoom(value: number): number {
  return Math.min(MAX_IMAGE_ZOOM, Math.max(MIN_IMAGE_ZOOM, Number(value.toFixed(2))));
}

export function clampComparisonPosition(value: number): number {
  return Math.min(100, Math.max(0, Math.round(value)));
}

export function imageFormatLabel(mime: string): string {
  const [, subtype = mime] = mime.split('/');
  return subtype.split(';', 1)[0]?.toUpperCase() ?? mime.toUpperCase();
}
