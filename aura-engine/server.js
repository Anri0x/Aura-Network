import express from 'express';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BUILTIN_OUI,
  DOWNLOAD_SOURCES,
  Recorder,
  UPLOAD_TARGETS,
  getLastDevices,
  getLatestMetrics,
  getNetInfo,
  probeGatewaySeries,
  probeHostSeries,
  refreshNetInfo,
  runSecurityAudit,
  sampleMetrics,
  scanDevices,
  scanWifiNetworks,
  sendWol,
  speedTest,
} from './lib/network.js';
import {
  buildIspReport,
  detectSystemDns,
  generateWifiQr,
  getDoctorHistory,
  getWifiCredentials,
  loadHeatmap,
  probeGamingRegions,
  probeLiveJitter,
  recordSpeedRun,
  runBufferbloatTest,
  runDnsBenchmark,
  runDoctor,
  saveHeatmap,
  saveIspProfile,
  scanHiddenCameras,
  trackWifiBssid,
} from './lib/features.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || process.env.WIFI_MONITOR_PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const app = express();
app.use(express.json({ limit: '4mb' }));

const RECORDER = new Recorder();

// Start background sampling
await refreshNetInfo();
await sampleMetrics();
RECORDER.start();
setInterval(() => {
  refreshNetInfo().catch(() => {});
}, 15000);
setInterval(() => {
  sampleMetrics().catch(() => {});
}, 900);

// CSRF header & security headers middleware
app.use((_req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'SAMEORIGIN',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'",
  });
  next();
});

const IN_FLIGHT = new Set();

function requireCsrf(req, res, next) {
  if (req.get('X-Requested-With') !== 'wifi-monitor') {
    return res.status(403).json({ ok: false, error: 'forbidden' });
  }
  next();
}

function rejectGetMethod(_req, res) {
  res.status(405).json({ ok: false, error: 'use_post_with_csrf' });
}

function singleFlight(key, handler) {
  return async (req, res) => {
    if (IN_FLIGHT.has(key)) {
      return res.status(429).json({ ok: false, error: 'scan_in_progress' });
    }
    IN_FLIGHT.add(key);
    try {
      await handler(req, res);
    } finally {
      IN_FLIGHT.delete(key);
    }
  };
}

// --------------------------------------------------------------------------- GET API Routes
app.get('/api/info', (_req, res) => {
  res.set('Cache-Control', 'no-store').json({
    os: os.type() === 'Linux' ? 'Linux' : os.platform(),
    python: `Node ${process.version.replace(/^v/, '')}`,
    oui: { source: 'builtin', count: Object.keys(BUILTIN_OUI).length },
  });
});

app.get('/api/metrics', async (_req, res) => {
  const m = getLatestMetrics() || (await sampleMetrics());
  res.set('Cache-Control', 'no-store').json(m || { booting: true });
});

app.get('/api/history', (req, res) => {
  const rangeMap = { '1h': 1, '6h': 6, '24h': 24 };
  const hours = rangeMap[String(req.query.range || '1h')] || 1;
  res.set('Cache-Control', 'no-store').json({ points: RECORDER.series(hours), hours });
});

app.get('/api/history.csv', (_req, res) => {
  const csv = RECORDER.csvText();
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="wifi-history.csv"',
  }).send(csv);
});

app.get('/api/events', (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ events: RECORDER.recentEvents() });
});

app.get('/api/devices', rejectGetMethod);

app.get('/api/security', async (_req, res) => {
  const info = await getNetInfo();
  res.set('Cache-Control', 'no-store').json(await runSecurityAudit(info, getLastDevices(), detectSystemDns()));
});

app.get('/api/channels', async (_req, res) => {
  const m = getLatestMetrics() || (await sampleMetrics());
  const data = await scanWifiNetworks(m.ssid || '', m.bssid || '', m.channel || null, m.iface || '');
  data.ours = {
    channel: m.channel || null,
    ssid: m.ssid || '',
    signal: m.signalPct != null && m.signalPct >= 0 ? m.signalPct : null,
    band: (m.channel || 0) > 14 ? '5' : (m.channel ? '2.4' : ''),
  };
  res.set('Cache-Control', 'no-store').json(data);
});

app.get('/api/speedtest', rejectGetMethod);
app.get('/api/doctor', rejectGetMethod);

app.get('/api/doctor/history', (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ history: getDoctorHistory() });
});

app.get('/api/isp-report', async (_req, res) => {
  const m = getLatestMetrics() || (await sampleMetrics());
  res.set('Cache-Control', 'no-store').json(buildIspReport(RECORDER, m));
});

app.get('/api/heatmap', (_req, res) => {
  res.set('Cache-Control', 'no-store').json(loadHeatmap());
});

app.get('/api/wifi-credentials', rejectGetMethod);

app.get('/api/gaming/live', async (_req, res) => {
  const m = getLatestMetrics() || (await sampleMetrics());
  res.set('Cache-Control', 'no-store').json(await probeLiveJitter(m.gateway || ''));
});

app.get('/api/gaming/regions', async (_req, res) => {
  res.set('Cache-Control', 'no-store').json(await probeGamingRegions());
});

app.get('/api/gaming/bufferbloat', rejectGetMethod);
app.get('/api/dns/benchmark', rejectGetMethod);
app.get('/api/cameras/scan', rejectGetMethod);

app.get('/api/cameras/track', async (req, res) => {
  const bssid = String(req.query.bssid || '');
  const m = getLatestMetrics() || (await sampleMetrics());
  res.set('Cache-Control', 'no-store').json(await trackWifiBssid(bssid, m));
});

