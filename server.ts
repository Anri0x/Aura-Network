import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import QRCode from 'qrcode';
import { createServer as createViteServer } from 'vite';
import {
  PairingManager,
  isLoopbackIp,
  isPrivateLanIp,
  normalizeClientIp,
  type PairedDevice,
} from './server/pairing.ts';
import { collectNetworkSummary, getLocalIpv4Addresses } from './server/network.ts';
import {
  detectAuraAction,
  parseAuraJson,
  stripMarkdownForSpeech,
  type AuraAction,
} from './server/auraActions.ts';
import {
  GuardianMonitor,
  extractDevicesFromMetrics,
  extractLatencyFromMetrics,
  extractSecurityFindingsCount,
  type GuardianSnapshot,
} from './server/guardian.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';
const AURA_PORT = Number(process.env.WIFI_MONITOR_PORT || 3456);
const AURA_ORIGIN = `http://127.0.0.1:${AURA_PORT}`;
const AURA_DIR = path.resolve(__dirname, 'aura-engine');
const AURA_SERVER_PY = path.join(AURA_DIR, 'server.py');

const GEMINI_MODEL = 'gemini-helium';
const OLLAMA_DEFAULT_MODEL = (process.env.OLLAMA_DEFAULT_MODEL || 'llama3.2').trim();
const REQUIRE_LOCALHOST_PIN = process.env.REQUIRE_LOCALHOST_PIN === 'true';
const SESSION_COOKIE_NAME = 'aura_session';

function parseSafeHttpUrl(raw: string | undefined, fallback: string): string {
  const candidate = (raw || fallback).trim();
  if (!candidate) return '';
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return fallback;
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return fallback;
  }
}

const OLLAMA_URL = parseSafeHttpUrl(process.env.OLLAMA_URL, 'http://127.0.0.1:11434');
const LOCAL_TTS_URL = process.env.LOCAL_TTS_URL
  ? parseSafeHttpUrl(process.env.LOCAL_TTS_URL, '')
  : '';

const isGeminiConfigured = Boolean(
  process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0
);

const geminiClient = isGeminiConfigured
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    })
  : null;

const pairingManager = new PairingManager();
const guardianMonitor = new GuardianMonitor({ enabled: true, intervalSeconds: 60 });
let guardianTimer: NodeJS.Timeout | null = null;
let guardianScanInFlight = false;

// ---- Original Aura Python Engine Lifecycle ----
let auraProcess: ChildProcess | null = null;
let auraEngineReady = false;
let auraEngineError: string | null = null;

function probeAuraReady(): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(
      {
        hostname: '127.0.0.1',
        port: AURA_PORT,
        path: '/api/info',
        timeout: 800,
        headers: { Host: `127.0.0.1:${AURA_PORT}` },
      },
      (res) => {
        res.resume();
        resolve((res.statusCode ?? 500) < 500);
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

function stopAuraEngine(): void {
  if (auraProcess && !auraProcess.killed) {
    try {
      auraProcess.kill('SIGTERM');
    } catch {
      // ignore
    }
    auraProcess = null;
  }
}

async function startAuraEngine(): Promise<void> {
  if (!fs.existsSync(AURA_SERVER_PY)) {
    auraEngineError = 'aura-engine/server.py not found';
    return;
  }

  // If already running externally on 127.0.0.1:3456, reuse it cleanly
  if (await probeAuraReady()) {
    auraEngineReady = true;
    auraEngineError = null;
    console.log(`[Aura] Connected to existing Python engine at ${AURA_ORIGIN}`);
    return;
  }

  const candidates =
    process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python'];

  for (const bin of candidates) {
    try {
      const child = spawn(bin, [AURA_SERVER_PY], {
        cwd: AURA_DIR,
        env: { ...process.env, WIFI_MONITOR_PORT: String(AURA_PORT) },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let spawnFailed = false;
      child.on('error', () => {
        spawnFailed = true;
      });
      child.on('exit', (code) => {
        if (auraProcess === child) {
          auraEngineReady = false;
          if (code && code !== 0) {
            auraEngineError = `Aura Python engine exited with code ${code}`;
          }
          auraProcess = null;
        }
      });

      auraProcess = child;

      for (let i = 0; i < 20; i++) {
        if (spawnFailed) break;
        await new Promise((r) => setTimeout(r, 200));
        if (await probeAuraReady()) {
          auraEngineReady = true;
          auraEngineError = null;
          console.log(`[Aura] Python engine started with "${bin}" on ${AURA_ORIGIN}`);
          return;
        }
      }

      if (spawnFailed) {
        auraProcess = null;
        continue;
      }

      break;
    } catch {
      auraProcess = null;
    }
  }

  if (!auraEngineReady) {
    auraEngineError =
      'Python 3 was not found or Aura failed to start on 127.0.0.1:' + AURA_PORT;
    console.warn(`[Aura] ${auraEngineError}`);
  }
}

process.on('SIGINT', () => {
  stopAuraEngine();
  process.exit(0);
});
process.on('SIGTERM', () => {
  stopAuraEngine();
  process.exit(0);
});
process.on('exit', () => {
  stopAuraEngine();
});

// ---- Auth & Cookie Helpers ----
interface AuthedRequest extends Request {
  isHostTrusted?: boolean;
  pairedDevice?: PairedDevice | null;
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const map: Record<string, string> = {};
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) map[key] = decodeURIComponent(val);
  }
  return map;
}

function extractSessionToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SESSION_COOKIE_NAME] || null;
}

