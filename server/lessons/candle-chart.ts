// Pure validation & normalization helpers for `callout` and `candle_chart` lesson blocks.
// Zero DB, zero network, Worker-safe pure TypeScript.

export type CalloutVariant = 'tip' | 'warning' | 'story' | 'remember';

export interface CandleDatum {
  o: number;
  h: number;
  l: number;
  c: number;
}

export interface LabelAnnotation {
  id: string;
  type: 'label';
  candle: number;
  text: string;
  position: 'above' | 'below';
  anchor?: string;
}

export interface HighlightAnnotation {
  id: string;
  type: 'highlight';
  from: number;
  to: number;
}

export interface HLineAnnotation {
  id: string;
  type: 'hline';
  price: number;
  text?: string;
}

export interface TrendlineAnnotation {
  id: string;
  type: 'trendline';
  fromCandle: number;
  fromPrice: number;
  toCandle: number;
  toPrice: number;
  text?: string;
}

export interface ArrowAnnotation {
  id: string;
  type: 'arrow';
  candle: number;
  price: number;
  direction: 'up' | 'down';
  text?: string;
}

export type ChartAnnotation =
  | LabelAnnotation
  | HighlightAnnotation
  | HLineAnnotation
  | TrendlineAnnotation
  | ArrowAnnotation;

export interface ChartStep {
  text: string;
  revealCandles: number;
  show: string[];
}

export interface ChartChallenge {
  prompt: string;
  correctCandles: number[];
}

export interface CandleChartSpec {
  candles: CandleDatum[];
  annotations?: ChartAnnotation[];
  steps?: ChartStep[];
  challenge?: ChartChallenge;
}

export const CALLOUT_VARIANTS: ReadonlyArray<CalloutVariant> = ['tip', 'warning', 'story', 'remember'];

export const MAX_BLOCKS_PER_LESSON = 100;
export const MIN_CANDLES = 3;
export const MAX_CANDLES = 60;
export const MIN_PRICE = 0;
export const MAX_PRICE = 1_000_000;
export const MAX_ANNOTATIONS = 30;
export const MAX_STEPS = 12;
export const MAX_CHART_JSON_CHARS = 20_000;

export function stripHtmlTags(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/<[^>]*>/g, '')
    .replace(/\r\n/g, '\n')
    .trim();
}

function isValidPrice(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= MIN_PRICE && v <= MAX_PRICE;
}

function isValidIntInRange(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

export function validateCalloutBlock(
  raw: Record<string, unknown>,
  blockLabel?: string
): { ok: true; block: Record<string, unknown> } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: `${blockLabel || 'Callout block'}: must be an object.` };
  }

  const rawTitle = stripHtmlTags(raw.title);
  const label = rawTitle ? `Callout block '${rawTitle.slice(0, 40)}'` : blockLabel || 'Callout block';

  const id = stripHtmlTags(raw.id);
  if (!id || id.length > 80) {
    return { ok: false, error: `${label}: requires a valid id (1-80 characters).` };
  }

  const variantRaw = typeof raw.variant === 'string' ? raw.variant.trim() : '';
  if (!CALLOUT_VARIANTS.includes(variantRaw as CalloutVariant)) {
    return {
      ok: false,
      error: `${label}: variant must be one of tip, warning, story, or remember.`,
    };
  }

  if (raw.title !== undefined && raw.title !== null && typeof raw.title !== 'string') {
    return { ok: false, error: `${label}: title must be plain text.` };
  }
  if (rawTitle.length > 100) {
    return { ok: false, error: `${label}: title cannot exceed 100 characters.` };
  }

  if (typeof raw.body !== 'string') {
    return { ok: false, error: `${label}: body text is required.` };
  }
  const body = stripHtmlTags(raw.body);
  if (body.length < 5 || body.length > 600) {
    return {
      ok: false,
      error: `${label}: body must be 5 to 600 characters of plain text.`,
    };
  }

  return {
    ok: true,
    block: {
      id,
      type: 'callout',
      variant: variantRaw as CalloutVariant,
      ...(rawTitle ? { title: rawTitle } : {}),
      body,
    },
  };
}

