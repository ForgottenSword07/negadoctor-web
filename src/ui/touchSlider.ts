/*
 * Touch-safe thumb-proximity + directional-lock slider controller for mobile drawers.
 * Eliminates accidental value jumps during vertical scrolling by requiring:
 *   1) Touch lands on or immediately near the current slider thumb (not empty track), AND
 *   2) Deliberate horizontal drag beyond deadzone (with vertical scroll winning early).
 * Licensed under GNU GPL-3.0-or-later.
 */

export type TouchSliderIntent = 'undecided' | 'scroll' | 'drag';

export interface TouchGestureThresholds {
  /** Maximum horizontal distance (px) from slider thumb center to allow grabbing (default: 34px) */
  thumbRadiusX: number;
  /** Maximum vertical distance (px) from slider track center to allow grabbing (default: 28px) */
  thumbRadiusY: number;
  /** Visual half-width (px) of native range thumb for computing thumb center along track */
  thumbHalfWidthPx: number;
  /** Minimum horizontal pixels before horizontal drag can engage (default: 14px) */
  horizontalDeadzonePx: number;
  /** Minimum vertical pixels to commit to vertical scrolling early (default: 8px) */
  verticalScrollPx: number;
  /** Required |dx| / |dy| ratio to lock horizontal drag (default: 1.5 => within ~33 deg of horizontal) */
  horizontalDominanceRatio: number;
  /** Drag sensitivity multiplier relative to track width (default: 0.82 for finer darkroom precision) */
  sensitivity: number;
}

export const DEFAULT_SLIDER_THRESHOLDS: TouchGestureThresholds = {
  thumbRadiusX: 34,
  thumbRadiusY: 28,
  thumbHalfWidthPx: 10,
  horizontalDeadzonePx: 14,
  verticalScrollPx: 8,
  horizontalDominanceRatio: 1.5,
  sensitivity: 0.82,
};

/** Computes the visual screen X coordinate of the slider thumb center */
export function computeThumbCenterX(
  trackLeft: number,
  trackWidth: number,
  value: number,
  min: number,
  max: number,
  thumbHalfWidthPx = DEFAULT_SLIDER_THRESHOLDS.thumbHalfWidthPx
): number {
  const span = max - min;
  const ratio = span > 0 ? Math.min(1, Math.max(0, (value - min) / span)) : 0;
  const usable = Math.max(0, trackWidth - thumbHalfWidthPx * 2);
  return trackLeft + thumbHalfWidthPx + ratio * usable;
}

/** Returns true only when a touch point lands on or immediately near the slider thumb */
export function isTouchNearSliderThumb(
  touchX: number,
  touchY: number,
  trackRect: { left: number; top: number; width: number; height: number },
  value: number,
  min: number,
  max: number,
  cfg: TouchGestureThresholds = DEFAULT_SLIDER_THRESHOLDS
): boolean {
  const thumbX = computeThumbCenterX(
    trackRect.left,
    trackRect.width,
    value,
    min,
    max,
    cfg.thumbHalfWidthPx
  );
  const thumbY = trackRect.top + trackRect.height * 0.5;
  return (
    Math.abs(touchX - thumbX) <= cfg.thumbRadiusX &&
    Math.abs(touchY - thumbY) <= cfg.thumbRadiusY
  );
}

/** Decides whether a touch gesture has resolved into vertical scroll, horizontal slider drag, or remains undecided */
export function resolveTouchSliderIntent(
  dx: number,
  dy: number,
  cfg: TouchGestureThresholds = DEFAULT_SLIDER_THRESHOLDS
): TouchSliderIntent {
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);

  // Vertical scrolling wins promptly (including natural curved one-handed thumb arcs)
  if (absY >= cfg.verticalScrollPx && absY >= absX * 0.85) {
    return 'scroll';
  }

  // Require clear deliberate horizontal drag past deadzone
  if (absX >= cfg.horizontalDeadzonePx && absX >= absY * cfg.horizontalDominanceRatio) {
    return 'drag';
  }

  return 'undecided';
}

/** Computes a quantized, clamped slider value from a relative horizontal drag delta */
export function computeRelativeSliderValue(
  anchorValue: number,
  deltaX: number,
  trackWidth: number,
  min: number,
  max: number,
  step: number,
  sensitivity = DEFAULT_SLIDER_THRESHOLDS.sensitivity
): number {
  const span = max - min;
  if (span <= 0 || trackWidth <= 0) return anchorValue;
  const raw = anchorValue + (deltaX / trackWidth) * span * sensitivity;
  const clamped = Math.min(max, Math.max(min, raw));

  if (!Number.isFinite(step) || step <= 0) return clamped;

  const steps = Math.round((clamped - min) / step);
  const snapped = Math.min(max, Math.max(min, min + steps * step));
  const stepStr = String(step);
  const dotIdx = stepStr.indexOf('.');
  const decimals = dotIdx >= 0 ? stepStr.length - dotIdx - 1 : 0;
  return Number(snapped.toFixed(Math.min(decimals + 1, 6)));
}

