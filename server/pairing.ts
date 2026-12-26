import crypto from 'node:crypto';

export const PIN_TTL_MS = 5 * 60 * 1000;
export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
export const RATE_LIMIT_WINDOW_MS = 60 * 1000;
export const RATE_LIMIT_MAX_FAILS = 5;

export interface PairedDevice {
  id: string;
  label: string;
  ip: string;
  userAgent: string;
  pairedAt: number;
  lastSeenAt: number;
  expiresAt: number;
}

interface InternalSession extends PairedDevice {
  tokenHash: string;
}

interface ActiveChallenge {
  pinPlainForHost: string;
  pinHash: Buffer;
  qrTokenPlainForHost: string;
  qrTokenHash: Buffer;
  createdAt: number;
  expiresAt: number;
}

interface RateEntry {
  failures: number[];
  blockedUntil: number;
}

export interface HostChallengeSnapshot {
  pin: string;
  qrToken: string;
  createdAt: number;
  expiresAt: number;
  ttlSeconds: number;
}

export interface VerifyResult {
  ok: boolean;
  reason?: 'invalid_code' | 'expired' | 'rate_limited';
  retryAfterSeconds?: number;
  token?: string;
  device?: PairedDevice;
  rotatedChallenge?: HostChallengeSnapshot;
}