export function validateCandleChartBlock(
  raw: Record<string, unknown>,
  blockLabel?: string
): { ok: true; block: Record<string, unknown> } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: `${blockLabel || 'Chart block'}: must be an object.` };
  }

  const title = stripHtmlTags(raw.title);
  const label = title ? `Chart block '${title.slice(0, 40)}'` : blockLabel || 'Chart block';

  const id = stripHtmlTags(raw.id);
  if (!id || id.length > 80) {
    return { ok: false, error: `${label}: requires a valid id (1-80 characters).` };
  }

  if (raw.title !== undefined && raw.title !== null && typeof raw.title !== 'string') {
    return { ok: false, error: `${label}: title must be plain text.` };
  }
  if (title.length > 120) {
    return { ok: false, error: `${label}: title cannot exceed 120 characters.` };
  }

  if (raw.caption !== undefined && raw.caption !== null && typeof raw.caption !== 'string') {
    return { ok: false, error: `${label}: caption must be plain text.` };
  }
  const caption = stripHtmlTags(raw.caption);
  if (caption.length > 300) {
    return { ok: false, error: `${label}: caption cannot exceed 300 characters.` };
  }

  if (typeof raw.description !== 'string') {
    return {
      ok: false,
      error: `${label}: description is required (20 to 600 characters).`,
    };
  }
  const description = stripHtmlTags(raw.description);
  if (description.length < 20 || description.length > 600) {
    return {
      ok: false,
      error: `${label}: description must be 20 to 600 characters.`,
    };
  }

  const chartRaw = raw.chart;
  if (!chartRaw || typeof chartRaw !== 'object' || Array.isArray(chartRaw)) {
    return { ok: false, error: `${label}: chart object is required.` };
  }

  let rawJsonLen = 0;
  try {
    rawJsonLen = JSON.stringify(chartRaw).length;
  } catch {
    return { ok: false, error: `${label}: chart data is not serializable JSON.` };
  }
  if (rawJsonLen > MAX_CHART_JSON_CHARS) {
    return {
      ok: false,
      error: `${label}: chart JSON cannot exceed ${MAX_CHART_JSON_CHARS.toLocaleString()} characters.`,
    };
  }

  const chartObj = chartRaw as Record<string, unknown>;

  if (!Array.isArray(chartObj.candles)) {
    return { ok: false, error: `${label}: chart.candles must be an array.` };
  }
  if (chartObj.candles.length < MIN_CANDLES || chartObj.candles.length > MAX_CANDLES) {
    return {
      ok: false,
      error: `${label}: chart must contain between ${MIN_CANDLES} and ${MAX_CANDLES} candles.`,
    };
  }

  const candles: CandleDatum[] = [];
  for (let i = 0; i < chartObj.candles.length; i += 1) {
    const cRaw = chartObj.candles[i];
    if (!cRaw || typeof cRaw !== 'object' || Array.isArray(cRaw)) {
      return { ok: false, error: `${label}: candle ${i + 1} must be an object with o, h, l, c.` };
    }
    const cRec = cRaw as Record<string, unknown>;
    const o = cRec.o;
    const h = cRec.h;
    const l = cRec.l;
    const c = cRec.c;

    if (!isValidPrice(o) || !isValidPrice(h) || !isValidPrice(l) || !isValidPrice(c)) {
      return {
        ok: false,
        error: `${label}: candle ${i + 1} must have finite numbers from ${MIN_PRICE} to ${MAX_PRICE.toLocaleString()} for o, h, l, and c.`,
      };
    }

    if (h < o) {
      return { ok: false, error: `${label}: candle ${i + 1} has a high below its open.` };
    }
    if (h < c) {
      return { ok: false, error: `${label}: candle ${i + 1} has a high below its close.` };
    }
    if (l > o) {
      return { ok: false, error: `${label}: candle ${i + 1} has a low above its open.` };
    }
    if (l > c) {
      return { ok: false, error: `${label}: candle ${i + 1} has a low above its close.` };
    }
    if (h < l) {
      return { ok: false, error: `${label}: candle ${i + 1} has a high below its low.` };
    }

    candles.push({ o, h, l, c });
  }

  // Validate annotations (max 30, unique ids)
  const annotations: ChartAnnotation[] = [];
  const annotationIds = new Set<string>();
  if (chartObj.annotations !== undefined && chartObj.annotations !== null) {
    if (!Array.isArray(chartObj.annotations)) {
      return { ok: false, error: `${label}: chart.annotations must be an array.` };
    }
    if (chartObj.annotations.length > MAX_ANNOTATIONS) {
      return {
        ok: false,
        error: `${label}: chart cannot exceed ${MAX_ANNOTATIONS} annotations.`,
      };
    }

    for (let aIdx = 0; aIdx < chartObj.annotations.length; aIdx += 1) {
      const aRaw = chartObj.annotations[aIdx];
      if (!aRaw || typeof aRaw !== 'object' || Array.isArray(aRaw)) {
        return { ok: false, error: `${label}: annotation ${aIdx + 1} must be an object.` };
      }
      const aRec = aRaw as Record<string, unknown>;
      const annId = stripHtmlTags(aRec.id);
      if (!annId || annId.length > 64) {
        return { ok: false, error: `${label}: annotation ${aIdx + 1} requires a valid id (1-64 characters).` };
      }
      if (annotationIds.has(annId)) {
        return { ok: false, error: `${label}: duplicate annotation id '${annId}'.` };
      }
      annotationIds.add(annId);

      const aType = typeof aRec.type === 'string' ? aRec.type.trim() : '';
      if (aType === 'label') {
        const candle = aRec.candle;
        if (!isValidIntInRange(candle, 0, candles.length - 1)) {
          return {
            ok: false,
            error: `${label}: label annotation '${annId}' candle index must be 0..${candles.length - 1}.`,
          };
        }
        const text = stripHtmlTags(aRec.text);
        if (!text || text.length > 80) {
          return {
            ok: false,
            error: `${label}: label annotation '${annId}' text must be 1 to 80 characters.`,
          };
        }
        if (aRec.position !== 'above' && aRec.position !== 'below') {
          return {
            ok: false,
            error: `${label}: label annotation '${annId}' position must be 'above' or 'below'.`,
          };
        }
        const anchor = stripHtmlTags(aRec.anchor);
        if (anchor.length > 40) {
          return {
            ok: false,
            error: `${label}: label annotation '${annId}' anchor cannot exceed 40 characters.`,
          };
        }
        annotations.push({
          id: annId,
          type: 'label',
          candle,
          text,
          position: aRec.position,
          ...(anchor ? { anchor } : {}),
        });
      } else if (aType === 'highlight') {
        const from = aRec.from;
        const to = aRec.to;
        if (!isValidIntInRange(from, 0, candles.length - 1) || !isValidIntInRange(to, from, candles.length - 1)) {
          return {
            ok: false,
            error: `${label}: highlight annotation '${annId}' requires valid candle indexes 0 <= from <= to < ${candles.length}.`,
          };
        }
        annotations.push({ id: annId, type: 'highlight', from, to });
      } else if (aType === 'hline') {
        const price = aRec.price;
        if (!isValidPrice(price)) {
          return {
            ok: false,
            error: `${label}: hline annotation '${annId}' requires a valid price between ${MIN_PRICE} and ${MAX_PRICE.toLocaleString()}.`,
          };
        }
        const text = stripHtmlTags(aRec.text);
        if (text.length > 80) {
          return {
            ok: false,
            error: `${label}: hline annotation '${annId}' text cannot exceed 80 characters.`,
          };
        }
        annotations.push({
          id: annId,
          type: 'hline',
          price,
          ...(text ? { text } : {}),
        });
      } else if (aType === 'trendline') {
        const fromCandle = aRec.fromCandle;
        const toCandle = aRec.toCandle;
        const fromPrice = aRec.fromPrice;
        const toPrice = aRec.toPrice;
        if (
          !isValidIntInRange(fromCandle, 0, candles.length - 1) ||
          !isValidIntInRange(toCandle, 0, candles.length - 1) ||
          fromCandle === toCandle
        ) {
          return {
            ok: false,
            error: `${label}: trendline annotation '${annId}' requires distinct candle indexes in 0..${candles.length - 1}.`,
          };
        }
        if (!isValidPrice(fromPrice) || !isValidPrice(toPrice)) {
          return {
            ok: false,
            error: `${label}: trendline annotation '${annId}' requires valid prices between ${MIN_PRICE} and ${MAX_PRICE.toLocaleString()}.`,
          };
        }
        const text = stripHtmlTags(aRec.text);
        if (text.length > 80) {
          return {
            ok: false,
            error: `${label}: trendline annotation '${annId}' text cannot exceed 80 characters.`,
          };
        }
        annotations.push({
          id: annId,
          type: 'trendline',
          fromCandle,
          fromPrice,
          toCandle,
          toPrice,
          ...(text ? { text } : {}),
        });
      } else if (aType === 'arrow') {
        const candle = aRec.candle;
        const price = aRec.price;
        if (!isValidIntInRange(candle, 0, candles.length - 1)) {
          return {
            ok: false,
            error: `${label}: arrow annotation '${annId}' candle index must be 0..${candles.length - 1}.`,
          };
        }
        if (!isValidPrice(price)) {
          return {
            ok: false,
            error: `${label}: arrow annotation '${annId}' requires a valid price.`,
          };
        }
        if (aRec.direction !== 'up' && aRec.direction !== 'down') {
          return {
            ok: false,
            error: `${label}: arrow annotation '${annId}' direction must be 'up' or 'down'.`,
          };
        }
        const text = stripHtmlTags(aRec.text);
        if (text.length > 80) {
          return {
            ok: false,
            error: `${label}: arrow annotation '${annId}' text cannot exceed 80 characters.`,
          };
        }
        annotations.push({
          id: annId,
          type: 'arrow',
          candle,
          price,
          direction: aRec.direction,
          ...(text ? { text } : {}),
        });
      } else {
        return {
          ok: false,
          error: `${label}: annotation '${annId}' has unknown type '${aType || 'missing'}'.`,
        };
      }
    }
  }

  // Validate optional steps (max 12; if omitted, chart shows everything)
  let steps: ChartStep[] | undefined;
  if (chartObj.steps !== undefined && chartObj.steps !== null) {
    if (!Array.isArray(chartObj.steps)) {
      return { ok: false, error: `${label}: chart.steps must be an array.` };
    }
    if (chartObj.steps.length > MAX_STEPS) {
      return {
        ok: false,
        error: `${label}: chart cannot exceed ${MAX_STEPS} animation steps.`,
      };
    }

    if (chartObj.steps.length > 0) {
      steps = [];
      for (let sIdx = 0; sIdx < chartObj.steps.length; sIdx += 1) {
        const sRaw = chartObj.steps[sIdx];
        if (!sRaw || typeof sRaw !== 'object' || Array.isArray(sRaw)) {
          return { ok: false, error: `${label}: step ${sIdx + 1} must be an object.` };
        }
        const sRec = sRaw as Record<string, unknown>;
        const text = stripHtmlTags(sRec.text);
        if (text.length < 5 || text.length > 300) {
          return {
            ok: false,
            error: `${label}: step ${sIdx + 1} text must be 5 to 300 characters.`,
          };
        }

        const revealCandles = sRec.revealCandles;
        if (!isValidIntInRange(revealCandles, 1, candles.length)) {
          return {
            ok: false,
            error: `${label}: step ${sIdx + 1} revealCandles must be an integer between 1 and ${candles.length}.`,
          };
        }

        let show: string[] = [];
        if (sRec.show !== undefined && sRec.show !== null) {
          if (!Array.isArray(sRec.show)) {
            return {
              ok: false,
              error: `${label}: step ${sIdx + 1} show must be an array of annotation ids.`,
            };
          }
          const seenShow = new Set<string>();
          for (const rawAnnId of sRec.show) {
            if (typeof rawAnnId !== 'string' || !rawAnnId.trim()) {
              return {
                ok: false,
                error: `${label}: step ${sIdx + 1} show contains an invalid annotation id.`,
              };
            }
            const cleanAnnId = stripHtmlTags(rawAnnId);
            if (!annotationIds.has(cleanAnnId)) {
              return {
                ok: false,
                error: `${label}: step ${sIdx + 1} references unknown annotation id '${cleanAnnId}'.`,
              };
            }
            if (!seenShow.has(cleanAnnId)) {
              seenShow.add(cleanAnnId);
              show.push(cleanAnnId);
            }
          }
        }

        steps.push({ text, revealCandles, show });
      }
    }
  }

  // Validate optional challenge
  let challenge: ChartChallenge | undefined;
  if (chartObj.challenge !== undefined && chartObj.challenge !== null) {
    if (typeof chartObj.challenge !== 'object' || Array.isArray(chartObj.challenge)) {
      return { ok: false, error: `${label}: chart.challenge must be an object.` };
    }
    const chRec = chartObj.challenge as Record<string, unknown>;
    const prompt = stripHtmlTags(chRec.prompt);
    if (prompt.length < 5 || prompt.length > 200) {
      return {
        ok: false,
        error: `${label}: challenge prompt must be 5 to 200 characters.`,
      };
    }
    if (!Array.isArray(chRec.correctCandles) || chRec.correctCandles.length === 0) {
      return {
        ok: false,
        error: `${label}: challenge correctCandles must contain at least 1 valid candle index.`,
      };
    }
    const uniqueCorrect: number[] = [];
    for (const rawIdx of chRec.correctCandles) {
      if (!isValidIntInRange(rawIdx, 0, candles.length - 1)) {
        return {
          ok: false,
          error: `${label}: challenge candle index ${String(rawIdx)} is outside 0..${candles.length - 1}.`,
        };
      }
      if (uniqueCorrect.includes(rawIdx)) {
        return {
          ok: false,
          error: `${label}: challenge correctCandles contains duplicate index ${rawIdx}.`,
        };
      }
      uniqueCorrect.push(rawIdx);
    }
    challenge = {
      prompt,
      correctCandles: uniqueCorrect,
    };
  }

  const normalizedChart: CandleChartSpec = {
    candles,
    ...(annotations.length > 0 ? { annotations } : {}),
    ...(steps && steps.length > 0 ? { steps } : {}),
    ...(challenge ? { challenge } : {}),
  };

  if (JSON.stringify(normalizedChart).length > MAX_CHART_JSON_CHARS) {
    return {
      ok: false,
      error: `${label}: chart JSON cannot exceed ${MAX_CHART_JSON_CHARS.toLocaleString()} characters.`,
    };
  }

  return {
    ok: true,
    block: {
      id,
      type: 'candle_chart',
      ...(title ? { title } : {}),
      ...(caption ? { caption } : {}),
      description,
      chart: normalizedChart,
    },
  };
}

