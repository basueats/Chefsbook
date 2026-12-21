export function sanitizeHttpUrl(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const candidate =
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    if (!parsed.hostname || !parsed.hostname.includes('.')) return undefined;
    return parsed.href;
  } catch {
    return undefined;
  }
}

const SAFE_URL_IN_TEXT_REGEX = /((?:https?:\/\/|www\.)[^\s<>()]+)/i;

export function extractFirstSafeHttpUrl(text?: string | null): string | undefined {
  if (!text) return undefined;
  const match = SAFE_URL_IN_TEXT_REGEX.exec(text);
  if (!match || !match[1]) return undefined;
  let token = match[1].trim();
  while (token.length > 0 && /[.,;:!?)]$/.test(token)) {
    token = token.slice(0, -1);
  }
  return sanitizeHttpUrl(token);
}
