/**
 * The secret and PII matchers.
 *
 * Each matcher is one pure function from text to non-overlapping candidate
 * ranges. Precision beats recall: every pattern prefers a miss over a false
 * hit, because a placeholder the model cannot explain costs far more than one
 * literal that slips through. Bare git SHAs, hex digests, and UUIDs never
 * match, and every range carries the exact plaintext a placeholder restores
 * to.
 *
 * @module prism-privacy/detect
 */

/** One candidate region: the exact value to vault and where it sits. */
export interface MatchRange {
  start: number
  end: number
  value: string
  kind: string
}

/** What this scan run is allowed to match, resolved once per request. */
export interface DetectOptions {
  readonly secrets: boolean
  readonly emails: boolean
  readonly phones: boolean
  readonly nationalIds: boolean
  readonly lanIps: boolean
  readonly username?: string | undefined
  readonly customLiterals: readonly { value: string; kind: string }[]
  readonly customPatterns: readonly { source: string; kind: string }[]
}

/** Longest literal a single matcher may emit, bounding regex catastrophe. */
const MAX_MATCH_LENGTH = 8192

/** PEM private-key blocks, including encrypted and PKCS#8 spellings. */
const PEM_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY( BLOCK)?-----[\s\S]{20,8192}?-----END [A-Z ]*PRIVATE KEY( BLOCK)?-----/g

/** Provider-prefixed API keys, one alternation so a scan pass is one regex. */
const API_KEYS = /\b(?:sk-[A-Za-z0-9_-]{16,}|(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[baprs]-[A-Za-z0-9-]{10,}|glpat-[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{30,}|npm_[A-Za-z0-9]{30,}|pypi-[A-Za-z0-9_-]{40,}|SG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}|sq0[a-z]{3}-[A-Za-z0-9_-]{20,})\b/g

/** Compact three-part JWTs. */
const JWT = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g

/** `Bearer`/`Basic` scheme credentials, header or prose spelling. */
const BEARER = /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}\b/gi

/** URL-embedded passwords: the password group alone is the secret. */
const URL_PASSWORD = /([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:([^\s/@]{4,})@/gi

/**
 * Contextual credential assignments (`FOO_KEY = "value"`, `.env`, YAML, JSON
 * body). Key-name suffixes that name references or locations (`_ENV`,
 * `_FILE`, `_REF`, `_PATH`, `_NAME`, `_ID`, `_URL`, `_HOST`) never match, so
 * `DEEPSEEK_API_KEY_ENV` stays readable.
 */
const ASSIGNMENT = /\b[A-Za-z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|PWD)[A-Za-z0-9_]*\s*[:=]\s*['"]?([^\s'"]{8,})['"]?/g

const ASSIGNMENT_EXCLUDED_SUFFIX = /(?:ENV|FILE|REF|PATH|NAME|ID|URL|HOST)$/i

/** JSON credential members with quoted string values. */
const JSON_CREDENTIAL = /"(?:api[-_]?key|apikey|secret|token|password|passwd|auth)"\s*:\s*"([^"]{6,})"/gi

/** Email addresses; the exclusions live in {@link matchEmails}. */
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g

const EMAIL_EXCLUDED = /(?:^|[.@])(?:example\.(?:com|org|net)|localhost|noreply\.github\.com|users\.noreply\.github\.com|test\.[a-z]+|invalid|local)$/i

/** Chinese mobile numbers, digit-bounded so timestamps and ids stay readable. */
const PHONE_CN = /(?<!\d)1[3-9]\d{9}(?!\d)/g

/** 18-digit Chinese national IDs; the checksum lives in {@link isValidNationalId}. */
const NATIONAL_ID = /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g

const NATIONAL_ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2]

/** Private LAN addresses (RFC 1918); loopback and link-local stay readable. */
const LAN_IP = /(?<![\d.])(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})(?![\d.])/g

/** OS usernames never re-matched: generic or single-purpose accounts. */
const GENERIC_USERNAMES = new Set([
  'root', 'admin', 'administrator', 'user', 'users', 'ubuntu', 'docker', 'www-data',
  'test', 'guest', 'home', 'oem', 'default', 'public', 'service', 'support', 'nobody',
  'desktop', 'system', 'node', 'app', 'runner', 'jenkins', 'vagrant', 'pi',
])

/**
 * Collect the candidate ranges every enabled matcher finds in `text`.
 * @param text - arbitrary request text.
 * @param options - matcher switches and custom rules for this scan.
 * @returns ranges sorted by start, overlaps dropped in matcher priority order.
 */
export function collectMatches(text: string, options: DetectOptions): MatchRange[] {
  const ranges: MatchRange[] = []
  if (options.secrets) {
    collect(ranges, text, 'PEMKEY', PEM_KEY)
    collect(ranges, text, 'APIKEY', API_KEYS)
    collect(ranges, text, 'JWT', JWT)
    collect(ranges, text, 'BEARER', BEARER)
    collectGroup(ranges, text, 'URLPW', URL_PASSWORD, 2)
    collectAssignment(ranges, text)
    collectGroup(ranges, text, 'CRED', JSON_CREDENTIAL, 1)
  }
  if (options.emails) collectEmails(ranges, text)
  if (options.phones) collect(ranges, text, 'PHONECN', PHONE_CN)
  if (options.nationalIds) collectNationalIds(ranges, text)
  if (options.lanIps) collectLanIps(ranges, text)
  if (options.username !== undefined) collectUsername(ranges, text, options.username)
  for (const { value, kind } of options.customLiterals) collectLiterals(ranges, text, value, kind)
  for (const { source, kind } of options.customPatterns) collectCustom(ranges, text, source, kind)
  return resolveOverlaps(ranges)
}