// --------------------------------------------------------------------------- POST API Routes
app.post('/api/wol', requireCsrf, (req, res) => {
  try {
    sendWol((req.body && req.body.mac) || '');
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ ok: false, error: String(err?.message || err) });
  }
});

app.post('/api/open-location', requireCsrf, (_req, res) => {
  res.json({ ok: true });
});

app.post('/api/isp-report/profile', requireCsrf, async (req, res) => {
  try {
    saveIspProfile(req.body || {});
    const m = getLatestMetrics() || (await sampleMetrics());
    res.json(buildIspReport(RECORDER, m));
  } catch (err) {
    res.status(400).json({ ok: false, error: String(err?.message || err) });
  }
});

app.post('/api/isp-report/verify', requireCsrf, async (_req, res) => {
  try {
    const m = getLatestMetrics() || (await sampleMetrics());
    const [gwStats, extStats, sp] = await Promise.all([
      probeGatewaySeries(m.gateway || '', 4),
      probeHostSeries('1.1.1.1', 443, 5, 1.1, 0.04),
      speedTest(),
    ]);
    recordSpeedRun(sp);
    res.json(buildIspReport(RECORDER, m, { gateway: gwStats, internet: extStats, speed: sp }));
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.post('/api/heatmap', requireCsrf, (req, res) => {
  try {
    res.json(saveHeatmap(req.body || {}));
  } catch (err) {
    res.status(400).json({ ok: false, error: String(err?.message || err) });
  }
});

app.post('/api/devices', requireCsrf, singleFlight('devices', async (_req, res) => {
  res.set('Cache-Control', 'no-store').json(await scanDevices());
}));

app.post('/api/speedtest', requireCsrf, singleFlight('speedtest', async (_req, res) => {
  const result = await speedTest();
  recordSpeedRun(result);
  res.set('Cache-Control', 'no-store').json(result);
}));

app.post('/api/doctor', requireCsrf, singleFlight('doctor', async (_req, res) => {
  const m = getLatestMetrics() || (await sampleMetrics());
  res.set('Cache-Control', 'no-store').json(await runDoctor(m));
}));

app.post('/api/wifi-credentials', requireCsrf, async (_req, res) => {
  const m = getLatestMetrics() || (await sampleMetrics());
  res.set('Cache-Control', 'no-store').json(await getWifiCredentials(m.ssid || ''));
});

app.post('/api/gaming/bufferbloat', requireCsrf, singleFlight('bufferbloat', async (_req, res) => {
  res.set('Cache-Control', 'no-store').json(await runBufferbloatTest(DOWNLOAD_SOURCES, UPLOAD_TARGETS));
}));

app.post('/api/dns/benchmark', requireCsrf, singleFlight('dns', async (req, res) => {
  const custom = String((req.body && req.body.custom) || req.query.custom || '');
  const m = getLatestMetrics() || (await sampleMetrics());
  res.set('Cache-Control', 'no-store').json(await runDnsBenchmark(m.iface || 'Wi-Fi', custom));
}));

app.post('/api/cameras/scan', requireCsrf, singleFlight('cameras', async (_req, res) => {
  const m = getLatestMetrics() || (await sampleMetrics());
  const devRes = await scanDevices();
  res.set('Cache-Control', 'no-store').json(await scanHiddenCameras(devRes, m));
}));

app.post('/api/wifi-qr', requireCsrf, (req, res) => {
  try {
    const p = req.body || {};
    res.json(generateWifiQr(p.ssid || '', p.password || '', p.auth || 'WPA', Boolean(p.hidden)));
  } catch (err) {
    res.status(400).json({ ok: false, error: String(err?.message || err) });
  }
});

// --------------------------------------------------------------------------- Page & Static Serving
const PAGE_ROUTES = {
  '/': 'index.html',
  '/doctor': 'doctor.html',
  '/isp-report': 'isp-report.html',
  '/heatmap': 'heatmap.html',
  '/wifi-qr': 'wifi-qr.html',
  '/gaming': 'gaming.html',
  '/dns': 'dns.html',
  '/cameras': 'cameras.html',
};

const PRIVATE_PREFIXES = ['/lib/', '/tests/', '/node_modules/', '/.git', '/.env'];
const PRIVATE_EXACT = new Set([
  '/server.js',
  '/server.py',
  '/extras.py',
  '/features.py',
  '/qrcode_gen.py',
  '/start.sh',
  '/start.bat',
  '/package.json',
  '/package-lock.json',
  '/metadata.json',
  '/walkthrough.md',
  '/README.md',
  '/LICENSE',
  '/PHASE_0_AUDIT_REPORT.md',
  '/PHASE_0_FEATURE_MATRIX.md',
  '/PHASE_0_SECURITY_REPORT.md',
  '/PHASE_0_CROSS_PLATFORM_REPORT.md',
  '/PHASE_0_TESTING_REPORT.md',
  '/PHASE_0_ARCHITECTURE_PROPOSAL.md',
]);

app.use((req, res, next) => {
  const reqPath = req.path.replace(/\/+$/, '') || '/';
  if (PRIVATE_EXACT.has(reqPath) || PRIVATE_PREFIXES.some((p) => reqPath.startsWith(p))) {
    return res.status(404).end();
  }
  if (reqPath in PAGE_ROUTES) {
    res.set('Cache-Control', 'no-cache');
    return res.sendFile(path.join(__dirname, PAGE_ROUTES[reqPath]));
  }
  next();
});

app.use(
  express.static(__dirname, {
    dotfiles: 'deny',
    setHeaders: (res) => {
      res.set('Cache-Control', 'no-cache');
    },
  }),
);

app.listen(PORT, HOST, () => {
  console.log(`Wi-Fi Monitor (Node.js ${process.version}) -> http://${HOST}:${PORT}`);
});
