/*
 * System-level UX helpers for Android Chrome (with graceful silent fallback elsewhere):
 * Screen WakeLock, Fullscreen, and Screen Orientation Lock (for flat-on-lightbox viewing).
 * Licensed under GNU GPL-3.0-or-later.
 */

export class SystemHelper {
  private wakeLock: WakeLockSentinel | null = null;
  private orientationLocked = false;

  async acquireWakeLock(): Promise<boolean> {
    try {
      if ('wakeLock' in navigator && navigator.wakeLock?.request) {
        this.wakeLock = await navigator.wakeLock.request('screen');
        this.wakeLock.addEventListener('release', () => {
          this.wakeLock = null;
        });
        return true;
      }
    } catch {
      // Silent graceful degradation on unsupported browsers / low battery mode
    }
    return false;
  }

  async releaseWakeLock(): Promise<void> {
    try {
      await this.wakeLock?.release();
    } catch {
      // ignore
    }
    this.wakeLock = null;
  }

  isWakeLockActive(): boolean {
    return this.wakeLock !== null && !this.wakeLock.released;
  }

  async toggleOrientationLock(): Promise<boolean> {
    const orientation = screen.orientation as ScreenOrientation & {
      lock?: (type: string) => Promise<void>;
      unlock?: () => void;
    };
    if (!orientation) return false;

    if (this.orientationLocked) {
      try {
        orientation.unlock?.();
      } catch {
        // ignore
      }
      this.orientationLocked = false;
      return false;
    }

    try {
      // Android Chrome requires fullscreen or standalone PWA to lock orientation
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        try {
          await document.documentElement.requestFullscreen();
        } catch {
          // Proceed anyway if already standalone PWA
        }
      }
      const target = orientation.type.startsWith('landscape') ? 'landscape' : 'portrait';
      await orientation.lock?.(target);
      this.orientationLocked = true;
      return true;
    } catch {
      this.orientationLocked = false;
      return false;
    }
  }

  isOrientationLocked(): boolean {
    return this.orientationLocked;
  }
}
