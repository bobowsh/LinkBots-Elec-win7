// The pure geometry of the companion's screenshot: the rectangle the user drags
// on the full-screen selection window, and the crop of the captured screen that
// it means. LobsterAI does the same two steps in
// src/shared/desktopCompanion/screenshot.ts (MIT © 2026 NetEase Youdao); the
// numbers differ only because Electron reports a display in DIP while the
// captured image is in device pixels.

/** A rectangle dragged on the selection window, in the display's own pixels. */
export function selectionRect(start, end) {
  const x = Math.min(start.x, end.x)
  const y = Math.min(start.y, end.y)
  return {
    x,
    y,
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  }
}

/** A drag shorter than this is a click, not a selection: the capture is canceled. */
export const SELECTION_MIN_SIZE = 2

/**
 * The image rectangle for a selection on a display.
 *
 * @param {{x: number, y: number, width: number, height: number}} selection dragged area, display DIP
 * @param {{width: number, height: number}} display the display's DIP size
 * @param {{width: number, height: number}} image the captured image's pixel size
 * @returns {{x: number, y: number, width: number, height: number} | null} null when nothing usable is selected
 */
export function cropRectForSelection(selection, display, image) {
  if (!selection || ![selection.x, selection.y, selection.width, selection.height].every(Number.isFinite)) return null
  if (!display || !image || display.width <= 0 || display.height <= 0 || image.width <= 0 || image.height <= 0) return null
  const left = Math.max(0, selection.x)
  const top = Math.max(0, selection.y)
  const right = Math.min(display.width, selection.x + selection.width)
  const bottom = Math.min(display.height, selection.y + selection.height)
  if (right - left < SELECTION_MIN_SIZE || bottom - top < SELECTION_MIN_SIZE) return null
  const scaleX = image.width / display.width
  const scaleY = image.height / display.height
  const x = Math.floor(left * scaleX)
  const y = Math.floor(top * scaleY)
  return {
    x,
    y,
    width: Math.max(SELECTION_MIN_SIZE, Math.ceil(right * scaleX) - x),
    height: Math.max(SELECTION_MIN_SIZE, Math.ceil(bottom * scaleY) - y),
  }
}

/**
 * The pet window's box: a fixed panel whose bottom-right corner sits the given
 * margin inside the work area, so the orb inside it lands where a desktop pet
 * belongs and the cards that open above it stay on screen.
 */
export function petWindowBounds(workArea, size = { width: 360, height: 460 }, margin = 12) {
  const width = Math.min(size.width, workArea.width)
  const height = Math.min(size.height, workArea.height)
  return {
    x: Math.round(workArea.x + workArea.width - width - margin),
    y: Math.round(workArea.y + workArea.height - height - margin),
    width: Math.round(width),
    height: Math.round(height),
  }
}

/**
 * Whether the pointer is inside a window's box. Both sides are DIP: Electron's
 * `getCursorScreenPoint()` and `getBounds()` report the same units.
 *
 * @param {{x: number, y: number, width: number, height: number}} bounds the window
 * @param {{x: number, y: number}} point the cursor
 */
export function cursorInsideBounds(bounds, point) {
  if (!bounds || !point) return false
  if (![bounds.x, bounds.y, bounds.width, bounds.height, point.x, point.y].every(Number.isFinite)) return false
  return point.x >= bounds.x && point.x < bounds.x + bounds.width
    && point.y >= bounds.y && point.y < bounds.y + bounds.height
}

/** Keep a moved window's box inside the work area it belongs to. */
export function clampWindowBounds(bounds, workArea) {
  const width = Math.min(bounds.width, workArea.width)
  const height = Math.min(bounds.height, workArea.height)
  const maxX = workArea.x + workArea.width - width
  const maxY = workArea.y + workArea.height - height
  return {
    x: Math.round(Math.min(Math.max(bounds.x, workArea.x), maxX)),
    y: Math.round(Math.min(Math.max(bounds.y, workArea.y), maxY)),
    width: Math.round(width),
    height: Math.round(height),
  }
}

/**
 * A window box resized to a requested size that keeps its bottom-right corner
 * where it was.
 *
 * The pet page asks for room when its quick-answer card is dragged bigger. The
 * orb sits in the window's bottom-right corner, so growing up and to the left
 * leaves the orb exactly where the user sees it, while growing right/down would
 * move it. The size is capped by the work area, and the box is then kept inside
 * the work area, so a card can never be dragged off screen.
 *
 * @param {{x: number, y: number, width: number, height: number}} bounds the current box
 * @param {{x: number, y: number, width: number, height: number}} workArea its display's work area
 * @param {{width: number, height: number}} size the wanted box, and the minimum: a smaller
 *   request means "give me the smallest box", which the caller passes as its base size
 */
export function grownWindowBounds(bounds, workArea, size) {
  const width = Math.min(Math.max(Math.round(size.width), 1), workArea.width)
  const height = Math.min(Math.max(Math.round(size.height), 1), workArea.height)
  // The corner itself may sit outside the work area after a display change; anchor
  // on where it is allowed to be.
  const right = Math.min(bounds.x + bounds.width, workArea.x + workArea.width)
  const bottom = Math.min(bounds.y + bounds.height, workArea.y + workArea.height)
  return clampWindowBounds({ x: right - width, y: bottom - height, width, height }, workArea)
}
