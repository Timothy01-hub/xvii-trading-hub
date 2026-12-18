// Pure, unit-testable SVG geometry helpers for educational candlestick charts.
import type { CandleDatum, ChartAnnotation } from '../types/foundation';

export interface PlotRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export interface PriceRange {
  min: number;
  max: number;
  range: number;
  ticks: number[];
  decimals: number;
}

export interface CandleXMetrics {
  xCenter: number;
  slotLeft: number;
  slotWidth: number;
  bodyX: number;
  bodyWidth: number;
}

export interface CandleSvgGeometry {
  index: number;
  bullish: boolean;
  flat: boolean;
  xCenter: number;
  slotLeft: number;
  slotWidth: number;
  wickTopY: number;
  wickBottomY: number;
  bodyX: number;
  bodyTop: number;
  bodyWidth: number;
  bodyHeight: number;
  bodyRect: { x: number; y: number; width: number; height: number };
  wickLine: { x1: number; y1: number; x2: number; y2: number };
}

export const CHART_SVG_WIDTH = 360;
export const CHART_SVG_HEIGHT = 240;

export const DEFAULT_PLOT_RECT: PlotRect = {
  left: 8,
  right: 300,
  top: 20,
  bottom: 220,
  width: 292,
  height: 200,
};

export function computePriceRange(
  candles: ReadonlyArray<CandleDatum>,
  annotations?: ReadonlyArray<ChartAnnotation>
): PriceRange {
  let rawMin = Number.POSITIVE_INFINITY;
  let rawMax = Number.NEGATIVE_INFINITY;

  for (const c of candles) {
    if (!c) continue;
    for (const v of [c.o, c.h, c.l, c.c]) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        if (v < rawMin) rawMin = v;
        if (v > rawMax) rawMax = v;
      }
    }
  }

  if (Array.isArray(annotations)) {
    for (const ann of annotations) {
      if (!ann) continue;
      if (ann.type === 'hline' && Number.isFinite(ann.price)) {
        rawMin = Math.min(rawMin, ann.price);
        rawMax = Math.max(rawMax, ann.price);
      } else if (ann.type === 'trendline') {
        if (Number.isFinite(ann.fromPrice)) {
          rawMin = Math.min(rawMin, ann.fromPrice);
          rawMax = Math.max(rawMax, ann.fromPrice);
        }
        if (Number.isFinite(ann.toPrice)) {
          rawMin = Math.min(rawMin, ann.toPrice);
          rawMax = Math.max(rawMax, ann.toPrice);
        }
      } else if (ann.type === 'arrow' && Number.isFinite(ann.price)) {
        rawMin = Math.min(rawMin, ann.price);
        rawMax = Math.max(rawMax, ann.price);
      }
    }
  }

  if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax)) {
    return {
      min: 0,
      max: 100,
      range: 100,
      ticks: [0, 25, 50, 75, 100],
      decimals: 0,
    };
  }

  const rawSpan = rawMax - rawMin;
  let min: number;
  let max: number;

  if (rawSpan <= 0) {
    const pad = Math.max(Math.abs(rawMax) * 0.05, 1);
    min = rawMin - pad;
    max = rawMax + pad;
  } else {
    const pad = rawSpan * 0.08;
    min = rawMin - pad;
    max = rawMax + pad;
  }

  const range = max - min;
  const decimals = range < 5 ? 2 : range < 40 ? 1 : 0;
  const ticks: number[] = [];
  for (let i = 0; i <= 4; i += 1) {
    ticks.push(min + (range * i) / 4);
  }

  return { min, max, range, ticks, decimals };
}

export function priceToY(
  price: number,
  priceRange: PriceRange,
  plotRect: PlotRect = DEFAULT_PLOT_RECT
): number {
  if (!Number.isFinite(price) || !Number.isFinite(priceRange.max) || priceRange.range <= 0) {
    return plotRect.top + plotRect.height / 2;
  }
  const ratio = (priceRange.max - price) / priceRange.range;
  return plotRect.top + ratio * plotRect.height;
}

export function candleX(
  index: number,
  totalCandles: number,
  plotRect: PlotRect = DEFAULT_PLOT_RECT
): CandleXMetrics {
  const safeCount = Math.max(1, totalCandles);
  const slotWidth = plotRect.width / safeCount;
  const xCenter = plotRect.left + (index + 0.5) * slotWidth;
  const bodyWidth = Math.max(2.6, Math.min(18, slotWidth * 0.66));
  const bodyX = xCenter - bodyWidth / 2;
  return {
    xCenter,
    slotLeft: plotRect.left + index * slotWidth,
    slotWidth,
    bodyX,
    bodyWidth,
  };
}

export function computeCandleShape(
  candle: CandleDatum,
  index: number,
  totalCandles: number,
  priceRange: PriceRange,
  plotRect: PlotRect = DEFAULT_PLOT_RECT
): CandleSvgGeometry {
  const xMetrics = candleX(index, totalCandles, plotRect);
  const openY = priceToY(candle.o, priceRange, plotRect);
  const closeY = priceToY(candle.c, priceRange, plotRect);
  const wickTopY = priceToY(candle.h, priceRange, plotRect);
  const wickBottomY = priceToY(candle.l, priceRange, plotRect);

  const flat = candle.c === candle.o;
  const bullish = candle.c >= candle.o;
  const rawBodyTop = Math.min(openY, closeY);
  const rawBodyHeight = Math.abs(closeY - openY);

  const bodyHeight = flat || rawBodyHeight < 2 ? 2 : rawBodyHeight;
  const bodyTop = flat || rawBodyHeight < 2 ? (openY + closeY) / 2 - 1 : rawBodyTop;

  return {
    index,
    bullish,
    flat,
    xCenter: xMetrics.xCenter,
    slotLeft: xMetrics.slotLeft,
    slotWidth: xMetrics.slotWidth,
    wickTopY,
    wickBottomY,
    bodyX: xMetrics.bodyX,
    bodyTop,
    bodyWidth: xMetrics.bodyWidth,
    bodyHeight,
    bodyRect: {
      x: xMetrics.bodyX,
      y: bodyTop,
      width: xMetrics.bodyWidth,
      height: bodyHeight,
    },
    wickLine: {
      x1: xMetrics.xCenter,
      y1: wickTopY,
      x2: xMetrics.xCenter,
      y2: wickBottomY,
    },
  };
}

export function formatPriceTick(value: number, decimals: number): string {
  if (!Number.isFinite(value)) return '0';
  return value.toFixed(decimals);
}