function isHttpsRequest(req: Request): boolean {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return req.secure || proto === 'https';
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const secure = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'Max-Age=86400',
  ];
  if (secure) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const secure = isHttpsRequest(req);
  const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'Max-Age=0'];
  if (secure) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function isTrustedHostRequest(req: Request): boolean {
  if (REQUIRE_LOCALHOST_PIN) return false;
  const hostHeader = (req.headers.host || '').split(':')[0].trim().toLowerCase();
  const remoteIp = req.socket.remoteAddress || '';

  if (
    isLoopbackIp(remoteIp) &&
    (hostHeader === 'localhost' || hostHeader === '127.0.0.1' || hostHeader === '::1')
  ) {
    return true;
  }
  if (!isPrivateLanIp(hostHeader) && isHttpsRequest(req)) {
    return true;
  }
  return false;
}

function resolveBaseOrigin(req: Request, selectedLanIp?: string): string {
  const ips = getLocalIpv4Addresses();
  const hostIp = selectedLanIp && ips.includes(selectedLanIp) ? selectedLanIp : ips[0] || '';
  if (hostIp) return `http://${hostIp}:${PORT}`;
  const proto = isHttpsRequest(req) ? 'https' : 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || `127.0.0.1:${PORT}`;
  return `${proto}://${String(host).split(',')[0].trim()}`;
}

function verifyMutationHeader(req: Request, res: Response): boolean {
  const hasBearer = Boolean(req.headers.authorization?.startsWith('Bearer '));
  if (hasBearer) return true;
  const cookies = parseCookies(req.headers.cookie);
  if (!cookies[SESSION_COOKIE_NAME]) return true;
  const requestedWith = String(req.headers['x-requested-with'] || '');
  const origin = String(req.headers.origin || '');
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  if (requestedWith === 'aura-app' || requestedWith === 'wifi-monitor') return true;
  if (origin && host) {
    try {
      if (new URL(origin).host === host) return true;
    } catch {
      // fall through
    }
  }
  res.status(403).json({ error: 'invalid_origin' });
  return false;
}

function requireHostOrPaired(req: AuthedRequest, res: Response, next: NextFunction): void {
  const trustedHost = isTrustedHostRequest(req);
  const token = extractSessionToken(req);
  const device = pairingManager.authenticateToken(token);
  req.isHostTrusted = trustedHost;
  req.pairedDevice = device;

  if (!trustedHost && !device) {
    res.status(401).json({ error: 'pairing_required' });
    return;
  }
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !trustedHost) {
    if (!verifyMutationHeader(req, res)) return;
  }
  next();
}

function requireHostOnly(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!isTrustedHostRequest(req)) {
    res.status(403).json({ error: 'host_only' });
    return;
  }
  req.isHostTrusted = true;
  next();
}

// ---- Proxy Helper to Original Aura Python Engine ----
const AURA_PAGE_ROUTES = new Set([
  '/aura',
  '/doctor',
  '/doctor.html',
  '/isp-report',
  '/isp-report.html',
  '/heatmap',
  '/heatmap.html',
  '/wifi-qr',
  '/wifi-qr.html',
  '/gaming',
  '/gaming.html',
  '/dns',
  '/dns.html',
  '/cameras',
  '/cameras.html',
]);

const AURA_STATIC_ROUTES = new Set([
  '/style.css',
  '/pages.css',
  '/i18n.js',
  '/shell.js',
  '/app.js',
  '/doctor.js',
  '/isp-report.js',
  '/heatmap.js',
  '/wifi-qr.js',
  '/gaming.js',
  '/dns.js',
  '/cameras.js',
]);

const AURA_API_PREFIXES = [
  '/api/cameras/',
  '/api/channels',
  '/api/devices',
  '/api/dns/',
  '/api/doctor',
  '/api/events',
  '/api/gaming/',
  '/api/heatmap',
  '/api/history',
  '/api/info',
  '/api/isp-report',
  '/api/metrics',
  '/api/open-location',
  '/api/security',
  '/api/speedtest',
  '/api/wifi-credentials',
  '/api/wifi-qr',
  '/api/wol',
];

function isAuraApiPath(p: string): boolean {
  return AURA_API_PREFIXES.some((prefix) => p === prefix || p.startsWith(prefix));
}

