import { useCallback, useEffect, useRef, useState } from "react";
import styles from "./WaveformCanvas.module.css";

export interface WaveformCanvasProps {
  mode?: "static" | "recording" | "playback";

  /** Amplitude values (0–1). In recording mode this is the growing history; in playback it's the full recording. */
  amplitudes?: number[];
  /** Fallback bar count when no amplitudes provided */
  bars?: number;

  /** 0–1 progress through the waveform (playback cursor position) */
  progress?: number;
  height?: number;

  color?: string;
  activeColor?: string;
  cursorColor?: string;

  /** Called when user scrubs to a new position (0–1). Enables interactive scrub handle. */
  onScrub?: (progress: number) => void;
}

const BAR_WIDTH = 2.5;
const BAR_GAP = 1.5;
const BAR_STEP = BAR_WIDTH + BAR_GAP;
const MIN_BAR_HEIGHT = 2;
const HANDLE_RADIUS = 5;
const HANDLE_STROKE = 1.5;

function resolveColor(raw: string, el: HTMLElement): string {
  if (!raw.startsWith("var(")) return raw;
  return (
    getComputedStyle(el)
      .getPropertyValue(raw.replace(/^var\(/, "").replace(/\)$/, ""))
      .trim() || "#888"
  );
}

function resample(src: number[], targetCount: number): number[] {
  if (src.length === 0) return new Array(targetCount).fill(0);
  if (src.length <= targetCount) {
    const out = [...src];
    while (out.length < targetCount) out.push(0);
    return out;
  }
  const ratio = src.length / targetCount;
  const out: number[] = [];
  for (let i = 0; i < targetCount; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(Math.floor((i + 1) * ratio), src.length);
    let peak = 0;
    for (let j = start; j < end; j++) {
      if (src[j] > peak) peak = src[j];
    }
    out.push(peak);
  }
  return out;
}

function generateBars(count: number): number[] {
  const result: number[] = [];
  for (let i = 0; i < count; i++) {
    result.push(0.15 + Math.random() * 0.85);
  }
  return result;
}

export function WaveformCanvas({
  mode = "static",
  amplitudes,
  bars = 60,
  progress = 0,
  height = 48,
  color = "var(--border-default)",
  activeColor = "var(--semantic-primary)",
  cursorColor,
  onScrub,
}: WaveformCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const fallbackRef = useRef<number[] | null>(null);
  const draggingRef = useRef(false);
  const rafRef = useRef(0);
  const [hoverProgress, setHoverProgress] = useState<number | null>(null);

  if (!fallbackRef.current && !amplitudes) {
    fallbackRef.current = generateBars(bars);
  }

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    ctx.scale(dpr, dpr);

    const w = rect.width;
    const h = rect.height;
    const clampedProgress = Math.max(0, Math.min(1, progress));
    const cInactive = resolveColor(color, canvas);
    const cActive = resolveColor(activeColor, canvas);
    const cCursor = cursorColor ? resolveColor(cursorColor, canvas) : cActive;

    ctx.clearRect(0, 0, w, h);

    if (mode === "recording") {
      drawRecording(ctx, w, h, amplitudes ?? [], cActive);
      return;
    }

    const maxBars = Math.floor(w / BAR_STEP);
    const data = amplitudes
      ? resample(amplitudes, maxBars)
      : resample(fallbackRef.current ?? [], maxBars);
    const count = data.length;
    if (count === 0) return;

    const totalWidth = count * BAR_STEP;
    const offsetX = (w - totalWidth) / 2;
    const activeIdx = Math.floor(clampedProgress * count);

    for (let i = 0; i < count; i++) {
      const amp = data[i];
      const barH = Math.max(MIN_BAR_HEIGHT, amp * h * 0.88);
      const x = offsetX + i * BAR_STEP;
      const y = (h - barH) / 2;
      ctx.fillStyle = i < activeIdx ? cActive : cInactive;
      ctx.beginPath();
      ctx.roundRect(x, y, BAR_WIDTH, barH, BAR_WIDTH / 2);
      ctx.fill();
    }

    if (mode === "playback") {
      drawPlayhead(ctx, w, h, clampedProgress, cCursor);

      if (
        hoverProgress !== null &&
        onScrub &&
        !draggingRef.current &&
        Math.abs(hoverProgress - clampedProgress) > 0.01
      ) {
        const hx = hoverProgress * w;
        ctx.save();
        ctx.strokeStyle = cCursor;
        ctx.globalAlpha = 0.25;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(hx, 4);
        ctx.lineTo(hx, h - 4);
        ctx.stroke();
        ctx.restore();
      }
    }
  }, [mode, progress, amplitudes, color, activeColor, cursorColor, hoverProgress, onScrub, bars]);

  useEffect(() => {
    const tick = () => {
      draw();
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [draw]);

  const progressFromEvent = useCallback(
    (e: React.MouseEvent | MouseEvent | React.TouchEvent | TouchEvent) => {
      const el = wrapperRef.current;
      if (!el) return 0;
      const rect = el.getBoundingClientRect();
      const clientX =
        "touches" in e
          ? (e as TouchEvent).touches[0]?.clientX ?? 0
          : (e as MouseEvent).clientX;
      return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    },
    [],
  );

  const handlePointerDown = useCallback(
    (e: React.MouseEvent) => {
      if (mode !== "playback" || !onScrub) return;
      e.preventDefault();
      draggingRef.current = true;
      onScrub(progressFromEvent(e));

      const onMove = (ev: MouseEvent) => {
        if (!draggingRef.current) return;
        onScrub(progressFromEvent(ev));
      };
      const onUp = () => {
        draggingRef.current = false;
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    },
    [mode, onScrub, progressFromEvent],
  );

  const handleTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (mode !== "playback" || !onScrub) return;
      draggingRef.current = true;
      onScrub(progressFromEvent(e));

      const onMove = (ev: TouchEvent) => {
        if (!draggingRef.current) return;
        onScrub(progressFromEvent(ev));
      };
      const onEnd = () => {
        draggingRef.current = false;
        document.removeEventListener("touchmove", onMove);
        document.removeEventListener("touchend", onEnd);
      };
      document.addEventListener("touchmove", onMove);
      document.addEventListener("touchend", onEnd);
    },
    [mode, onScrub, progressFromEvent],
  );

  const handleMouseMove = useCallback(
    (e: React.MouseEvent) => {
      if (mode !== "playback" || !onScrub) {
        setHoverProgress(null);
        return;
      }
      setHoverProgress(progressFromEvent(e));
    },
    [mode, onScrub, progressFromEvent],
  );

  const scrubbable = mode === "playback" && !!onScrub;

  return (
    <div
      ref={wrapperRef}
      className={`${styles.wrapper} ${scrubbable ? styles.scrubbable : ""}`}
      style={{ height }}
    >
      <canvas
        ref={canvasRef}
        className={styles.canvas}
        style={{ height }}
        onMouseDown={handlePointerDown}
        onTouchStart={handleTouchStart}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverProgress(null)}
      />
    </div>
  );
}

