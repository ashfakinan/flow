/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from 'react';
import { Play, Pause, Square, Timer, BarChart3, Settings, Download, ArrowLeft, Video, SwitchCamera, LogIn, LogOut, Sun, RotateCw } from 'lucide-react';
import { FaceDetector, ObjectDetector, FilesetResolver } from '@mediapipe/tasks-vision';
import { initializeApp } from 'firebase/app';
import { getAuth, signInWithPopup, GoogleAuthProvider, signOut, onAuthStateChanged, User } from 'firebase/auth';
import { getFirestore, collection, doc, setDoc, query, onSnapshot } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import { useWakeLock } from './hooks/useWakeLock';
import { useOrientationMode, OrientationPreference } from './hooks/useOrientationMode';
import { PWAInstallButton, OfflineIndicator } from './components/PWAInstallButton';

// Initialize Firebase
const app = initializeApp(firebaseConfig);
const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
const auth = getAuth(app);

interface StudySession {
  id: string;
  userId: string;
  name: string;
  date: string; // YYYY-MM-DD
  durationSeconds: number;
  breakDurationSeconds: number;
  pauses: number;
}

const STORAGE_KEY = 'flow_study_tracker_sessions_v4';
const TIMEOUT_KEY = 'flow_study_tracker_timeout';
const WAKELOCK_KEY = 'flow_study_tracker_wakelock';

const DEFAULT_SESSIONS: StudySession[] = [
  {
    id: 'seed-1',
    userId: 'local',
    name: 'Cardiovascular Pathology',
    date: new Date().toISOString().split('T')[0],
    durationSeconds: 3300,
    breakDurationSeconds: 180,
    pauses: 1,
  },
  {
    id: 'seed-2',
    userId: 'local',
    name: 'Renal Physiology Review',
    date: new Date(Date.now() - 86400000).toISOString().split('T')[0],
    durationSeconds: 5400,
    breakDurationSeconds: 300,
    pauses: 2,
  },
];

