import { useCallback, useEffect, useState } from 'react';

export type OrientationPreference = 'auto' | 'landscape' | 'portrait';

const ORIENTATION_KEY = 'flow_study_tracker_orientation';

function detectViewportLandscape(): boolean {
  if (typeof window === 'undefined') return false;

  // Ignore false-positive landscape ratio caused by mobile virtual keyboard opening in portrait
  const activeTag = document.activeElement?.tagName;
  const isTyping = activeTag === 'INPUT' || activeTag === 'TEXTAREA';
  const screenOrientationType = (window.screen?.orientation as { type?: string } | undefined)?.type;

  if (isTyping && screenOrientationType && screenOrientationType.startsWith('portrait')) {
    return false;
  }

  if (typeof window.matchMedia === 'function') {
    const mq = window.matchMedia('(orientation: landscape)');
    if (mq.matches && !(isTyping && window.innerHeight < 420 && window.innerWidth < 520)) {
      return true;
    }
    if (!mq.matches) {
      return false;
    }
  }

  return window.innerWidth > window.innerHeight;
}

export function useOrientationMode() {
  const [preference, setPreference] = useState<OrientationPreference>(() => {
    try {
      const saved = localStorage.getItem(ORIENTATION_KEY);
      if (saved === 'auto' || saved === 'landscape' || saved === 'portrait') {
        return saved;
      }
    } catch {
      // Ignore storage errors
    }
    return 'auto';
  });

  const [viewportLandscape, setViewportLandscape] = useState<boolean>(() => detectViewportLandscape());
  const [nativeLockFailed, setNativeLockFailed] = useState(false);

  // Sync viewport dimensions / orientation changes
  useEffect(() => {
    const update = () => {
      setViewportLandscape(detectViewportLandscape());
    };

    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    window.screen?.orientation?.addEventListener?.('change', update);

    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
      window.screen?.orientation?.removeEventListener?.('change', update);
    };
  }, []);

  // Apply native orientation lock/unlock when preference changes
  useEffect(() => {
    let cancelled = false;
    const screenOrientation = window.screen?.orientation as
      | (ScreenOrientation & { lock?: (mode: string) => Promise<void>; unlock?: () => void })
      | undefined;

    const applyPreference = async () => {
      try {
        localStorage.setItem(ORIENTATION_KEY, preference);
      } catch {
        // Ignore
      }

      if (preference === 'auto') {
        setNativeLockFailed(false);
        try {
          screenOrientation?.unlock?.();
        } catch {
          // Ignore
        }
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        }
        return;
      }

      if (!screenOrientation?.lock) {
        if (!cancelled) setNativeLockFailed(true);
        return;
      }

      try {
        await screenOrientation.lock(preference);
        if (!cancelled) {
          setNativeLockFailed(false);
          setViewportLandscape(detectViewportLandscape());
        }
      } catch {
        // On mobile browsers (non-PWA), screen.orientation.lock often requires fullscreen first
        try {
          if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
            await document.documentElement.requestFullscreen();
            await screenOrientation.lock(preference);
            if (!cancelled) {
              setNativeLockFailed(false);
              setViewportLandscape(detectViewportLandscape());
            }
            return;
          }
        } catch {
          // Fullscreen or orientation lock blocked (e.g., iOS or portrait-locked WebAPK)
        }
        if (!cancelled) {
          setNativeLockFailed(true);
        }
      }
    };

    applyPreference();

    return () => {
      cancelled = true;
    };
  }, [preference]);

  const isLandscape =
    preference === 'landscape' ? true : preference === 'portrait' ? false : viewportLandscape;

  // If user explicitly asked for landscape, native lock failed, and viewport is still tall (portrait),
  // rotate the app container 90deg via CSS so landscape works even on iOS or portrait-locked WebAPKs.
  const isCssRotated90 = preference === 'landscape' && nativeLockFailed && !viewportLandscape;

  const toggleLandscape = useCallback(() => {
    setPreference((prev) => {
      if (prev === 'landscape') return 'auto';
      if (prev === 'auto' && viewportLandscape) return 'portrait';
      return 'landscape';
    });
  }, [viewportLandscape]);

  return {
    orientationPreference: preference,
    setOrientationPreference: setPreference,
    isLandscape,
    isCssRotated90,
    toggleLandscape,
  };
}