/**
 * Attaches delegated touch-safe slider handling to a scrollable container (e.g. .drawer).
 * Automatically protects all static and dynamically rendered `.slider-row input[type="range"]`.
 */
export function attachTouchSliderGuard(
  container: HTMLElement,
  cfg: TouchGestureThresholds = DEFAULT_SLIDER_THRESHOLDS
): () => void {
  let activeRow: HTMLElement | null = null;
  let activeInput: HTMLInputElement | null = null;
  let touchId: number | null = null;
  let startX = 0;
  let startY = 0;
  let anchorX = 0;
  let anchorVal = 0;
  let trackWidth = 200;
  let intent: TouchSliderIntent = 'undecided';

  const findTouch = (list: TouchList, id: number): Touch | null => {
    for (let i = 0; i < list.length; i++) {
      if (list[i].identifier === id) return list[i];
    }
    return null;
  };

  const cleanup = () => {
    if (activeRow) activeRow.classList.remove('is-sliding');
    activeRow = null;
    activeInput = null;
    touchId = null;
    intent = 'undecided';
  };

  const onTouchStart = (e: TouchEvent) => {
    if (e.touches.length !== 1) {
      cleanup();
      return;
    }
    const target = e.target as HTMLElement | null;
    // Do not hijack taps on '?' help buttons inside slider labels
    if (target?.closest('button')) return;

    const row = target?.closest<HTMLElement>('.slider-row');
    if (!row) return;
    const input = row.querySelector<HTMLInputElement>('input[type="range"]');
    if (!input || input.disabled) return;

    const t = e.touches[0];
    const rect = input.getBoundingClientRect();
    const min = Number(input.min || '0');
    const max = Number(input.max || '100');
    const cur = Number(input.value);

    // Gate 1: only activate when touching the thumb or its immediate vicinity
    if (!isTouchNearSliderThumb(t.clientX, t.clientY, rect, cur, min, max, cfg)) {
      return;
    }

    activeRow = row;
    activeInput = input;
    touchId = t.identifier;
    startX = t.clientX;
    startY = t.clientY;
    anchorX = t.clientX;
    anchorVal = cur;
    trackWidth = Math.max(80, rect.width || row.getBoundingClientRect().width);
    intent = 'undecided';
  };

  const onTouchMove = (e: TouchEvent) => {
    if (touchId === null || !activeInput || !activeRow) return;
    const t = findTouch(e.touches, touchId);
    if (!t) return;

    if (intent === 'scroll') return;

    if (intent === 'undecided') {
      // Gate 2: require deliberate horizontal movement past deadzone (vertical scroll wins early)
      const nextIntent = resolveTouchSliderIntent(t.clientX - startX, t.clientY - startY, cfg);
      if (nextIntent === 'scroll') {
        intent = 'scroll';
        return;
      }
      if (nextIntent === 'drag') {
        intent = 'drag';
        anchorX = t.clientX;
        anchorVal = Number(activeInput.value);
        activeRow.classList.add('is-sliding');
      } else {
        return;
      }
    }

    if (intent === 'drag') {
      if (e.cancelable) e.preventDefault();
      const min = Number(activeInput.min || '0');
      const max = Number(activeInput.max || '100');
      const step = Number(activeInput.step || '0.01');
      const nextVal = computeRelativeSliderValue(
        anchorVal,
        t.clientX - anchorX,
        trackWidth,
        min,
        max,
        step,
        cfg.sensitivity
      );
      if (Number(activeInput.value) !== nextVal) {
        activeInput.value = String(nextVal);
        activeInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
  };

  const onTouchEndOrCancel = (e: TouchEvent) => {
    if (touchId === null) return;
    if (findTouch(e.changedTouches, touchId)) {
      cleanup();
    }
  };

  container.addEventListener('touchstart', onTouchStart, { passive: true });
  container.addEventListener('touchmove', onTouchMove, { passive: false });
  container.addEventListener('touchend', onTouchEndOrCancel, { passive: true });
  container.addEventListener('touchcancel', onTouchEndOrCancel, { passive: true });

  return () => {
    cleanup();
    container.removeEventListener('touchstart', onTouchStart);
    container.removeEventListener('touchmove', onTouchMove);
    container.removeEventListener('touchend', onTouchEndOrCancel);
    container.removeEventListener('touchcancel', onTouchEndOrCancel);
  };
}
