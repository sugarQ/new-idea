import { FORBIDDEN_ANALYTICS_PII_KEYS } from './telemetry';

export type ErrorMonitorLevel = 'error' | 'warning' | 'info';

export interface ErrorBreadcrumb {
  timestamp: string;
  category: string;
  message: string;
  level: ErrorMonitorLevel;
  data?: Record<string, unknown>;
}

export interface ErrorReport {
  id: string;
  timestamp: string;
  level: ErrorMonitorLevel;
  name: string;
  message: string;
  stack?: string;
  tags: Record<string, string>;
  extra: Record<string, unknown>;
  breadcrumbs: ErrorBreadcrumb[];
}

export interface ErrorMonitorContext {
  tags?: Record<string, unknown>;
  extra?: Record<string, unknown>;
  level?: ErrorMonitorLevel;
}

export type ErrorMonitorSink = (report: ErrorReport) => void | Promise<void>;

const MAX_BUFFERED_REPORTS = 50;
const MAX_BREADCRUMBS = 50;
const MAX_DEPTH = 6;
const MAX_ARRAY_LENGTH = 50;
const MAX_OBJECT_KEYS = 50;
const MAX_STRING_LENGTH = 2_000;
const MAX_FULL_SCRUB_LENGTH = 524_288;
const SCRUB_CHUNK_SIZE = 65_536;
const SCRUB_CHUNK_OVERLAP = 2_048;

const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const EXTRA_SECRET_KEYS: ReadonlyArray<string> = [
  'authorization',
  'proxy_authorization',
  'cookie',
  'setcookie',
  'token',
  'authtoken',
  'sessiontoken',
  'x_session_token',
  'x-session-token',
  'csrftoken',
  'x_csrf_token',
  'x-csrf-token',
  'access_token',
  'x_access_token',
  'refresh_token',
  'x_refresh_token',
  'id_token',
  'x_id_token',
  'identity_token',
  'api_key',
  'apikey',
  'client_secret',
  'dsn',
  'password',
  'passwd',
  'secret',
  'bearer',
  'x-api-key',
  'x-auth-token',
  'body_weight_kg',
  'home_lat',
  'home_lon',
  'user_lat',
  'user_lon',
  'gps_lat',
  'gps_lon',
  'latitude',
  'longitude',
  'start_lat',
  'start_lon',
  'end_lat',
  'end_lon',
];

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[._-]/g, '');
}

const REDACTED_EXACT_KEYS = new Set(
  [...FORBIDDEN_ANALYTICS_PII_KEYS, ...EXTRA_SECRET_KEYS].map((k) => k.toLowerCase())
);
const REDACTED_NORMALIZED_KEYS = new Set(
  [...FORBIDDEN_ANALYTICS_PII_KEYS, ...EXTRA_SECRET_KEYS].map((k) => normalizeKey(k))
);

const BEARER_REGEX =
  /\bBearer\s+(?:(\\\\\\")([A-Za-z0-9._~+/=:%$-]+)(\\\\\\")?|(\\")([A-Za-z0-9._~+/=:%$-]+)(\\")?|"[A-Za-z0-9._~+/=:%$-]+"?|'[A-Za-z0-9._~+/=:%$-]+'?|[A-Za-z0-9._~+/=:%$-]+)/gi;
// Handle JSON-stringified (and double-encoded) header strings/arrays before raw line-bounded patterns.
const JSON_HEADER_KEY_REGEX = /"((?:Proxy-)?Authorization|(?:Set-)?Cookie)"(\s*:\s*)/gi;
const ESCAPED_JSON_HEADER_KEY_REGEX =
  /\\"((?:Proxy-)?Authorization|(?:Set-)?Cookie)\\"((?:\s|\\[nrt])*:(?:\s|\\[nrt])*)/gi;
const RAW_AUTH_OR_COOKIE_HEADER_REGEX =
  /(?<![A-Za-z0-9_-])((?:Proxy-)?Authorization|(?:Set-)?Cookie)(\s*[:=]\s*)/gi;
const AUTH_HEADER_VALUE_SCHEME_REGEX = /^(Basic|Bearer|Token|Digest)\s+/i;
const URL_AUTH_WS_PART =
  '(?:[\\u0000-\\u0009\\u000b\\u000c\\u000e-\\u0020\\u00a0\\u2028\\u2029+]|%20|%0[0-9bc]|%1[0-9a-f]|%c2%a0|%e2%80%a[89])';
const URL_AUTH_SCHEME_REGEX = new RegExp(`^(Basic|Bearer|Token|Digest)${URL_AUTH_WS_PART}+`, 'i');
const URL_DIGEST_SCHEME_REGEX = new RegExp(`^Digest(?:${URL_AUTH_WS_PART}|$)`, 'i');
const URL_AUTH_REGEX = /:\/\/([^\s/?#@]+)@/g;
const JWT_REGEX = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}(?![A-Za-z0-9_-])/g;
// Leading negative lookbehind avoids O(n^2) backtracking across long dotted/hyphenated tokens.
const EMAIL_REGEX =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g;
// Allow form-'+' separators only after '%2B'/'%2b' so arithmetic like 'total=100+200+300+400' stays intact.
const E164_PHONE_CORE_ENCODED =
  '%2[Bb]\\d{1,3}(?:(?:%20|\\+|%2[Dd]|[\\s-])?(?:\\(|%28)\\d{1,4}(?:\\)|%29))?(?:(?:%20|\\+|%2[Dd]|[\\s-])?\\d){6,14}';
const E164_PHONE_CORE_LITERAL =
  '\\+\\d{1,3}(?:(?:%20|%2[Dd]|[\\s-])?(?:\\(|%28)\\d{1,4}(?:\\)|%29))?(?:(?:%20|%2[Dd]|[\\s-])?\\d){6,14}';
const E164_PHONE_REGEX = new RegExp(
  `(?:${E164_PHONE_CORE_ENCODED}|${E164_PHONE_CORE_LITERAL})(?!\\d)`,
  'g'
);
const E164_ENCODED_PHONE_REGEX = new RegExp(`${E164_PHONE_CORE_ENCODED}(?!\\d)`, 'g');
const E164_ENCODED_PHONE_HEAD_REGEX = new RegExp(`^${E164_PHONE_CORE_ENCODED}$`);
const E164_PHONE_HEAD_REGEX = new RegExp(
  `^(?:${E164_PHONE_CORE_ENCODED}|${E164_PHONE_CORE_LITERAL})$`
);
const FORM_URL_PLUS_E164_CORE =
  '\\+\\d{1,3}(?:(?:%20|\\+|%2[Dd]|[\\s-])?(?:\\(|%28)\\d{1,4}(?:\\)|%29))?(?:(?:%20|\\+|%2[Dd]|[\\s-])?\\d){6,14}';
const FORM_URL_PLUS_E164_REGEX = new RegExp(
  `(?:(?<=^|[:;,()\\[\\]\\s+])|(?<=%(?:20|2[Cc]|3[AaBb]|2[89]|5[BbDd])))${FORM_URL_PLUS_E164_CORE}(?!\\d)`,
  'g'
);
const FORM_URL_PLUS_E164_HEAD_REGEX = new RegExp(`^${FORM_URL_PLUS_E164_CORE}$`);
const CN_MOBILE_REGEX = /(?:(?<!\d)|(?<=%20))1[3-9]\d(?:(?:%20|%2[Dd]|[\s-])?\d{4}){2}(?!\d)/g;
const CN_MOBILE_PREFIX_REGEX = /^1[3-9]\d(?:(?:%20|%2[Dd]|[\s-])?\d{4}){2}(?!\d)/;
const FORM_URL_PLUS_CN_MOBILE_REGEX =
  /(?:(?<![A-Za-z0-9_])|(?<=%20))1[3-9]\d(?:(?:\+|%20|%2[Dd]|[\s-])\d{4}){2}(?!\d)/g;
const URL_CN_MOBILE_PREFIX_REGEX = /^1[3-9]\d(?:(?:\+|%2[Bb]|%20|%2[Dd]|[\s-])?\d{4}){2}(?!\d)/;
const URL_CN_MOBILE_STICKY_REGEX = /1[3-9]\d(?:(?:\+|%2[Bb]|%20|%2[Dd]|[\s-])?\d{4}){2}(?!\d)/y;
const PLUS_INTERNAL_CN_MOBILE_REGEX =
  /(^|[:;,()\[\]\s+&=])(\+|%2[Bb])(1[3-9]\d(?:(?:\+|%2[Bb])\d{4}(?:(?:\+|%2[Bb]|%20|%2[Dd]|[\s-])?\d{4})|(?:%20|%2[Dd]|[\s-])?\d{4}(?:\+|%2[Bb])\d{4})(?!\d))/g;
const KV_GPS_REGEX =
  /\blat(?:itude)?[=:\s]+-?(?:90(?:\.0+)?|[1-8]?\d(?:\.\d+)?)[,;\s]+(?:lon(?:gitude)?|lng)[=:\s]+-?(?:180(?:\.0+)?|1[0-7]\d(?:\.\d+)?|[1-9]?\d(?:\.\d+)?)(?!\d)/gi;
const GPS_PAIR_REGEX =
  /(?<![\d.])-?(?:90(?:\.0{3,})?|[1-8]?\d\.\d{3,})\s*,\s*-?(?:180(?:\.0{3,})?|1[0-7]\d\.\d{3,}|[1-9]?\d\.\d{3,})(?!\d)/g;

const ISO_TIMESTAMP_PARTS_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|([+-])(\d{2}):(\d{2}))$/;

const bufferedReports: ErrorReport[] = [];
const breadcrumbs: ErrorBreadcrumb[] = [];
let activeSink: ErrorMonitorSink | null = null;
let reportSeq = 0;

function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase();
  if (REDACTED_EXACT_KEYS.has(lower)) return true;
  return REDACTED_NORMALIZED_KEYS.has(normalizeKey(lower));
}

function safeGet(obj: object, key: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: (obj as Record<string, unknown>)[key] };
  } catch {
    return { ok: false };
  }
}

function safeKeys(obj: object): string[] | null {
  try {
    return Object.keys(obj);
  } catch {
    return null;
  }
}

function safeObjectTag(value: unknown): string {
  try {
    return Object.prototype.toString.call(value);
  } catch {
    return '[UNREADABLE]';
  }
}

