import React, { Component, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  HelpCircle,
  Pause,
  Play,
  RotateCcw,
  Target,
} from 'lucide-react';
import {
  CHART_SVG_HEIGHT,
  CHART_SVG_WIDTH,
  DEFAULT_PLOT_RECT,
  candleX,
  computeCandleShape,
  computePriceRange,
  formatPriceTick,
  priceToY,
} from '../lib/candleChartGeometry';
import type { CandleChartSpec, CandleDatum, ChartAnnotation } from '../types/foundation';

export interface CandleChartBlockProps {
  title?: string;
  caption?: string;
  description?: string;
  chart?: CandleChartSpec;
  className?: string;
}

const STEP_INTERVAL_MS = 2500;

function getReducedMotionPreference(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function isValidCandleList(candles: unknown): candles is CandleDatum[] {
  if (!Array.isArray(candles) || candles.length === 0) return false;
  return candles.every(
    (c) =>
      c &&
      typeof c === 'object' &&
      typeof c.o === 'number' &&
      Number.isFinite(c.o) &&
      typeof c.h === 'number' &&
      Number.isFinite(c.h) &&
      typeof c.l === 'number' &&
      Number.isFinite(c.l) &&
      typeof c.c === 'number' &&
      Number.isFinite(c.c)
  );
}

class CandleChartErrorBoundary extends Component<
  { className?: string; children: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { className?: string; children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <section
          className={`bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 ${this.props.className || ''}`.trim()}
        >
          <p className="text-sm text-[var(--text-muted)]">This chart can&apos;t be shown.</p>
        </section>
      );
    }
    return this.props.children;
  }
}

type ChallengeFeedback = 'right' | 'partly right' | 'not quite';

