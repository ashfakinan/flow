import { useEffect, useRef, useState } from 'react';

interface WakeLockSentinelLike {
  released: boolean;
  release: () => Promise<void>;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
}

/**
 * Keeps the device screen awake while `enabled` is true.
 * Uses the native Screen Wake Lock API (`navigator.wakeLock`) and automatically
 * re-acquires the lock when returning to the app (`visibilitychange`) or on user gesture.
 * Includes a lightweight silent canvas-video fallback for older mobile browsers without Wake Lock.
 */
export function useWakeLock(enabled: boolean) {
  const [isAwakeActive, setIsAwakeActive] = useState(false);
  const sentinelRef = useRef<WakeLockSentinelLike | null>(null);
  const fallbackVideoRef = useRef<HTMLVideoElement | null>(null);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  useEffect(() => {
    let cancelled = false;

    const startFallbackVideo = () => {
      if (fallbackVideoRef.current) return;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 2;
        canvas.height = 2;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#0D0D0D';
          ctx.fillRect(0, 0, 2, 2);
        }
        const stream = canvas.captureStream ? canvas.captureStream(1) : null;
        if (!stream) return;

        const video = document.createElement('video');
        video.setAttribute('playsinline', '');
        video.setAttribute('muted', '');
        video.muted = true;
        video.loop = true;
        video.style.position = 'fixed';
        video.style.width = '1px';
        video.style.height = '1px';
        video.style.opacity = '0.001';
        video.style.pointerEvents = 'none';
        video.style.bottom = '0';
        video.style.left = '0';
        video.srcObject = stream;
        document.body.appendChild(video);

        video.play()
          .then(() => {
            if (!cancelled && enabledRef.current) {
              setIsAwakeActive(true);
            }
          })
          .catch(() => {});

        fallbackVideoRef.current = video;
      } catch {
        // Ignore if captureStream is unsupported
      }
    };

    const stopFallbackVideo = () => {
      if (fallbackVideoRef.current) {
        const stream = fallbackVideoRef.current.srcObject as MediaStream | null;
        if (stream) {
          stream.getTracks().forEach((t) => t.stop());
        }
        fallbackVideoRef.current.remove();
        fallbackVideoRef.current = null;
      }
    };

    const acquireWakeLock = async () => {
      if (!enabledRef.current || cancelled) return;
      if (document.visibilityState !== 'visible') return;

      const nav = navigator as unknown as {
        wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
      };

      if (nav.wakeLock && typeof nav.wakeLock.request === 'function') {
        try {
          if (sentinelRef.current && !sentinelRef.current.released) {
            setIsAwakeActive(true);
            return;
          }
          const sentinel = await nav.wakeLock.request('screen');
          if (cancelled || !enabledRef.current) {
            await sentinel.release().catch(() => {});
            return;
          }
          sentinelRef.current = sentinel;
          setIsAwakeActive(true);
          sentinel.addEventListener('release', () => {
            if (!cancelled) {
              setIsAwakeActive(false);
            }
          });
          return;
        } catch {
          // Often fails before first user gesture or on older WebViews; fallback below
        }
      }

      startFallbackVideo();
    };

    const releaseWakeLock = async () => {
      if (sentinelRef.current) {
        try {
          await sentinelRef.current.release();
        } catch {
          // Ignore release errors
        }
        sentinelRef.current = null;
      }
      stopFallbackVideo();
      if (!cancelled) {
        setIsAwakeActive(false);
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && enabledRef.current) {
        acquireWakeLock();
      }
    };

    const handleUserGesture = () => {
      if (enabledRef.current && (!sentinelRef.current || sentinelRef.current.released)) {
        acquireWakeLock();
      }
    };

    if (enabled) {
      acquireWakeLock();
      document.addEventListener('visibilitychange', handleVisibilityChange);
      window.addEventListener('pointerdown', handleUserGesture, { passive: true });
      window.addEventListener('keydown', handleUserGesture, { passive: true });
    } else {
      releaseWakeLock();
    }

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pointerdown', handleUserGesture);
      window.removeEventListener('keydown', handleUserGesture);
      releaseWakeLock();
    };
  }, [enabled]);

  return { isAwakeActive };
}
