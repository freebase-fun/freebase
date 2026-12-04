import { useCallback, useEffect, useRef, useState } from "react";

export type MicPhase = "idle" | "requesting" | "recording" | "recorded";

export interface MicRecorderState {
  phase: MicPhase;
  seconds: number;
  audioBlob: Blob | null;
  audioUrl: string | null;
  error: string | null;
  /** Live amplitude snapshot (0–1) for current frame. Length = LIVE_BARS. */
  amplitudes: number[];
  /** Accumulated peak-amplitude history captured during recording (~16 samples/sec). */
  waveformHistory: number[];
}

export interface MicRecorderActions {
  start: () => void;
  stop: () => void;
  discard: () => void;
}

const LIVE_BARS = 48;
const ANALYSER_FFT = 256;
const HISTORY_INTERVAL_MS = 60;

/** Map a getUserMedia DOMException to an actionable, human-readable message. */
function micErrorMessage(err: unknown): string {
  const name = err instanceof DOMException ? err.name : "";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Microphone blocked. Click the camera/lock icon in your address bar to allow access, then try again.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "No microphone found. Connect a mic and try again.";
    case "NotReadableError":
      return "Your microphone is in use by another app. Close it and try again.";
    default:
      return "Could not access microphone. Please check permissions.";
  }
}

export function useMicRecorder(): [MicRecorderState, MicRecorderActions] {
  const [phase, setPhase] = useState<MicPhase>("idle");
  const [seconds, setSeconds] = useState(0);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [amplitudes, setAmplitudes] = useState<number[]>([]);
  const [waveformHistory, setWaveformHistory] = useState<number[]>([]);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef(0);
  const historyTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const historyRef = useRef<number[]>([]);

  const cleanupStream = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (historyTimerRef.current) {
      clearInterval(historyTimerRef.current);
      historyTimerRef.current = null;
    }
    cancelAnimationFrame(rafRef.current);
    recorderRef.current = null;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current && audioCtxRef.current.state !== "closed") {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    analyserRef.current = null;
  }, []);

  useEffect(() => () => { cleanupStream(); }, [cleanupStream]);

  const samplePeak = useCallback((): number => {
    const analyser = analyserRef.current;
    if (!analyser) return 0;
    const data = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteTimeDomainData(data);
    let peak = 0;
    for (let i = 0; i < data.length; i++) {
      const v = Math.abs(data[i] - 128) / 128;
      if (v > peak) peak = v;
    }
    return Math.min(1, peak * 1.6 + 0.04);
  }, []);

  const pumpAmplitudes = useCallback(() => {
    const analyser = analyserRef.current;
    if (!analyser) return;
    const data = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(data);

    const bucketSize = Math.floor(data.length / LIVE_BARS);
    const bars: number[] = [];
    for (let i = 0; i < LIVE_BARS; i++) {
      let sum = 0;
      for (let j = 0; j < bucketSize; j++) {
        sum += data[i * bucketSize + j];
      }
      bars.push(Math.min(1, (sum / bucketSize / 255) * 1.8 + 0.08));
    }
    setAmplitudes(bars);
    rafRef.current = requestAnimationFrame(pumpAmplitudes);
  }, []);

  const start = useCallback(async () => {
    setError(null);
    setPhase("requesting");

    if (!navigator.mediaDevices?.getUserMedia) {
      setPhase("idle");
      setError(
        window.isSecureContext === false
          ? "Microphone needs a secure (https) connection."
          : "Recording is not supported in this browser.",
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const ctx = new AudioContext();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = ANALYSER_FFT;
      analyser.smoothingTimeConstant = 0.3;
      source.connect(analyser);
      analyserRef.current = analyser;

      const recorder = new MediaRecorder(stream);
      recorderRef.current = recorder;
      chunksRef.current = [];
      historyRef.current = [];
      setWaveformHistory([]);

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };

      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: "audio/webm" });
        const url = URL.createObjectURL(blob);
        setAudioBlob(blob);
        setAudioUrl(url);
        setWaveformHistory([...historyRef.current]);
        setPhase("recorded");
        cleanupStream();
      };

      setSeconds(0);
      timerRef.current = setInterval(() => setSeconds((s) => s + 1), 1000);

      historyTimerRef.current = setInterval(() => {
        const peak = samplePeak();
        historyRef.current.push(peak);
        setWaveformHistory([...historyRef.current]);
      }, HISTORY_INTERVAL_MS);

      recorder.start();
      rafRef.current = requestAnimationFrame(pumpAmplitudes);
      setPhase("recording");
    } catch (err) {
      cleanupStream();
      setPhase("idle");
      setError(micErrorMessage(err));
    }
  }, [cleanupStream, pumpAmplitudes, samplePeak]);

  const stop = useCallback(() => {
    if (recorderRef.current?.state === "recording") {
      recorderRef.current.stop();
    }
  }, []);

  const discard = useCallback(() => {
    cleanupStream();
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioBlob(null);
    setAudioUrl(null);
    setPhase("idle");
    setSeconds(0);
    setAmplitudes([]);
    setWaveformHistory([]);
    setError(null);
    chunksRef.current = [];
    historyRef.current = [];
  }, [cleanupStream, audioUrl]);

  return [
    { phase, seconds, audioBlob, audioUrl, error, amplitudes, waveformHistory },
    { start, stop, discard },
  ];
}
