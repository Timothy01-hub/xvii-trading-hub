const BUNDLE_SRC_RE = /\/assets\/index-[^"'?#\s>]+\.js\b/i;
const SCRIPT_TAG_RE = /<script\b[^>]*?\s+src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/gi;

function matchBundleSrc(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = value.match(BUNDLE_SRC_RE);
  return match ? match[0] : null;
}

export function getLoadedBundleSrc(): string | null {
  if (typeof document === 'undefined') return null;
  try {
    const scripts = document.querySelectorAll('script[src]');
    for (const script of Array.from(scripts)) {
      const rawSrc = script.getAttribute('src') || (script as HTMLScriptElement).src;
      const found = matchBundleSrc(rawSrc);
      if (found) return found;
    }
  } catch {
    return null;
  }
  return null;
}

export function extractBundleSrc(html: string): string | null {
  if (!html || typeof html !== 'string') return null;
  const cleaned = html.replace(/<!--[\s\S]*?-->/g, '');
  SCRIPT_TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SCRIPT_TAG_RE.exec(cleaned)) !== null) {
    const rawSrc = match[1] ?? match[2] ?? match[3] ?? '';
    const found = matchBundleSrc(rawSrc);
    if (found) return found;
  }
  return null;
}
