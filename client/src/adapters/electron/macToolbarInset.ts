








export const MAC_TRAFFIC_LIGHT_CLEARANCE = 88;

export const MAC_FULLSCREEN_INSET = 6;

export interface MacToolbarMetrics {
  fullscreen: boolean;
  zoomFactor?: number;
  uiScale?: number;
}

function positive(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}


export function macToolbarInsetPx({
  fullscreen,
  zoomFactor,
  uiScale,
}: MacToolbarMetrics): number {
  if (fullscreen) return MAC_FULLSCREEN_INSET;
  const scaled =
    MAC_TRAFFIC_LIGHT_CLEARANCE / (positive(zoomFactor, 1) * positive(uiScale, 1));
  return Number(scaled.toFixed(2));
}