export function validateLessonBlocksForSave(
  rawBlocks: unknown
): { ok: true; blocks: Array<Record<string, unknown>> } | { ok: false; error: string } {
  if (!Array.isArray(rawBlocks)) {
    return { ok: false, error: 'Lesson blocks must be an array.' };
  }
  if (rawBlocks.length > MAX_BLOCKS_PER_LESSON) {
    return { ok: false, error: `A lesson cannot exceed ${MAX_BLOCKS_PER_LESSON} content blocks.` };
  }

  const normalized: Array<Record<string, unknown>> = [];
  for (let i = 0; i < rawBlocks.length; i += 1) {
    const item = rawBlocks[i];
    const blockLabel = `Block #${i + 1}`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: `${blockLabel}: Block must be an object.` };
    }
    const rec = item as Record<string, unknown>;
    const bType = typeof rec.type === 'string' ? rec.type.trim() : '';
    if (!bType) {
      return { ok: false, error: `${blockLabel}: Block type is required.` };
    }

    if (bType === 'callout') {
      const res = validateCalloutBlock(rec, `Callout block #${i + 1}`);
      if (res.ok === false) return res;
      normalized.push(res.block);
      continue;
    }

    if (bType === 'candle_chart') {
      const res = validateCandleChartBlock(rec, `Chart block #${i + 1}`);
      if (res.ok === false) return res;
      normalized.push(res.block);
      continue;
    }

    // Preserve all other block types untouched
    normalized.push(rec);
  }

  return { ok: true, blocks: normalized };
}