function proxyToAura(req: Request, res: Response, targetPath: string): void {
  const queryIdx = req.originalUrl.indexOf('?');
  const search = queryIdx >= 0 ? req.originalUrl.slice(queryIdx) : '';
  const fullTargetPath = targetPath + search;

  const isHtmlOrShell =
    AURA_PAGE_ROUTES.has(req.path) || req.path === '/shell.js';

  const forwardHeaders: Record<string, string> = {
    Host: `127.0.0.1:${AURA_PORT}`,
    'Accept-Encoding': 'identity',
  };
  if (typeof req.headers['content-type'] === 'string') {
    forwardHeaders['Content-Type'] = req.headers['content-type'];
  }
  if (typeof req.headers['x-requested-with'] === 'string') {
    forwardHeaders['X-Requested-With'] = req.headers['x-requested-with'];
  }
  if (typeof req.headers.accept === 'string') {
    forwardHeaders.Accept = req.headers.accept;
  }

  let bodyBuf: Buffer | undefined;
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.body && Object.keys(req.body).length > 0) {
    bodyBuf = Buffer.from(JSON.stringify(req.body), 'utf8');
    forwardHeaders['Content-Type'] = 'application/json';
    forwardHeaders['Content-Length'] = String(bodyBuf.length);
  }

  const proxyReq = http.request(
    {
      hostname: '127.0.0.1',
      port: AURA_PORT,
      path: fullTargetPath,
      method: req.method,
      headers: forwardHeaders,
      timeout: 60000,
    },
    (proxyRes) => {
      const status = proxyRes.statusCode || 502;
      const contentType = String(proxyRes.headers['content-type'] || '');

      if (isHtmlOrShell && status === 200) {
        const chunks: Buffer[] = [];
        proxyRes.on('data', (c: Buffer) => chunks.push(c));
        proxyRes.on('end', () => {
          let text = Buffer.concat(chunks).toString('utf8');
          // Keep Aura's own Home / Live Dashboard links pointing to /aura so the companion stays at /
          text = text.replace(/href=(["'])\/\1/g, 'href=$1/aura$1');
          // When loaded inside the main Aura workspace iframe, hide only the duplicate 8-tab bar
          // while keeping standalone /aura tabs 100% original.
          if (contentType.includes('text/html') && text.includes('</head>')) {
            const embedSnippet =
              '<script>(function(){if(window.self!==window.top){document.documentElement.classList.add("aura-embed");}})();</script>' +
              '<style>html.aura-embed #siteShell .sitenav-wrap,html.aura-embed #siteShell #themeBtn,html.aura-embed #siteShell #langDrop{display:none!important;}html.aura-embed #siteShell .topbar{padding-top:10px!important;padding-bottom:8px!important;}</style>';
            text = text.replace('</head>', `${embedSnippet}</head>`);
          }
          const out = Buffer.from(text, 'utf8');
          res.status(status);
          res.setHeader('Content-Type', contentType || 'text/html; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.send(out);
        });
        return;
      }

      res.status(status);
      for (const [k, v] of Object.entries(proxyRes.headers)) {
        const lower = k.toLowerCase();
        if (lower === 'connection' || lower === 'transfer-encoding' || lower === 'x-frame-options') continue;
        if (v !== undefined) res.setHeader(k, v);
      }
      proxyRes.pipe(res);
    }
  );

  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      res.status(503).json({
        error: 'aura_engine_unavailable',
        detail: auraEngineError || err.message,
      });
    }
  });

  proxyReq.on('timeout', () => {
    proxyReq.destroy();
    if (!res.headersSent) {
      res.status(504).json({ error: 'aura_engine_timeout' });
    }
  });

  if (bodyBuf) {
    proxyReq.write(bodyBuf);
  }
  proxyReq.end();
}

async function fetchAuraJson<T = Record<string, unknown>>(apiPath: string, timeoutMs = 1600): Promise<T | null> {
  return new Promise((resolve) => {
    const req = http.get(
      {
        hostname: '127.0.0.1',
        port: AURA_PORT,
        path: apiPath,
        timeout: timeoutMs,
        headers: { Host: `127.0.0.1:${AURA_PORT}` },
      },
      (res) => {
        if ((res.statusCode ?? 500) >= 400) {
          res.resume();
          resolve(null);
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as T);
          } catch {
            resolve(null);
          }
        });
      }
    );
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
  });
}

async function fetchAuraJsonPost<T = Record<string, unknown>>(apiPath: string, timeoutMs = 5000): Promise<T | null> {
  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: AURA_PORT,
        path: apiPath,
        method: 'POST',
        timeout: timeoutMs,
        headers: {
          Host: `127.0.0.1:${AURA_PORT}`,
          'Content-Type': 'application/json',
          'Content-Length': '2',
          'X-Requested-With': 'wifi-monitor',
        },
      },
      (res) => {
        if ((res.statusCode ?? 500) >= 400) {
          res.resume();
          resolve(null);
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as T);
          } catch {
            resolve(null);
          }
        });
      }
    );
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.write('{}');
    req.end();
  });
}

// ---- Nova Context Builder (grounded in REAL Aura Python engine telemetry!) ----
interface HistoryEntry {
  role: 'user' | 'assistant';
  text: string;
}

function sanitizeHistory(raw: unknown): HistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const cleaned: HistoryEntry[] = [];
  for (const item of raw.slice(-10)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const role = obj.role === 'assistant' ? 'assistant' : obj.role === 'user' ? 'user' : null;
    const text = typeof obj.text === 'string' ? obj.text.trim().slice(0, 1200) : '';
    if (role && text) cleaned.push({ role, text });
  }
  return cleaned;
}

