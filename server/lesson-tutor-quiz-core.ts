// Pure, DB-free and AI-free helpers for AI Tutor "Quiz me" practice mode.

export type TutorQuizDifficulty = 'easy' | 'medium' | 'hard';
export type TutorMasteryLevel = 'getting_started' | 'practising' | 'confident' | 'mastered';

export interface ValidatedTutorQuiz {
  question: string;
  options: [string, string, string, string];
  correctIndex: number;
  explanation: string;
}

function stripHtmlAndTrim(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts and parses a single JSON object from raw LLM output, tolerating
 * markdown code fences and conversational text before or after the JSON object.
 */
export function parseQuizJson(text: string): unknown | null {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  // Try direct parse first, or fenced block extraction.
  const withoutFences = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  for (const candidate of [trimmed, withoutFences]) {
    if (candidate.startsWith('{') && candidate.endsWith('}')) {
      try {
        return JSON.parse(candidate) as unknown;
      } catch {
        // Fall through to balanced-brace scanner.
      }
    }
  }

  // Scan for the first balanced JSON object while respecting string literals.
  const start = trimmed.indexOf('{');
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        const slice = trimmed.slice(start, i + 1);
        try {
          return JSON.parse(slice) as unknown;
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}

export function validateQuiz(obj: unknown): ValidatedTutorQuiz | null {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const record = obj as Record<string, unknown>;

  if (typeof record.question !== 'string') return null;
  const question = stripHtmlAndTrim(record.question);
  if (question.length < 10 || question.length > 300) return null;

  if (!Array.isArray(record.options) || record.options.length !== 4) return null;
  const cleanOptions: string[] = [];
  for (const item of record.options) {
    if (typeof item !== 'string') return null;
    const cleaned = stripHtmlAndTrim(item);
    if (cleaned.length === 0 || cleaned.length > 200) return null;
    cleanOptions.push(cleaned);
  }

  const uniqueLower = new Set(cleanOptions.map((o) => o.toLowerCase()));
  if (uniqueLower.size !== 4) return null;

  if (
    typeof record.correctIndex !== 'number' ||
    !Number.isInteger(record.correctIndex) ||
    record.correctIndex < 0 ||
    record.correctIndex > 3
  ) {
    return null;
  }

  if (typeof record.explanation !== 'string') return null;
  const explanation = stripHtmlAndTrim(record.explanation);
  if (explanation.length < 10 || explanation.length > 400) return null;

  return {
    question,
    options: [cleanOptions[0], cleanOptions[1], cleanOptions[2], cleanOptions[3]],
    correctIndex: record.correctIndex,
    explanation,
  };
}

export function shuffleOptions(quiz: ValidatedTutorQuiz): ValidatedTutorQuiz {
  const indexed = quiz.options.map((text, idx) => ({
    text,
    isCorrect: idx === quiz.correctIndex,
  }));

  for (let i = indexed.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = indexed[i];
    indexed[i] = indexed[j];
    indexed[j] = tmp;
  }

  const newCorrectIndex = indexed.findIndex((item) => item.isCorrect);
  return {
    question: quiz.question,
    options: [indexed[0].text, indexed[1].text, indexed[2].text, indexed[3].text],
    correctIndex: newCorrectIndex,
    explanation: quiz.explanation,
  };
}

export function computeMastery(params: {
  asked: number;
  correct: number;
  bestStreak: number;
}): TutorMasteryLevel {
  const asked = Math.max(0, Math.floor(params.asked || 0));
  const correct = Math.max(0, Math.floor(params.correct || 0));
  const bestStreak = Math.max(0, Math.floor(params.bestStreak || 0));

  if (asked < 3) return 'getting_started';
  if (asked >= 8 && correct * 100 >= asked * 85 && bestStreak >= 4) return 'mastered';
  if (asked >= 5 && correct * 100 >= asked * 70) return 'confident';
  return 'practising';
}

export function pickDifficulty(params: {
  courseLevel: string;
  currentStreak: number;
  lastWasIncorrect: boolean | number;
}): TutorQuizDifficulty {
  const level = String(params.courseLevel || '').trim().toLowerCase();
  let idx = level === 'advanced' ? 2 : level === 'intermediate' ? 1 : 0;

  if (Boolean(params.lastWasIncorrect)) {
    idx = Math.max(0, idx - 1);
  } else if (Number(params.currentStreak || 0) >= 3) {
    idx = Math.min(2, idx + 1);
  }

  return (['easy', 'medium', 'hard'] as const)[idx];
}