function CandleChartBlockInner({
  title,
  caption,
  description,
  chart,
  className = '',
}: CandleChartBlockProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hasAutoPlayedRef = useRef(false);

  const [prefersReducedMotion, setPrefersReducedMotion] = useState<boolean>(getReducedMotionPreference);

  const validCandles = isValidCandleList(chart?.candles);
  const candles = useMemo(() => (validCandles && chart ? chart.candles : []), [validCandles, chart]);
  const annotations = useMemo(
    () => (Array.isArray(chart?.annotations) ? chart!.annotations! : []),
    [chart]
  );
  const steps = useMemo(() => (Array.isArray(chart?.steps) ? chart!.steps! : []), [chart]);
  const hasSteps = steps.length > 0;

  const [activeStepIndex, setActiveStepIndex] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [showDescription, setShowDescription] = useState<boolean>(false);
  const [selectedCandles, setSelectedCandles] = useState<number[]>([]);
  const [checkedVerdict, setCheckedVerdict] = useState<ChallengeFeedback | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setPrefersReducedMotion(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Reset state cleanly if chart input changes (for instance when loading a preset)
  useEffect(() => {
    hasAutoPlayedRef.current = false;
    setSelectedCandles([]);
    setCheckedVerdict(null);
    setActiveStepIndex(0);
    setIsPlaying(false);
  }, [chart]);

  // Auto-play once at 2.5s per step when ~60% visible in viewport (never loops, disabled under reduced motion)
  useEffect(() => {
    const el = containerRef.current;
    if (!el || prefersReducedMotion || steps.length <= 1 || hasAutoPlayedRef.current) {
      return;
    }
    if (typeof IntersectionObserver === 'undefined') {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.6 && !hasAutoPlayedRef.current) {
            hasAutoPlayedRef.current = true;
            setActiveStepIndex(0);
            setIsPlaying(true);
            observer.disconnect();
            break;
          }
        }
      },
      { threshold: [0.6] }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [prefersReducedMotion, steps.length]);

  useEffect(() => {
    if (!isPlaying || !hasSteps) return;
    if (activeStepIndex >= steps.length - 1) {
      setIsPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setActiveStepIndex((prev) => {
        const next = prev + 1;
        if (next >= steps.length - 1) {
          setIsPlaying(false);
        }
        return Math.min(steps.length - 1, next);
      });
    }, STEP_INTERVAL_MS);
    return () => window.clearTimeout(timer);
  }, [isPlaying, activeStepIndex, steps.length, hasSteps]);

  const safeStepIndex = hasSteps ? Math.max(0, Math.min(steps.length - 1, activeStepIndex)) : 0;
  const currentStep = hasSteps ? steps[safeStepIndex] : undefined;
  const prevRevealCount = hasSteps && safeStepIndex > 0 ? steps[safeStepIndex - 1].revealCandles : 0;
  const visibleCount = hasSteps
    ? Math.max(1, Math.min(candles.length, currentStep?.revealCandles ?? candles.length))
    : candles.length;

  const visibleAnnotations: ChartAnnotation[] = useMemo(() => {
    if (!hasSteps) return annotations;
    const showIds = new Set(currentStep?.show || []);
    return annotations.filter((ann) => showIds.has(ann.id));
  }, [hasSteps, annotations, currentStep]);

  const priceRange = useMemo(
    () => computePriceRange(candles, annotations),
    [candles, annotations]
  );

  const candleShapes = useMemo(
    () =>
      candles.map((c, idx) =>
        computeCandleShape(c, idx, candles.length, priceRange, DEFAULT_PLOT_RECT)
      ),
    [candles, priceRange]
  );

  if (!validCandles || candles.length === 0) {
    return (
      <section
        className={`bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 ${className}`.trim()}
      >
        <p className="text-sm text-[var(--text-muted)]">This chart can&apos;t be shown.</p>
      </section>
    );
  }

  const challenge = chart?.challenge;
  const correctSet = new Set(challenge?.correctCandles || []);

  const handleTogglePlay = () => {
    if (steps.length <= 1 || prefersReducedMotion) return;
    if (isPlaying) {
      setIsPlaying(false);
      return;
    }
    if (safeStepIndex >= steps.length - 1) {
      setActiveStepIndex(0);
    }
    setIsPlaying(true);
  };

  const handleReplay = () => {
    setActiveStepIndex(0);
    if (!prefersReducedMotion && steps.length > 1) {
      setIsPlaying(true);
    } else {
      setIsPlaying(false);
    }
  };

  const handlePrev = () => {
    setIsPlaying(false);
    setActiveStepIndex((prev) => Math.max(0, prev - 1));
  };

  const handleNext = () => {
    setIsPlaying(false);
    setActiveStepIndex((prev) => Math.min(steps.length - 1, prev + 1));
  };

  const handleToggleCandle = (idx: number) => {
    if (!challenge) return;
    if (checkedVerdict !== null) {
      setCheckedVerdict(null);
    }
    setSelectedCandles((prev) =>
      prev.includes(idx) ? prev.filter((item) => item !== idx) : [...prev, idx]
    );
  };

  const handleCheckChallenge = () => {
    if (!challenge || selectedCandles.length === 0) return;
    const hitCount = selectedCandles.filter((idx) => correctSet.has(idx)).length;
    if (hitCount === correctSet.size && selectedCandles.length === correctSet.size) {
      setCheckedVerdict('right');
    } else if (hitCount > 0) {
      setCheckedVerdict('partly right');
    } else {
      setCheckedVerdict('not quite');
    }
  };

  const handleTryAgain = () => {
    setSelectedCandles([]);
    setCheckedVerdict(null);
  };

  return (
    <section
      ref={containerRef}
      className={`bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-4 sm:p-6 space-y-4 ${className}`.trim()}
    >
      {/* HEADER */}
      {(title || caption) && (
        <div className="space-y-1">
          {title && (
            <h3 className="font-display text-lg font-bold text-[var(--text-primary)] leading-snug">
              {title}
            </h3>
          )}
          {caption && <p className="text-xs text-[var(--text-secondary)]">{caption}</p>}
        </div>
      )}

      {/* LEGEND (shape/fill + color, never color alone) */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-[var(--text-muted)]">
        <span className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="inline-block w-2.5 h-3.5 rounded-[2px] bg-[var(--accent-soft)] border-2 border-[var(--chart-1)]"
          />
          <span>Bullish: price closed higher.</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="inline-block w-2.5 h-3.5 rounded-[2px] bg-[var(--danger-text)] border border-[var(--danger-text)]"
          />
          <span>Bearish: price closed lower.</span>
        </span>
      </div>

      {/* INLINE SVG CHART (360 x 240 viewBox) */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] p-2 sm:p-3">
        <svg
          viewBox={`0 0 ${CHART_SVG_WIDTH} ${CHART_SVG_HEIGHT}`}
          className="w-full h-auto block select-none"
          role="img"
          aria-label={
            title
              ? `${title}. Showing ${visibleCount} of ${candles.length} candlesticks.${currentStep ? ` ${currentStep.text}` : ''}`
              : `Candlestick chart showing ${visibleCount} of ${candles.length} candlesticks.`
          }
        >
          <title>{title || 'Educational Candlestick Chart'}</title>
          <desc>{description || caption || currentStep?.text || ''}</desc>

          {/* Horizontal price grid lines + right-axis price labels (>= 11px at 360px width) */}
          {priceRange.ticks.map((tick, idx) => {
            const y = priceToY(tick, priceRange, DEFAULT_PLOT_RECT);
            return (
              <g key={`tick-${idx}`}>
                <line
                  x1={DEFAULT_PLOT_RECT.left}
                  y1={y}
                  x2={DEFAULT_PLOT_RECT.right}
                  y2={y}
                  stroke="var(--chart-grid)"
                  strokeWidth={1}
                  strokeDasharray="3 3"
                />
                <text
                  x={DEFAULT_PLOT_RECT.right + 5}
                  y={y + 4}
                  fontSize={11}
                  fill="var(--text-muted)"
                  className="font-mono tabular-nums"
                >
                  {formatPriceTick(tick, priceRange.decimals)}
                </text>
              </g>
            );
          })}

          {/* 1. Highlight zone annotations */}
          {visibleAnnotations
            .filter((ann) => ann.type === 'highlight')
            .map((ann) => {
              if (ann.type !== 'highlight') return null;
              if (ann.from >= visibleCount) return null;
              const clippedTo = Math.min(ann.to, visibleCount - 1);
              const startX = candleX(ann.from, candles.length, DEFAULT_PLOT_RECT).slotLeft;
              const endMetrics = candleX(clippedTo, candles.length, DEFAULT_PLOT_RECT);
              const width = Math.max(4, endMetrics.slotLeft + endMetrics.slotWidth - startX);
              return (
                <rect
                  key={`ann-hl-${ann.id}`}
                  x={startX}
                  y={DEFAULT_PLOT_RECT.top}
                  width={width}
                  height={DEFAULT_PLOT_RECT.height}
                  rx={4}
                  fill="var(--accent-primary)"
                  fillOpacity={0.1}
                  stroke="var(--accent-border)"
                  strokeWidth={1}
                  strokeDasharray="3 3"
                  className={prefersReducedMotion ? undefined : 'chart-step-enter'}
                />
              );
            })}

          {/* 2. Horizontal level (hline) annotations */}
          {visibleAnnotations
            .filter((ann) => ann.type === 'hline')
            .map((ann) => {
              if (ann.type !== 'hline') return null;
              const y = priceToY(ann.price, priceRange, DEFAULT_PLOT_RECT);
              const text = ann.text || '';
              const boxW = text ? Math.min(165, Math.max(58, text.length * 6.5 + 12)) : 0;
              const textY = Math.max(DEFAULT_PLOT_RECT.top + 14, y - 4);
              return (
                <g
                  key={`ann-hline-${ann.id}`}
                  className={prefersReducedMotion ? undefined : 'chart-step-enter'}
                >
                  <line
                    x1={DEFAULT_PLOT_RECT.left}
                    y1={y}
                    x2={DEFAULT_PLOT_RECT.right}
                    y2={y}
                    stroke="var(--chart-2)"
                    strokeWidth={1.5}
                    strokeDasharray="4 3"
                  />
                  {text && (
                    <g>
                      <rect
                        x={DEFAULT_PLOT_RECT.right - boxW - 2}
                        y={textY - 12}
                        width={boxW}
                        height={15}
                        rx={3}
                        fill="var(--bg-surface)"
                        fillOpacity={0.94}
                        stroke="var(--chart-2)"
                        strokeWidth={1}
                      />
                      <text
                        x={DEFAULT_PLOT_RECT.right - boxW / 2 - 2}
                        y={textY - 1}
                        textAnchor="middle"
                        fontSize={11}
                        fontWeight={600}
                        fill="var(--chart-2)"
                      >
                        {text}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}

          {/* 3. Trendline annotations */}
          {visibleAnnotations
            .filter((ann) => ann.type === 'trendline')
            .map((ann) => {
              if (ann.type !== 'trendline') return null;
              const x1 = candleX(ann.fromCandle, candles.length, DEFAULT_PLOT_RECT).xCenter;
              const y1 = priceToY(ann.fromPrice, priceRange, DEFAULT_PLOT_RECT);
              const x2 = candleX(ann.toCandle, candles.length, DEFAULT_PLOT_RECT).xCenter;
              const y2 = priceToY(ann.toPrice, priceRange, DEFAULT_PLOT_RECT);
              const text = ann.text || '';
              const midX = (x1 + x2) / 2;
              const midY = (y1 + y2) / 2;
              const boxW = text ? Math.min(165, Math.max(58, text.length * 6.5 + 12)) : 0;
              const clampedX = Math.max(
                DEFAULT_PLOT_RECT.left + 2,
                Math.min(DEFAULT_PLOT_RECT.right - boxW - 2, midX - boxW / 2)
              );
              const clampedY = Math.min(DEFAULT_PLOT_RECT.bottom - 16, Math.max(DEFAULT_PLOT_RECT.top + 4, midY + 8));

              return (
                <g
                  key={`ann-tl-${ann.id}`}
                  className={prefersReducedMotion ? undefined : 'chart-step-enter'}
                >
                  <line
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke="var(--chart-3)"
                    strokeWidth={1.8}
                  />
                  {text && (
                    <g>
                      <rect
                        x={clampedX}
                        y={clampedY}
                        width={boxW}
                        height={15}
                        rx={3}
                        fill="var(--bg-surface)"
                        fillOpacity={0.94}
                        stroke="var(--chart-3)"
                        strokeWidth={1}
                      />
                      <text
                        x={clampedX + boxW / 2}
                        y={clampedY + 11}
                        textAnchor="middle"
                        fontSize={11}
                        fontWeight={600}
                        fill="var(--chart-3)"
                      >
                        {text}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}

          {/* 4. Candlesticks up to visibleCount */}
          {candleShapes.slice(0, visibleCount).map((shape) => {
            const candle = candles[shape.index];
            const isNew = !prefersReducedMotion && hasSteps && shape.index >= prevRevealCount;
            const isSelected = selectedCandles.includes(shape.index);
            const showCorrectReveal = checkedVerdict !== null && correctSet.has(shape.index);

            const bodyFill = shape.bullish ? 'var(--accent-soft)' : 'var(--danger-text)';
            const bodyStroke = shape.bullish ? 'var(--chart-1)' : 'var(--danger-text)';

            return (
              <g
                key={`candle-${shape.index}`}
                className={isNew ? 'chart-step-enter' : undefined}
              >
                {/* Selected / Checked challenge halo */}
                {(isSelected || showCorrectReveal) && (
                  <rect
                    x={shape.slotLeft + 0.5}
                    y={DEFAULT_PLOT_RECT.top + 1}
                    width={Math.max(8, shape.slotWidth - 1)}
                    height={DEFAULT_PLOT_RECT.height - 2}
                    rx={3}
                    fill={showCorrectReveal ? 'var(--chart-1)' : 'var(--chart-2)'}
                    fillOpacity={0.16}
                    stroke={showCorrectReveal ? 'var(--chart-1)' : 'var(--chart-2)'}
                    strokeWidth={showCorrectReveal ? 1.8 : 1.5}
                    strokeDasharray={showCorrectReveal ? undefined : '2 2'}
                  />
                )}

                {/* Wick */}
                <line
                  x1={shape.wickLine.x1}
                  y1={shape.wickLine.y1}
                  x2={shape.wickLine.x2}
                  y2={shape.wickLine.y2}
                  stroke={bodyStroke}
                  strokeWidth={1.5}
                  strokeLinecap="round"
                />

                {/* Body (light fill + strong outline for bullish, solid fill for bearish) */}
                <rect
                  x={shape.bodyRect.x}
                  y={shape.bodyRect.y}
                  width={shape.bodyRect.width}
                  height={shape.bodyRect.height}
                  rx={1}
                  fill={bodyFill}
                  stroke={bodyStroke}
                  strokeWidth={shape.bullish ? 1.5 : 1}
                />

                {/* Accessible interactive tap target when challenge is enabled */}
                {challenge && (
                  <rect
                    x={Math.min(shape.slotLeft, shape.xCenter - 7)}
                    y={DEFAULT_PLOT_RECT.top}
                    width={Math.max(14, shape.slotWidth)}
                    height={DEFAULT_PLOT_RECT.height}
                    fill="transparent"
                    className="cursor-pointer"
                    role="button"
                    tabIndex={0}
                    aria-pressed={isSelected}
                    aria-label={`Candle ${shape.index + 1}: open ${candle.o}, high ${candle.h}, low ${candle.l}, close ${candle.c}${isSelected ? ', selected' : ''}`}
                    onClick={() => handleToggleCandle(shape.index)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleToggleCandle(shape.index);
                      }
                    }}
                  />
                )}
              </g>
            );
          })}

          {/* 5. Arrow annotations */}
          {visibleAnnotations
            .filter((ann) => ann.type === 'arrow')
            .map((ann) => {
              if (ann.type !== 'arrow' || ann.candle >= visibleCount) return null;
              const x = candleX(ann.candle, candles.length, DEFAULT_PLOT_RECT).xCenter;
              const tipY = Math.max(
                DEFAULT_PLOT_RECT.top + 4,
                Math.min(DEFAULT_PLOT_RECT.bottom - 4, priceToY(ann.price, priceRange, DEFAULT_PLOT_RECT))
              );
              const pointingUp = ann.direction === 'up';
              const stemEndY = pointingUp ? Math.min(DEFAULT_PLOT_RECT.bottom - 2, tipY + 14) : Math.max(DEFAULT_PLOT_RECT.top + 2, tipY - 14);
              const headPoints = pointingUp
                ? `${x},${tipY} ${x - 4},${tipY + 6} ${x + 4},${tipY + 6}`
                : `${x},${tipY} ${x - 4},${tipY - 6} ${x + 4},${tipY - 6}`;
              const arrowColor = pointingUp ? 'var(--chart-1)' : 'var(--danger-text)';
              const text = ann.text || '';
              const textY = pointingUp
                ? Math.min(CHART_SVG_HEIGHT - 4, stemEndY + 11)
                : Math.max(12, stemEndY - 3);
              const clampedTextX = Math.max(36, Math.min(DEFAULT_PLOT_RECT.right - 36, x));

              return (
                <g
                  key={`ann-arr-${ann.id}`}
                  pointerEvents="none"
                  className={prefersReducedMotion ? undefined : 'chart-step-enter'}
                >
                  <line x1={x} y1={stemEndY} x2={x} y2={tipY} stroke={arrowColor} strokeWidth={1.8} />
                  <polygon points={headPoints} fill={arrowColor} />
                  {text && (
                    <text
                      x={clampedTextX}
                      y={textY}
                      textAnchor="middle"
                      fontSize={11}
                      fontWeight={600}
                      fill={arrowColor}
                    >
                      {text}
                    </text>
                  )}
                </g>
              );
            })}

          {/* 6. Callout label annotations */}
          {visibleAnnotations
            .filter((ann) => ann.type === 'label')
            .map((ann) => {
              if (ann.type !== 'label' || ann.candle >= visibleCount) return null;
              const shape = candleShapes[ann.candle];
              if (!shape) return null;
              const isAbove = ann.position === 'above';
              const anchorY = isAbove ? shape.wickTopY - 2 : shape.wickBottomY + 2;
              const boxW = Math.min(165, Math.max(54, ann.text.length * 6.5 + 12));
              const boxH = 16;
              const boxX = Math.max(
                DEFAULT_PLOT_RECT.left + 2,
                Math.min(DEFAULT_PLOT_RECT.right - boxW - 2, shape.xCenter - boxW / 2)
              );
              const rawBoxY = isAbove ? anchorY - 24 : anchorY + 8;
              const boxY = Math.max(2, Math.min(CHART_SVG_HEIGHT - boxH - 2, rawBoxY));
              const lineStartY = isAbove ? boxY + boxH : boxY;

              return (
                <g
                  key={`ann-lbl-${ann.id}`}
                  pointerEvents="none"
                  className={prefersReducedMotion ? undefined : 'chart-step-enter'}
                >
                  <line
                    x1={shape.xCenter}
                    y1={lineStartY}
                    x2={shape.xCenter}
                    y2={anchorY}
                    stroke="var(--border-strong)"
                    strokeWidth={1.25}
                  />
                  <circle cx={shape.xCenter} cy={anchorY} r={2} fill="var(--text-primary)" />
                  <rect
                    x={boxX}
                    y={boxY}
                    width={boxW}
                    height={boxH}
                    rx={4}
                    fill="var(--bg-surface)"
                    fillOpacity={0.95}
                    stroke="var(--border-strong)"
                    strokeWidth={1}
                  />
                  <text
                    x={boxX + boxW / 2}
                    y={boxY + 11.5}
                    textAnchor="middle"
                    fontSize={11}
                    fontWeight={600}
                    fill="var(--text-primary)"
                  >
                    {ann.text}
                  </text>
                </g>
              );
            })}
        </svg>
      </div>

      {/* STEP CAPTION (when steps exist) */}
      {hasSteps && currentStep && (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] p-4 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs font-mono text-[var(--text-muted)] tabular-nums">
            <span className="uppercase tracking-wider font-semibold text-[var(--accent-text)]">
              Step {safeStepIndex + 1} of {steps.length}
            </span>
            <span>
              {visibleCount}/{candles.length} candles
            </span>
          </div>
          <p className="text-sm text-[var(--text-primary)] leading-relaxed">{currentStep.text}</p>
        </div>
      )}

      {/* STEP CONTROLS & ACCESSIBILITY TOGGLE */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {steps.length > 1 && (
            <>
              {!prefersReducedMotion && (
                <button
                  type="button"
                  onClick={handleTogglePlay}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold hover:bg-[var(--accent-hover)] whitespace-nowrap"
                >
                  {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                  {isPlaying ? 'Pause' : safeStepIndex >= steps.length - 1 ? 'Play' : 'Play'}
                </button>
              )}

              <button
                type="button"
                onClick={handlePrev}
                disabled={safeStepIndex === 0}
                className="inline-flex items-center gap-1 px-3 py-2 min-h-[44px] rounded-lg border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] disabled:opacity-45 whitespace-nowrap"
              >
                <ChevronLeft className="w-4 h-4" />
                Prev
              </button>

              <button
                type="button"
                onClick={handleNext}
                disabled={safeStepIndex >= steps.length - 1}
                className="inline-flex items-center gap-1 px-3 py-2 min-h-[44px] rounded-lg border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] disabled:opacity-45 whitespace-nowrap"
              >
                Next
                <ChevronRight className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={handleReplay}
                className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[44px] rounded-lg border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Replay
              </button>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {steps.length > 1 && (
            <div className="flex items-center gap-1" role="group" aria-label="Chart steps">
              {steps.map((st, idx) => {
                const active = idx === safeStepIndex;
                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setIsPlaying(false);
                      setActiveStepIndex(idx);
                    }}
                    aria-label={`Step ${idx + 1}: ${st.text}`}
                    aria-current={active ? 'step' : undefined}
                    className={`min-w-[36px] min-h-[44px] px-2 rounded-lg text-xs font-mono font-semibold border transition-colors ${
                      active
                        ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent-text)]'
                        : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:bg-[var(--bg-surface-muted)]'
                    }`}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
          )}

          <button
            type="button"
            aria-expanded={showDescription}
            onClick={() => setShowDescription((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[44px] rounded-lg border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] whitespace-nowrap"
          >
            {showDescription ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            Describe this chart
          </button>
        </div>
      </div>

      {/* COLLAPSIBLE TEXT DESCRIPTION FOR ACCESSIBILITY */}
      {showDescription && (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] p-4 space-y-2 text-xs text-[var(--text-secondary)] leading-relaxed">
          {description && <p className="text-sm text-[var(--text-primary)]">{description}</p>}
          {hasSteps && (
            <div>
              <p className="font-semibold text-[var(--text-primary)]">Walkthrough steps:</p>
              <ol className="list-decimal pl-5 mt-1 space-y-1">
                {steps.map((st, idx) => (
                  <li key={idx}>{st.text}</li>
                ))}
              </ol>
            </div>
          )}
        </div>
      )}

      {/* OPTIONAL LOCAL-ONLY "SPOT IT" TAP CHALLENGE */}
      {challenge && (
        <div className="rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] p-4 space-y-3">
          <div className="flex items-start gap-2.5">
            <Target className="w-4 h-4 text-[var(--accent-text)] shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <p className="text-xs font-mono font-semibold uppercase tracking-wider text-[var(--accent-text)]">
                Spot it
              </p>
              <p className="text-sm font-medium text-[var(--text-primary)]">{challenge.prompt}</p>
              <p className="text-xs text-[var(--text-muted)]">
                Tap candle{challenge.correctCandles.length > 1 ? 's' : ''} on the chart above, then click Check.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={selectedCandles.length === 0}
              onClick={handleCheckChallenge}
              className="px-4 py-2 min-h-[44px] rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold hover:bg-[var(--accent-hover)] disabled:opacity-45 whitespace-nowrap"
            >
              Check
            </button>

            {checkedVerdict !== null && (
              <button
                type="button"
                onClick={handleTryAgain}
                className="px-4 py-2 min-h-[44px] rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] whitespace-nowrap"
              >
                Try again
              </button>
            )}

            {selectedCandles.length > 0 && (
              <span className="text-xs font-mono text-[var(--text-muted)]">
                Selected: {selectedCandles.slice().sort((a, b) => a - b).map((n) => `#${n + 1}`).join(', ')}
              </span>
            )}
          </div>

          {checkedVerdict !== null && (
            <div
              className={`rounded-lg border p-3 flex items-start gap-2 text-xs ${
                checkedVerdict === 'right'
                  ? 'bg-[var(--bg-surface)] border-[var(--accent-border)] text-[var(--accent-text)]'
                  : checkedVerdict === 'partly right'
                    ? 'bg-[var(--warning-bg)] border-[var(--warning-border)] text-[var(--warning-text)]'
                    : 'bg-[var(--danger-bg)] border-[var(--danger-border)] text-[var(--danger-text)]'
              }`}
            >
              {checkedVerdict === 'right' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              ) : (
                <HelpCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              )}
              <span>
                {checkedVerdict === 'right'
                  ? `Right — you spotted ${challenge.correctCandles.length > 1 ? 'every target candle' : 'the exact candle'} highlighted on the chart.`
                  : checkedVerdict === 'partly right'
                    ? `Partly right — you found ${selectedCandles.filter((i) => correctSet.has(i)).length} of ${correctSet.size}. Check the highlighted target candle(s).`
                    : `Not quite — take a closer look at the highlighted target candle${challenge.correctCandles.length > 1 ? 's' : ''} and try again.`}
              </span>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export function CandleChartBlock(props: CandleChartBlockProps) {
  return (
    <CandleChartErrorBoundary className={props.className}>
      <CandleChartBlockInner {...props} />
    </CandleChartErrorBoundary>
  );
}