function safeIsArray(value: unknown): value is unknown[] {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function safeIsArrayBufferView(value: unknown): boolean {
  try {
    return ArrayBuffer.isView(value);
  } catch {
    return false;
  }
}

function safeInstanceOf(value: unknown, ctor: abstract new (...args: never[]) => unknown): boolean {
  try {
    return value instanceof ctor;
  } catch {
    return false;
  }
}

function safeDefineProp(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function safeToString(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return value;
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint' ||
    typeof value === 'symbol'
  ) {
    return String(value);
  }
  if (typeof value === 'function') return '[Function]';
  const tag = safeObjectTag(value);
  if (tag === '[UNREADABLE]') return '[UNREADABLE]';
  try {
    if (tag === '[object String]') return String.prototype.valueOf.call(value);
    if (tag === '[object Number]') return String(Number.prototype.valueOf.call(value));
    if (tag === '[object Boolean]') return String(Boolean.prototype.valueOf.call(value));
    if (tag === '[object Date]') {
      const ms = Date.prototype.getTime.call(value);
      return Number.isNaN(ms) ? 'Invalid Date' : Date.prototype.toISOString.call(value);
    }
    if (tag === '[object RegExp]') return RegExp.prototype.toString.call(value);
    if (tag === '[object URL]') return formatSafeUrl(value);
    return String(value);
  } catch {
    return '[UNSERIALIZABLE]';
  }
}

const REDACTED_MARKER = '[REDACTED]';
const ENCODED_REDIRECT_ACTION_REGEX = /%(?:25)?(?:3d|40|20|2b|2c)/i;
const ENCODED_URL_MARKER_REGEX =
  /https?%(?:25)?3a%(?:25)?2f%(?:25)?2f|%(?:25)?2f%(?:25)?2f|%(?:25)?3f|%(?:25)?23/i;

function replaceBearer(
  _match: string,
  openDblEscQuote?: string,
  _dblEscToken?: string,
  closeDblEscQuote?: string,
  openEscQuote?: string,
  _escToken?: string,
  closeEscQuote?: string
): string {
  if (openDblEscQuote) {
    return `Bearer ${openDblEscQuote}[REDACTED]${closeDblEscQuote ?? ''}`;
  }
  if (openEscQuote) {
    return `Bearer ${openEscQuote}[REDACTED]${closeEscQuote ?? ''}`;
  }
  return 'Bearer [REDACTED]';
}

function replaceAuthHeader(_match: string, headerName: string, value: string): string {
  const schemeMatch = AUTH_HEADER_VALUE_SCHEME_REGEX.exec(value);
  if (schemeMatch) {
    return `${headerName}: ${schemeMatch[1]} [REDACTED]`;
  }
  return `${headerName}: [REDACTED]`;
}

function scanJsonHeaderStringEnd(text: string, quoteIdx: number): number {
  let p = quoteIdx + 1;
  while (p < text.length) {
    const ch = text.charCodeAt(p);
    if (ch === 13 || ch === 10) return p;
    if (ch === 34) return p + 1;
    if (ch === 92) {
      if (p + 1 >= text.length) return p + 1;
      const next = text.charCodeAt(p + 1);
      if (next === 13 || next === 10) return p + 1;
      p += 2;
      continue;
    }
    p += 1;
  }
  return text.length;
}

function scanEscapedJsonHeaderStringEnd(text: string, openIdx: number): number {
  let p = openIdx + 2;
  while (p < text.length) {
    const ch = text.charCodeAt(p);
    if (ch === 13 || ch === 10) return p;
    if (ch === 34) return p;
    if (ch === 92) {
      let k = 1;
      while (p + k < text.length && text.charCodeAt(p + k) === 92) {
        k += 1;
      }
      const nextIdx = p + k;
      if (nextIdx >= text.length) return nextIdx;
      const nextCh = text.charCodeAt(nextIdx);
      if (nextCh === 13 || nextCh === 10) return nextIdx;
      if (nextCh === 34) {
        // Even backslashes belong to outer '\\' pairs before an unescaped outer '"'.
        if ((k & 1) === 0) return nextIdx;
        // k = 1, 5, 9, ... => even inner backslashes followed by closing inner '\"'.
        if ((k & 3) === 1) return nextIdx + 1;
        // k = 3, 7, 11, ... => escaped inner quote '\\\"'; remain inside value.
      }
      p = nextIdx + 1;
      continue;
    }
    p += 1;
  }
  return text.length;
}

function isJsonKeywordAt(text: string, idx: number, keyword: string): boolean {
  if (!text.startsWith(keyword, idx)) return false;
  const after = idx + keyword.length;
  if (after >= text.length) return true;
  const ch = text.charCodeAt(after);
  return !(
    (ch >= 65 && ch <= 90) ||
    (ch >= 97 && ch <= 122) ||
    (ch >= 48 && ch <= 57) ||
    ch === 95
  );
}

function isJsonArrayContinuation(
  text: string,
  peek: number,
  escaped: boolean,
  braceDepth: number
): boolean {
  if (peek >= text.length) return false;
  const pc = text.charCodeAt(peek);
  return (
    pc === 93 || // ]
    pc === 44 || // ,
    pc === 91 || // [
    pc === 123 || // {
    (braceDepth > 0 && pc === 125) || // }
    pc === 45 || // -
    (pc >= 48 && pc <= 57) || // 0-9
    (!escaped && pc === 34) ||
    (escaped && pc === 92 && peek + 1 < text.length && text.charCodeAt(peek + 1) === 34) ||
    isJsonKeywordAt(text, peek, 'null') ||
    isJsonKeywordAt(text, peek, 'true') ||
    isJsonKeywordAt(text, peek, 'false')
  );
}

function isEscapedJsonWsAt(text: string, idx: number): boolean {
  if (idx + 1 >= text.length || text.charCodeAt(idx) !== 92) return false;
  const next = text.charCodeAt(idx + 1);
  return next === 110 || next === 114 || next === 116;
}

function scanJsonHeaderArrayEnd(
  text: string,
  bracketIdx: number,
  escaped: boolean
): { end: number; hasContent: boolean } {
  let p = bracketIdx + 1;
  let inString = false;
  let hasContent = false;
  let arrayDepth = 1;
  let braceDepth = 0;
  while (p < text.length) {
    const ch = text.charCodeAt(p);
    if (inString) {
      if (ch === 13 || ch === 10) return { end: p, hasContent: true };
      if (!escaped) {
        if (ch === 34) {
          inString = false;
          p += 1;
          continue;
        }
        if (ch === 92) {
          if (p + 1 >= text.length) return { end: p + 1, hasContent: true };
          const next = text.charCodeAt(p + 1);
          if (next === 13 || next === 10) return { end: p + 1, hasContent: true };
          p += 2;
          continue;
        }
        p += 1;
        continue;
      }
      if (ch === 34) return { end: p, hasContent: true };
      if (ch === 92) {
        let k = 1;
        while (p + k < text.length && text.charCodeAt(p + k) === 92) {
          k += 1;
        }
        const nextIdx = p + k;
        if (nextIdx >= text.length) return { end: nextIdx, hasContent: true };
        const nextCh = text.charCodeAt(nextIdx);
        if (nextCh === 13 || nextCh === 10) return { end: nextIdx, hasContent: true };
        if (nextCh === 34) {
          if ((k & 1) === 0) return { end: nextIdx, hasContent: true };
          if ((k & 3) === 1) {
            inString = false;
            p = nextIdx + 1;
            continue;
          }
        }
        p = nextIdx + 1;
        continue;
      }
      p += 1;
      continue;
    }
    if (ch === 91) {
      arrayDepth += 1;
      hasContent = true;
      p += 1;
      continue;
    }
    if (ch === 93) {
      arrayDepth -= 1;
      if (arrayDepth === 0) return { end: p + 1, hasContent };
      p += 1;
      continue;
    }
    if (ch === 123) {
      braceDepth += 1;
      hasContent = true;
      p += 1;
      continue;
    }
    if (ch === 125 && braceDepth > 0) {
      braceDepth -= 1;
      p += 1;
      continue;
    }
    if (ch === 32 || ch === 9 || ch === 44) {
      p += 1;
      continue;
    }
    if (escaped && isEscapedJsonWsAt(text, p)) {
      const next = text.charCodeAt(p + 1);
      if (next === 116) {
        p += 2;
        continue;
      }
      let peek = p + 2;
      while (peek < text.length) {
        const pc = text.charCodeAt(peek);
        if (pc === 32 || pc === 9 || pc === 13 || pc === 10) {
          peek += 1;
        } else if (isEscapedJsonWsAt(text, peek)) {
          peek += 2;
        } else {
          break;
        }
      }
      if (isJsonArrayContinuation(text, peek, escaped, braceDepth)) {
        p = peek;
        continue;
      }
      return { end: p, hasContent };
    }
    if (ch === 13 || ch === 10) {
      let peek = p + 1;
      while (peek < text.length) {
        const pc = text.charCodeAt(peek);
        if (pc === 32 || pc === 9 || pc === 13 || pc === 10) {
          peek += 1;
        } else if (escaped && isEscapedJsonWsAt(text, peek)) {
          peek += 2;
        } else {
          break;
        }
      }
      if (isJsonArrayContinuation(text, peek, escaped, braceDepth)) {
        p = peek;
        continue;
      }
      return { end: p, hasContent };
    }
    if (!escaped && ch === 34) {
      inString = true;
      hasContent = true;
      p += 1;
      continue;
    }
    if (escaped && ch === 92 && p + 1 < text.length && text.charCodeAt(p + 1) === 34) {
      inString = true;
      hasContent = true;
      p += 2;
      continue;
    }
    if (escaped && ch === 34) return { end: p, hasContent };
    hasContent = true;
    p += 1;
  }
  return { end: text.length, hasContent };
}

function redactJsonHeaders(text: string, escaped: boolean): string {
  const keyRegex = escaped ? ESCAPED_JSON_HEADER_KEY_REGEX : JSON_HEADER_KEY_REGEX;
  keyRegex.lastIndex = 0;
  let result = '';
  let lastCopied = 0;
  let match: RegExpExecArray | null;
  while ((match = keyRegex.exec(text)) !== null) {
    const valStart = keyRegex.lastIndex;
    if (valStart >= text.length) break;
    const firstCh = text.charCodeAt(valStart);
    if (
      (!escaped && firstCh === 34) ||
      (escaped &&
        firstCh === 92 &&
        valStart + 1 < text.length &&
        text.charCodeAt(valStart + 1) === 34)
    ) {
      const valEnd = escaped
        ? scanEscapedJsonHeaderStringEnd(text, valStart)
        : scanJsonHeaderStringEnd(text, valStart);
      const replacement = escaped ? '\\"[REDACTED]\\"' : '"[REDACTED]"';
      if (valEnd - valStart !== replacement.length || text.slice(valStart, valEnd) !== replacement) {
        result += text.slice(lastCopied, valStart) + replacement;
        lastCopied = valEnd;
      }
      keyRegex.lastIndex = valEnd;
    } else if (firstCh === 91) {
      const arr = scanJsonHeaderArrayEnd(text, valStart, escaped);
      if (arr.hasContent) {
        const replacement = escaped ? '[\\"[REDACTED]\\"]' : '["[REDACTED]"]';
        if (
          arr.end - valStart !== replacement.length ||
          text.slice(valStart, arr.end) !== replacement
        ) {
          result += text.slice(lastCopied, valStart) + replacement;
          lastCopied = arr.end;
        }
      }
      keyRegex.lastIndex = arr.end;
    }
  }
  if (lastCopied === 0) return text;
  return result + text.slice(lastCopied);
}

function isUrlParamDelim(ch: number): boolean {
  return ch === 63 || ch === 38 || ch === 59 || ch === 35;
}

function isHorizontalUrlWs(ch: number): boolean {
  return (ch <= 32 && ch !== 10 && ch !== 13) || ch === 160 || ch === 8232 || ch === 8233;
}

function skipUrlAuthWs(text: string, start: number): number {
  let p = start;
  while (p < text.length) {
    const ch = text.charCodeAt(p);
    if (isHorizontalUrlWs(ch)) {
      p += 1;
      continue;
    }
    if (ch === 37 && p + 2 < text.length) {
      const c1 = text.charCodeAt(p + 1);
      const c2 = text.charCodeAt(p + 2);
      if (c1 === 50 && c2 === 48) {
        p += 3; // %20
        continue;
      }
      if (
        c1 === 48 &&
        ((c2 >= 48 && c2 <= 57) || c2 === 66 || c2 === 98 || c2 === 67 || c2 === 99)
      ) {
        p += 3; // %00-%09, %0B, %0C (excludes %0A LF and %0D CR)
        continue;
      }
      if (c1 === 49 && parseHexDigit(c2) !== -1) {
        p += 3; // %10-%1F
        continue;
      }
      if (
        p + 5 < text.length &&
        (c1 === 67 || c1 === 99) &&
        c2 === 50 &&
        text.charCodeAt(p + 3) === 37 &&
        (text.charCodeAt(p + 4) === 65 || text.charCodeAt(p + 4) === 97) &&
        text.charCodeAt(p + 5) === 48
      ) {
        p += 6; // %C2%A0
        continue;
      }
      if (
        p + 8 < text.length &&
        (c1 === 69 || c1 === 101) &&
        c2 === 50 &&
        text.charCodeAt(p + 3) === 37 &&
        text.charCodeAt(p + 4) === 56 &&
        text.charCodeAt(p + 5) === 48 &&
        text.charCodeAt(p + 6) === 37 &&
        (text.charCodeAt(p + 7) === 65 || text.charCodeAt(p + 7) === 97) &&
        (text.charCodeAt(p + 8) === 56 || text.charCodeAt(p + 8) === 57)
      ) {
        p += 9; // %E2%80%A8 or %E2%80%A9
        continue;
      }
    }
    break;
  }
  return p;
}

function isUrlJsonHardBoundary(ch: number): boolean {
  return ch === 34 || ch === 39 || ch === 60 || ch === 62 || ch === 92; // " ' < > \
}

function isAfterRedactedUrlParam(text: string, pos: number, isAuth = false): boolean {
  if (pos >= text.length) return true;
  const ch = text.charCodeAt(pos);
  if (
    ch === 38 || // &
    ch === 35 || // #
    ch === 63 || // ?
    ch === 44 || // ,
    ch === 41 || // )
    ch === 93 || // ]
    ch === 125 || // }
    ch === 96 // `
  ) {
    return true;
  }
  if (ch === 59) {
    // Allow trailing ';' only when followed by EOF or a non-auth boundary (never ';sid=secret' or '; Basic secret').
    if (pos + 1 >= text.length) return true;
    const nextCh = text.charCodeAt(pos + 1);
    if (isHorizontalUrlWs(nextCh)) {
      const wsEnd = skipUrlAuthWs(text, pos + 1);
      if (
        wsEnd < text.length &&
        (URL_AUTH_SCHEME_REGEX.test(text.slice(wsEnd, wsEnd + 32)) ||
          (isAuth && looksLikeDigestParam(text, wsEnd)))
      ) {
        return false;
      }
      return true;
    }
    return nextCh === 38 || nextCh === 35 || nextCh === 63 || isPlainUrlBoundary(nextCh);
  }
  if (isHorizontalUrlWs(ch)) {
    const wsEnd = skipUrlAuthWs(text, pos);
    if (wsEnd < text.length && text.charCodeAt(wsEnd) === 59) {
      return isAfterRedactedUrlParam(text, wsEnd, isAuth);
    }
    if (wsEnd < text.length && URL_AUTH_SCHEME_REGEX.test(text.slice(wsEnd, wsEnd + 32))) {
      return false;
    }
    return true;
  }
  return isPlainUrlBoundary(ch);
}

function getAlreadyRedactedUrlHeaderEnd(
  text: string,
  valueStart: number,
  isAuth: boolean
): number {
  if (text.startsWith(REDACTED_MARKER, valueStart)) {
    return valueStart + REDACTED_MARKER.length;
  }
  if (isAuth) {
    const schemeMatch = AUTH_HEADER_VALUE_SCHEME_REGEX.exec(text.slice(valueStart, valueStart + 16));
    if (schemeMatch) {
      const afterScheme = valueStart + schemeMatch[0].length;
      if (text.startsWith(REDACTED_MARKER, afterScheme)) {
        return afterScheme + REDACTED_MARKER.length;
      }
    }
  }
  return -1;
}

function replaceRawHeaders(
  text: string,
  urlRanges: ReadonlyArray<readonly [number, number]>
): string {
  RAW_AUTH_OR_COOKIE_HEADER_REGEX.lastIndex = 0;
  let result = '';
  let lastCopied = 0;
  let rangeIdx = 0;
  let match: RegExpExecArray | null;
  while ((match = RAW_AUTH_OR_COOKIE_HEADER_REGEX.exec(text)) !== null) {
    const matchIdx = match.index;
    const headerName = match[1]!;
    const sep = match[2]!;
    const valueStart = matchIdx + headerName.length + sep.length;
    if (valueStart >= text.length) break;
    const firstCh = text.charCodeAt(valueStart);
    if (firstCh === 10 || firstCh === 13) continue;
    while (rangeIdx < urlRanges.length && urlRanges[rangeIdx]![1] <= matchIdx) {
      rangeIdx += 1;
    }
    const activeRange = urlRanges[rangeIdx];
    const inUrlRange =
      activeRange !== undefined && matchIdx >= activeRange[0] && valueStart <= activeRange[1];
    const isAuth = headerName.length >= 13; // 'Authorization' (13) / 'Proxy-Authorization' (19) vs 'Cookie' (6) / 'Set-Cookie' (10)
    const isUrlEq = inUrlRange && sep.trim() === '=';
    if (isUrlEq && matchIdx > 0) {
      const prevCh = text.charCodeAt(matchIdx - 1);
      const afterRedacted = valueStart + REDACTED_MARKER.length;
      if (
        (isUrlParamDelim(prevCh) || isHorizontalUrlWs(prevCh)) &&
        text.startsWith(REDACTED_MARKER, valueStart) &&
        isAfterRedactedUrlParam(text, afterRedacted, isAuth)
      ) {
        // Preserve an already-redacted URL param in O(1) so JSON/HTTP lines stay intact.
        RAW_AUTH_OR_COOKIE_HEADER_REGEX.lastIndex = afterRedacted;
        continue;
      }
    } else if (inUrlRange) {
      const afterRedacted = getAlreadyRedactedUrlHeaderEnd(text, valueStart, isAuth);
      if (afterRedacted !== -1) {
        const nextCh = afterRedacted < text.length ? text.charCodeAt(afterRedacted) : 0;
        if (afterRedacted >= text.length || nextCh === 10 || nextCh === 13 || isUrlJsonHardBoundary(nextCh)) {
          RAW_AUTH_OR_COOKIE_HEADER_REGEX.lastIndex = afterRedacted;
          continue;
        }
      }
    }
    let lineEnd = valueStart;
    while (lineEnd < text.length) {
      const c = text.charCodeAt(lineEnd);
      if (c === 10 || c === 13) break;
      if (inUrlRange && (isUrlJsonHardBoundary(c) || (isUrlEq && (c === 38 || c === 35)))) {
        break;
      }
      lineEnd += 1;
    }
    const value = text.slice(valueStart, lineEnd);
    const replacement = isUrlEq
      ? `${headerName}=[REDACTED]`
      : isAuth
        ? replaceAuthHeader('', headerName, value)
        : `${headerName}: [REDACTED]`;
    result += text.slice(lastCopied, matchIdx) + replacement;
    lastCopied = lineEnd;
    RAW_AUTH_OR_COOKIE_HEADER_REGEX.lastIndex = lineEnd;
  }
  if (lastCopied === 0) return text;
  return result + text.slice(lastCopied);
}

function replaceUrlAuth(_match: string, userinfo: string): string {
  return userinfo.includes(':') ? '://[REDACTED]:[REDACTED]@' : '://[REDACTED]@';
}

function safeDecodeUrlKey(rawKey: string): string {
  let current = rawKey;
  for (let pass = 0; pass < 2; pass += 1) {
    if (!current.includes('%')) break;
    const next = safeDecodeUriComponent(current);
    if (next === current) break;
    current = next;
  }
  return current;
}

function isSensitiveUrlKey(rawKey: string): boolean {
  if (isSensitiveKey(rawKey)) return true;
  if (!rawKey.includes('%')) return false;
  const decoded = safeDecodeUrlKey(rawKey);
  return decoded !== rawKey && isSensitiveKey(decoded);
}

function isAuthUrlKey(rawKey: string): boolean {
  const candidate = rawKey.includes('%') ? safeDecodeUrlKey(rawKey) : rawKey;
  const normalized = normalizeKey(candidate);
  return normalized === 'authorization' || normalized === 'proxyauthorization';
}

function isCookieUrlKey(rawKey: string): boolean {
  const candidate = rawKey.includes('%') ? safeDecodeUrlKey(rawKey) : rawKey;
  const normalized = normalizeKey(candidate);
  return normalized === 'cookie' || normalized === 'setcookie';
}

function looksLikeDigestParam(text: string, start: number): boolean {
  let p = start;
  const limit = Math.min(text.length, start + 32);
  while (p < limit) {
    const c = text.charCodeAt(p);
    if (c === 61) return p > start;
    if (
      !(
        (c >= 65 && c <= 90) ||
        (c >= 97 && c <= 122) ||
        (c >= 48 && c <= 57) ||
        c === 95 ||
        c === 45
      )
    ) {
      return false;
    }
    p += 1;
  }
  return false;
}

// Consumes literal-space auth credentials (e.g., Authorization=Basic secret123) without wiping JSON quotes or &ok=1.
function consumeUrlAuthTail(text: string, valStart: number, wsPos: number): number {
  const headLen = wsPos - valStart;
  let p = wsPos;
  let isDigest = false;
  let hasRedactedPrefix = false;
  const hasTrailingSemi = wsPos > valStart && text.charCodeAt(wsPos - 1) === 59;
  let tailSchemeDigest: boolean | null = null;
  if (!hasTrailingSemi && wsPos - valStart >= 6) {
    for (const len of [5, 6] as const) {
      const semiIdx = wsPos - len - 1;
      if (semiIdx >= valStart && text.charCodeAt(semiIdx) === 59) {
        const tailHead = text.slice(semiIdx + 1, wsPos);
        if (/^(?:Basic|Bearer|Token|Digest)$/i.test(tailHead)) {
          tailSchemeDigest = len === 6 && tailHead.toLowerCase() === 'digest';
          break;
        }
      }
    }
  }
  const headSchemeMatch =
    headLen >= 6
      ? URL_AUTH_SCHEME_REGEX.exec(text.slice(valStart, Math.min(wsPos, valStart + 32)))
      : null;
  const wsAfterStart = hasTrailingSemi ? wsPos : skipUrlAuthWs(text, wsPos);
  const hasSpacedSemi =
    !hasTrailingSemi && wsAfterStart < text.length && text.charCodeAt(wsAfterStart) === 59;
  if (headLen === REDACTED_MARKER.length && text.startsWith(REDACTED_MARKER, valStart)) {
    hasRedactedPrefix = true;
  } else if (headLen >= 5 && headLen <= 6 && /^(?:Basic|Bearer|Token|Digest)$/i.test(text.slice(valStart, wsPos))) {
    isDigest = headLen === 6 && text.slice(valStart, wsPos).toLowerCase() === 'digest';
  } else if (tailSchemeDigest !== null) {
    isDigest = tailSchemeDigest;
  } else if (hasTrailingSemi || headSchemeMatch !== null || hasSpacedSemi) {
    isDigest = headSchemeMatch !== null && headSchemeMatch[1]!.toLowerCase() === 'digest';
  } else {
    return wsPos;
  }
  if (hasTrailingSemi || hasSpacedSemi) {
    const afterSemi = skipUrlAuthWs(text, hasTrailingSemi ? p : wsAfterStart + 1);
    if (afterSemi >= text.length) return wsPos;
    const ac = text.charCodeAt(afterSemi);
    if (ac === 38 || ac === 35 || (isPlainUrlBoundary(ac) && !isHorizontalUrlWs(ac))) {
      return wsPos;
    }
    const schemeMatch = URL_AUTH_SCHEME_REGEX.exec(text.slice(afterSemi, afterSemi + 32));
    if (schemeMatch) {
      const scheme = schemeMatch[1]!.toLowerCase();
      isDigest = scheme === 'digest';
      p = skipUrlAuthWs(text, afterSemi + schemeMatch[0].length);
    } else if (looksLikeDigestParam(text, afterSemi)) {
      p = afterSemi;
    } else {
      return wsPos;
    }
  } else {
    if (!hasRedactedPrefix && tailSchemeDigest === null && headSchemeMatch !== null && !isDigest) {
      return wsPos;
    }
    p = wsAfterStart;
    if (hasRedactedPrefix) {
      const schemeMatch = URL_AUTH_SCHEME_REGEX.exec(text.slice(p, p + 32));
      if (!schemeMatch) return wsPos;
      const scheme = schemeMatch[1]!.toLowerCase();
      isDigest = scheme === 'digest';
      p = skipUrlAuthWs(text, p + schemeMatch[0].length);
    }
  }
  if (p >= text.length) return wsPos;
  const firstCh = text.charCodeAt(p);
  if (firstCh === 38 || firstCh === 35 || isPlainUrlBoundary(firstCh)) {
    return wsPos;
  }
  while (p < text.length) {
    const c = text.charCodeAt(p);
    if (c === 38 || c === 35 || (isPlainUrlBoundary(c) && !isHorizontalUrlWs(c))) {
      break;
    }
    if (isHorizontalUrlWs(c)) {
      let nextNonWs = p;
      while (nextNonWs < text.length && isHorizontalUrlWs(text.charCodeAt(nextNonWs))) {
        nextNonWs += 1;
      }
      if (nextNonWs >= text.length) break;
      const nc = text.charCodeAt(nextNonWs);
      if (nc === 38 || nc === 35 || (isPlainUrlBoundary(nc) && !isHorizontalUrlWs(nc))) break;
      const prevCh = text.charCodeAt(p - 1);
      let prevWasSemi = prevCh === 59;
      const prevWasComma = prevCh === 44;
      if (!prevWasSemi && nc === 59) {
        // Allow optional horizontal whitespace before ';' (e.g., "Basic secret123 ; sid=afterSpSemi").
        const afterSemi = skipUrlAuthWs(text, nextNonWs + 1);
        if (afterSemi >= text.length) break;
        const asc = text.charCodeAt(afterSemi);
        if (asc === 38 || asc === 35 || (isPlainUrlBoundary(asc) && !isHorizontalUrlWs(asc))) break;
        nextNonWs = afterSemi;
        prevWasSemi = true;
      }
      if (!isDigest && !prevWasSemi) break;
      if (prevWasSemi) {
        const schemeMatch = URL_AUTH_SCHEME_REGEX.exec(text.slice(nextNonWs, nextNonWs + 32));
        if (schemeMatch) {
          const scheme = schemeMatch[1]!.toLowerCase();
          isDigest = scheme === 'digest';
          const afterScheme = skipUrlAuthWs(text, nextNonWs + schemeMatch[0].length);
          if (afterScheme >= text.length) break;
          const ac = text.charCodeAt(afterScheme);
          if (ac === 38 || ac === 35 || (isPlainUrlBoundary(ac) && !isHorizontalUrlWs(ac))) break;
          p = afterScheme;
          continue;
        }
        if (looksLikeDigestParam(text, nextNonWs)) {
          p = nextNonWs;
          continue;
        }
        break;
      }
      if (!prevWasComma && !looksLikeDigestParam(text, nextNonWs)) break;
      p = nextNonWs;
      continue;
    }
    p += 1;
  }
  return p;
}

function parseHexDigit(ch: number): number {
  if (ch >= 48 && ch <= 57) return ch - 48;
  if (ch >= 65 && ch <= 70) return ch - 55;
  if (ch >= 97 && ch <= 102) return ch - 87;
  return -1;
}

function readPctByte(raw: string, idx: number): number {
  if (idx + 2 >= raw.length || raw.charCodeAt(idx) !== 37) return -1;
  const hi = parseHexDigit(raw.charCodeAt(idx + 1));
  const lo = parseHexDigit(raw.charCodeAt(idx + 2));
  return hi === -1 || lo === -1 ? -1 : (hi << 4) | lo;
}

function isUtf8Cont(byte: number): boolean {
  return byte >= 0x80 && byte <= 0xbf;
}

// Zero-exception linear byte-level UTF-8 percent decoder (avoids URIError storms on malformed %XX runs).
function safeDecodeUriComponent(raw: string): string {
  if (!raw.includes('%')) return raw;
  let result = '';
  let lastCopied = 0;
  let i = 0;
  while (i < raw.length) {
    const pctIdx = raw.indexOf('%', i);
    if (pctIdx === -1) break;
    const b0 = readPctByte(raw, pctIdx);
    if (b0 === -1) {
      i = pctIdx + 1;
      continue;
    }
    let consumed = 0;
    let decoded = '';
    if (b0 < 0x80) {
      decoded = String.fromCharCode(b0);
      consumed = 3;
    } else if (b0 >= 0xc2 && b0 <= 0xdf) {
      const b1 = readPctByte(raw, pctIdx + 3);
      if (isUtf8Cont(b1)) {
        decoded = String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
        consumed = 6;
      }
    } else if (b0 >= 0xe0 && b0 <= 0xef) {
      const b1 = readPctByte(raw, pctIdx + 3);
      const b2 = readPctByte(raw, pctIdx + 6);
      const b1Ok =
        b0 === 0xe0
          ? b1 >= 0xa0 && b1 <= 0xbf
          : b0 === 0xed
            ? b1 >= 0x80 && b1 <= 0x9f
            : isUtf8Cont(b1);
      if (b1Ok && isUtf8Cont(b2)) {
        decoded = String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
        consumed = 9;
      }
    } else if (b0 >= 0xf0 && b0 <= 0xf4) {
      const b1 = readPctByte(raw, pctIdx + 3);
      const b2 = readPctByte(raw, pctIdx + 6);
      const b3 = readPctByte(raw, pctIdx + 9);
      const b1Ok =
        b0 === 0xf0
          ? b1 >= 0x90 && b1 <= 0xbf
          : b0 === 0xf4
            ? b1 >= 0x80 && b1 <= 0x8f
            : isUtf8Cont(b1);
      if (b1Ok && isUtf8Cont(b2) && isUtf8Cont(b3)) {
        const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
        decoded = String.fromCodePoint(cp);
        consumed = 12;
      }
    }
    if (consumed > 0) {
      result += raw.slice(lastCopied, pctIdx) + decoded;
      lastCopied = pctIdx + consumed;
      i = lastCopied;
    } else {
      i = pctIdx + 3;
    }
  }
  if (lastCopied === 0) return raw;
  return result + raw.slice(lastCopied);
}

function hasEncodedWsBefore(text: string, idx: number): boolean {
  if (idx >= 3 && text.charCodeAt(idx - 3) === 37) {
    const c1 = text.charCodeAt(idx - 2);
    const c2 = text.charCodeAt(idx - 1);
    if ((c1 === 50 && c2 === 48) || (c1 === 48 && c2 === 57)) return true; // %20, %09
  }
  if (
    idx >= 5 &&
    text.charCodeAt(idx - 5) === 37 &&
    text.charCodeAt(idx - 4) === 50 &&
    text.charCodeAt(idx - 3) === 53
  ) {
    const c1 = text.charCodeAt(idx - 2);
    const c2 = text.charCodeAt(idx - 1);
    if ((c1 === 50 && c2 === 48) || (c1 === 48 && c2 === 57)) return true; // %2520, %2509
  }
  if (
    idx >= 6 &&
    text.charCodeAt(idx - 6) === 37 &&
    text.charCodeAt(idx - 3) === 37 &&
    text.charCodeAt(idx - 1) === 48 &&
    /^%c2%a0$/i.test(text.slice(idx - 6, idx))
  ) {
    return true;
  }
  if (
    idx >= 10 &&
    text.charCodeAt(idx - 10) === 37 &&
    text.charCodeAt(idx - 5) === 37 &&
    text.charCodeAt(idx - 1) === 48 &&
    /^%25c2%25a0$/i.test(text.slice(idx - 10, idx))
  ) {
    return true;
  }
  return false;
}

function scrubNestedProtoRelAuth(
  text: string,
  hasOuterQueryOrHash = false,
  allowPathColonAuth = false
): string {
  if (!text.includes('//') || !text.includes('@')) return text;
  const lastQueryOrHash = hasOuterQueryOrHash
    ? text.length
    : Math.max(text.lastIndexOf('?'), text.lastIndexOf('#'));
  let result = '';
  let lastCopied = 0;
  let searchFrom = 0;
  while (searchFrom < text.length) {
    const slashIdx = text.indexOf('//', searchFrom);
    if (slashIdx === -1) break;
    const afterSlash = slashIdx + 2;
    const prevCh = slashIdx > 0 ? text.charCodeAt(slashIdx - 1) : 0;
    const isPrefixMatch =
      slashIdx === 0 || isProtoRelPrefix(prevCh) || hasEncodedWsBefore(text, slashIdx);
    const isPathMatch = allowPathColonAuth && prevCh !== 58 && prevCh !== 47;
    if (
      afterSlash >= text.length ||
      prevCh === 58 ||
      (!isPrefixMatch && !isPathMatch) ||
      !isProtoRelHostStart(text, afterSlash)
    ) {
      searchFrom = afterSlash;
      continue;
    }
    let i = afterSlash;
    let atIdx = -1;
    while (i < text.length) {
      const ch = text.charCodeAt(i);
      if (ch === 47 || ch === 63 || ch === 35 || isPlainUrlBoundary(ch)) break;
      if (ch === 64) atIdx = i;
      i += 1;
    }
    if (atIdx > afterSlash && atIdx + 1 < i) {
      const userinfo = text.slice(afterSlash, atIdx);
      const hasColon = userinfo.includes(':');
      if (isPrefixMatch ? hasColon || i <= lastQueryOrHash : hasColon) {
        const rep = hasColon ? '[REDACTED]:[REDACTED]' : REDACTED_MARKER;
        if (userinfo !== rep) {
          result += text.slice(lastCopied, afterSlash) + rep;
          lastCopied = atIdx;
        }
      }
    }
    searchFrom = i > afterSlash ? i : afterSlash;
  }
  if (lastCopied === 0) return text;
  return result + text.slice(lastCopied);
}

function redactEncodedNestedUrlValue(rawVal: string, depth: number): string | null {
  if (depth >= 2 || !rawVal.includes('%')) return null;
  if (
    !ENCODED_URL_MARKER_REGEX.test(rawVal) ||
    (!ENCODED_REDIRECT_ACTION_REGEX.test(rawVal) && !rawVal.includes('eyJ'))
  ) {
    return null;
  }
  const decoded = safeDecodeUriComponent(rawVal);
  if (decoded === rawVal) return null;
  let scrubbed = decoded;
  const hasScheme = scrubbed.includes('://');
  if (scrubbed.includes('@')) {
    if (hasScheme) {
      scrubbed = scrubbed.replace(URL_AUTH_REGEX, replaceUrlAuth);
    }
    scrubbed = scrubNestedProtoRelAuth(scrubbed, false, true);
  }
  // Collapse lat=...;lon=... before param scrubbing so ';lon=' does not split the pair and leak latitude.
  if (/lat/i.test(scrubbed)) {
    scrubbed = scrubbed.replace(KV_GPS_REGEX, '[REDACTED_GPS]');
  }
  const qIdx = scrubbed.indexOf('?');
  const hIdx = scrubbed.indexOf('#');
  let delimIdx = -1;
  if (qIdx !== -1 && hIdx !== -1) {
    delimIdx = Math.min(qIdx, hIdx);
  } else {
    delimIdx = qIdx !== -1 ? qIdx : hIdx;
  }
  if (delimIdx !== -1) {
    let head = scrubbed.slice(0, delimIdx);
    const tail = scrubbed.slice(delimIdx);
    if (
      !hasScheme &&
      depth + 1 < 2 &&
      head.includes('%') &&
      ENCODED_URL_MARKER_REGEX.test(head)
    ) {
      const nestedHead = redactEncodedNestedUrlValue(head, depth + 1);
      if (nestedHead !== null) {
        head = nestedHead;
      }
    }
    const scrubbedTail = scrubUrlParamSegment(tail, depth + 1, true);
    const next = head + scrubbedTail;
    if (next !== scrubbed) {
      scrubbed = next;
    }
  } else if (
    !hasScheme &&
    depth + 1 < 2 &&
    scrubbed.includes('%') &&
    ENCODED_URL_MARKER_REGEX.test(scrubbed)
  ) {
    const nested = redactEncodedNestedUrlValue(scrubbed, depth + 1);
    if (nested !== null) {
      scrubbed = nested;
    }
  }
  if (/bearer/i.test(scrubbed)) {
    scrubbed = scrubbed.replace(BEARER_REGEX, replaceBearer);
  }
  if (scrubbed.includes('eyJ')) {
    scrubbed = scrubbed.replace(JWT_REGEX, '[REDACTED_JWT]');
  }
  if (scrubbed.includes('@')) {
    scrubbed = scrubbed.replace(EMAIL_REGEX, '[REDACTED_EMAIL]');
  }
  if (scrubbed.includes(',') && scrubbed.includes('.')) {
    scrubbed = scrubbed.replace(GPS_PAIR_REGEX, '[REDACTED_GPS]');
  }
  scrubbed = applyPhoneRedactionRegexes(scrubbed, false);
  if (scrubbed === decoded) return null;
  return encodeURIComponent(scrubbed).replace(/%5B(REDACTED(?:_[A-Z]+)?)%5D/g, '[$1]');
}

function isNonSensitiveCommaFieldStart(segment: string, commaIdx: number): boolean {
  let j = commaIdx + 1;
  const keyStart = j;
  while (j < segment.length) {
    const c = segment.charCodeAt(j);
    if (c === 61) {
      if (j === keyStart) return false;
      return !isSensitiveUrlKey(segment.slice(keyStart, j));
    }
    if (
      !(
        (c >= 65 && c <= 90) ||
        (c >= 97 && c <= 122) ||
        (c >= 48 && c <= 57) ||
        c === 95 ||
        c === 46 ||
        c === 45
      )
    ) {
      return false;
    }
    j += 1;
  }
  return false;
}

function isE164SepChar(ch: number): boolean {
  return ch <= 32 || ch === 43 || ch === 45 || ch === 160;
}

function isE164SepAt(text: string, idx: number): number {
  const ch = text.charCodeAt(idx);
  if (isE164SepChar(ch)) return 1;
  if (ch === 37 && idx + 2 < text.length) {
    const c1 = text.charCodeAt(idx + 1);
    const c2 = text.charCodeAt(idx + 2);
    if (c1 === 50 && (c2 === 48 || c2 === 66 || c2 === 98 || c2 === 68 || c2 === 100)) return 3; // %20, %2B, %2b, %2D, %2d
  }
  return 0;
}

function replaceE164PhoneMatch(
  match: string,
  offset: number,
  fullText: string,
  headRegex: RegExp,
  cnPrefixRegex: RegExp,
  extraTail = ''
): string {
  const end = offset + match.length;
  const hasTrailingInText = end < fullText.length;
  if (hasTrailingInText || extraTail.length > 0) {
    const nextCh = hasTrailingInText ? fullText.charCodeAt(end) : extraTail.charCodeAt(0);
    if (
      (nextCh >= 48 && nextCh <= 57) ||
      nextCh <= 32 ||
      nextCh === 43 ||
      nextCh === 45 ||
      nextCh === 37 ||
      nextCh === 160
    ) {
      const tail = hasTrailingInText
        ? fullText.slice(end, Math.min(fullText.length, end + 20)) +
          (end + 20 > fullText.length ? extraTail.slice(0, end + 20 - fullText.length) : '')
        : extraTail.slice(0, 20);
      // Check if greedy E.164 absorbed the leading digits of an immediately following CN mobile.
      for (let i = Math.max(0, match.length - 22); i < match.length; i += 1) {
        const sepLen = isE164SepAt(match, i);
        if (sepLen === 0) continue;
        const start = i + sepLen;
        if (start >= match.length || match.charCodeAt(start) !== 49) continue; // '1'
        const candidate = match.slice(start) + tail;
        if (cnPrefixRegex.test(candidate)) {
          const head = match.slice(0, i);
          if (headRegex.test(head)) {
            return '[REDACTED_PHONE]' + match.slice(i);
          }
        }
      }
    }
  }
  return '[REDACTED_PHONE]';
}

function shouldDeferE164ToCnMobile(
  match: string,
  offset: number,
  fullText: string,
  extraTail: string
): boolean {
  const prefixLen = match.charCodeAt(0) === 43 ? 1 : 3; // '+' or '%2B'/'%2b'
  if (match.length <= prefixLen + 2) return false;
  const d0 = match.charCodeAt(prefixLen);
  const d1 = match.charCodeAt(prefixLen + 1);
  const d2 = match.charCodeAt(prefixLen + 2);
  if (d0 !== 49 || d1 < 51 || d1 > 57 || d2 < 48 || d2 > 57) return false;
  const end = offset + match.length;
  const tailForCn =
    end === fullText.length
      ? extraTail.slice(0, 20)
      : fullText.slice(end, Math.min(fullText.length, end + 20)) +
        (end + 20 > fullText.length ? extraTail.slice(0, end + 20 - fullText.length) : '');
  if (tailForCn.length === 0) return false;
  const cnMatch = URL_CN_MOBILE_PREFIX_REGEX.exec(match.slice(prefixLen) + tailForCn);
  if (cnMatch === null) return false;
  const isAfterRedacted = offset >= 16 && fullText.startsWith('[REDACTED_PHONE]', offset - 16);
  return isAfterRedacted
    ? cnMatch[0].length >= match.length - prefixLen
    : cnMatch[0].length > match.length - prefixLen;
}

function scrubUrlParamValue(
  rawVal: string,
  depth: number,
  nextDelim: number,
  extraTail: string
): string {
  const redactedNested = redactEncodedNestedUrlValue(rawVal, depth);
  if (redactedNested !== null) {
    return redactedNested;
  }
  let nextVal = scrubNestedProtoRelAuth(rawVal, nextDelim === 63 || nextDelim === 35, true);
  if (nextVal.includes('%2B') || nextVal.includes('%2b')) {
    nextVal = nextVal.replace(E164_ENCODED_PHONE_REGEX, (m, off: number, full: string) => {
      if (shouldDeferE164ToCnMobile(m, off, full, extraTail)) {
        return m;
      }
      return replaceE164PhoneMatch(
        m,
        off,
        full,
        E164_ENCODED_PHONE_HEAD_REGEX,
        URL_CN_MOBILE_PREFIX_REGEX,
        extraTail
      );
    });
  }
  if (nextVal.includes('+')) {
    const firstPlus = nextVal.indexOf('+');
    if (firstPlus !== -1 && nextVal.indexOf('+', firstPlus + 1) !== -1) {
      nextVal = nextVal.replace(FORM_URL_PLUS_E164_REGEX, (m, off: number, full: string) => {
        if (shouldDeferE164ToCnMobile(m, off, full, extraTail)) {
          return m;
        }
        return replaceE164PhoneMatch(
          m,
          off,
          full,
          FORM_URL_PLUS_E164_HEAD_REGEX,
          URL_CN_MOBILE_PREFIX_REGEX,
          extraTail
        );
      });
    }
    if (/1[3-9]/.test(nextVal)) {
      nextVal = nextVal.replace(FORM_URL_PLUS_CN_MOBILE_REGEX, '[REDACTED_PHONE]');
    }
  }
  return nextVal;
}

function findNextSemiAuthInParam(segment: string, start: number, stopAtHash: boolean): number {
  let p = start;
  while (p < segment.length) {
    const c = segment.charCodeAt(p);
    if (c === 38 || (stopAtHash && c === 35)) {
      return -1;
    }
    if (c === 59) {
      const afterSemi = skipUrlAuthWs(segment, p + 1);
      if (
        afterSemi < segment.length &&
        URL_AUTH_SCHEME_REGEX.test(segment.slice(afterSemi, afterSemi + 32))
      ) {
        return p;
      }
      p = afterSemi;
      continue;
    }
    if (isHorizontalUrlWs(c)) {
      const afterWs = skipUrlAuthWs(segment, p);
      if (afterWs < segment.length && segment.charCodeAt(afterWs) === 59) {
        p = afterWs;
        continue;
      }
      return -1;
    }
    if (c <= 32) {
      return -1;
    }
    p += 1;
  }
  return -1;
}

function scrubUrlParamSegment(
  segment: string,
  depth = 0,
  inEncodedValue = false,
  inQuotedJsonUrl = false,
  outerTail = ''
): string {
  let result = '';
  let lastCopied = 0;
  let inFragment = false;
  let i = 0;
  while (i < segment.length) {
    const ch = segment.charCodeAt(i);
    if (ch !== 63 && ch !== 38 && ch !== 35 && ch !== 59) {
      i += 1;
      continue;
    }
    if (ch === 35) {
      inFragment = true;
    }
    const keyStart = i + 1;
    let eqIdx = -1;
    let j = keyStart;
    while (j < segment.length) {
      const c = segment.charCodeAt(j);
      if (c === 61) {
        eqIdx = j;
        break;
      }
      if (c === 63 || c === 38 || c === 35 || c === 59 || c === 47 || c <= 32) {
        break;
      }
      j += 1;
    }
    if (eqIdx === -1 || eqIdx === keyStart) {
      if (eqIdx === -1 && (j > keyStart || segment.startsWith('//', keyStart))) {
        let valEnd = j;
        while (valEnd < segment.length) {
          const c = segment.charCodeAt(valEnd);
          if (c === 63 || c === 38 || c === 35 || c === 59 || (!inEncodedValue && c <= 32)) {
            break;
          }
          valEnd += 1;
        }
        const rawVal = segment.slice(keyStart, valEnd);
        const nextDelim = valEnd < segment.length ? segment.charCodeAt(valEnd) : 0;
        const extraTail =
          valEnd < segment.length
            ? segment.slice(valEnd, Math.min(segment.length, valEnd + 20)) +
              (valEnd + 20 > segment.length ? outerTail.slice(0, valEnd + 20 - segment.length) : '')
            : outerTail;
        const nextVal = scrubUrlParamValue(rawVal, depth, nextDelim, extraTail);
        if (nextVal !== rawVal) {
          result += segment.slice(lastCopied, keyStart) + nextVal;
          lastCopied = valEnd;
        }
        i = valEnd;
        continue;
      }
      i = j;
      continue;
    }
    const rawKey = segment.slice(keyStart, eqIdx);
    const valStart = eqIdx + 1;
    if (isSensitiveUrlKey(rawKey)) {
      const isAuthKey = isAuthUrlKey(rawKey);
      const isCookieKey = !isAuthKey && isCookieUrlKey(rawKey);
      const allowSemi = isAuthKey || isCookieKey;
      const allowCookieSpace = inQuotedJsonUrl && isCookieKey;
      const allowAuthSpace = !inEncodedValue && isAuthKey;
      let isDigestAuth =
        isAuthKey && URL_DIGEST_SCHEME_REGEX.test(segment.slice(valStart, valStart + 32));
      let nextSemiAuthPos = -2;
      let valEnd = valStart;
      while (valEnd < segment.length) {
        const c = segment.charCodeAt(valEnd);
        if (c === 38 || (!inFragment && c === 35) || (!allowSemi && c === 59)) {
          break;
        }
        if (c === 59 && allowSemi && isAuthKey) {
          const afterSemi = skipUrlAuthWs(segment, valEnd + 1);
          if (afterSemi < segment.length) {
            const head = segment.slice(afterSemi, afterSemi + 32);
            if (URL_DIGEST_SCHEME_REGEX.test(head)) {
              isDigestAuth = true;
            } else if (URL_AUTH_SCHEME_REGEX.test(head)) {
              isDigestAuth = false;
            }
          }
        }
        if (!inEncodedValue && isHorizontalUrlWs(c)) {
          if (allowCookieSpace) {
            valEnd += 1;
            continue;
          }
          if (allowAuthSpace) {
            const authEnd = consumeUrlAuthTail(segment, valStart, valEnd);
            if (authEnd > valEnd) {
              valEnd = authEnd;
              break;
            }
          }
          break;
        }
        if (!inEncodedValue && c <= 32) {
          break;
        }
        if (c === 44 && !isDigestAuth && isNonSensitiveCommaFieldStart(segment, valEnd)) {
          if (isAuthKey) {
            if (nextSemiAuthPos === -2 || (nextSemiAuthPos !== -1 && nextSemiAuthPos <= valEnd)) {
              nextSemiAuthPos = findNextSemiAuthInParam(segment, valEnd + 1, !inFragment);
            }
            if (nextSemiAuthPos > valEnd) {
              valEnd += 1;
              continue;
            }
          }
          break;
        }
        valEnd += 1;
      }
      if (
        valEnd - valStart !== REDACTED_MARKER.length ||
        segment.slice(valStart, valEnd) !== REDACTED_MARKER
      ) {
        result += segment.slice(lastCopied, valStart) + REDACTED_MARKER;
        lastCopied = valEnd;
      }
      i = valEnd;
      continue;
    }
    let valEnd = valStart;
    while (valEnd < segment.length) {
      const c = segment.charCodeAt(valEnd);
      if (c === 63 || c === 38 || c === 35 || c === 59 || (!inEncodedValue && c <= 32)) {
        break;
      }
      valEnd += 1;
    }
    const rawVal = segment.slice(valStart, valEnd);
    const nextDelim = valEnd < segment.length ? segment.charCodeAt(valEnd) : 0;
    const extraTail =
      valEnd < segment.length
        ? segment.slice(valEnd, Math.min(segment.length, valEnd + 20)) +
          (valEnd + 20 > segment.length ? outerTail.slice(0, valEnd + 20 - segment.length) : '')
        : outerTail;
    const nextVal = scrubUrlParamValue(rawVal, depth, nextDelim, extraTail);
    if (nextVal !== rawVal) {
      result += segment.slice(lastCopied, valStart) + nextVal;
      lastCopied = valEnd;
      i = valEnd;
      continue;
    }
    i = valEnd;
  }
  if (lastCopied === 0) return segment;
  return result + segment.slice(lastCopied);
}

function isProtoRelPrefix(ch: number): boolean {
  return (
    isHorizontalUrlWs(ch) ||
    ch === 10 || // \n
    ch === 13 || // \r
    ch === 34 || // "
    ch === 39 || // '
    ch === 40 || // (
    ch === 44 || // ,
    ch === 61 || // =
    ch === 62 || // >
    ch === 91 || // [
    ch === 123 // {
  );
}

function isAsciiAlphaNum(ch: number): boolean {
  return (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || (ch >= 48 && ch <= 57);
}

function isProtoRelHostStart(text: string, idx: number): boolean {
  const ch = text.charCodeAt(idx);
  if (isAsciiAlphaNum(ch)) return true;
  if (ch === 91) {
    if (text.startsWith(REDACTED_MARKER, idx)) return true;
    if (idx + 1 < text.length) {
      const n = text.charCodeAt(idx + 1);
      return (
        (n >= 48 && n <= 57) ||
        (n >= 65 && n <= 70) ||
        (n >= 97 && n <= 102) ||
        n === 58 // ':'
      );
    }
  }
  return false;
}

// Hard boundaries that never belong inside an unquoted plain URL (keeps JSON/HTML/escapes intact).
function isPlainUrlBoundary(ch: number): boolean {
  return (
    ch <= 32 ||
    ch === 34 || // "
    ch === 39 || // '
    ch === 60 || // <
    ch === 62 || // >
    ch === 92 || // \
    ch === 160 || // NBSP
    ch === 8232 || // LS
    ch === 8233 // PS
  );
}

function isTrailingUrlPunct(ch: number): boolean {
  return (
    ch === 44 || // ,
    ch === 59 || // ;
    ch === 58 || // :
    ch === 96 || // `
    ch === 41 || // )
    ch === 93 || // ]
    ch === 125 // }
  );
}

function trimTrailingUnmatchedUrlPunct(text: string, start: number, end: number): number {
  if (end <= start || !isTrailingUrlPunct(text.charCodeAt(end - 1))) {
    return end;
  }
  let openParens = 0;
  let excessParens = 0;
  let openBrackets = 0;
  let excessBrackets = 0;
  let openBraces = 0;
  let excessBraces = 0;
  for (let p = start; p < end; p += 1) {
    const ch = text.charCodeAt(p);
    if (ch === 40) openParens += 1;
    else if (ch === 41) {
      if (openParens > 0) openParens -= 1;
      else excessParens += 1;
    } else if (ch === 91) openBrackets += 1;
    else if (ch === 93) {
      if (openBrackets > 0) openBrackets -= 1;
      else excessBrackets += 1;
    } else if (ch === 123) openBraces += 1;
    else if (ch === 125) {
      if (openBraces > 0) openBraces -= 1;
      else excessBraces += 1;
    }
  }
  let trimmed = end;
  while (trimmed > start) {
    const ch = text.charCodeAt(trimmed - 1);
    if (ch === 44 || ch === 59 || ch === 58 || ch === 96) {
      trimmed -= 1;
    } else if (ch === 41 && excessParens > 0) {
      excessParens -= 1;
      trimmed -= 1;
    } else if (
      ch === 93 &&
      excessBrackets > 0 &&
      !/\[REDACTED(?:_[A-Z]+)?\]$/.test(text.slice(Math.max(start, trimmed - 20), trimmed))
    ) {
      excessBrackets -= 1;
      trimmed -= 1;
    } else if (ch === 125 && excessBraces > 0) {
      excessBraces -= 1;
      trimmed -= 1;
    } else {
      break;
    }
  }
  return trimmed;
}

function isSchemeChar(ch: number): boolean {
  return isAsciiAlphaNum(ch) || ch === 43 || ch === 45 || ch === 46;
}

function isJsonWsChar(ch: number): boolean {
  return isHorizontalUrlWs(ch) || ch === 10 || ch === 13;
}

function skipJsonWsBackward(
  text: string,
  idx: number,
  minIdx: number,
  escaped: boolean
): number {
  let p = idx;
  while (p > minIdx) {
    const ch = text.charCodeAt(p);
    if (isJsonWsChar(ch)) {
      p -= 1;
      continue;
    }
    if (
      escaped &&
      p - 1 > minIdx &&
      (ch === 110 || ch === 114 || ch === 116) &&
      text.charCodeAt(p - 1) === 92
    ) {
      let bs = 0;
      while (p - 1 - bs >= 0 && text.charCodeAt(p - 1 - bs) === 92) {
        bs += 1;
      }
      if ((bs & 1) === 1) {
        p -= 2;
        continue;
      }
    }
    break;
  }
  return p;
}

function countBackslashesBefore(text: string, idx: number): number {
  let bs = 0;
  while (idx - 1 - bs >= 0 && text.charCodeAt(idx - 1 - bs) === 92) {
    bs += 1;
  }
  return bs;
}

function isJsonDelimiterQuote(text: string, quoteIdx: number, escaped: boolean): boolean {
  const bs = countBackslashesBefore(text, quoteIdx);
  return escaped ? (bs & 3) === 1 : (bs & 1) === 0;
}

function isJsonKeyQuoteBeforeColon(
  text: string,
  colonIdx: number,
  escaped: boolean
): boolean {
  const minIdx = Math.max(-1, colonIdx - 64);
  const q = skipJsonWsBackward(text, colonIdx - 1, minIdx, escaped);
  return q >= 0 && text.charCodeAt(q) === 34 && isJsonDelimiterQuote(text, q, escaped);
}

// Bounded O(1) backward walk across compact/pretty/nested JSON arrays to confirm an enclosing `"key": [`.
function isJsonArrayValueBeforeOpenQuote(
  text: string,
  delimIdx: number,
  escaped: boolean
): boolean {
  const minIdx = Math.max(-1, delimIdx - 256);
  let p = delimIdx;
  let expectElement = false;
  while (p > minIdx) {
    p = skipJsonWsBackward(text, p, minIdx, escaped);
    if (p <= minIdx) return false;
    const ch = text.charCodeAt(p);
    if (expectElement) {
      if (ch === 34 && isJsonDelimiterQuote(text, p, escaped)) {
        p -= 1;
        while (p > minIdx) {
          if (text.charCodeAt(p) === 34 && isJsonDelimiterQuote(text, p, escaped)) {
            break;
          }
          p -= 1;
        }
        if (p <= minIdx || text.charCodeAt(p) !== 34) return false;
        p -= 1 + (escaped ? 1 : 0);
        expectElement = false;
        continue;
      }
      if (ch === 93 || ch === 125) {
        const stack: number[] = [ch === 93 ? 91 : 123];
        let inStr = false;
        p -= 1;
        while (p > minIdx && stack.length > 0) {
          const sc = text.charCodeAt(p);
          if (inStr) {
            if (sc === 34 && isJsonDelimiterQuote(text, p, escaped)) {
              inStr = false;
              p -= 1 + (escaped ? 1 : 0);
              continue;
            }
            p -= 1;
            continue;
          }
          if (sc === 34 && isJsonDelimiterQuote(text, p, escaped)) {
            inStr = true;
            p -= 1 + (escaped ? 1 : 0);
            continue;
          }
          if (sc === 93) {
            stack.push(91);
          } else if (sc === 125) {
            stack.push(123);
          } else if (sc === 91 || sc === 123) {
            if (stack.pop() !== sc) return false;
          }
          p -= 1;
        }
        if (stack.length !== 0 || inStr) return false;
        expectElement = false;
        continue;
      }
      if (
        (ch >= 48 && ch <= 57) ||
        (ch >= 97 && ch <= 122) ||
        ch === 46 ||
        ch === 43 ||
        ch === 45
      ) {
        while (p > minIdx) {
          const lc = text.charCodeAt(p);
          if (
            (lc >= 48 && lc <= 57) ||
            (lc >= 97 && lc <= 122) ||
            lc === 69 || // uppercase 'E' in scientific-notation numbers like 1E5
            lc === 46 ||
            lc === 43 ||
            lc === 45
          ) {
            p -= 1;
          } else {
            break;
          }
        }
        expectElement = false;
        continue;
      }
      return false;
    }
    if (ch === 44) {
      p -= 1;
      expectElement = true;
      continue;
    }
    if (ch === 91) {
      const beforeBracket = skipJsonWsBackward(text, p - 1, minIdx, escaped);
      if (beforeBracket <= minIdx) return false;
      const bc = text.charCodeAt(beforeBracket);
      if (bc === 58) {
        return isJsonKeyQuoteBeforeColon(text, beforeBracket, escaped);
      }
      if (bc === 91) {
        p = beforeBracket;
        continue;
      }
      if (bc === 44) {
        p = beforeBracket - 1;
        expectElement = true;
        continue;
      }
      return false;
    }
    return false;
  }
  return false;
}

function isQuotedJsonUrlStart(text: string, slashIdx: number): boolean {
  let p = slashIdx - 2; // skip ':'
  const minPos = Math.max(-1, p - 24);
  while (p > minPos && isSchemeChar(text.charCodeAt(p))) {
    p -= 1;
  }
  if (p < 0 || p >= slashIdx - 2) return false;
  if (text.charCodeAt(p) === 34) return true;
  const scanMin = Math.max(-1, p - 128);
  while (p > scanMin) {
    const ch = text.charCodeAt(p);
    if (ch === 10 || ch === 13) return false;
    if (ch === 34) {
      const bs = countBackslashesBefore(text, p);
      const escaped = (bs & 1) === 1;
      const prev = skipJsonWsBackward(text, p - 1 - bs, Math.max(-1, p - 1 - bs - 64), escaped);
      if (prev >= 0) {
        const pc = text.charCodeAt(prev);
        if (pc === 58 && isJsonKeyQuoteBeforeColon(text, prev, escaped)) {
          return true;
        }
        // Handle compact, nested, and pretty-printed JSON string arrays like {"urls":["a","See https://..."]}
        if ((pc === 91 || pc === 44) && isJsonArrayValueBeforeOpenQuote(text, prev, escaped)) {
          return true;
        }
      }
      if (!escaped) return false;
      p = p - 1 - bs;
      continue;
    }
    p -= 1;
  }
  return false;
}

// Single-pass indexOf scan prevents O(n^2) backtracking on repeated "://" or "//" sequences.
function scrubPlainUrlParams(
  text: string,
  depth = 0,
  outUrlRanges?: Array<[number, number]>
): string {
  let searchFrom = 0;
  let result = '';
  let lastCopied = 0;
  while (searchFrom < text.length) {
    const slashIdx = text.indexOf('//', searchFrom);
    if (slashIdx === -1) break;
    const isSchemeUrl = slashIdx > 0 && text.charCodeAt(slashIdx - 1) === 58;
    const afterSlash = slashIdx + 2;
    if (!isSchemeUrl) {
      if (
        afterSlash >= text.length ||
        (slashIdx > 0 && !isProtoRelPrefix(text.charCodeAt(slashIdx - 1))) ||
        !isProtoRelHostStart(text, afterSlash)
      ) {
        searchFrom = afterSlash;
        continue;
      }
    }
    let i = afterSlash;
    let delimIdx = -1;
    let atIdx = -1;
    let sawPathSlash = false;
    while (i < text.length) {
      const ch = text.charCodeAt(i);
      if (isPlainUrlBoundary(ch)) {
        break;
      }
      if (ch === 63 || ch === 35) {
        delimIdx = i;
        break;
      }
      if (ch === 47) {
        sawPathSlash = true;
      } else if (!sawPathSlash && ch === 64) {
        atIdx = i;
      }
      i += 1;
    }
    if (!isSchemeUrl && atIdx > afterSlash && atIdx + 1 < i) {
      const userinfo = text.slice(afterSlash, atIdx);
      const hasColon = userinfo.includes(':');
      if (hasColon || delimIdx !== -1) {
        const rep = hasColon ? '[REDACTED]:[REDACTED]' : REDACTED_MARKER;
        if (userinfo !== rep) {
          result += text.slice(lastCopied, afterSlash) + rep;
          lastCopied = atIdx;
        }
      }
    }
    if (delimIdx === -1) {
      searchFrom = i > afterSlash ? i : afterSlash;
      continue;
    }
    const isQuotedJsonUrl = isSchemeUrl && isQuotedJsonUrlStart(text, slashIdx);
    let scanEnd = delimIdx + 1;
    let lastDelimPos = delimIdx;
    let eqIdx = -1;
    let isAuthParam = false;
    let isCookieParam = false;
    while (scanEnd < text.length) {
      const ch = text.charCodeAt(scanEnd);
      if (ch === 38 || ch === 35 || ch === 63) {
        lastDelimPos = scanEnd;
        eqIdx = -1;
        isAuthParam = false;
        isCookieParam = false;
      } else if (ch === 59 && !isAuthParam && !isCookieParam) {
        lastDelimPos = scanEnd;
        eqIdx = -1;
        isAuthParam = false;
        isCookieParam = false;
      } else if (ch === 61 && eqIdx === -1) {
        eqIdx = scanEnd;
        if (eqIdx - (lastDelimPos + 1) >= 6) {
          const paramKey = text.slice(lastDelimPos + 1, eqIdx);
          if (/authorization|cookie/i.test(paramKey) || paramKey.includes('%')) {
            isAuthParam = isAuthUrlKey(paramKey);
            isCookieParam = !isAuthParam && isCookieUrlKey(paramKey);
          }
        }
      } else if (isPlainUrlBoundary(ch)) {
        if (isHorizontalUrlWs(ch)) {
          if (isAuthParam && eqIdx !== -1) {
            const authEnd = consumeUrlAuthTail(text, eqIdx + 1, scanEnd);
            if (authEnd > scanEnd) {
              const stopCh = authEnd < text.length ? text.charCodeAt(authEnd) : 0;
              if (
                authEnd >= text.length ||
                (isPlainUrlBoundary(stopCh) && !isHorizontalUrlWs(stopCh))
              ) {
                scanEnd = authEnd;
                break;
              }
              if (stopCh === 38 || stopCh === 35 || stopCh === 63) {
                lastDelimPos = authEnd;
                eqIdx = -1;
                isAuthParam = false;
                isCookieParam = false;
                scanEnd = authEnd + 1;
                continue;
              }
              if (isQuotedJsonUrl && isHorizontalUrlWs(stopCh)) {
                isAuthParam = false;
                scanEnd = authEnd + 1;
                continue;
              }
              scanEnd = authEnd;
              break;
            }
          } else if (isQuotedJsonUrl && isCookieParam && eqIdx !== -1) {
            scanEnd += 1;
            continue;
          }
          if (isQuotedJsonUrl) {
            if (isAuthParam && eqIdx !== -1) {
              const wsEnd = skipUrlAuthWs(text, scanEnd);
              scanEnd = wsEnd > scanEnd ? wsEnd : scanEnd + 1;
            } else {
              scanEnd += 1;
            }
            continue;
          }
        }
        break;
      }
      scanEnd += 1;
    }
    const endIdx = trimTrailingUnmatchedUrlPunct(text, afterSlash, scanEnd);
    const rawTail = text.slice(delimIdx, endIdx);
    const outerTail = endIdx < text.length ? text.slice(endIdx, Math.min(text.length, endIdx + 20)) : '';
    const scrubbedTail = scrubUrlParamSegment(rawTail, depth, false, isQuotedJsonUrl, outerTail);
    const outDelimStart = result.length + (delimIdx - lastCopied);
    if (scrubbedTail !== rawTail) {
      result += text.slice(lastCopied, delimIdx) + scrubbedTail;
      lastCopied = endIdx;
    }
    if (outUrlRanges && endIdx > delimIdx) {
      outUrlRanges.push([outDelimStart, outDelimStart + scrubbedTail.length]);
    }
    searchFrom = scanEnd;
  }
  if (lastCopied === 0) return text;
  return result + text.slice(lastCopied);
}

// Single-pass linear collapse for unbounded-length credentials/emails/GPS spans so
// large inputs never split multi-word PII across a chunk boundary.
function collapseVariableLengthPii(text: string): string {
  let out = text;
  const hasAuth = /authorization/i.test(out);
  const hasCookie = /cookie/i.test(out);
  if (hasAuth || hasCookie) {
    out = redactJsonHeaders(out, false);
    if (out.includes('\\"')) {
      out = redactJsonHeaders(out, true);
    }
  }
  const hasScheme = out.includes('://');
  if (hasScheme && out.includes('@')) {
    out = out.replace(URL_AUTH_REGEX, replaceUrlAuth);
  }
  if (/lat/i.test(out)) {
    out = out.replace(KV_GPS_REGEX, '[REDACTED_GPS]');
  }
  const urlRanges: Array<[number, number]> = [];
  if (hasScheme || out.includes('//')) {
    if (out.includes('?') || out.includes('#') || out.includes('@')) {
      out = scrubPlainUrlParams(out, 0, hasAuth || hasCookie ? urlRanges : undefined);
    }
  }
  if (hasAuth || hasCookie) {
    out = replaceRawHeaders(out, urlRanges);
  }
  if (/bearer/i.test(out)) {
    out = out.replace(BEARER_REGEX, replaceBearer);
  }
  if (out.includes('eyJ')) {
    out = out.replace(JWT_REGEX, '[REDACTED_JWT]');
  }
  if (out.includes('@')) {
    out = out.replace(EMAIL_REGEX, '[REDACTED_EMAIL]');
  }
  if (out.includes(',') && out.includes('.')) {
    out = out.replace(GPS_PAIR_REGEX, '[REDACTED_GPS]');
  }
  return out;
}

function matchChainedPhoneSepEnd(text: string, start: number): number {
  let p = start;
  while (p < text.length) {
    const ch = text.charCodeAt(p);
    if (
      ch === 43 || // +
      ch === 45 || // -
      ch === 44 || // ,
      ch === 32 ||
      ch === 9 ||
      ch === 10 ||
      ch === 13 ||
      ch === 11 ||
      ch === 12 ||
      ch === 160 ||
      ch === 8232 ||
      ch === 8233
    ) {
      p += 1;
      continue;
    }
    if (ch === 37 && p + 2 < text.length) {
      const c1 = text.charCodeAt(p + 1);
      const c2 = text.charCodeAt(p + 2);
      if (c1 === 50 && (c2 === 48 || c2 === 66 || c2 === 98 || c2 === 68 || c2 === 100)) {
        p += 3; // %20, %2B, %2b, %2D, %2d
        continue;
      }
    }
    break;
  }
  return p;
}

function redactChainedPhonesAfterRedactedPrefix(text: string): {
  text: string;
  collapsedNewline: boolean;
} {
  let result = '';
  let lastCopied = 0;
  let searchFrom = 0;
  let collapsedNewline = false;
  while (searchFrom < text.length) {
    const idx = text.indexOf('[REDACTED_PHONE]', searchFrom);
    if (idx === -1) break;
    let pos = idx + 16;
    while (pos < text.length) {
      const sepEnd = matchChainedPhoneSepEnd(text, pos);
      if (sepEnd === pos || sepEnd >= text.length) break;
      URL_CN_MOBILE_STICKY_REGEX.lastIndex = sepEnd;
      const cnMatch = URL_CN_MOBILE_STICKY_REGEX.exec(text);
      if (!cnMatch) break;
      const matched = cnMatch[0];
      if (!collapsedNewline && (matched.includes('\n') || matched.includes('\r'))) {
        collapsedNewline = true;
      }
      result += text.slice(lastCopied, sepEnd) + '[REDACTED_PHONE]';
      lastCopied = cnMatch.index + matched.length;
      pos = lastCopied;
    }
    searchFrom = pos;
  }
  if (lastCopied === 0) return { text, collapsedNewline: false };
  return { text: result + text.slice(lastCopied), collapsedNewline };
}

function applyPhoneRedactionRegexes(text: string, allowUrlRescan = true): string {
  let out = text;
  let didCollapseNewline = false;
  if (out.includes('[REDACTED_PHONE]') && /1[3-9]/.test(out)) {
    const chained = redactChainedPhonesAfterRedactedPrefix(out);
    out = chained.text;
    didCollapseNewline = chained.collapsedNewline;
  }
  if (out.includes('+') || out.includes('%2B') || out.includes('%2b')) {
    if (/1[3-9]/.test(out)) {
      out = out.replace(PLUS_INTERNAL_CN_MOBILE_REGEX, (m, lead: string, sep: string) => {
        if (!didCollapseNewline && (m.includes('\n') || m.includes('\r'))) {
          didCollapseNewline = true;
        }
        return `${lead}${sep}[REDACTED_PHONE]`;
      });
    }
    out = out.replace(E164_PHONE_REGEX, (m, off: number, full: string) => {
      if (shouldDeferE164ToCnMobile(m, off, full, '')) {
        return m;
      }
      return replaceE164PhoneMatch(m, off, full, E164_PHONE_HEAD_REGEX, CN_MOBILE_PREFIX_REGEX);
    });
  }
  if (/1[3-9]/.test(out)) {
    out = out.replace(CN_MOBILE_REGEX, '[REDACTED_PHONE]');
  }
  // Collapsing a newline-split phone reunites the URL across the old '\n', so rescan once for Pass-1/Pass-2 idempotency.
  if (
    allowUrlRescan &&
    didCollapseNewline &&
    (out.includes('://') || out.includes('//')) &&
    (out.includes('?') || out.includes('#'))
  ) {
    out = scrubPlainUrlParams(out, 0);
  }
  return out;
}

function applyRedactionRegexes(text: string): string {
  return applyPhoneRedactionRegexes(collapseVariableLengthPii(text));
}

function findLastWhitespace(text: string, start: number, end: number): number {
  for (let i = end - 1; i >= start; i -= 1) {
    if (/\s/.test(text[i]!)) {
      return i;
    }
  }
  return -1;
}

function formatSafeUrl(value: unknown): string {
  try {
    const href = URL.prototype.toString.call(value);
    const parsed = new URL(href);
    let out = href;
    // Avoid parsed.searchParams.set(), which re-serializes '%20' to '+' across unrelated params.
    if (parsed.username || parsed.password) {
      if (out.includes('://')) {
        out = out.replace(URL_AUTH_REGEX, replaceUrlAuth);
      } else {
        if (parsed.username) parsed.username = '[REDACTED]';
        if (parsed.password) parsed.password = '[REDACTED]';
        out = parsed.toString();
      }
    }
    const qIdx = out.indexOf('?');
    const hIdx = out.indexOf('#');
    const delimIdx =
      qIdx !== -1 && hIdx !== -1 ? Math.min(qIdx, hIdx) : qIdx !== -1 ? qIdx : hIdx;
    if (delimIdx !== -1) {
      const scrubbedTail = scrubUrlParamSegment(out.slice(delimIdx));
      if (scrubbedTail !== out.slice(delimIdx)) {
        out = out.slice(0, delimIdx) + scrubbedTail;
      }
    }
    return scrubSensitiveText(out);
  } catch {
    return '[UNREADABLE]';
  }
}

/**
 * Best-effort client-side PII/secret scrubber for crash reports and breadcrumbs.
 *
 * Explicit out-of-scope boundaries (handled server-side or accepted tradeoffs):
 * - Literal JSON escape `\n`/`\r`/`\t` immediately before raw headers/Bearer in `JSON.stringify` strings
 * - Quad-slash `https:////user:pass@...` URLs and comma-delimited multi-cookie `Set-Cookie=a=1,sid=...`
 * - Non-JSON lines starting with `true-`/`false-`/`null-`/`123:`/`-foo:` after unclosed header arrays
 * - Double-encoded `%252D` without `?`/`#` (and `138%25201234%25205678` outside redirect contexts)
 * - Truncation re-application when scrubbed length lands in `1987..1999` (`2002 -> 2014`, zero leaks)
 * - Cosmetic trailing `]` on `?a=1]2&token=[secret]` (`[REDACTED]]`, zero leaks)
 * - Prior tradeoffs: triple-encoded JSON, literal `"` inside plain URLs, path `;` params,
 *   `?x=+1+2+3+4+5+6+7+8+9`, lone UTF-16 surrogates, `a+1234567`, `1.0.0+20261231`,
 *   `bearer $50`, `+1 234 567 8901 2026`, single-`+` back-to-back E.164 ambiguity
 *   (`+1+234+567+8901+1+310+555+0199`), and `Error.cause` omission.
 */
export function scrubSensitiveText(input: string): string {
  const rawText = typeof input === 'string' ? input : safeToString(input);

  // Full single-pass scrub up to 512 KB avoids chunk-boundary splits on long tokens/headers.
  if (rawText.length <= MAX_FULL_SCRUB_LENGTH) {
    const scrubbed = applyRedactionRegexes(rawText);
    return scrubbed.length > MAX_STRING_LENGTH
      ? `${scrubbed.slice(0, MAX_STRING_LENGTH)}...[TRUNCATED]`
      : scrubbed;
  }

  // For >512 KB inputs, collapse all unbounded credential/email/GPS spans linearly first.
  const collapsed = collapseVariableLengthPii(rawText);
  if (collapsed.length <= MAX_FULL_SCRUB_LENGTH) {
    const scrubbed = applyPhoneRedactionRegexes(collapsed);
    return scrubbed.length > MAX_STRING_LENGTH
      ? `${scrubbed.slice(0, MAX_STRING_LENGTH)}...[TRUNCATED]`
      : scrubbed;
  }

  // Only bounded phone patterns remain (max compression ~4.5x with %20), so a 64 KB prefix yields
  // >= 14 KB output — far beyond MAX_STRING_LENGTH — without concatenating split chunks.
  let sliceEnd = Math.min(collapsed.length, SCRUB_CHUNK_SIZE);
  let cutMidToken = false;
  let usedNewlineCut = false;

  if (sliceEnd < collapsed.length) {
    const nlPos = collapsed.lastIndexOf('\n', sliceEnd);
    if (nlPos >= MAX_STRING_LENGTH * 3) {
      const nlScrubbed = applyPhoneRedactionRegexes(collapsed.slice(0, nlPos));
      // Keep a >max-phone-length margin past MAX_STRING_LENGTH so a phone split by \n never leaks.
      if (nlScrubbed.length > MAX_STRING_LENGTH + 128) {
        return `${nlScrubbed.slice(0, MAX_STRING_LENGTH)}...[TRUNCATED]`;
      }
      usedNewlineCut = true;
    }
    if (!/\s/.test(collapsed[sliceEnd - 1]!) && !/\s/.test(collapsed[sliceEnd]!)) {
      const limit = Math.min(collapsed.length, sliceEnd + SCRUB_CHUNK_OVERLAP);
      let wsPos = -1;
      for (let i = sliceEnd; i < limit; i += 1) {
        if (/\s/.test(collapsed[i]!)) {
          wsPos = i;
          break;
        }
      }
      if (wsPos !== -1) {
        sliceEnd = wsPos;
      } else {
        cutMidToken = true;
      }
    }
  }

  let scrubbed = applyPhoneRedactionRegexes(collapsed.slice(0, sliceEnd));
  if (cutMidToken || (usedNewlineCut && scrubbed.length <= MAX_STRING_LENGTH)) {
    const trailingWs = findLastWhitespace(scrubbed, 0, scrubbed.length);
    scrubbed = trailingWs !== -1 ? scrubbed.slice(0, trailingWs) : '';
  }

  if (scrubbed.length > MAX_STRING_LENGTH) {
    return `${scrubbed.slice(0, MAX_STRING_LENGTH)}...[TRUNCATED]`;
  }
  return sliceEnd < collapsed.length || cutMidToken ? `${scrubbed}...[TRUNCATED]` : scrubbed;
}

export function scrubSensitiveValue(
  value: unknown,
  ancestors = new WeakSet<object>(),
  depth = 0
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return scrubSensitiveText(value);
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : String(value);
  }
  if (typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'symbol') return value.toString();
  if (typeof value === 'function') return '[Function]';
  if (typeof value !== 'object') {
    return scrubSensitiveText(safeToString(value));
  }

  const tag = safeObjectTag(value);
  if (tag === '[UNREADABLE]') return '[UNREADABLE]';
  if (tag === '[object String]') {
    try {
      return scrubSensitiveText(String.prototype.valueOf.call(value));
    } catch {
      return '[UNREADABLE]';
    }
  }
  if (tag === '[object Number]') {
    try {
      const n = Number.prototype.valueOf.call(value);
      return Number.isFinite(n) ? n : String(n);
    } catch {
      return '[UNREADABLE]';
    }
  }
  if (tag === '[object Boolean]') {
    try {
      return Boolean.prototype.valueOf.call(value);
    } catch {
      return '[UNREADABLE]';
    }
  }
  if (tag === '[object Date]') {
    try {
      const ms = Date.prototype.getTime.call(value);
      return Number.isNaN(ms) ? 'Invalid Date' : Date.prototype.toISOString.call(value);
    } catch {
      return '[UNREADABLE]';
    }
  }
  if (tag === '[object URL]') {
    return formatSafeUrl(value);
  }
  if (tag === '[object RegExp]') {
    try {
      return scrubSensitiveText(RegExp.prototype.toString.call(value));
    } catch {
      return '[UNREADABLE]';
    }
  }
  if (
    tag === '[object ArrayBuffer]' ||
    tag === '[object SharedArrayBuffer]' ||
    safeIsArrayBufferView(value)
  ) {
    return '[BINARY_DATA]';
  }

  if (ancestors.has(value)) {
    return '[CIRCULAR]';
  }
  if (depth >= MAX_DEPTH) {
    return '[MAX_DEPTH]';
  }

  ancestors.add(value);
  try {
    if (safeIsArray(value)) {
      const lenRes = safeGet(value, 'length');
      const rawLength = lenRes.ok && typeof lenRes.value === 'number' && Number.isFinite(lenRes.value)
        ? Math.max(0, Math.trunc(lenRes.value))
        : 0;
      const limit = Math.min(rawLength, MAX_ARRAY_LENGTH);
      const out: unknown[] = [];
      for (let i = 0; i < limit; i += 1) {
        const itemRes = safeGet(value, String(i));
        out.push(
          itemRes.ok ? scrubSensitiveValue(itemRes.value, ancestors, depth + 1) : '[UNREADABLE]'
        );
      }
      if (rawLength > MAX_ARRAY_LENGTH) {
        out.push(`[+${rawLength - MAX_ARRAY_LENGTH} truncated]`);
      }
      return out;
    }

    if (safeInstanceOf(value, Error) || tag === '[object Error]') {
      const nameRes = safeGet(value, 'name');
      const msgRes = safeGet(value, 'message');
      const stackRes = safeGet(value, 'stack');
      const errObj: Record<string, unknown> = {
        name: nameRes.ok ? scrubSensitiveText(nameRes.value ? safeToString(nameRes.value) : 'Error') : '[UNREADABLE]',
        message: msgRes.ok ? scrubSensitiveText(msgRes.value === undefined ? '' : safeToString(msgRes.value)) : '[UNREADABLE]',
      };
      if (stackRes.ok && typeof stackRes.value === 'string') {
        errObj.stack = scrubSensitiveText(stackRes.value);
      }
      return errObj;
    }

    if (tag === '[object Map]') {
      try {
        const out: Record<string, unknown> = {};
        let written = 0;
        let total = 0;
        for (const [k, v] of Map.prototype.entries.call(value) as Iterable<[unknown, unknown]>) {
          const rawKey = safeToString(k);
          const keyStr = scrubSensitiveText(rawKey);
          if (PROTO_KEYS.has(keyStr)) continue;
          total += 1;
          if (written >= MAX_OBJECT_KEYS) {
            continue;
          }
          const isKeySensitive =
            isSensitiveKey(rawKey) ||
            (typeof k === 'symbol' && isSensitiveKey(k.description ?? ''));
          safeDefineProp(
            out,
            keyStr,
            isKeySensitive ? '[REDACTED]' : scrubSensitiveValue(v, ancestors, depth + 1)
          );
          written += 1;
        }
        if (total > written) {
          safeDefineProp(out, '_truncatedEntries', total - written);
        }
        return out;
      } catch {
        return '[UNREADABLE]';
      }
    }

    if (tag === '[object Set]') {
      try {
        const out: unknown[] = [];
        let total = 0;
        for (const item of Set.prototype.values.call(value) as Iterable<unknown>) {
          total += 1;
          if (out.length < MAX_ARRAY_LENGTH) {
            out.push(scrubSensitiveValue(item, ancestors, depth + 1));
          }
        }
        if (total > MAX_ARRAY_LENGTH) {
          out.push(`[+${total - MAX_ARRAY_LENGTH} truncated]`);
        }
        return out;
      } catch {
        return '[UNREADABLE]';
      }
    }

    const keys = safeKeys(value);
    if (keys === null) {
      return '[UNREADABLE]';
    }
    const out: Record<string, unknown> = {};
    let written = 0;
    let total = 0;

    for (const key of keys) {
      if (PROTO_KEYS.has(key)) continue;
      total += 1;
      if (written >= MAX_OBJECT_KEYS) {
        continue;
      }
      if (isSensitiveKey(key)) {
        safeDefineProp(out, key, '[REDACTED]');
      } else {
        const propRes = safeGet(value, key);
        safeDefineProp(
          out,
          key,
          propRes.ok ? scrubSensitiveValue(propRes.value, ancestors, depth + 1) : '[UNREADABLE]'
        );
      }
      written += 1;
    }
    if (total > written) {
      safeDefineProp(out, '_truncatedKeys', total - written);
    }
    return out;
  } catch {
    return '[UNREADABLE]';
  } finally {
    ancestors.delete(value);
  }
}

function scrubRecord(input?: Record<string, unknown>): Record<string, unknown> {
  if (!input || typeof input !== 'object' || safeIsArray(input)) {
    return {};
  }
  const scrubbed = scrubSensitiveValue(input);
  return scrubbed && typeof scrubbed === 'object' && !safeIsArray(scrubbed)
    ? (scrubbed as Record<string, unknown>)
    : {};
}

function scrubTags(input?: Record<string, unknown>): Record<string, string> {
  if (!input || typeof input !== 'object' || safeIsArray(input)) {
    return {};
  }
  const keys = safeKeys(input);
  if (keys === null) {
    return {};
  }
  const out: Record<string, string> = {};
  let written = 0;
  for (const key of keys) {
    if (PROTO_KEYS.has(key)) continue;
    if (written >= MAX_OBJECT_KEYS) break;
    let value: string;
    if (isSensitiveKey(key)) {
      value = '[REDACTED]';
    } else {
      const propRes = safeGet(input, key);
      if (!propRes.ok) {
        value = '[UNREADABLE]';
      } else if (propRes.value === null || propRes.value === undefined) {
        value = '';
      } else {
        value = scrubSensitiveText(safeToString(propRes.value));
      }
    }
    safeDefineProp(out, key, value);
    written += 1;
  }
  return out;
}

function nextReportId(): string {
  reportSeq += 1;
  return `err_${Date.now()}_${reportSeq}`;
}

function pushBounded<T>(target: T[], item: T, maxSize: number): void {
  target.push(item);
  if (target.length > maxSize) {
    target.splice(0, target.length - maxSize);
  }
}

function emitReport(report: ErrorReport): void {
  pushBounded(bufferedReports, report, MAX_BUFFERED_REPORTS);
  if (!activeSink) return;
  try {
    const maybePromise = activeSink(report);
    if (maybePromise && typeof (maybePromise as Promise<void>).catch === 'function') {
      void (maybePromise as Promise<void>).catch(() => {
        // Error monitoring must never trigger cascading crashes.
      });
    }
  } catch {
    // Error monitoring must never trigger cascading crashes.
  }
}

function normalizeThrownError(error: unknown): { name: string; message: string; stack?: string } {
  if (safeInstanceOf(error, Error) || safeObjectTag(error) === '[object Error]') {
    const obj = error as object;
    const nameRes = safeGet(obj, 'name');
    const msgRes = safeGet(obj, 'message');
    const stackRes = safeGet(obj, 'stack');
    return {
      name: nameRes.ok
        ? scrubSensitiveText(nameRes.value ? safeToString(nameRes.value) : 'Error')
        : 'Error',
      message: msgRes.ok
        ? scrubSensitiveText(msgRes.value === undefined ? '' : safeToString(msgRes.value))
        : '[UNREADABLE]',
      ...(stackRes.ok && typeof stackRes.value === 'string'
        ? { stack: scrubSensitiveText(stackRes.value) }
        : {}),
    };
  }
  if (typeof error === 'string') {
    return {
      name: 'NonErrorThrown',
      message: scrubSensitiveText(error),
    };
  }
  if (error && typeof error === 'object') {
    if (safeObjectTag(error) === '[UNREADABLE]') {
      return {
        name: 'NonErrorThrown',
        message: '[UNREADABLE]',
      };
    }
    const nameRes = safeGet(error, 'name');
    const msgRes = safeGet(error, 'message');
    const stackRes = safeGet(error, 'stack');
    if (msgRes.ok && typeof msgRes.value === 'string') {
      return {
        name: nameRes.ok && typeof nameRes.value === 'string'
          ? scrubSensitiveText(nameRes.value)
          : 'NonErrorThrown',
        message: scrubSensitiveText(msgRes.value),
        ...(stackRes.ok && typeof stackRes.value === 'string'
          ? { stack: scrubSensitiveText(stackRes.value) }
          : {}),
      };
    }
    if (!msgRes.ok) {
      return {
        name: nameRes.ok && typeof nameRes.value === 'string'
          ? scrubSensitiveText(nameRes.value)
          : 'NonErrorThrown',
        message: '[UNREADABLE]',
      };
    }
    try {
      const scrubbed = scrubSensitiveValue(error);
      return {
        name: 'NonErrorThrown',
        message: scrubSensitiveText(JSON.stringify(scrubbed) ?? '[object]'),
      };
    } catch {
      return {
        name: 'NonErrorThrown',
        message: '[unserializable object]',
      };
    }
  }
  return {
    name: 'NonErrorThrown',
    message: scrubSensitiveText(error === undefined ? 'undefined' : safeToString(error)),
  };
}

export function setErrorMonitorSink(sink: ErrorMonitorSink | null): void {
  activeSink = sink;
}

export function resetErrorMonitorSink(): void {
  activeSink = null;
}

export function createConsoleErrorSink(logger?: {
  error?: (...args: unknown[]) => void;
  warn?: (...args: unknown[]) => void;
  info?: (...args: unknown[]) => void;
}): ErrorMonitorSink {
  const errFn = logger?.error ?? console.error.bind(console);
  const warnFn = logger?.warn ?? console.warn.bind(console);
  const infoFn = logger?.info ?? console.info.bind(console);
  return (report) => {
    const payload = {
      id: report.id,
      name: report.name,
      message: report.message,
      tags: report.tags,
    };
    if (report.level === 'warning') {
      warnFn('[error-monitor]', payload);
    } else if (report.level === 'info') {
      infoFn('[error-monitor]', payload);
    } else {
      errFn('[error-monitor]', payload);
    }
  };
}

function sanitizeBreadcrumbTimestamp(raw: unknown): string {
  if (typeof raw === 'string') {
    const match = ISO_TIMESTAMP_PARTS_REGEX.exec(raw);
    if (match) {
      const year = Number(match[1]);
      const month = Number(match[2]);
      const day = Number(match[3]);
      const hour = Number(match[4]);
      const minute = Number(match[5]);
      const second = Number(match[6]);
      const tzSign = match[7];
      const tzHour = match[8] !== undefined ? Number(match[8]) : 0;
      const tzMinute = match[9] !== undefined ? Number(match[9]) : 0;
      const tzValid = !tzSign || (tzHour <= 23 && tzMinute <= 59);
      const timeValid = hour <= 23 && minute <= 59 && second <= 59;
      if (tzValid && timeValid && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        const checkDate = new Date(0);
        checkDate.setUTCFullYear(year, month - 1, day);
        const dateValid =
          checkDate.getUTCFullYear() === year &&
          checkDate.getUTCMonth() === month - 1 &&
          checkDate.getUTCDate() === day;
        if (dateValid && Number.isFinite(Date.parse(raw))) {
          return raw;
        }
      }
    }
  }
  return new Date().toISOString();
}

export function addBreadcrumb(crumb: {
  category: string;
  message: string;
  level?: ErrorMonitorLevel;
  data?: Record<string, unknown>;
  timestamp?: string;
}): void {
  if (!crumb || typeof crumb !== 'object') {
    return;
  }
  const tsRes = safeGet(crumb, 'timestamp');
  const catRes = safeGet(crumb, 'category');
  const msgRes = safeGet(crumb, 'message');
  const levelRes = safeGet(crumb, 'level');
  const dataRes = safeGet(crumb, 'data');
  const rawLevel = levelRes.ok ? levelRes.value : undefined;
  const level: ErrorMonitorLevel =
    rawLevel === 'error' || rawLevel === 'warning' || rawLevel === 'info' ? rawLevel : 'info';
  const entry: ErrorBreadcrumb = {
    timestamp: sanitizeBreadcrumbTimestamp(tsRes.ok ? tsRes.value : undefined),
    category: catRes.ok ? scrubSensitiveText(catRes.value as string) : '[UNREADABLE]',
    message: msgRes.ok ? scrubSensitiveText(msgRes.value as string) : '[UNREADABLE]',
    level,
    ...(dataRes.ok && dataRes.value && typeof dataRes.value === 'object'
      ? { data: scrubRecord(dataRes.value as Record<string, unknown>) }
      : {}),
  };
  pushBounded(breadcrumbs, entry, MAX_BREADCRUMBS);
}

export function captureException(error: unknown, context?: ErrorMonitorContext): ErrorReport {
  const normalized = normalizeThrownError(error);
  const report: ErrorReport = {
    id: nextReportId(),
    timestamp: new Date().toISOString(),
    level: context?.level ?? 'error',
    name: normalized.name,
    message: normalized.message,
    ...(normalized.stack !== undefined ? { stack: normalized.stack } : {}),
    tags: scrubTags(context?.tags),
    extra: scrubRecord(context?.extra),
    breadcrumbs: [...breadcrumbs],
  };
  emitReport(report);
  return report;
}

export function captureMessage(
  message: string,
  level: ErrorMonitorLevel = 'info',
  context?: Omit<ErrorMonitorContext, 'level'>
): ErrorReport {
  const report: ErrorReport = {
    id: nextReportId(),
    timestamp: new Date().toISOString(),
    level,
    name: 'Message',
    message: scrubSensitiveText(message),
    tags: scrubTags(context?.tags),
    extra: scrubRecord(context?.extra),
    breadcrumbs: [...breadcrumbs],
  };
  emitReport(report);
  return report;
}

export function getBufferedErrorReports(): ReadonlyArray<ErrorReport> {
  return [...bufferedReports];
}

export function getBreadcrumbs(): ReadonlyArray<ErrorBreadcrumb> {
  return [...breadcrumbs];
}

export function clearErrorMonitorBuffers(): void {
  bufferedReports.length = 0;
  breadcrumbs.length = 0;
}

type GlobalErrorHandler = (error: unknown, isFatal?: boolean) => void;

interface GlobalErrorUtils {
  getGlobalHandler?: () => GlobalErrorHandler | undefined;
  setGlobalHandler?: (handler: GlobalErrorHandler) => void;
}

interface GlobalErrorHandlerNode {
  active: boolean;
  prev: GlobalErrorHandlerNode | null;
  next: GlobalErrorHandlerNode | null;
  baseHandler: GlobalErrorHandler | undefined;
  wrappedHandler: GlobalErrorHandler;
}

const activeTopByErrorUtils = new WeakMap<GlobalErrorUtils, GlobalErrorHandlerNode>();

/**
 * Installs a React Native global ErrorUtils handler when present (no-op in Node/Vitest).
 * Maintains a linked wrapper chain so out-of-order uninstalls remove only their own wrapper
 * and restoring an originally undefined handler clears it cleanly.
 */
export function installGlobalErrorHandler(): () => void {
  const errorUtils = (globalThis as { ErrorUtils?: GlobalErrorUtils }).ErrorUtils;
  if (
    !errorUtils ||
    typeof errorUtils.getGlobalHandler !== 'function' ||
    typeof errorUtils.setGlobalHandler !== 'function'
  ) {
    return () => {};
  }

  const currentHandler = errorUtils.getGlobalHandler();
  const existingTop = activeTopByErrorUtils.get(errorUtils);
  const prevNode =
    existingTop && existingTop.active && existingTop.wrappedHandler === currentHandler
      ? existingTop
      : null;
  const baseHandler = prevNode ? prevNode.baseHandler : currentHandler;

  const node: GlobalErrorHandlerNode = {
    active: true,
    prev: prevNode,
    next: null,
    baseHandler,
    wrappedHandler: (error, isFatal) => {
      // Snapshot the full ancestor chain before captureException so mid-chain uninstalls
      // (which clear removedNode.prev) never skip deeper active handlers.
      const ancestorChain: GlobalErrorHandlerNode[] = [];
      const seen = new Set<GlobalErrorHandlerNode>();
      let cursor = node.prev;
      while (cursor && !seen.has(cursor)) {
        seen.add(cursor);
        ancestorChain.push(cursor);
        cursor = cursor.prev;
      }
      const baseBeforeCapture = node.baseHandler;
      try {
        if (node.active) {
          captureException(error, {
            level: 'error',
            tags: {
              source: 'global_error_utils',
              fatal: isFatal ? 'true' : 'false',
            },
          });
        }
      } finally {
        let nextActive: GlobalErrorHandlerNode | undefined;
        for (const ancestor of ancestorChain) {
          if (ancestor.active) {
            nextActive = ancestor;
            break;
          }
        }
        if (nextActive) {
          nextActive.wrappedHandler(error, isFatal);
        } else if (typeof baseBeforeCapture === 'function') {
          baseBeforeCapture(error, isFatal);
        }
      }
    },
  };

  if (prevNode) {
    prevNode.next = node;
  }
  activeTopByErrorUtils.set(errorUtils, node);
  errorUtils.setGlobalHandler(node.wrappedHandler);

  return () => {
    if (!node.active) return;
    node.active = false;

    const prev = node.prev;
    const next = node.next;
    if (prev) {
      prev.next = next;
    }
    if (next) {
      next.prev = prev;
      if (!prev) {
        next.baseHandler = node.baseHandler;
      }
    }
    node.prev = null;
    node.next = null;

    if (
      typeof errorUtils.getGlobalHandler === 'function' &&
      typeof errorUtils.setGlobalHandler === 'function' &&
      errorUtils.getGlobalHandler() === node.wrappedHandler
    ) {
      if (prev && prev.active) {
        activeTopByErrorUtils.set(errorUtils, prev);
        errorUtils.setGlobalHandler(prev.wrappedHandler);
      } else {
        activeTopByErrorUtils.delete(errorUtils);
        errorUtils.setGlobalHandler(node.baseHandler as GlobalErrorHandler);
      }
    } else if (activeTopByErrorUtils.get(errorUtils) === node) {
      if (prev && prev.active) {
        activeTopByErrorUtils.set(errorUtils, prev);
      } else {
        activeTopByErrorUtils.delete(errorUtils);
      }
    }
  };
}
