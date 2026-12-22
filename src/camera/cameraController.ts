/*
 * Capability-Driven Camera Controller (Android Chrome First-Class + Cross-Platform Fallback)
 * Dynamically probes MediaStreamTrack.getCapabilities() & ImageCapture without UA sniffing.
 * Licensed under GNU GPL-3.0-or-later.
 */

export interface NumericRange {
  min: number;
  max: number;
  step: number;
}

export interface CameraHardwareCaps {
  whiteBalanceModes?: string[];
  colorTemperature?: NumericRange;
  exposureModes?: string[];
  exposureCompensation?: NumericRange;
  exposureTime?: NumericRange;
  iso?: NumericRange;
  focusModes?: string[];
  focusDistance?: NumericRange;
  zoom?: NumericRange;
  canTakePhoto: boolean;
}

export interface CameraHardwareSettings {
  whiteBalanceMode?: string;
  colorTemperature?: number;
  exposureMode?: string;
  exposureCompensation?: number;
  exposureTime?: number;
  iso?: number;
  focusMode?: string;
  focusDistance?: number;
  zoom?: number;
}

export interface VideoDeviceOption {
  deviceId: string;
  label: string;
}

// Type augmentation for Chromium ImageCapture / Camera2 extended capabilities
interface ExtendedTrackCapabilities extends MediaTrackCapabilities {
  whiteBalanceMode?: string[];
  colorTemperature?: NumericRange;
  exposureMode?: string[];
  exposureCompensation?: NumericRange;
  exposureTime?: NumericRange;
  iso?: NumericRange;
  focusMode?: string[];
  focusDistance?: NumericRange;
  zoom?: NumericRange;
}

interface ExtendedTrackSettings extends MediaTrackSettings {
  whiteBalanceMode?: string;
  colorTemperature?: number;
  exposureMode?: string;
  exposureCompensation?: number;
  exposureTime?: number;
  iso?: number;
  focusMode?: string;
  focusDistance?: number;
  zoom?: number;
}

interface ImageCaptureInstance {
  takePhoto(): Promise<Blob>;
}

declare global {
  interface Window {
    ImageCapture?: new (track: MediaStreamTrack) => ImageCaptureInstance;
  }
}

export class CameraController {
  readonly video: HTMLVideoElement;
  private stream: MediaStream | null = null;
  private track: MediaStreamTrack | null = null;
  private imageCapture: ImageCaptureInstance | null = null;
  private caps: CameraHardwareCaps = { canTakePhoto: false };
  private activeDeviceId = '';

  constructor() {
    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.autoplay = true;
    this.video.setAttribute('playsinline', '');
    this.video.setAttribute('muted', '');
  }

  isActive(): boolean {
    return this.stream !== null && this.track !== null && this.track.readyState === 'live';
  }

  getActiveDeviceId(): string {
    return this.activeDeviceId;
  }

  getCapabilities(): CameraHardwareCaps {
    return this.caps;
  }

  getSettings(): CameraHardwareSettings {
    if (!this.track?.getSettings) return {};
    const s = this.track.getSettings() as ExtendedTrackSettings;
    return {
      whiteBalanceMode: s.whiteBalanceMode,
      colorTemperature: s.colorTemperature,
      exposureMode: s.exposureMode,
      exposureCompensation: s.exposureCompensation,
      exposureTime: s.exposureTime,
      iso: s.iso,
      focusMode: s.focusMode,
      focusDistance: s.focusDistance,
      zoom: s.zoom,
    };
  }

  async listDevices(): Promise<VideoDeviceOption[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'videoinput')
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `摄像头 #${idx + 1}`,
      }));
  }

  async start(options?: { deviceId?: string; prefer4k?: boolean }): Promise<CameraHardwareCaps> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        window.isSecureContext
          ? '当前浏览器不支持摄像头访问（getUserMedia）。'
          : '摄像头需要 HTTPS 安全上下文（或通过 adb reverse 映射 localhost 访问）。'
      );
    }

    this.stop();

    const targetW = options?.prefer4k ? 3840 : 1920;
    const targetH = options?.prefer4k ? 2160 : 1080;

    const videoConstraints: MediaTrackConstraints = options?.deviceId
      ? {
          deviceId: { exact: options.deviceId },
          width: { ideal: targetW },
          height: { ideal: targetH },
        }
      : {
          facingMode: { ideal: 'environment' },
          width: { ideal: targetW },
          height: { ideal: targetH },
        };

    const stream = await navigator.mediaDevices.getUserMedia({
      video: videoConstraints,
      audio: false,
    });

    this.stream = stream;
    const track = stream.getVideoTracks()[0];
    this.track = track;
    this.activeDeviceId = track.getSettings?.().deviceId ?? options?.deviceId ?? '';

    this.video.srcObject = stream;
    await this.video.play();

    // Probe ImageCapture support (Android Chrome / Desktop Chromium)
    let canTakePhoto = false;
    if (typeof window.ImageCapture !== 'undefined') {
      try {
        const ic = new window.ImageCapture(track);
        if (typeof ic.takePhoto === 'function') {
          this.imageCapture = ic;
          canTakePhoto = true;
        }
      } catch {
        this.imageCapture = null;
      }
    }

    // Dynamically inspect hardware capabilities
    const rawCaps = (track.getCapabilities?.() ?? {}) as ExtendedTrackCapabilities;
    this.caps = {
      whiteBalanceModes: rawCaps.whiteBalanceMode,
      colorTemperature: rawCaps.colorTemperature,
      exposureModes: rawCaps.exposureMode,
      exposureCompensation: rawCaps.exposureCompensation,
      exposureTime: rawCaps.exposureTime,
      iso: rawCaps.iso,
      focusModes: rawCaps.focusMode,
      focusDistance: rawCaps.focusDistance,
      zoom: rawCaps.zoom,
      canTakePhoto,
    };

    return this.caps;
  }

  stop(): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
    }
    this.stream = null;
    this.track = null;
    this.imageCapture = null;
    this.video.srcObject = null;
    this.caps = { canTakePhoto: false };
  }

  /** Apply one or more Android Chrome / UVC advanced camera constraints safely */
  async applyConstraint(patch: Record<string, unknown>): Promise<boolean> {
    if (!this.track?.applyConstraints) return false;
    try {
      await this.track.applyConstraints({
        advanced: [patch as MediaTrackConstraintSet],
      });
      return true;
    } catch {
      return false;
    }
  }

  /** Capture full-resolution sensor JPEG via ImageCapture.takePhoto() */
  async takeFullResPhoto(): Promise<ImageBitmap> {
    if (!this.imageCapture) {
      throw new Error('当前浏览器不支持 ImageCapture 全像素拍照');
    }
    const blob = await this.imageCapture.takePhoto();
    return createImageBitmap(blob);
  }

  /** Wait for the next genuine video frame (uses requestVideoFrameCallback when available) */
  waitForNextFrame(): Promise<HTMLVideoElement | null> {
    if (!this.isActive()) return Promise.resolve(null);
    const v = this.video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
    };
    return new Promise((resolve) => {
      if (typeof v.requestVideoFrameCallback === 'function') {
        v.requestVideoFrameCallback(() => resolve(this.video));
      } else {
        requestAnimationFrame(() => resolve(this.video));
      }
    });
  }
}