function drawRecording(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  history: number[],
  activeColor: string,
) {
  const maxVisible = Math.floor(w / BAR_STEP);
  const visible =
    history.length > maxVisible
      ? history.slice(history.length - maxVisible)
      : history;
  const count = visible.length;

  const startX = w - count * BAR_STEP;

  for (let i = 0; i < count; i++) {
    const amp = visible[i];
    const barH = Math.max(MIN_BAR_HEIGHT, amp * h * 0.88);
    const x = startX + i * BAR_STEP;
    const y = (h - barH) / 2;

    const distFromHead = count - 1 - i;
    const opacity = distFromHead < 3 ? 1 : Math.max(0.35, 1 - distFromHead * 0.003);

    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.fillStyle = activeColor;
    ctx.beginPath();
    ctx.roundRect(x, y, BAR_WIDTH, barH, BAR_WIDTH / 2);
    ctx.fill();
    ctx.restore();
  }

  if (count < maxVisible) {
    const emptyStart = 0;
    const emptyEnd = startX;
    const emptyCount = Math.floor((emptyEnd - emptyStart) / BAR_STEP);
    ctx.save();
    ctx.globalAlpha = 0.12;
    ctx.fillStyle = activeColor;
    for (let i = 0; i < emptyCount; i++) {
      const x = emptyStart + i * BAR_STEP;
      const y = (h - MIN_BAR_HEIGHT) / 2;
      ctx.beginPath();
      ctx.roundRect(x, y, BAR_WIDTH, MIN_BAR_HEIGHT, 1);
      ctx.fill();
    }
    ctx.restore();
  }
}

function drawPlayhead(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  progress: number,
  cursorColor: string,
) {
  if (progress <= 0) return;
  const cx = progress * w;

  ctx.save();
  ctx.strokeStyle = cursorColor;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(cx, 2);
  ctx.lineTo(cx, h - 2);
  ctx.stroke();

  ctx.fillStyle = cursorColor;
  ctx.beginPath();
  ctx.arc(cx, h / 2, HANDLE_RADIUS, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = "rgba(255,255,255,0.9)";
  ctx.lineWidth = HANDLE_STROKE;
  ctx.beginPath();
  ctx.arc(cx, h / 2, HANDLE_RADIUS, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}