async function buildLiveAuraContext(): Promise<string> {
  const [metrics, security, info] = await Promise.all([
    fetchAuraJson('/api/metrics'),
    fetchAuraJson('/api/security'),
    fetchAuraJson('/api/info'),
  ]);

  if (metrics) {
    const wifi = (metrics.wifi || {}) as Record<string, unknown>;
    const net = (metrics.network || {}) as Record<string, unknown>;
    const ping = (metrics.ping || {}) as Record<string, unknown>;
    const parts = [
      `Engine: Aura Python engine live`,
      `Paired LAN phones: ${pairingManager.listDevices().length}`,
      `LAN IPs: ${getLocalIpv4Addresses().join(', ') || 'loopback only'}`,
    ];
    if (wifi && Object.keys(wifi).length > 0) {
      parts.push(`Wi-Fi: ${JSON.stringify(wifi).slice(0, 260)}`);
    }
    if (ping && Object.keys(ping).length > 0) {
      parts.push(`Ping: ${JSON.stringify(ping).slice(0, 160)}`);
    }
    if (net && Object.keys(net).length > 0) {
      parts.push(`Network: ${JSON.stringify(net).slice(0, 220)}`);
    }
    if (security) {
      parts.push(`Security audit: ${JSON.stringify(security).slice(0, 260)}`);
    }
    if (info) {
      parts.push(`Host info: ${JSON.stringify(info).slice(0, 180)}`);
    }
    return parts.join(' | ');
  }

  const fallback = await collectNetworkSummary();
  return [
    `Host: ${fallback.hostname} (${fallback.platform})`,
    `LAN IPs: ${fallback.lanAddresses.join(', ') || 'loopback only'}`,
    `Wi-Fi: ${fallback.wifi.available ? `${fallback.wifi.ssid || 'connected'} ${fallback.wifi.signalPercent ?? 'N/A'}%` : 'unavailable in this container'}`,
    `ARP neighbors: ${fallback.neighbors.length}`,
    `TCP/443 avg: ${fallback.averageLatencyMs !== null ? `${fallback.averageLatencyMs}ms` : 'blocked'}`,
    `Paired mobile devices: ${pairingManager.listDevices().length}`,
  ].join(' | ');
}

async function runGuardianScan(): Promise<ReturnType<GuardianMonitor['getStatus']>> {
  if (guardianScanInFlight) return guardianMonitor.getStatus();
  guardianScanInFlight = true;
  try {
    const [metrics, security, deviceScan] = await Promise.all([
      fetchAuraJson('/api/metrics'),
      fetchAuraJson('/api/security'),
      fetchAuraJsonPost('/api/devices', 5000),
    ]);

    let snapshot: GuardianSnapshot;
    if (metrics) {
      const devices = extractDevicesFromMetrics(deviceScan || metrics);
      const { internetReachable, averageLatencyMs } = extractLatencyFromMetrics(metrics);
      snapshot = {
        timestamp: Date.now(),
        engineReady: auraEngineReady,
        devices,
        securityFindings: extractSecurityFindingsCount(security),
        internetReachable,
        averageLatencyMs,
        source: 'aura-engine',
      };
    } else {
      const fallback = await collectNetworkSummary();
      snapshot = {
        timestamp: Date.now(),
        engineReady: auraEngineReady,
        devices: fallback.neighbors.map((n) => ({
          id: (n.mac || n.ip).toLowerCase(),
          label: n.ip || n.mac,
        })),
        securityFindings: null,
        internetReachable: fallback.averageLatencyMs !== null ? true : null,
        averageLatencyMs: fallback.averageLatencyMs,
        source: 'os-fallback',
      };
    }
    guardianMonitor.ingestSnapshot(snapshot);
    return guardianMonitor.getStatus();
  } finally {
    guardianScanInFlight = false;
  }
}

function scheduleGuardianLoop(): void {
  if (guardianTimer) {
    clearInterval(guardianTimer);
    guardianTimer = null;
  }
  const status = guardianMonitor.getStatus();
  if (!status.enabled) return;
  guardianTimer = setInterval(() => {
    void runGuardianScan().catch(() => {
      // keep background monitor resilient without crashing server
    });
  }, status.intervalSeconds * 1000);
  guardianTimer.unref();
}

