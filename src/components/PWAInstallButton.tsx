import React, { useEffect, useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'compact' | 'full';
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ variant = 'compact' }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        onClick={install}
        title="Install Flow App"
        className={
          variant === 'full'
            ? 'w-full bg-[#FF4F00] hover:bg-[#E04600] text-white px-4 py-2.5 text-xs font-mono font-medium rounded-[4px] flex items-center justify-center gap-2 transition-colors cursor-pointer'
            : 'flex items-center gap-1.5 text-xs text-[#F5F5F5] bg-[#141414] hover:bg-[#1C1C1C] border border-[#FF4F00] px-2.5 py-1 rounded-[4px] font-mono transition-colors cursor-pointer'
        }
      >
        <Download className="w-3.5 h-3.5 text-[#FF4F00]" />
        <span>{variant === 'full' ? 'Install Flow App' : 'Install'}</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          onClick={() => setShowIOSGuide(true)}
          title="Install on iPhone / iPad"
          className={
            variant === 'full'
              ? 'w-full bg-[#141414] hover:bg-[#1C1C1C] border border-[#FF4F00] text-[#F5F5F5] px-4 py-2.5 text-xs font-mono font-medium rounded-[4px] flex items-center justify-center gap-2 transition-colors cursor-pointer'
              : 'flex items-center gap-1.5 text-xs text-[#F5F5F5] bg-[#141414] hover:bg-[#1C1C1C] border border-[#262626] hover:border-[#FF4F00] px-2.5 py-1 rounded-[4px] font-mono transition-colors cursor-pointer'
          }
        >
          <Download className="w-3.5 h-3.5 text-[#FF4F00]" />
          <span>{variant === 'full' ? 'Install on iOS' : 'Install'}</span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
            <div className="w-full max-w-sm bg-[#141414] border border-[#262626] p-5 rounded-[4px]">
              <div className="flex items-center justify-between border-b border-[#262626] pb-3 mb-4">
                <span className="font-mono text-sm font-bold text-[#F5F5F5]">Install Flow on iOS</span>
                <button
                  onClick={() => setShowIOSGuide(false)}
                  className="text-[#8A8A8A] hover:text-[#F5F5F5] p-1"
                  aria-label="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <ol className="space-y-3 text-xs text-[#8A8A8A] font-mono">
                <li className="flex items-start gap-2">
                  <span className="text-[#FF4F00] font-bold">1.</span>
                  <span>
                    Tap the <strong className="text-[#F5F5F5] inline-flex items-center gap-1"><Share className="w-3 h-3 inline" /> Share</strong> button in Safari&apos;s toolbar.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="text-[#FF4F00] font-bold">2.</span>
                  <span>
                    Scroll down and tap <strong className="text-[#F5F5F5]">Add to Home Screen</strong>.
                  </span>
                </li>
              </ol>
              <button
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 w-full bg-[#FF4F00] hover:bg-[#E04600] text-white py-2.5 text-xs font-mono font-bold uppercase tracking-wider rounded-[4px] transition-colors cursor-pointer"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  if (isOnline) return null;

  return (
    <div className="bg-[#141414] border-b border-[#FF4F00] px-4 py-1.5 text-[11px] font-mono text-[#F5F5F5] flex items-center justify-center gap-2">
      <span className="w-1.5 h-1.5 rounded-full bg-[#FF4F00] animate-pulse" />
      <span>Offline Mode — Sessions saved locally</span>
    </div>
  );
};