export default function App() {
  // Auth State
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  // Navigation: 'home' | 'active' | 'paused' | 'end' | 'stats' | 'settings'
  const [currentScreen, setCurrentScreen] = useState<'home' | 'active' | 'paused' | 'end' | 'stats' | 'settings'>('home');
  
  // Session State
  const [sessionName, setSessionName] = useState('');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [breakDurationSeconds, setBreakDurationSeconds] = useState(0);
  const [pauseCount, setPauseCount] = useState(0);
  const [sessions, setSessions] = useState<StudySession[]>([]);
  const [lastCompletedSession, setLastCompletedSession] = useState<StudySession | null>(null);
  
  // Settings & Adaptive Pomodoro State
  const [awayTimeout, setAwayTimeout] = useState<number>(5); // 5, 10, or 30 seconds
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [pomodoroTarget, setPomodoroTarget] = useState<number>(45); // minutes target
  const [keepScreenAwake, setKeepScreenAwake] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(WAKELOCK_KEY);
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const { isAwakeActive } = useWakeLock(keepScreenAwake);
  const {
    orientationPreference,
    setOrientationPreference,
    isLandscape,
    isCssRotated90,
    toggleLandscape,
  } = useOrientationMode();

  // Camera & AI Presence State
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState(false);
  const [aiReady, setAiReady] = useState(false);
  const [aiError, setAiError] = useState(false);
  const [faceDetected, setFaceDetected] = useState(false);
  const [awayCountdown, setAwayCountdown] = useState<number | null>(null);
  const [returnCountdown, setReturnCountdown] = useState<number | null>(null);
  const [pauseReason, setPauseReason] = useState<'auto' | 'manual'>('auto');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const faceDetectorRef = useRef<FaceDetector | null>(null);
  const objectDetectorRef = useRef<ObjectDetector | null>(null);
  const detectCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const detectionIntervalRef = useRef<number | null>(null);
  const isDetectingRef = useRef<boolean>(false);
  const lastSeenAtRef = useRef<number>(Date.now());
  const returnStartAtRef = useRef<number | null>(null);
  const isPresentConfirmedRef = useRef<boolean>(false);
  const presentStreakRef = useRef<number>(0);
  const awayStreakRef = useRef<number>(0);

  const currentScreenRef = useRef(currentScreen);
  currentScreenRef.current = currentScreen;

  const awayTimeoutRef = useRef(awayTimeout);
  awayTimeoutRef.current = awayTimeout;

  const pauseReasonRef = useRef(pauseReason);
  pauseReasonRef.current = pauseReason;

  const isCssRotated90Ref = useRef(isCssRotated90);
  isCssRotated90Ref.current = isCssRotated90;

  const faceDetectedRef = useRef(faceDetected);
  faceDetectedRef.current = faceDetected;

  const aiReadyRef = useRef(aiReady);
  aiReadyRef.current = aiReady;

  const cameraErrorRef = useRef(cameraError);
  cameraErrorRef.current = cameraError;

  const aiErrorRef = useRef(aiError);
  aiErrorRef.current = aiError;

  // Toast notification
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Auth listener
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthLoading(false);
    });
    return () => unsubscribe();
  }, []);

  // Fetch sessions from Firestore when user logs in, or fallback to localStorage
  useEffect(() => {
    if (user) {
      const q = query(collection(db, 'users', user.uid, 'sessions'));
      const unsub = onSnapshot(q, (snapshot) => {
        const cloudSessions: StudySession[] = [];
        snapshot.forEach((docSnap) => {
          cloudSessions.push(docSnap.data() as StudySession);
        });
        cloudSessions.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
        setSessions(cloudSessions);
      }, (err) => {
        console.warn('Firestore sync error:', err);
        loadLocalSessions();
      });
      return () => unsub();
    } else {
      loadLocalSessions();
    }
  }, [user]);

  const loadLocalSessions = () => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        setSessions(JSON.parse(saved));
      } else {
        setSessions(DEFAULT_SESSIONS);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(DEFAULT_SESSIONS));
      }
    } catch (e) {
      console.error('Failed to load local storage:', e);
      setSessions(DEFAULT_SESSIONS);
    }
  };

  // Load timeout setting
  useEffect(() => {
    const savedTimeout = localStorage.getItem(TIMEOUT_KEY);
    if (savedTimeout) {
      setAwayTimeout(Number(savedTimeout));
    }
  }, []);

  const saveSessionToCloudOrLocal = async (newSession: StudySession) => {
    const updated = [newSession, ...sessions];
    setSessions(updated);

    if (user) {
      try {
        await setDoc(doc(db, 'users', user.uid, 'sessions', newSession.id), newSession);
        showToast('Session synced to Firebase');
      } catch (err) {
        console.error('Failed to save session to Firestore:', err);
        showToast('Saved locally (Cloud sync failed)');
      }
    } else {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
      } catch (e) {
        console.error('Failed to save local session:', e);
      }
    }
  };

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage(null);
    }, 2800);
  };

  // Timer Tick (Active Session: only counts when user is confirmed in frame, or in manual fallback if camera/AI unavailable)
  useEffect(() => {
    let interval: number | null = null;
    if (currentScreen === 'active') {
      interval = window.setInterval(() => {
        const sensorOperational = !cameraErrorRef.current && !aiErrorRef.current;
        const canCountTime = !sensorOperational || (aiReadyRef.current && faceDetectedRef.current);
        if (canCountTime) {
          setElapsedSeconds((prev) => prev + 1);
        }
      }, 1000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [currentScreen]);

  // Break Duration Tick (Paused Session)
  useEffect(() => {
    let interval: number | null = null;
    if (currentScreen === 'paused') {
      interval = window.setInterval(() => {
        setBreakDurationSeconds((prev) => prev + 1);
      }, 1000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [currentScreen]);

  // Reset grace timers whenever returning to active screen
  useEffect(() => {
    if (currentScreen === 'active') {
      lastSeenAtRef.current = Date.now();
      returnStartAtRef.current = null;
      presentStreakRef.current = 0;
      awayStreakRef.current = 0;
      setAwayCountdown(null);
      setReturnCountdown(null);
    }
  }, [currentScreen]);

  // Camera & AI Face/Person Detection lifecycle
  const isSessionRunning = currentScreen === 'active' || currentScreen === 'paused';

  useEffect(() => {
    let cancelled = false;

    const bootCamera = async () => {
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          if (!cancelled) setCameraError(true);
          return;
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        mediaStreamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        if (cancelled) return;
        setCameraActive(true);
        setCameraError(false);

        const ready = await initDetectors();
        if (cancelled) return;
        if (ready) {
          lastSeenAtRef.current = Date.now();
          startPresenceLoop();
        }
      } catch (err) {
        console.warn('Webcam permission denied or unavailable:', err);
        if (!cancelled) {
          setCameraError(true);
          setCameraActive(false);
        }
      }
    };

    if (isSessionRunning) {
      bootCamera();
    } else {
      stopCamera();
    }

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [isSessionRunning, facingMode]);

  const initDetectors = async (): Promise<boolean> => {
    if (faceDetectorRef.current || objectDetectorRef.current) {
      setAiReady(true);
      setAiError(false);
      return true;
    }

    const loadVision = async (wasmBase: string) => {
      return await FilesetResolver.forVisionTasks(wasmBase);
    };

    const createFaceAndObject = async (
      wasmBase: string,
      faceModelPath: string,
      objectModelPath: string
    ) => {
      const vision = await loadVision(wasmBase);
      const [faceRes, objRes] = await Promise.allSettled([
        FaceDetector.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: faceModelPath,
            delegate: 'CPU',
          },
          runningMode: 'IMAGE',
          minDetectionConfidence: 0.55,
        }),
        ObjectDetector.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: objectModelPath,
            delegate: 'CPU',
          },
          runningMode: 'IMAGE',
          categoryAllowlist: ['person'],
          scoreThreshold: 0.62,
          maxResults: 3,
        }),
      ]);

      if (faceRes.status === 'fulfilled') {
        faceDetectorRef.current = faceRes.value;
      }
      if (objRes.status === 'fulfilled') {
        objectDetectorRef.current = objRes.value;
      }
      return Boolean(faceDetectorRef.current || objectDetectorRef.current);
    };

    try {
      const ok = await createFaceAndObject(
        '/mediapipe/wasm',
        '/mediapipe/models/blaze_face_short_range.tflite',
        '/mediapipe/models/efficientdet_lite0.tflite'
      );
      if (ok) {
        setAiReady(true);
        setAiError(false);
        return true;
      }
    } catch (localErr) {
      console.warn('Local MediaPipe load failed, falling back to CDN:', localErr);
    }

    try {
      const ok = await createFaceAndObject(
        'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm',
        'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite',
        'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/int8/1/efficientdet_lite0.tflite'
      );
      if (ok) {
        setAiReady(true);
        setAiError(false);
        return true;
      }
    } catch (cdnErr) {
      console.error('Failed to initialize MediaPipe detectors:', cdnErr);
    }

    setAiReady(false);
    setAiError(true);
    return false;
  };

  const toggleFacingMode = () => {
    const next = facingMode === 'user' ? 'environment' : 'user';
    setFacingMode(next);
    showToast(`Switched to ${next === 'user' ? 'Front' : 'Back'} Camera`);
  };

  const stopCamera = () => {
    if (detectionIntervalRef.current) {
      clearInterval(detectionIntervalRef.current);
      detectionIntervalRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    isDetectingRef.current = false;
    setCameraActive(false);
    setAwayCountdown(null);
    setReturnCountdown(null);
  };

  const startPresenceLoop = () => {
    if (detectionIntervalRef.current) {
      clearInterval(detectionIntervalRef.current);
    }
    if (!detectCanvasRef.current) {
      detectCanvasRef.current = document.createElement('canvas');
    }
    lastSeenAtRef.current = Date.now();
    returnStartAtRef.current = null;
    presentStreakRef.current = 0;
    awayStreakRef.current = 0;
    isPresentConfirmedRef.current = false;

    detectionIntervalRef.current = window.setInterval(() => {
      if (isDetectingRef.current) return;

      const video = videoRef.current;
      const faceDet = faceDetectorRef.current;
      const objDet = objectDetectorRef.current;

      if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
        return;
      }
      if (!faceDet && !objDet) {
        return;
      }

      const screen = currentScreenRef.current;
      if (screen !== 'active' && screen !== 'paused') {
        return;
      }

      isDetectingRef.current = true;
      try {
        const canvas = detectCanvasRef.current!;
        const targetW = 320;
        const targetH = Math.max(180, Math.round((targetW * video.videoHeight) / video.videoWidth));
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;

        ctx.drawImage(video, 0, 0, targetW, targetH);

        // Quick darkness check (e.g., camera physically covered)
        const sample = ctx.getImageData(0, 0, targetW, targetH).data;
        let lumaSum = 0;
        let sampleCount = 0;
        for (let i = 0; i < sample.length; i += 64) {
          lumaSum += sample[i] + sample[i + 1] + sample[i + 2];
          sampleCount += 3;
        }
        const avgBrightness = sampleCount > 0 ? lumaSum / sampleCount : 255;

        const detectOnCanvas = (sourceCanvas: HTMLCanvasElement): boolean => {
          const canvasArea = sourceCanvas.width * sourceCanvas.height;

          let faceFound = false;
          if (faceDet) {
            try {
              const faceResult = faceDet.detect(sourceCanvas);
              faceFound = Boolean(
                faceResult.detections?.some((d) => {
                  const score = d.categories?.[0]?.score ?? 0.55;
                  const w = d.boundingBox?.width ?? 0;
                  const h = d.boundingBox?.height ?? 0;
                  return score >= 0.55 && w >= 20 && h >= 20;
                })
              );
            } catch {
              faceFound = false;
            }
          }

          let personFound = false;
          if (!faceFound && objDet) {
            try {
              const objResult = objDet.detect(sourceCanvas);
              personFound = Boolean(
                objResult.detections?.some((d) => {
                  const hasPerson = d.categories?.some(
                    (c) => c.categoryName === 'person' && (c.score ?? 0) >= 0.62
                  );
                  if (!hasPerson) return false;
                  const w = d.boundingBox?.width ?? 0;
                  const h = d.boundingBox?.height ?? 0;
                  const areaRatio = canvasArea > 0 ? (w * h) / canvasArea : 0;
                  return w >= 45 && h >= 45 && areaRatio >= 0.06;
                })
              );
            } catch {
              personFound = false;
            }
          }

          return faceFound || personFound;
        };

        let isFramePersonPresent = false;
        if (avgBrightness >= 8) {
          isFramePersonPresent = detectOnCanvas(canvas);

          // If app is in 90-degree CSS-rotated landscape on a portrait-locked OS,
          // re-check the camera frame rotated upright (-90deg) if upright check missed.
          if (!isFramePersonPresent && isCssRotated90Ref.current) {
            const rotW = targetH;
            const rotH = targetW;
            canvas.width = rotW;
            canvas.height = rotH;
            const rotCtx = canvas.getContext('2d', { willReadFrequently: true });
            if (rotCtx) {
              rotCtx.save();
              rotCtx.translate(rotW / 2, rotH / 2);
              rotCtx.rotate(-Math.PI / 2);
              rotCtx.drawImage(video, -targetW / 2, -targetH / 2, targetW, targetH);
              rotCtx.restore();
              isFramePersonPresent = detectOnCanvas(canvas);
            }
          }
        }

        // Hysteresis so single-frame motion blur or empty-room movement never resets away timer
        if (isFramePersonPresent) {
          presentStreakRef.current += 1;
          awayStreakRef.current = 0;
        } else {
          awayStreakRef.current += 1;
          presentStreakRef.current = 0;
        }

        if (screen === 'active') {
          if (isPresentConfirmedRef.current) {
            if (isFramePersonPresent) {
              lastSeenAtRef.current = Date.now();
              setAwayCountdown(null);
            } else if (awayStreakRef.current >= 2) {
              // 2 consecutive missed frames (~1.4s): mark away & freeze study timer immediately
              isPresentConfirmedRef.current = false;
              setFaceDetected(false);
            }
          } else {
            // Require 2 consecutive valid frames when away so stray movement doesn't cancel countdown
            if (presentStreakRef.current >= 2) {
              isPresentConfirmedRef.current = true;
              setFaceDetected(true);
              lastSeenAtRef.current = Date.now();
              setAwayCountdown(null);
            } else {
              setFaceDetected(false);
            }
          }

          if (!isPresentConfirmedRef.current) {
            const elapsedAwayMs = Date.now() - lastSeenAtRef.current;
            const timeoutMs = awayTimeoutRef.current * 1000;
            const remainingSec = Math.max(0, Math.ceil((timeoutMs - elapsedAwayMs) / 1000));
            setAwayCountdown(elapsedAwayMs >= 1400 ? remainingSec : null);

            if (elapsedAwayMs >= timeoutMs) {
              handleAutoPause();
            }
          }
        } else if (screen === 'paused') {
          // Only show CAM/presence if confirmed for 2 frames (prevents flickering on movement)
          const confirmedInPause = presentStreakRef.current >= 2;
          isPresentConfirmedRef.current = confirmedInPause;
          setFaceDetected(confirmedInPause);

          if (pauseReasonRef.current === 'auto') {
            if (confirmedInPause) {
              if (returnStartAtRef.current === null) {
                returnStartAtRef.current = Date.now();
              }
              const elapsedReturnMs = Date.now() - returnStartAtRef.current;
              const remainingReturnSec = Math.max(0, Math.ceil((5000 - elapsedReturnMs) / 1000));
              setReturnCountdown(remainingReturnSec);

              // Must stay in camera for 5 consecutive seconds to resume
              if (elapsedReturnMs >= 5000) {
                returnStartAtRef.current = null;
                setReturnCountdown(null);
                lastSeenAtRef.current = Date.now();
                setAwayCountdown(null);
                isPresentConfirmedRef.current = true;
                setCurrentScreen('active');
                showToast('AI Sensor: 5s presence confirmed. Resumed.');
              }
            } else {
              returnStartAtRef.current = null;
              setReturnCountdown(null);
            }
          }
        }
      } catch (err) {
        console.warn('Presence check skipped:', err);
      } finally {
        isDetectingRef.current = false;
      }
    }, 700);
  };

  const handleAutoPause = () => {
    setPauseReason('auto');
    setAwayCountdown(null);
    returnStartAtRef.current = null;
    presentStreakRef.current = 0;
    awayStreakRef.current = 0;
    isPresentConfirmedRef.current = false;
    setFaceDetected(false);
    setReturnCountdown(null);
    setPauseCount((prev) => prev + 1);
    setCurrentScreen('paused');
    showToast('AI Sensor: Away detected. Paused.');
  };

  const handleStartSession = () => {
    const title = sessionName.trim() || 'Focused Study Block';
    setSessionName(title);
    setElapsedSeconds(0);
    setBreakDurationSeconds(0);
    setPauseCount(0);
    setPauseReason('auto');
    setAwayCountdown(null);
    setReturnCountdown(null);
    setFaceDetected(false);
    isPresentConfirmedRef.current = false;
    presentStreakRef.current = 0;
    awayStreakRef.current = 0;
    lastSeenAtRef.current = Date.now();
    returnStartAtRef.current = null;
    setCurrentScreen('active');
  };

  const handlePauseToggle = () => {
    if (currentScreen === 'active') {
      setPauseReason('manual');
      setAwayCountdown(null);
      setReturnCountdown(null);
      returnStartAtRef.current = null;
      presentStreakRef.current = 0;
      awayStreakRef.current = 0;
      isPresentConfirmedRef.current = false;
      setPauseCount((prev) => prev + 1);
      setCurrentScreen('paused');
    } else if (currentScreen === 'paused') {
      lastSeenAtRef.current = Date.now();
      returnStartAtRef.current = null;
      presentStreakRef.current = 0;
      awayStreakRef.current = 0;
      setAwayCountdown(null);
      setReturnCountdown(null);
      setCurrentScreen('active');
    }
  };

  const handleStopSession = () => {
    const newSession: StudySession = {
      id: 'sess-' + Date.now(),
      userId: user ? user.uid : 'local',
      name: sessionName || 'Study Session',
      date: new Date().toISOString().split('T')[0],
      durationSeconds: elapsedSeconds,
      breakDurationSeconds: breakDurationSeconds,
      pauses: pauseCount,
    };

    setLastCompletedSession(newSession);
    saveSessionToCloudOrLocal(newSession);
    setCurrentScreen('end');
  };

  const handleLogin = async () => {
    try {
      const provider = new GoogleAuthProvider();
      await signInWithPopup(auth, provider);
      showToast('Signed in successfully');
    } catch (err) {
      console.error('Google Sign-In failed:', err);
      showToast('Sign-in failed. Please try again.');
    }
  };

  const handleLogout = async () => {
    try {
      await signOut(auth);
      showToast('Signed out');
    } catch (err) {
      console.error('Sign out failed:', err);
    }
  };

  const handleExportCSV = (sessionToExport?: StudySession) => {
    const list = sessionToExport ? [sessionToExport] : sessions;
    if (list.length === 0) {
      showToast('No sessions to export');
      return;
    }

    const headers = ['Session Name', 'Date', 'Duration (HH:MM:SS)', 'Break (HH:MM:SS)', 'Pause Count'];
    const rows = list.map((s) => [
      `"${s.name.replace(/"/g, '""')}"`,
      s.date,
      formatHHMMSS(s.durationSeconds),
      formatHHMMSS(s.breakDurationSeconds),
      s.pauses,
    ]);

    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `flow-study-log-${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast('CSV Exported Successfully');
  };

  const formatHHMMSS = (totalSeconds: number) => {
    const hrs = Math.floor(totalSeconds / 3600);
    const mins = Math.floor((totalSeconds % 3600) / 60);
    const secs = totalSeconds % 60;
    return [hrs, mins, secs].map((v) => String(v).padStart(2, '0')).join(':');
  };

  const formatHoursMinutes = (totalSeconds: number) => {
    const hrs = Math.floor(totalSeconds / 3600);
    const mins = Math.floor((totalSeconds % 3600) / 60);
    return `${String(hrs).padStart(2, '0')}h ${String(mins).padStart(2, '0')}m`;
  };

  const formatShortDate = (isoStr: string) => {
    const parts = isoStr.split('-');
    if (parts.length !== 3) return isoStr;
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const mIdx = parseInt(parts[1], 10) - 1;
    return `${months[mIdx] || parts[1]} ${parseInt(parts[2], 10)}`;
  };

  // Compute stats
  const todayISO = new Date().toISOString().split('T')[0];
  const todaySeconds = sessions
    .filter((s) => s.date === todayISO)
    .reduce((acc, s) => acc + s.durationSeconds, 0);
  const allTimeSeconds = sessions.reduce((acc, s) => acc + s.durationSeconds, 0);

  return (
    <div
      data-landscape={isLandscape ? 'true' : 'false'}
      className={`${
        isCssRotated90
          ? 'fixed inset-0 bg-[#0D0D0D] overflow-hidden'
          : 'min-h-dvh bg-[#0D0D0D] flex justify-center'
      } text-[#F5F5F5] selection:bg-[#FF4F00] selection:text-white font-sans antialiased`}
    >
      {/* Responsive Portrait + Landscape container shell */}
      <div
        className={
          isCssRotated90
            ? 'fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rotate-90 w-[100dvh] h-[100vw] bg-[#0D0D0D] flex flex-col overflow-hidden'
            : 'w-full max-w-md landscape:max-w-4xl bg-[#0D0D0D] border-x border-[#262626] flex flex-col min-h-dvh relative overflow-x-hidden'
        }
      >
        <OfflineIndicator />
        
        {/* Toast Notification Banner */}
        {toastMessage && (
          <div className="fixed top-16 left-1/2 -translate-x-1/2 bg-[#141414] border border-[#FF4F00] text-[#F5F5F5] text-xs px-4 py-2 z-50 tracking-wide font-mono rounded-[4px] whitespace-nowrap">
            {toastMessage}
          </div>
        )}

        {/* =========================================================
             SCREEN 1: HOME SCREEN
        ========================================================== */}
        {currentScreen === 'home' && (
          <div className="flex-1 min-h-0 flex flex-col justify-between p-6 landscape:p-4 overflow-y-auto">
            <header className="flex items-center justify-between h-12 landscape:h-10 border-b border-[#262626] pb-3 landscape:pb-2 mb-4 landscape:mb-3 shrink-0">
              <div className="flex items-center gap-2">
                <div className="w-2.5 h-2.5 bg-[#FF4F00]"></div>
                <span className="font-bold text-lg tracking-tight text-[#F5F5F5] font-mono">Flow</span>
              </div>
              <div className="flex items-center gap-1.5 sm:gap-2">
                <button
                  onClick={() => {
                    const nextLandscape = !isLandscape;
                    toggleLandscape();
                    showToast(nextLandscape ? 'Landscape Mode' : 'Portrait / Auto Mode');
                  }}
                  title={isLandscape ? 'Switch to Portrait / Auto' : 'Switch to Landscape Mode'}
                  className={`flex items-center gap-1 text-[11px] px-2 py-1 rounded-[4px] font-mono border transition-colors cursor-pointer ${
                    orientationPreference === 'landscape'
                      ? 'bg-[#FF4F00] border-[#FF4F00] text-white'
                      : 'bg-[#141414] border-[#262626] text-[#8A8A8A] hover:text-[#F5F5F5]'
                  }`}
                  aria-label="Toggle Landscape Mode"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{isLandscape ? 'Wide' : 'Rotate'}</span>
                </button>
                <PWAInstallButton variant="compact" />
                {user ? (
                  <button
                    onClick={handleLogout}
                    title="Sign Out"
                    className="flex items-center gap-1.5 text-xs text-[#8A8A8A] hover:text-[#F5F5F5] bg-[#141414] border border-[#262626] px-2.5 py-1 rounded-[4px] font-mono transition-colors"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span className="truncate max-w-[80px]">{user.displayName || 'Account'}</span>
                  </button>
                ) : (
                  <button
                    onClick={handleLogin}
                    title="Sign In with Google"
                    className="flex items-center gap-1.5 text-xs text-white bg-[#FF4F00] hover:bg-[#E04600] px-3 py-1 rounded-[4px] font-mono font-medium transition-colors cursor-pointer"
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    <span>Login</span>
                  </button>
                )}
                <button
                  onClick={() => setCurrentScreen('settings')}
                  className="text-[#8A8A8A] hover:text-[#F5F5F5] p-1 transition-colors"
                  aria-label="Settings"
                >
                  <Settings className="w-5 h-5" />
                </button>
              </div>
            </header>

            <div className="my-auto landscape:grid landscape:grid-cols-2 landscape:gap-5 landscape:items-start space-y-6 landscape:space-y-0">
              <div className="space-y-4">
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-[11px] font-mono uppercase tracking-widest text-[#8A8A8A]">New Session</p>
                    {/* Feature 3: Adaptive Pomodoro target selector */}
                    <div className="flex items-center gap-1">
                      <span className="text-[10px] font-mono text-[#525252]">Goal:</span>
                      {[25, 45, 60].map((mins) => (
                        <button
                          key={mins}
                          onClick={() => setPomodoroTarget(mins)}
                          className={`text-[10px] font-mono px-1.5 py-0.5 rounded-[2px] border transition-colors ${
                            pomodoroTarget === mins
                              ? 'bg-[#FF4F00] border-[#FF4F00] text-white font-bold'
                              : 'bg-[#141414] border-[#262626] text-[#8A8A8A]'
                          }`}
                        >
                          {mins}m
                        </button>
                      ))}
                    </div>
                  </div>

                  <h1 className="text-2xl landscape:text-xl font-bold tracking-tight text-[#F5F5F5] mb-4 landscape:mb-3">
                    Define your objective.
                  </h1>

                  <label htmlFor="session-input" className="block text-xs font-medium text-[#8A8A8A] uppercase tracking-wider mb-2">
                    Name your session
                  </label>
                  <input
                    id="session-input"
                    type="text"
                    value={sessionName}
                    onChange={(e) => setSessionName(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleStartSession()}
                    placeholder="e.g. Physics — Chapter 3"
                    maxLength={50}
                    className="w-full bg-[#141414] border border-[#262626] focus:border-[#FF4F00] focus:outline-none text-[#F5F5F5] px-4 py-3.5 landscape:py-2.5 text-sm rounded-[4px] transition-colors"
                  />
                </div>

                <div className="hidden landscape:block pt-1">
                  <button
                    onClick={handleStartSession}
                    className="w-full bg-[#FF4F00] hover:bg-[#E04600] active:scale-[0.99] text-white font-bold text-sm tracking-widest uppercase py-3.5 rounded-[4px] flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <Play className="w-4 h-4 fill-current" />
                    <span>START</span>
                  </button>
                </div>
              </div>

              {/* Quick presets */}
              <div>
                <span className="block text-[11px] font-mono uppercase tracking-wider text-[#525252] mb-2">Presets</span>
                <div className="flex flex-wrap gap-2">
                  {[
                    'Bangla',
                    'English',
                    'Teacher',
                    'Higher Math',
                    'Physics',
                    'Chemistry',
                    'Biology',
                    'ICT',
                    'Self Study',
                    'Online class',
                    'Work (BAAYAN)',
                    'Work (NIVANTO)'
                  ].map((preset) => (
                    <button
                      key={preset}
                      onClick={() => setSessionName(preset)}
                      className="text-xs bg-[#141414] hover:bg-[#1C1C1C] border border-[#262626] hover:border-[#8A8A8A] text-[#8A8A8A] hover:text-[#F5F5F5] px-3 py-1.5 rounded-[4px] transition-colors"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="pt-8 pb-4 landscape:hidden">
              <button
                onClick={handleStartSession}
                className="w-full bg-[#FF4F00] hover:bg-[#E04600] active:scale-[0.99] text-white font-bold text-sm tracking-widest uppercase py-4 rounded-[4px] flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <Play className="w-4 h-4 fill-current" />
                <span>START</span>
              </button>
            </div>
          </div>
        )}

        {/* =========================================================
             SCREEN 2 & 3: ACTIVE TIMER & AUTO-PAUSED SCREEN
        ========================================================== */}
        {(currentScreen === 'active' || currentScreen === 'paused') && (
          <div className="flex-1 min-h-0 flex flex-col justify-between p-6 landscape:p-4 relative overflow-y-auto">
            <header className="flex items-center justify-between h-12 landscape:h-10 border-b border-[#262626] pb-3 landscape:pb-2 shrink-0 gap-2">
              <div className="text-xs text-[#8A8A8A] font-mono truncate max-w-[140px] sm:max-w-[260px] landscape:max-w-[280px]">
                {sessionName || 'Untitled Session'}
              </div>
              <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                <button
                  onClick={() => {
                    const nextLandscape = !isLandscape;
                    toggleLandscape();
                    showToast(nextLandscape ? 'Landscape Mode' : 'Portrait / Auto Mode');
                  }}
                  title={isLandscape ? 'Switch to Portrait / Auto' : 'Switch to Landscape Mode'}
                  className={`p-1 rounded-[4px] border transition-colors cursor-pointer ${
                    orientationPreference === 'landscape'
                      ? 'bg-[#FF4F00] border-[#FF4F00] text-white'
                      : 'bg-[#141414] border-[#262626] text-[#8A8A8A] hover:text-[#F5F5F5]'
                  }`}
                  aria-label="Toggle Landscape Mode"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                </button>
                <span className="text-[10px] font-mono text-[#8A8A8A]">
                  Break: {formatHHMMSS(breakDurationSeconds)}
                </span>
                {currentScreen === 'active' ? (
                  <div className="inline-flex items-center gap-1.5 px-2 py-1 bg-[#141414] border border-[#FF4F00] text-[11px] font-mono text-[#F5F5F5] rounded-[4px]">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#FF4F00] animate-pulse"></span>
                    Studying ✅
                  </div>
                ) : (
                  <div className="inline-flex items-center gap-1.5 px-2 py-1 bg-[#141414] border border-[#262626] text-[11px] font-mono text-[#8A8A8A] rounded-[4px]">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#8A8A8A]"></span>
                    Away ⏸️
                  </div>
                )}
              </div>
            </header>

            <div className="flex-1 min-h-0 flex flex-col justify-between landscape:flex-row landscape:items-stretch landscape:gap-4 landscape:pt-3">
              <div className="flex flex-col items-center justify-center my-auto landscape:my-0 landscape:flex-1 landscape:items-start">
                <div
                  className={`font-mono text-6xl sm:text-7xl landscape:text-5xl md:landscape:text-6xl font-bold tracking-tighter tabular-nums mb-3 landscape:mb-2 transition-opacity ${
                    currentScreen === 'paused'
                      ? 'text-[#525252] opacity-50'
                      : aiReady && !cameraError && !aiError && !faceDetected
                      ? 'text-[#8A8A8A]'
                      : 'text-[#F5F5F5]'
                  }`}
                >
                  {formatHHMMSS(elapsedSeconds)}
                </div>

                {currentScreen === 'active' ? (
                  <p className="text-xs text-[#8A8A8A] font-mono tracking-wider text-center landscape:text-left">
                    {cameraError || aiError
                      ? 'Camera Unavailable · Manual mode'
                      : !aiReady
                      ? 'Initializing AI Presence Sensor...'
                      : faceDetected
                      ? 'Presence Confirmed · Timer Running'
                      : awayCountdown !== null
                      ? `Not detected · Stopping in ${awayCountdown}s`
                      : 'Checking camera for presence...'}
                  </p>
                ) : (
                  <p className="text-xs font-mono text-[#FF4F00] font-medium tracking-wider text-center landscape:text-left">
                    {pauseReason === 'auto'
                      ? returnCountdown !== null
                        ? `Stay in camera: Resuming in ${returnCountdown}s...`
                        : 'Step in front of camera for 5s to resume'
                      : 'Paused manually'}
                  </p>
                )}
              </div>

              <div className="landscape:w-52 sm:landscape:w-64 shrink-0 flex flex-col justify-between landscape:items-end landscape:gap-2">
                {currentScreen === 'active' ? (
                  <div className="space-y-3 landscape:space-y-2 pb-8 landscape:pb-0 w-full">
                    <div className="grid grid-cols-2 gap-3 landscape:gap-2">
                      <button
                        onClick={handlePauseToggle}
                        className="bg-[#141414] hover:bg-[#1C1C1C] border border-[#262626] text-[#F5F5F5] font-medium text-xs tracking-wider uppercase py-3.5 landscape:py-2.5 rounded-[4px] flex items-center justify-center gap-2 transition-colors"
                      >
                        <Pause className="w-3.5 h-3.5" />
                        <span>Pause</span>
                      </button>
                      <button
                        onClick={handleStopSession}
                        className="bg-[#141414] hover:bg-[#1C1C1C] border border-[#3A2222] hover:border-[#FF4F00] text-[#F5F5F5] font-medium text-xs tracking-wider uppercase py-3.5 landscape:py-2.5 rounded-[4px] flex items-center justify-center gap-2 transition-colors"
                      >
                        <Square className="w-3.5 h-3.5 text-[#FF4F00]" />
                        <span>Stop</span>
                      </button>
                    </div>

                    <div className="text-center landscape:text-right pt-2 landscape:pt-0">
                      <button
                        onClick={handleAutoPause}
                        className="text-[11px] text-[#525252] hover:text-[#8A8A8A] underline underline-offset-4 transition-colors"
                      >
                        Simulate AI Desk Departure ({awayTimeout}s timeout)
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3 landscape:space-y-2 pb-8 landscape:pb-0 w-full">
                    <button
                      onClick={handlePauseToggle}
                      className="w-full bg-[#FF4F00] hover:bg-[#E04600] active:scale-[0.99] text-white font-bold text-sm landscape:text-xs tracking-widest uppercase py-4 landscape:py-3 rounded-[4px] flex items-center justify-center gap-2 transition-colors cursor-pointer"
                    >
                      <Play className="w-4 h-4 fill-current" />
                      <span>RESUME SESSION</span>
                    </button>
                    <button
                      onClick={handleStopSession}
                      className="w-full bg-[#141414] hover:bg-[#1C1C1C] border border-[#3A2222] text-[#F5F5F5] font-medium text-xs tracking-wider uppercase py-3.5 landscape:py-2.5 rounded-[4px] flex items-center justify-center gap-2 transition-colors"
                    >
                      <Square className="w-3.5 h-3.5 text-[#FF4F00]" />
                      <span>Stop Session</span>
                    </button>
                  </div>
                )}

                {/* Live Camera Feed Preview (Bottom-Right Corner) */}
                <div
                  className={`absolute bottom-6 right-6 landscape:relative landscape:bottom-auto landscape:right-auto landscape:self-end w-28 h-20 landscape:w-36 landscape:h-24 bg-[#141414] rounded-[4px] overflow-hidden flex flex-col justify-between z-20 transition-opacity shrink-0 ${
                    currentScreen === 'paused'
                      ? 'border border-[#262626] opacity-80'
                      : faceDetected
                      ? 'border border-[#FF4F00]'
                      : 'border border-[#525252]'
                  }`}
                >
                  <button
                    onClick={toggleFacingMode}
                    title="Switch Camera (Front/Back)"
                    className="absolute top-1 right-1 bg-[#0D0D0D]/90 hover:bg-[#FF4F00] text-[#F5F5F5] p-1 rounded-[2px] border border-[#262626] transition-colors z-10 cursor-pointer"
                  >
                    <SwitchCamera className="w-3 h-3" />
                  </button>
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    className={`w-full h-full object-cover ${facingMode === 'user' ? 'scale-x-[-1]' : ''} ${cameraError ? 'hidden' : ''}`}
                  />
                  {cameraError && (
                    <div className="w-full h-full flex flex-col items-center justify-center p-1 text-center bg-[#141414]">
                      <Video className="w-4 h-4 text-[#8A8A8A] mb-1" />
                      <span className="text-[8px] font-mono text-[#8A8A8A]">NO CAMERA</span>
                    </div>
                  )}
                  <div className="absolute top-1 left-1 bg-[#0D0D0D]/85 px-1 py-0.5 rounded-[2px] text-[8px] font-mono flex items-center gap-1 border border-[#262626]">
                    <span
                      className={`w-1 h-1 rounded-full ${
                        currentScreen === 'paused'
                          ? 'bg-[#8A8A8A]'
                          : faceDetected
                          ? 'bg-[#FF4F00]'
                          : 'bg-[#525252]'
                      }`}
                    ></span>
                    <span className={currentScreen === 'paused' ? 'text-[#8A8A8A]' : 'text-[#F5F5F5]'}>
                      {currentScreen === 'paused' ? (returnCountdown !== null ? `${returnCountdown}s` : 'AWAY') : faceDetected ? 'CAM' : 'SCAN'}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* =========================================================
             SCREEN 4: SESSION END SCREEN
        ========================================================== */}
        {currentScreen === 'end' && (
          <div className="flex-1 min-h-0 flex flex-col justify-between p-6 landscape:p-4 overflow-y-auto">
            <header className="flex items-center justify-between h-12 landscape:h-10 border-b border-[#262626] pb-3 landscape:pb-2 mb-4 landscape:mb-3 shrink-0">
              <div className="flex items-center gap-2">
                <div className="w-2.5 h-2.5 bg-[#FF4F00]"></div>
                <span className="font-bold text-lg tracking-tight text-[#F5F5F5] font-mono">Flow</span>
              </div>
            </header>

            <div className="my-auto landscape:grid landscape:grid-cols-2 landscape:gap-6 landscape:items-center space-y-6 landscape:space-y-0">
              <div>
                <p className="text-[11px] font-mono uppercase tracking-widest text-[#8A8A8A] mb-1">Session Complete</p>
                <h1 className="text-2xl landscape:text-xl font-bold tracking-tight text-[#F5F5F5] mb-6 landscape:mb-3">
                  Good work.
                </h1>

                {/* Summary Card */}
                <div className="bg-[#141414] border border-[#262626] p-5 landscape:p-4 rounded-[4px] space-y-4 landscape:space-y-3">
                  <div className="border-b border-[#262626] pb-3">
                    <span className="block text-[10px] font-mono uppercase tracking-wider text-[#8A8A8A] mb-1">Session Title</span>
                    <p className="text-base font-semibold text-[#F5F5F5] truncate">
                      {lastCompletedSession?.name || sessionName}
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-4 border-b border-[#262626] pb-3">
                    <div>
                      <span className="block text-[10px] font-mono uppercase tracking-wider text-[#8A8A8A] mb-1">Total Duration</span>
                      <p className="font-mono text-base font-semibold text-[#F5F5F5]">
                        {formatHHMMSS(lastCompletedSession?.durationSeconds ?? elapsedSeconds)}
                      </p>
                    </div>
                    <div>
                      <span className="block text-[10px] font-mono uppercase tracking-wider text-[#8A8A8A] mb-1">Break Time</span>
                      <p className="font-mono text-base font-semibold text-[#FF4F00]">
                        {formatHHMMSS(lastCompletedSession?.breakDurationSeconds ?? breakDurationSeconds)}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-4 border-b border-[#262626] pb-3">
                    <div>
                      <span className="block text-[10px] font-mono uppercase tracking-wider text-[#8A8A8A] mb-1">Date</span>
                      <p className="text-xs font-mono text-[#F5F5F5]">
                        {lastCompletedSession?.date ? formatShortDate(lastCompletedSession.date) : 'Today'}
                      </p>
                    </div>
                    <div>
                      <span className="block text-[10px] font-mono uppercase tracking-wider text-[#8A8A8A] mb-1">Pauses</span>
                      <p className="text-xs font-mono text-[#F5F5F5]">
                        {lastCompletedSession?.pauses ?? pauseCount}
                      </p>
                    </div>
                  </div>

                  {/* Feature 5: Focus Timeline & Distraction Heatmap Bar */}
                  <div>
                    <span className="block text-[10px] font-mono uppercase tracking-wider text-[#8A8A8A] mb-1.5">Focus Timeline Heatmap</span>
                    <div className="w-full h-3 bg-[#0D0D0D] border border-[#262626] flex overflow-hidden rounded-[2px]">
                      <div
                        className="h-full bg-[#FF4F00]"
                        style={{
                          width: `${Math.max(
                            15,
                            Math.min(
                              85,
                              100 -
                                ((lastCompletedSession?.breakDurationSeconds ?? breakDurationSeconds) /
                                  Math.max(1, (lastCompletedSession?.durationSeconds ?? elapsedSeconds) + 1)) *
                                  100
                            )
                          )}%`,
                        }}
                        title="Study Blocks"
                      ></div>
                      <div
                        className="h-full bg-[#525252]"
                        style={{ flex: 1 }}
                        title="Break / Pause Intervals"
                      ></div>
                    </div>
                    <div className="flex justify-between text-[9px] font-mono text-[#8A8A8A] mt-1">
                      <span>■ Deep Focus</span>
                      <span>■ Breaks/Pauses</span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="space-y-3 pt-2 landscape:pt-0">
                <button
                  onClick={() => handleExportCSV(lastCompletedSession || undefined)}
                  className="w-full bg-[#141414] hover:bg-[#1C1C1C] border border-[#262626] text-[#F5F5F5] font-medium text-xs tracking-wider uppercase py-3.5 rounded-[4px] flex items-center justify-center gap-2 transition-colors"
                >
                  <Download className="w-4 h-4 text-[#FF4F00]" />
                  <span>Export CSV</span>
                </button>
                <button
                  onClick={() => {
                    setSessionName('');
                    setElapsedSeconds(0);
                    setBreakDurationSeconds(0);
                    setPauseCount(0);
                    setCurrentScreen('home');
                  }}
                  className="w-full bg-[#FF4F00] hover:bg-[#E04600] active:scale-[0.99] text-white font-bold text-sm tracking-widest uppercase py-4 rounded-[4px] flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <span>Back to Home</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* =========================================================
             SCREEN 5: STATS SCREEN
        ========================================================== */}
        {currentScreen === 'stats' && (
          <div className="flex-1 min-h-0 flex flex-col p-6 landscape:p-4 pb-20 landscape:pb-4 overflow-y-auto">
            <header className="flex items-center justify-between h-12 landscape:h-10 border-b border-[#262626] pb-3 landscape:pb-2 mb-6 landscape:mb-4 shrink-0">
              <div className="flex items-center gap-2">
                <div className="w-2.5 h-2.5 bg-[#FF4F00]"></div>
                <span className="font-bold text-lg tracking-tight text-[#F5F5F5] font-mono">Stats</span>
              </div>
              <button
                onClick={() => handleExportCSV()}
                className="text-xs text-[#8A8A8A] hover:text-[#F5F5F5] flex items-center gap-1 font-mono transition-colors"
              >
                <Download className="w-3.5 h-3.5 text-[#FF4F00]" />
                <span>Export All</span>
              </button>
            </header>

            <div className="landscape:grid landscape:grid-cols-12 landscape:gap-5 flex-1">
              {/* Totals Hero Card */}
              <div className="bg-[#141414] border border-[#262626] p-5 rounded-[4px] mb-6 landscape:mb-0 landscape:col-span-5 landscape:self-start">
                <span className="block text-[11px] font-mono uppercase tracking-widest text-[#8A8A8A] mb-1">Today's Total Time</span>
                <div className="font-mono text-4xl sm:text-5xl landscape:text-4xl font-bold tracking-tight text-[#F5F5F5] mb-4">
                  {formatHoursMinutes(todaySeconds)}
                </div>
                <div className="flex items-center justify-between pt-3 border-t border-[#262626] text-xs">
                  <span className="font-mono text-[#8A8A8A] uppercase tracking-wider">All-Time Invested</span>
                  <span className="font-mono font-semibold text-[#FF4F00]">{formatHoursMinutes(allTimeSeconds)}</span>
                </div>
              </div>

              {/* Session History List / Table */}
              <div className="landscape:col-span-7 flex flex-col">
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-xs font-mono uppercase tracking-widest text-[#8A8A8A]">Session History</h2>
                  <span className="text-[11px] font-mono text-[#525252]">{sessions.length} recorded</span>
                </div>

                <div className="flex-1 border border-[#262626] bg-[#141414] rounded-[4px] overflow-hidden flex flex-col">
                  <div className="grid grid-cols-12 gap-2 px-3 py-2.5 border-b border-[#262626] bg-[#0D0D0D] text-[10px] font-mono uppercase tracking-wider text-[#8A8A8A]">
                    <div className="col-span-5">Name</div>
                    <div className="col-span-3">Date</div>
                    <div className="col-span-4 text-right">Study / Break</div>
                  </div>

                  <div className="divide-y divide-[#262626] overflow-y-auto max-h-[300px] landscape:max-h-[210px]">
                    {sessions.length === 0 ? (
                      <div className="p-8 text-center text-xs text-[#525252]">
                        No study sessions recorded yet.
                      </div>
                    ) : (
                      sessions.map((s) => (
                        <div key={s.id} className="grid grid-cols-12 gap-2 px-3 py-3 items-center text-xs hover:bg-[#1C1C1C] transition-colors">
                          <div className="col-span-5 font-medium text-[#F5F5F5] truncate" title={s.name}>
                            {s.name}
                          </div>
                          <div className="col-span-3 text-[#8A8A8A] font-mono text-[10px]">
                            {formatShortDate(s.date)}
                          </div>
                          <div className="col-span-4 text-right font-mono text-[#F5F5F5] text-[10px]">
                            <div>{formatHoursMinutes(s.durationSeconds)}</div>
                            <div className="text-[#FF4F00]">Brk: {Math.round(s.breakDurationSeconds / 60)}m</div>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* =========================================================
             SCREEN 6: SETTINGS SCREEN
        ========================================================== */}
        {currentScreen === 'settings' && (
          <div className="flex-1 min-h-0 flex flex-col p-6 landscape:p-4 pb-20 landscape:pb-4 overflow-y-auto">
            <header className="flex items-center justify-between h-12 landscape:h-10 border-b border-[#262626] pb-3 landscape:pb-2 mb-6 landscape:mb-4 shrink-0">
              <div className="flex items-center gap-3">
                <button
                  onClick={() => setCurrentScreen('home')}
                  className="text-[#8A8A8A] hover:text-[#F5F5F5] p-1 transition-colors"
                  aria-label="Back"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <span className="font-bold text-lg tracking-tight text-[#F5F5F5] font-mono">Settings</span>
              </div>
            </header>

            <div className="space-y-6 landscape:space-y-0 landscape:grid landscape:grid-cols-2 landscape:gap-4">
              <div className="bg-[#141414] border border-[#262626] p-5 rounded-[4px]">
                <h3 className="text-xs font-mono uppercase tracking-widest text-[#8A8A8A] mb-2">Firebase Account</h3>
                {user ? (
                  <div className="space-y-3">
                    <p className="text-xs text-[#F5F5F5] font-mono">Signed in as: <span className="text-[#FF4F00]">{user.email}</span></p>
                    <button
                      onClick={handleLogout}
                      className="bg-[#0D0D0D] hover:bg-[#1C1C1C] border border-[#262626] text-[#F5F5F5] px-4 py-2 text-xs font-mono rounded-[4px] transition-colors"
                    >
                      Sign Out
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <p className="text-xs text-[#8A8A8A] mb-2">Sign in with Google to sync your study blocks across all your devices.</p>
                    <button
                      onClick={handleLogin}
                      className="bg-[#FF4F00] hover:bg-[#E04600] text-white px-4 py-2.5 text-xs font-mono font-medium rounded-[4px] flex items-center gap-2 transition-colors cursor-pointer"
                    >
                      <LogIn className="w-4 h-4" />
                      <span>Sign In with Google</span>
                    </button>
                  </div>
                )}
              </div>

              <div className="bg-[#141414] border border-[#262626] p-5 rounded-[4px]">
                <h3 className="text-xs font-mono uppercase tracking-widest text-[#8A8A8A] mb-2">AI Presence Sensor</h3>
                <label className="block text-sm font-medium text-[#F5F5F5] mb-1">
                  Away Timeout
                </label>
                <p className="text-xs text-[#8A8A8A] mb-4">
                  Duration of inactivity before automatically pausing your active study block.
                </p>

                {/* Segmented Control / 3 Flat Toggle Buttons (5s / 10s / 30s) */}
                <div className="grid grid-cols-3 gap-2">
                  {[5, 10, 30].map((sec) => (
                    <button
                      key={sec}
                      onClick={() => {
                        setAwayTimeout(sec);
                        localStorage.setItem(TIMEOUT_KEY, String(sec));
                        showToast(`Away timeout set to ${sec}s`);
                      }}
                      className={`py-3 text-xs font-mono uppercase tracking-wider rounded-[4px] border transition-colors ${
                        awayTimeout === sec
                          ? 'bg-[#FF4F00] border-[#FF4F00] text-white font-bold'
                          : 'bg-[#0D0D0D] border-[#262626] text-[#8A8A8A] hover:text-[#F5F5F5]'
                      }`}
                    >
                      {sec} Seconds
                    </button>
                  ))}
                </div>
              </div>

              <div className="bg-[#141414] border border-[#262626] p-5 rounded-[4px] landscape:col-span-2">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-xs font-mono uppercase tracking-widest text-[#8A8A8A]">Display &amp; App</h3>
                  <span className={`text-[10px] font-mono flex items-center gap-1 ${isAwakeActive ? 'text-[#FF4F00]' : 'text-[#8A8A8A]'}`}>
                    <Sun className="w-3 h-3" />
                    {isAwakeActive ? 'Wake Lock Active' : 'Standby'}
                  </span>
                </div>

                <div className="pb-4 mb-4 border-b border-[#262626]">
                  <div className="text-sm font-medium text-[#F5F5F5] mb-1">Screen Orientation</div>
                  <p className="text-xs text-[#8A8A8A] mb-3">
                    Follows your device rotation automatically, or lock to Landscape / Portrait.
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    {(['auto', 'landscape', 'portrait'] as OrientationPreference[]).map((mode) => (
                      <button
                        key={mode}
                        onClick={() => {
                          setOrientationPreference(mode);
                          showToast(`Orientation: ${mode.toUpperCase()}`);
                        }}
                        className={`py-2.5 text-xs font-mono uppercase tracking-wider rounded-[4px] border transition-colors cursor-pointer ${
                          orientationPreference === mode
                            ? 'bg-[#FF4F00] border-[#FF4F00] text-white font-bold'
                            : 'bg-[#0D0D0D] border-[#262626] text-[#8A8A8A] hover:text-[#F5F5F5]'
                        }`}
                      >
                        {mode}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-4 py-1">
                  <div>
                    <div className="text-sm font-medium text-[#F5F5F5]">Keep Screen Awake</div>
                    <p className="text-xs text-[#8A8A8A]">Prevents your phone screen from sleeping while Flow is open.</p>
                  </div>
                  <button
                    onClick={() => {
                      const next = !keepScreenAwake;
                      setKeepScreenAwake(next);
                      localStorage.setItem(WAKELOCK_KEY, String(next));
                      showToast(next ? 'Screen Wake Lock enabled' : 'Screen Wake Lock disabled');
                    }}
                    className={`px-3 py-1.5 text-xs font-mono uppercase rounded-[4px] border shrink-0 transition-colors cursor-pointer ${
                      keepScreenAwake
                        ? 'bg-[#FF4F00] border-[#FF4F00] text-white font-bold'
                        : 'bg-[#0D0D0D] border-[#262626] text-[#8A8A8A]'
                    }`}
                  >
                    {keepScreenAwake ? 'ON' : 'OFF'}
                  </button>
                </div>

                <div className="mt-4 pt-4 border-t border-[#262626] empty:hidden">
                  <PWAInstallButton variant="full" />
                </div>
              </div>
            </div>
          </div>
        )}

        {/* =========================================================
             BOTTOM NAVIGATION BAR (3 items: Timer, Stats, Settings)
        ========================================================== */}
        {currentScreen !== 'active' && currentScreen !== 'paused' && (
          <nav className="h-16 landscape:h-12 bg-[#0D0D0D] border-t border-[#262626] grid grid-cols-3 shrink-0 z-30">
            <button
              onClick={() => setCurrentScreen('home')}
              className={`flex flex-col landscape:flex-row items-center justify-center gap-1 landscape:gap-2 transition-colors ${
                currentScreen === 'home' ? 'text-[#FF4F00]' : 'text-[#8A8A8A] hover:text-[#F5F5F5]'
              }`}
            >
              <Timer className="w-5 h-5 landscape:w-4 landscape:h-4 stroke-[1.75]" />
              <span className="text-[10px] font-mono uppercase tracking-wider">Timer</span>
            </button>

            <button
              onClick={() => setCurrentScreen('stats')}
              className={`flex flex-col landscape:flex-row items-center justify-center gap-1 landscape:gap-2 border-x border-[#262626] transition-colors ${
                currentScreen === 'stats' ? 'text-[#FF4F00]' : 'text-[#8A8A8A] hover:text-[#F5F5F5]'
              }`}
            >
              <BarChart3 className="w-5 h-5 landscape:w-4 landscape:h-4 stroke-[1.75]" />
              <span className="text-[10px] font-mono uppercase tracking-wider">Stats</span>
            </button>

            <button
              onClick={() => setCurrentScreen('settings')}
              className={`flex flex-col landscape:flex-row items-center justify-center gap-1 landscape:gap-2 transition-colors ${
                currentScreen === 'settings' ? 'text-[#FF4F00]' : 'text-[#8A8A8A] hover:text-[#F5F5F5]'
              }`}
            >
              <Settings className="w-5 h-5 landscape:w-4 landscape:h-4 stroke-[1.75]" />
              <span className="text-[10px] font-mono uppercase tracking-wider">Settings</span>
            </button>
          </nav>
        )}
      </div>
    </div>
  );
}