/** Run one whole-match regex over the text and append its ranges. */
function collect(ranges: MatchRange[], text: string, kind: string, pattern: RegExp): void {
  pattern.lastIndex = 0
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    if (match[0].length <= MAX_MATCH_LENGTH) ranges.push({ start: match.index, end: match.index + match[0].length, value: match[0], kind })
  }
}

/** Run one regex and take capture `group` as the value, its span as the range. */
function collectGroup(ranges: MatchRange[], text: string, kind: string, pattern: RegExp, group: number): void {
  pattern.lastIndex = 0
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    const value = match[group]
    if (value === undefined || value.length === 0) continue
    const start = match.index + match[0].indexOf(value)
    if (value.length <= MAX_MATCH_LENGTH) ranges.push({ start, end: start + value.length, value, kind })
  }
}

/** Assignment values, filtered by the excluded key suffixes and literal booleans. */
function collectAssignment(ranges: MatchRange[], text: string): void {
  ASSIGNMENT.lastIndex = 0
  for (let match = ASSIGNMENT.exec(text); match !== null; match = ASSIGNMENT.exec(text)) {
    const key = match[0].slice(0, match[0].indexOf(match[1])).replace(/\s*[:=]\s*['"]?$/, '')
    const value = match[1]
    if (ASSIGNMENT_EXCLUDED_SUFFIX.test(key.replace(/['"]$/, ''))) continue
    if (/^(?:true|false|null|none|undefined|prompt|ask|deny|allow)$/i.test(value)) continue
    if (value.includes('${') || value.startsWith('$')) continue
    const start = match.index + match[0].indexOf(value)
    if (value.length <= MAX_MATCH_LENGTH) ranges.push({ start, end: start + value.length, value, kind: 'CRED' })
  }
}

/** Emails, skipping documentation and no-reply domains. */
function collectEmails(ranges: MatchRange[], text: string): void {
  EMAIL.lastIndex = 0
  for (let match = EMAIL.exec(text); match !== null; match = EMAIL.exec(text)) {
    if (EMAIL_EXCLUDED.test(match[0].toLowerCase())) continue
    ranges.push({ start: match.index, end: match.index + match[0].length, value: match[0], kind: 'EMAIL' })
  }
}

/** National IDs, verified against the ISO 7064 MOD 11-2 check character. */
function collectNationalIds(ranges: MatchRange[], text: string): void {
  NATIONAL_ID.lastIndex = 0
  for (let match = NATIONAL_ID.exec(text); match !== null; match = NATIONAL_ID.exec(text)) {
    if (!isValidNationalId(match[0])) continue
    ranges.push({ start: match.index, end: match.index + match[0].length, value: match[0], kind: 'IDNUM' })
  }
}

/** LAN IPs, dropping candidates whose octets overflow 255. */
function collectLanIps(ranges: MatchRange[], text: string): void {
  LAN_IP.lastIndex = 0
  for (let match = LAN_IP.exec(text); match !== null; match = LAN_IP.exec(text)) {
    const octets = match[0].split('.').map(Number)
    if (octets.some(octet => octet > 255)) continue
    ranges.push({ start: match.index, end: match.index + match[0].length, value: match[0], kind: 'LANIP' })
  }
}

/** The OS username anchored inside a home-directory path spelling. */
function collectUsername(ranges: MatchRange[], text: string, username: string): void {
  if (username.length < 3 || GENERIC_USERNAMES.has(username.toLowerCase())) return
  const pattern = new RegExp(
    '(?:C:\\\\Users\\\\|/Users/|/home/)' + username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=[/\\\\\\s:\'"<>|)]|$)',
    'g',
  )
  collect(ranges, text, 'USERNAME', pattern)
}

/** One configured literal, matched exactly. */
function collectLiterals(ranges: MatchRange[], text: string, value: string, kind: string): void {
  if (value.length < 4) return
  let from = 0
  for (;;) {
    const start = text.indexOf(value, from)
    if (start === -1) break
    from = start + value.length
    ranges.push({ start, end: from, value, kind: kind === '' ? 'CUSTOM' : kind })
  }
}

/** One configured regular expression source; an invalid source never reaches here. */
function collectCustom(ranges: MatchRange[], text: string, source: string, kind: string): void {
  try {
    collect(ranges, text, kind === '' ? 'CUSTOM' : kind, new RegExp(source, 'g'))
  } catch {
    // resolveConfig already rejected invalid sources; a source reaching this
    // point compiled at load, so this guard only bounds dynamic edits.
  }
}

/**
 * Drop overlapping candidates: the earliest start wins, and at equal starts
 * the shorter, more specific range wins (a URL password outranks the email
 * its host part resembles). A PEM block still outranks anything inside it
 * because its start precedes theirs.
 * @param ranges - candidates from every matcher.
 * @returns the accepted ranges in text order.
 */
function resolveOverlaps(ranges: MatchRange[]): MatchRange[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start || (a.end - a.start) - (b.end - b.start))
  const kept: MatchRange[] = []
  let lastEnd = -1
  for (const range of sorted) {
    if (range.start < lastEnd) continue
    kept.push(range)
    lastEnd = range.end
  }
  return kept
}

/**
 * Validate one 18-digit national ID against its check character.
 * @param id - the candidate, digits with a trailing digit or `X`.
 * @returns whether the ISO 7064 MOD 11-2 check character matches.
 */
function isValidNationalId(id: string): boolean {
  const digits = id.toUpperCase()
  let sum = 0
  for (let i = 0; i < 17; i++) sum += Number(digits[i]) * NATIONAL_ID_WEIGHTS[i]
  const expected = '10X98765432'[sum % 11]
  return digits[17] === expected
}
