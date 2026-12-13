export function normalizeZambianPhone(raw: string): string {
  const cleaned = raw.trim().replace(/[\s\-()]/g, '');
  if (/^0[579]\d{8}$/.test(cleaned)) {
    return `+260${cleaned.slice(1)}`;
  }
  if (/^260[579]\d{8}$/.test(cleaned)) {
    return `+${cleaned}`;
  }
  return cleaned;
}

export function isValidPhone(raw: string): boolean {
  const normalized = normalizeZambianPhone(raw);
  return /^\+260[579]\d{8}$/.test(normalized) || /^\+[1-9]\d{7,14}$/.test(normalized);
}

export function validateZambianMobileMoney(
  raw: string,
  method: 'airtel_money' | 'mtn_money'
): { valid: boolean; normalized: string; error?: string } {
  const normalized = normalizeZambianPhone(raw);
  if (!/^\+260[579]\d{8}$/.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'Enter a valid 10-digit Zambian mobile money number (e.g. 0971234567 or +260961234567).',
    };
  }
  const prefix = normalized.slice(4, 6); // e.g. '97', '77', '96', '76'
  if (method === 'airtel_money' && !['97', '77', '57'].includes(prefix)) {
    return {
      valid: false,
      normalized,
      error: 'Airtel Money numbers in Zambia start with 097, 077, or 057 (e.g. +260 97...).',
    };
  }
  if (method === 'mtn_money' && !['96', '76', '56'].includes(prefix)) {
    return {
      valid: false,
      normalized,
      error: 'MTN Mobile Money numbers in Zambia start with 096, 076, or 056 (e.g. +260 96...).',
    };
  }
  return { valid: true, normalized };
}

export function isValidEmail(raw: string): boolean {
  const email = raw.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

export function isValidNrc(raw: string): boolean {
  return /^\d{6}\/\d{2}\/\d$/.test(raw.trim());
}

export function isValidPassword(raw: string): boolean {
  return typeof raw === 'string' && raw.length >= 8 && raw.length <= 128;
}

export function sanitizeText(raw: unknown, maxLen = 500): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, maxLen);
}

export function sanitizePromoCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
}