function sha256(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function safeEqualHash(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function normalizePin(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 6);
}

function summarizeUserAgent(ua: string): string {
  const clean = (ua || '').slice(0, 180);
  if (/iPhone/i.test(clean)) return 'iPhone';
  if (/iPad/i.test(clean)) return 'iPad';
  if (/Android/i.test(clean)) return 'Android Phone';
  if (/Macintosh|Mac OS X/i.test(clean)) return 'Mac Browser';
  if (/Windows/i.test(clean)) return 'Windows Browser';
  if (/Linux/i.test(clean)) return 'Linux Browser';
  return 'LAN Device';
}

export function isLoopbackIp(rawIp: string | undefined): boolean {
  if (!rawIp) return false;
  const ip = rawIp.trim();
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

export function normalizeClientIp(rawIp: string | undefined): string {
  if (!rawIp) return 'unknown';
  const trimmed = rawIp.trim();
  if (trimmed.startsWith('::ffff:')) {
    return trimmed.slice(7);
  }
  return trimmed;
}

export function isPrivateLanIp(rawIp: string | undefined): boolean {
  const ip = normalizeClientIp(rawIp);
  if (/^10\./.test(ip)) return true;
  if (/^192\.168\./.test(ip)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) return true;
  if (/^169\.254\./.test(ip)) return true;
  if (/^fe80:/i.test(ip) || /^fc00:/i.test(ip) || /^fd/i.test(ip)) return true;
  return false;
}

export class PairingManager {
  private challenge: ActiveChallenge;
  private sessions = new Map<string, InternalSession>();
  private rateLimits = new Map<string, RateEntry>();
  private nowFn: () => number;

  constructor(nowFn: () => number = () => Date.now()) {
    this.nowFn = nowFn;
    this.challenge = this.createChallenge();
  }

  private createChallenge(): ActiveChallenge {
    const now = this.nowFn();
    const pin = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    const qrToken = crypto.randomBytes(24).toString('base64url');
    return {
      pinPlainForHost: pin,
      pinHash: sha256(pin),
      qrTokenPlainForHost: qrToken,
      qrTokenHash: sha256(qrToken),
      createdAt: now,
      expiresAt: now + PIN_TTL_MS,
    };
  }

  private ensureFreshChallenge(): void {
    if (this.nowFn() >= this.challenge.expiresAt) {
      this.challenge = this.createChallenge();
    }
  }

  private pruneExpiredSessions(): void {
    const now = this.nowFn();
    for (const [id, session] of this.sessions.entries()) {
      if (now >= session.expiresAt) {
        this.sessions.delete(id);
      }
    }
  }

  getChallengeForHost(): HostChallengeSnapshot {
    this.ensureFreshChallenge();
    const now = this.nowFn();
    return {
      pin: this.challenge.pinPlainForHost,
      qrToken: this.challenge.qrTokenPlainForHost,
      createdAt: this.challenge.createdAt,
      expiresAt: this.challenge.expiresAt,
      ttlSeconds: Math.max(0, Math.ceil((this.challenge.expiresAt - now) / 1000)),
    };
  }

  rotateChallenge(): HostChallengeSnapshot {
    this.challenge = this.createChallenge();
    return this.getChallengeForHost();
  }

  private checkRateLimit(clientKey: string): { blocked: boolean; retryAfterSeconds: number } {
    const now = this.nowFn();
    const entry = this.rateLimits.get(clientKey);
    if (!entry) return { blocked: false, retryAfterSeconds: 0 };

    if (entry.blockedUntil > now) {
      return {
        blocked: true,
        retryAfterSeconds: Math.max(1, Math.ceil((entry.blockedUntil - now) / 1000)),
      };
    }

    entry.failures = entry.failures.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
    if (entry.failures.length === 0) {
      this.rateLimits.delete(clientKey);
    }
    return { blocked: false, retryAfterSeconds: 0 };
  }

  private recordFailure(clientKey: string): void {
    const now = this.nowFn();
    const entry = this.rateLimits.get(clientKey) ?? { failures: [], blockedUntil: 0 };
    entry.failures = entry.failures.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
    entry.failures.push(now);
    if (entry.failures.length >= RATE_LIMIT_MAX_FAILS) {
      entry.blockedUntil = now + RATE_LIMIT_WINDOW_MS;
    }
    this.rateLimits.set(clientKey, entry);
  }

  private clearRateLimit(clientKey: string): void {
    this.rateLimits.delete(clientKey);
  }

  verifyPairing(params: {
    pin?: string;
    qrToken?: string;
    deviceLabel?: string;
    clientIp: string;
    userAgent: string;
  }): VerifyResult {
    const clientKey = normalizeClientIp(params.clientIp);
    const limit = this.checkRateLimit(clientKey);
    if (limit.blocked) {
      return {
        ok: false,
        reason: 'rate_limited',
        retryAfterSeconds: limit.retryAfterSeconds,
      };
    }

    const now = this.nowFn();
    if (now >= this.challenge.expiresAt) {
      this.challenge = this.createChallenge();
      return { ok: false, reason: 'expired' };
    }

    let matched = false;
    let qrMatched = false;
    let pinMatched = false;
    if (typeof params.qrToken === 'string' && params.qrToken.trim().length > 0) {
      const candidateHash = sha256(params.qrToken.trim());
      qrMatched = safeEqualHash(candidateHash, this.challenge.qrTokenHash);
    }
    if (typeof params.pin === 'string') {
      const cleanedPin = normalizePin(params.pin);
      if (cleanedPin.length === 6) {
        const candidateHash = sha256(cleanedPin);
        pinMatched = safeEqualHash(candidateHash, this.challenge.pinHash);
      }
    }
    matched =
      typeof params.qrToken === 'string' && params.qrToken.trim().length > 0 && typeof params.pin === 'string'
        ? qrMatched && pinMatched
        : qrMatched || pinMatched;

    if (!matched) {
      this.recordFailure(clientKey);
      const after = this.checkRateLimit(clientKey);
      if (after.blocked) {
        return {
          ok: false,
          reason: 'rate_limited',
          retryAfterSeconds: after.retryAfterSeconds,
        };
      }
      return { ok: false, reason: 'invalid_code' };
    }

    // True one-time pairing: consume and immediately rotate PIN & QR token
    this.clearRateLimit(clientKey);
    this.challenge = this.createChallenge();

    const sessionToken = crypto.randomBytes(32).toString('base64url');
    const id = crypto.randomUUID();
    const safeLabel = (params.deviceLabel || '').trim().slice(0, 48) || summarizeUserAgent(params.userAgent);
    const session: InternalSession = {
      id,
      label: safeLabel,
      ip: clientKey,
      userAgent: (params.userAgent || '').slice(0, 180),
      pairedAt: now,
      lastSeenAt: now,
      expiresAt: now + SESSION_TTL_MS,
      tokenHash: sha256(sessionToken).toString('hex'),
    };
    this.sessions.set(id, session);

    return {
      ok: true,
      token: sessionToken,
      device: this.toPublicDevice(session),
      rotatedChallenge: this.getChallengeForHost(),
    };
  }

  authenticateToken(rawToken: string | null | undefined): PairedDevice | null {
    if (!rawToken || rawToken.length < 16) return null;
    this.pruneExpiredSessions();
    const candidateBuf = sha256(rawToken);
    for (const session of this.sessions.values()) {
      const storedBuf = Buffer.from(session.tokenHash, 'hex');
      if (safeEqualHash(candidateBuf, storedBuf)) {
        session.lastSeenAt = this.nowFn();
        return this.toPublicDevice(session);
      }
    }
    return null;
  }

  listDevices(): PairedDevice[] {
    this.pruneExpiredSessions();
    return Array.from(this.sessions.values())
      .map((s) => this.toPublicDevice(s))
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }

  revokeDevice(deviceId: string): boolean {
    return this.sessions.delete(deviceId);
  }

  revokeByToken(rawToken: string | null | undefined): boolean {
    if (!rawToken) return false;
    const candidateBuf = sha256(rawToken);
    for (const [id, session] of this.sessions.entries()) {
      const storedBuf = Buffer.from(session.tokenHash, 'hex');
      if (safeEqualHash(candidateBuf, storedBuf)) {
        this.sessions.delete(id);
        return true;
      }
    }
    return false;
  }

  private toPublicDevice(s: InternalSession): PairedDevice {
    return {
      id: s.id,
      label: s.label,
      ip: s.ip,
      userAgent: s.userAgent,
      pairedAt: s.pairedAt,
      lastSeenAt: s.lastSeenAt,
      expiresAt: s.expiresAt,
    };
  }
}
