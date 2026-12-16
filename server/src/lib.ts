import { randomBytes, scrypt as scryptCb, timingSafeEqual, createHash, createHmac, createCipheriv, createDecipheriv } from 'node:crypto';
import { promisify } from 'node:util';
import * as OTPAuth from 'otpauth';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;

/** Ошибка с машинным кодом. Текст — для пользователя (RU); фронт может перевести по коду. */
export class AppError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}
export const forbidden = (msg = 'Недостаточно прав для этого действия') => new AppError(403, 'FORBIDDEN', msg);
export const notFound = (msg = 'Запись не найдена или недоступна') => new AppError(404, 'NOT_FOUND', msg);
export const bad = (code: string, msg: string, details?: unknown) => new AppError(400, code, msg, details);
export const conflict = (code: string, msg: string, details?: unknown) => new AppError(409, code, msg, details);

// ── Пароли: scrypt из стандартной библиотеки Node (без самописной криптографии) ──
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(pw, salt, 32, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}
export async function verifyPassword(pw: string, stored: string | null | undefined): Promise<boolean> {
  if (!stored) {
    // выравниваем время ответа, чтобы не раскрывать существование аккаунта
    await scrypt(pw, randomBytes(16), 32, SCRYPT);
    return false;
  }
  const [alg, N, r, p, salt, hash] = stored.split('$');
  if (alg !== 'scrypt') return false;
  const got = await scrypt(pw, Buffer.from(salt, 'base64'), 32, { N: +N, r: +r, p: +p, maxmem: SCRYPT.maxmem });
  const exp = Buffer.from(hash, 'base64');
  return exp.length === got.length && timingSafeEqual(exp, got);
}

export const PASSWORD_RULE = 'Пароль — не короче 10 символов';
export function passwordProblem(pw: string): string | null {
  if (pw.length < 10) return PASSWORD_RULE;
  if (pw.length > 200) return 'Слишком длинный пароль';
  return null;
}

export const newToken = () => randomBytes(32).toString('base64url');
export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

// ── Секрет приложения: подпись ссылок на файлы и шифрование секретов MFA ──
let appKey: Buffer;
export function setAppSecret(secret: string) {
  appKey = createHash('sha256').update(secret).digest();
}
export function sign(payload: string): string {
  return createHmac('sha256', appKey).update(payload).digest('base64url');
}
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', appKey, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}
export function decrypt(blob: string): string {
  const [iv, tag, enc] = blob.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = createDecipheriv('aes-256-gcm', appKey, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

// ── TOTP (RFC 6238) через библиотеку otpauth ──
export const ISSUER = 'СВХ·Тупик';
export function newTotpSecret(): string {
  return new OTPAuth.Secret({ size: 20 }).base32;
}
export function totpFor(secretB32: string, label: string) {
  return new OTPAuth.TOTP({ issuer: ISSUER, label, algorithm: 'SHA1', digits: 6, period: 30, secret: OTPAuth.Secret.fromBase32(secretB32) });
}
export function verifyTotp(secretB32: string, code: string): boolean {
  const clean = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  return totpFor(secretB32, 'x').validate({ token: clean, window: 1 }) !== null;
}

// ── Простой rate limit в памяти процесса (для пилота; при нескольких инстансах — вынести в Redis/БД) ──
const buckets = new Map<string, number[]>();
export function rateLimit(key: string, max: number, windowMs: number) {
  const now = Date.now();
  const arr = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (arr.length >= max) {
    buckets.set(key, arr);
    throw new AppError(429, 'RATE_LIMITED', 'Слишком много попыток. Повторите позже.');
  }
  arr.push(now);
  buckets.set(key, arr);
}
export function resetRateLimits() {
  buckets.clear();
}

/** Нормализация БИН/ИИН/ИНН для поиска дублей. */
export const normIdent = (s?: string | null) => (s ? s.replace(/[^0-9A-Za-zА-Яа-я]/g, '').toUpperCase() || null : null);

/** returnTo разрешён только для внутренних маршрутов. */
export function safeReturnTo(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  if (!v.startsWith('/') || v.startsWith('//') || v.includes('\\') || /[\r\n]/.test(v)) return null;
  if (!/^\/(app|select-workspace|platform-admin|portal)(\/|$|\?)/.test(v)) return null;
  return v;
}