async function probeOllamaHealth(): Promise<{ available: boolean; models: string[] }> {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/tags`, {
      signal: AbortSignal.timeout(650),
    });
    if (!res.ok) return { available: false, models: [] };
    const data = (await res.json()) as { models?: Array<{ name?: string }> };
    const models = Array.isArray(data.models)
      ? data.models.map((m) => (typeof m.name === 'string' ? m.name.trim() : '')).filter(Boolean)
      : [];
    return { available: true, models };
  } catch {
    return { available: false, models: [] };
  }
}

async function resolveOllamaModel(requested?: string): Promise<{ model: string; models: string[] }> {
  const probe = await probeOllamaHealth();
  const wanted = (requested || OLLAMA_DEFAULT_MODEL).trim();
  if (!probe.available || probe.models.length === 0) return { model: wanted, models: [] };
  return {
    model: probe.models.includes(wanted) ? wanted : probe.models[0],
    models: probe.models,
  };
}

function buildAuraSystemInstruction(language: 'en' | 'ka', auraContext: string): string {
  const actionGuide = [
    'Available visual panel actions you can open right inside Aura:',
    '"/aura" (Live Wi-Fi Radar, Spectrum, LAN devices & security audit),',
    '"/doctor" (Smart 6-Layer Network Doctor),',
    '"/isp-report" (ISP Evidence & SLA Report),',
    '"/heatmap" (Interactive Floorplan Heatmap),',
    '"/wifi-qr" (Guest Wi-Fi QR Code Studio),',
    '"/gaming" (Gaming Jitter & Bufferbloat),',
    '"/dns" (DNS Speed Benchmark),',
    '"/cameras" (Hidden Camera & BLE Scanner),',
    '"guardian" (Background Security Guardian alerts & scan controls),',
    '"pair" (Mobile One-Time 6-Digit PIN & QR Code pairing),',
    '"setup" (Windows/Ubuntu launchers, autostart, Ollama LLM & CI/CD),',
    '"close" (Close active panel and return to pure Aura companion view),',
    '"none" (General conversation without opening a panel).',
  ].join(' ');

  if (language === 'ka') {
    return [
      'შენ ხარ აურა (Aura) — ჭკვიანი პერსონალური სახლისა და ქსელური უსაფრთხოების ასისტენტი.',
      'ყოველთვის დააბრუნე JSON ობიექტი ორი ველით: {"reply": "...", "action": "..."}.',
      'reply იყოს მოკლე, ბუნებრივ ქართულ ენაზე (1-2 წინადადება, markdown-ის და ემოჯების გარეშე), რადგან ხმოვნად იკითხება.',
      'როცა მომხმარებელი ითხოვს ქსელის შემოწმებას, Wi-Fi რადარს, მცველს/გაფრთხილებებს, DNS-ს, კამერებს, გეიმინგს, რუკას, QR-ს ან ISP რეპორტს, აუცილებლად მიუთითე შესაბამისი action.',
      actionGuide,
      `რეალური Aura ტელემეტრია: ${auraContext}.`,
      'თუ Wi-Fi რადიო ან კამერების სკანერი ამ გარემოში ხელმიუწვდომელია, თქვი გულწრფელად და არ მოიგონო ყალბი მონაცემები.',
    ].join(' ');
  }
  return [
    'You are Aura, a personal home and network security voice AI companion.',
    'Always return a JSON object with exactly two fields: {"reply": "...", "action": "..."}.',
    'Keep "reply" concise and natural spoken English (1-2 short sentences, no markdown or emojis).',
    'Whenever the user asks to check, open, scan, or inspect any network or guardian feature, set "action" to open that live panel right inside Aura.',
    actionGuide,
    `Live Aura telemetry: ${auraContext}.`,
    'Be honest if Wi-Fi or BLE hardware is unavailable in this environment; never fabricate signals.',
  ].join(' ');
}

function getFastConversationalReply(message: string, language: 'en' | 'ka'): string | null {
  const normalized = message.toLowerCase().replace(/[?!.,…]/g, ' ').replace(/\s+/g, ' ').trim();
  if (language === 'ka') {
    if (/^(როგორ ხარ|როგორ ბრძანდები|როგორ მიდის საქმე)/.test(normalized)) {
      return 'კარგად ვარ და მზად ვარ დაგეხმარო. შემიძლია ქსელი შევამოწმო, მოწყობილობები ვიპოვო ან უბრალოდ დაგელაპარაკო.';
    }
    if (/^(ვინ ხარ|რა ხარ|რას აკეთებ)/.test(normalized)) {
      return 'მე აურა ვარ — შენი სახლის ქსელისა და უსაფრთხოების ასისტენტი. პასუხებს ვეყრდნობი რეალურ ტელემეტრიას და ადგილობრივ AI-ს.';
    }
    if (/რა გჭირდება|რა შეგიძლია|რით დამეხმარები/.test(normalized)) {
      return 'მჭირდება მხოლოდ შენი ბრძანება. შემიძლია გავხსნა რადარი, DNS, კამერების აუდიტი, Guardian ან ქსელის დიაგნოსტიკა.';
    }
  } else {
    if (/^(how are you|how do you feel)/.test(normalized)) {
      return 'I am online and ready to help. I can inspect your network, find devices, or just chat with you.';
    }
    if (/^(who are you|what are you|what do you do)/.test(normalized)) {
      return 'I am Aura, your local home-network and security assistant. I use live telemetry and a local AI model.';
    }
    if (/what do you need|what can you do|how can you help/.test(normalized)) {
      return 'Just tell me what you need. I can open the radar, DNS, camera audit, Guardian, or network diagnostics.';
    }
  }
  return null;
}

function getActionAck(action: AuraAction, language: 'en' | 'ka'): string {
  const labels: Record<AuraAction, [string, string]> = {
    none: ['მოთხოვნას ვამუშავებ.', 'Processing your request.'],
    close: ['მთავარ ეკრანზე ვბრუნდები.', 'Returning to the main screen.'],
    '/aura': ['Wi‑Fi რადარს ვხსნი.', 'Opening the live Wi‑Fi radar.'],
    '/doctor': ['ქსელის დიაგნოსტიკას ვხსნი.', 'Opening network diagnostics.'],
    '/isp-report': ['ISP რეპორტს ვხსნი.', 'Opening the ISP evidence report.'],
    '/heatmap': ['Wi‑Fi დაფარვის რუკას ვხსნი.', 'Opening the Wi‑Fi heatmap.'],
    '/wifi-qr': ['Wi‑Fi QR სტუდიას ვხსნი.', 'Opening the Wi‑Fi QR studio.'],
    '/gaming': ['გეიმინგის სტაბილურობის ტესტს ვხსნი.', 'Opening gaming stability tests.'],
    '/dns': ['DNS benchmark-ს ვხსნი.', 'Opening the DNS benchmark.'],
    '/cameras': ['კამერებისა და IoT აუდიტს ვხსნი.', 'Opening the camera and IoT audit.'],
    guardian: ['Guardian-ის ცოცხალ სტატუსს ვხსნი.', 'Opening the live Guardian status.'],
    pair: ['მობილურის უსაფრთხო დაწყვილებას ვხსნი.', 'Opening secure mobile pairing.'],
    setup: ['გაშვებისა და CI/CD პანელს ვხსნი.', 'Opening launch and CI/CD tools.'],
  };
  return labels[action][language === 'ka' ? 0 : 1];
}

async function startServer(): Promise<void> {
  // Boot original Aura Python backend silently alongside Express
  await startAuraEngine();
  // Capture initial real Guardian baseline and start periodic watch
  void runGuardianScan().catch(() => {});
  scheduleGuardianLoop();

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '6mb' }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  // ---- Pairing & Device Auth Routes ----
  app.get('/api/pair/status', (req: Request, res: Response) => {
    const trustedHost = isTrustedHostRequest(req);
    const token = extractSessionToken(req);
    const device = pairingManager.authenticateToken(token);
    res.json({
      isHostTrusted: trustedHost,
      isPaired: Boolean(device),
      authorized: trustedHost || Boolean(device),
      clientIp: normalizeClientIp(req.socket.remoteAddress),
      device,
      lanAddresses: getLocalIpv4Addresses(),
      port: PORT,
      auraEngineReady,
      auraEngineError,
    });
  });

  app.get('/api/pair/info', requireHostOnly, async (req: Request, res: Response) => {
    try {
      const selectedIp = typeof req.query.ip === 'string' ? req.query.ip.trim() : undefined;
      const challenge = pairingManager.getChallengeForHost();
      const origin = resolveBaseOrigin(req, selectedIp);
      const pairUrl = `${origin}/?pair=${encodeURIComponent(challenge.qrToken)}`;
      const qrDataUrl = await QRCode.toDataURL(pairUrl, {
        margin: 1,
        width: 260,
        errorCorrectionLevel: 'M',
        color: { dark: '#0f172a', light: '#ffffff' },
      });
      res.json({
        pin: challenge.pin,
        expiresAt: challenge.expiresAt,
        ttlSeconds: challenge.ttlSeconds,
        pairUrl,
        baseUrl: origin,
        lanAddresses: getLocalIpv4Addresses(),
        port: PORT,
        qrDataUrl,
        devices: pairingManager.listDevices(),
        requireLocalhostPin: REQUIRE_LOCALHOST_PIN,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'qr_generation_failed' });
    }
  });

  app.post('/api/pair/rotate', requireHostOnly, async (req: Request, res: Response) => {
    try {
      const selectedIp = typeof req.body?.ip === 'string' ? req.body.ip.trim() : undefined;
      const challenge = pairingManager.rotateChallenge();
      const origin = resolveBaseOrigin(req, selectedIp);
      const pairUrl = `${origin}/?pair=${encodeURIComponent(challenge.qrToken)}`;
      const qrDataUrl = await QRCode.toDataURL(pairUrl, {
        margin: 1,
        width: 260,
        errorCorrectionLevel: 'M',
        color: { dark: '#0f172a', light: '#ffffff' },
      });
      res.json({
        pin: challenge.pin,
        expiresAt: challenge.expiresAt,
        ttlSeconds: challenge.ttlSeconds,
        pairUrl,
        baseUrl: origin,
        qrDataUrl,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'rotate_failed' });
    }
  });

  app.post('/api/pair/verify', (req: Request, res: Response) => {
    const pin = typeof req.body?.pin === 'string' ? req.body.pin : undefined;
    const qrToken = typeof req.body?.qrToken === 'string' ? req.body.qrToken : undefined;
    const deviceLabel = typeof req.body?.deviceLabel === 'string' ? req.body.deviceLabel : undefined;

    const result = pairingManager.verifyPairing({
      pin,
      qrToken,
      deviceLabel,
      clientIp: req.socket.remoteAddress || 'unknown',
      userAgent: String(req.headers['user-agent'] || ''),
    });

    if (!result.ok || !result.token) {
      const status =
        result.reason === 'rate_limited' ? 429 : result.reason === 'expired' ? 410 : 401;
      res.status(status).json({
        ok: false,
        reason: result.reason || 'invalid_code',
        retryAfterSeconds: result.retryAfterSeconds,
      });
      return;
    }

    setSessionCookie(req, res, result.token);
    res.json({ ok: true, token: result.token, device: result.device });
  });

  app.post('/api/pair/logout', (req: Request, res: Response) => {
    const token = extractSessionToken(req);
    pairingManager.revokeByToken(token);
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.delete('/api/pair/devices/:id', requireHostOnly, (req: Request, res: Response) => {
    const removed = pairingManager.revokeDevice(String(req.params.id || ''));
    if (!removed) {
      res.status(404).json({ error: 'device_not_found' });
      return;
    }
    res.json({ ok: true, devices: pairingManager.listDevices() });
  });

  // ---- Guardian Proactive Monitor Routes ----
  app.get('/api/guardian/status', requireHostOrPaired, (_req: Request, res: Response) => {
    res.json(guardianMonitor.getStatus());
  });

  app.post('/api/guardian/scan', requireHostOrPaired, async (_req: Request, res: Response) => {
    const status = await runGuardianScan();
    res.json(status);
  });

  app.post('/api/guardian/settings', requireHostOrPaired, (req: Request, res: Response) => {
    const enabled = typeof req.body?.enabled === 'boolean' ? req.body.enabled : undefined;
    const intervalSeconds =
      typeof req.body?.intervalSeconds === 'number' ? req.body.intervalSeconds : undefined;
    const status = guardianMonitor.updateSettings({ enabled, intervalSeconds });
    scheduleGuardianLoop();
    res.json(status);
  });

  app.post('/api/guardian/ack', requireHostOrPaired, (_req: Request, res: Response) => {
    res.json(guardianMonitor.acknowledgeAll());
  });

  app.delete('/api/guardian/events', requireHostOrPaired, (_req: Request, res: Response) => {
    res.json(guardianMonitor.clearEvents());
  });

  // ---- Aura AI Companion Routes ----
  app.get('/api/aura-ai/config', requireHostOrPaired, async (_req: Request, res: Response) => {
    const ollama = await probeOllamaHealth();
    res.json({
      geminiConfigured: isGeminiConfigured,
      ollamaUrl: OLLAMA_URL,
      ollamaDefaultModel: ollama.models.includes(OLLAMA_DEFAULT_MODEL)
        ? OLLAMA_DEFAULT_MODEL
        : ollama.models[0] || OLLAMA_DEFAULT_MODEL,
      ollamaAvailable: ollama.available,
      ollamaModels: ollama.models,
      defaultProvider: isGeminiConfigured ? 'gemini' : 'ollama',
      ttsEngine: LOCAL_TTS_URL ? 'local' : 'browser',
      lanAddresses: getLocalIpv4Addresses(),
      port: PORT,
      auraEngineReady,
    });
  });

  app.post('/api/aura-ai/chat', requireHostOrPaired, async (req: Request, res: Response) => {
    const message = typeof req.body?.message === 'string' ? req.body.message.trim().slice(0, 1200) : '';
    const language: 'en' | 'ka' = req.body?.language === 'ka' ? 'ka' : 'en';
    const provider: 'gemini' | 'ollama' = req.body?.provider === 'ollama' ? 'ollama' : 'gemini';
    const requestedOllamaModel =
      typeof req.body?.ollamaModel === 'string' && req.body.ollamaModel.trim()
        ? req.body.ollamaModel.trim().slice(0, 64)
        : OLLAMA_DEFAULT_MODEL;
    const history = sanitizeHistory(req.body?.history);

    if (!message) {
      res.status(400).json({ error: 'message_required' });
      return;
    }

    const fallbackAction = detectAuraAction(message);

    const fastReply = getFastConversationalReply(message, language);
    if (fastReply && fallbackAction === 'none') {
      res.json({
        reply: fastReply,
        action: 'none',
        provider: 'local-rules',
        model: 'aura-conversation',
        fallbackUsed: false,
      });
      return;
    }

    // Short explicit tool commands should never wait for a cold LLM model.
    // The action router is deterministic and opens the live panel immediately.
    if (fallbackAction !== 'none' && message.length <= 100) {
      res.json({
        reply: getActionAck(fallbackAction, language),
        action: fallbackAction,
        provider: 'local-router',
        model: 'aura-actions',
        fallbackUsed: false,
      });
      return;
    }

    const callOllama = async (systemInstruction: string, fallbackUsed: boolean) => {
      const resolved = await resolveOllamaModel(requestedOllamaModel);
      const ollamaModel = resolved.model;
      const messages = [
        { role: 'system', content: systemInstruction },
        ...history.map((h) => ({ role: h.role, content: h.text })),
        { role: 'user', content: message },
      ];
      const ollamaRes = await fetch(`${OLLAMA_URL}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: ollamaModel,
          messages,
          format: 'json',
          stream: false,
        }),
        // The first request after Ollama starts includes model loading. Keep a
        // generous deadline so a cold local model does not look like a failure.
        signal: AbortSignal.timeout(60000),
      });
      if (!ollamaRes.ok) {
        throw new Error(`Ollama HTTP ${ollamaRes.status}. Ensure "ollama serve" is running with model "${ollamaModel}".`);
      }
      const data = (await ollamaRes.json()) as { message?: { content?: string } };
      const parsed = parseAuraJson(data.message?.content || '', fallbackAction);
      return {
        reply: parsed.reply || 'No response from Ollama.',
        action: parsed.action,
        provider: 'ollama' as const,
        model: ollamaModel,
        fallbackUsed,
      };
    };

    try {
      const auraContext = await buildLiveAuraContext();
      const guardian = guardianMonitor.getStatus();
      const enrichedContext = `${auraContext} | Guardian: ${guardian.enabled ? 'active' : 'paused'}, ${guardian.unreadCount} unread alert(s)`;
      const systemInstruction = buildAuraSystemInstruction(language, enrichedContext);

      if (provider === 'ollama') {
        const result = await callOllama(systemInstruction, false);
        res.json(result);
        return;
      }

      if (!geminiClient) {
        try {
          const ollamaFallback = await callOllama(systemInstruction, true);
          res.json(ollamaFallback);
          return;
        } catch {
          res.status(503).json({
            error:
              language === 'ka'
                ? 'GEMINI_API_KEY არ არის მითითებული და ლოკალური Ollama ვერ მოიძებნა.'
                : 'GEMINI_API_KEY is not configured and local Ollama is not running.',
            action: fallbackAction,
          });
          return;
        }
      }

      try {
        const transcript = history
          .map((t) => `${t.role === 'assistant' ? 'Aura' : 'User'}: ${t.text}`)
          .join('\n');
        const promptInput = transcript ? `${transcript}\nUser: ${message}` : message;

        const interaction = await geminiClient.interactions.create({
          model: GEMINI_MODEL,
          input: promptInput,
          system_instruction: systemInstruction,
          generation_config: { thinking_level: 'low' },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                reply: {
                  type: 'string',
                  description: 'Short spoken reply (1-2 sentences, no markdown or emojis).',
                },
                action: {
                  type: 'string',
                  enum: [
                    'none',
                    'close',
                    '/aura',
                    '/doctor',
                    '/isp-report',
                    '/heatmap',
                    '/wifi-qr',
                    '/gaming',
                    '/dns',
                    '/cameras',
                    'guardian',
                    'pair',
                    'setup',
                  ],
                  description: 'Visual Aura panel or tool to open right inside Aura.',
                },
              },
              required: ['reply', 'action'],
            },
          },
          store: false,
        });

        const parsed = parseAuraJson(interaction.output_text || '', fallbackAction);
        if (!parsed.reply) {
          throw new Error('Empty response from Gemini.');
        }
        res.json({
          reply: parsed.reply,
          action: parsed.action,
          provider: 'gemini',
          model: GEMINI_MODEL,
          fallbackUsed: false,
        });
      } catch (geminiErr) {
        // Real offline/error fallback to local Ollama if reachable
        try {
          const ollamaFallback = await callOllama(systemInstruction, true);
          res.json(ollamaFallback);
          return;
        } catch {
          res.status(502).json({
            error: geminiErr instanceof Error ? geminiErr.message : 'assistant_error',
            action: fallbackAction,
          });
        }
      }
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'assistant_error',
        action: fallbackAction,
      });
    }
  });

  app.post('/api/aura-ai/tts', requireHostOrPaired, async (req: Request, res: Response) => {
    if (!LOCAL_TTS_URL) {
      res.status(204).end();
      return;
    }
    const text = typeof req.body?.text === 'string' ? req.body.text.trim().slice(0, 600) : '';
    if (!text) {
      res.status(400).json({ error: 'text_required' });
      return;
    }
    try {
      const ttsRes = await fetch(LOCAL_TTS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'tts-1', input: text, voice: 'alloy' }),
        signal: AbortSignal.timeout(12000),
      });
      if (!ttsRes.ok) {
        res.status(502).json({ error: `TTS server HTTP ${ttsRes.status}` });
        return;
      }
      const buf = Buffer.from(await ttsRes.arrayBuffer());
      res.setHeader('Content-Type', ttsRes.headers.get('content-type') || 'audio/mpeg');
      res.send(buf);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'tts_failed' });
    }
  });

  // ---- Original Aura Python Engine Proxy (ALL 8 pages + ALL assets + ALL 25 APIs!) ----
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (isAuraApiPath(req.path)) {
      requireHostOrPaired(req, res, () => {
        proxyToAura(req, res, req.path);
      });
      return;
    }
    if (AURA_STATIC_ROUTES.has(req.path)) {
      requireHostOrPaired(req, res, () => {
        proxyToAura(req, res, req.path);
      });
      return;
    }
    if (AURA_PAGE_ROUTES.has(req.path)) {
      requireHostOrPaired(req, res, () => {
        const target = req.path === '/aura' ? '/' : req.path;
        proxyToAura(req, res, target);
      });
      return;
    }
    next();
  });

  // ---- Vite / Static Frontend Serving (Nova-first root `/`) ----
  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(__dirname, 'dist');

  if (!isProd) {
    const enableHmr =
      process.env.DISABLE_HMR !== 'true' && process.env.ENABLE_VITE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ...(enableHmr ? {} : { hmr: false, ws: false, watch: null }),
      },
      appType: 'spa',
    });

    if (!enableHmr) {
      // Vite 8 still injects /@vite/client in middlewareMode; serve its exact 5 exports
      // without opening a WebSocket so disabled-HMR previews stay error-free.
      app.get('/@vite/client', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function injectQuery(url, queryToInject) {
  if (typeof url !== 'string' || !queryToInject) return url;
  return url.includes('?') ? url + '&' + queryToInject : url + '?' + queryToInject;
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export class ErrorOverlay extends HTMLElement {}
`);
      });
    }

    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    const ips = getLocalIpv4Addresses();
    const initialPin = pairingManager.getChallengeForHost().pin;
    console.log(`\nAura running on http://127.0.0.1:${PORT}`);
    if (ips.length > 0) {
      console.log(`LAN Mobile URL: http://${ips[0]}:${PORT}`);
      console.log(`One-Time Pairing PIN: ${initialPin} (rotates after single use)\n`);
    }
  });
}

startServer().catch((err) => {
  console.error('Failed to start Aura:', err);
  process.exit(1);
});
