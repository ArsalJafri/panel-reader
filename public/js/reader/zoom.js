/* Zoom arithmetic. A view is {scale, x, y}: a point p of the unzoomed page is drawn at
   p * scale + (x, y). `frame` is where the page sits unzoomed, `screen` the visible area. */

export const MAX_ZOOM = 5;
export const TAP_ZOOM = 2.5;
export const UNZOOMED = Object.freeze({ scale: 1, x: 0, y: 0 });

export const isZoomed = (view) => view.scale > 1.01;

function settleAxis(offset, scale, start, length, visible) {
  const size = length * scale;
  if (size <= visible) return (visible - size) / 2 - start * scale;
  return Math.min(-start * scale, Math.max(visible - size - start * scale, offset));
}

/** Keeps the page covering the screen, or centred along an axis it does not fill. */
export function clampView({ scale, x, y }, frame, screen) {
  if (scale <= 1) return UNZOOMED;
  return {
    scale,
    x: settleAxis(x, scale, frame.left, frame.width, screen.width),
    y: settleAxis(y, scale, frame.top, frame.height, screen.height),
  };
}

/** Rescales so that what was drawn at `from` ends up at `to`. */
export function zoomAt(view, scale, from, frame, screen, to = from) {
  const next = Math.min(MAX_ZOOM, Math.max(1, scale));
  const grow = next / view.scale;
  return clampView({
    scale: next,
    x: to.x - (from.x - view.x) * grow,
    y: to.y - (from.y - view.y) * grow,
  }, frame, screen);
}

/** Zoom factor for one ctrl/cmd wheel event; a mouse notch and a trackpad pinch both feel sane. */
export const wheelZoom = (deltaY) => Math.exp(-Math.max(-25, Math.min(25, deltaY)) * 0.01);
