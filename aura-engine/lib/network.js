import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const IS_WIN = process.platform === 'win32';

export const BUILTIN_OUI = {
  B4B024: 'TP-Link',
  '50C7BF': 'TP-Link',
  D80D17: 'TP-Link',
  '68FF7B': 'TP-Link',
  '704F57': 'TP-Link',
  B0BE76: 'TP-Link',
  '98DAC4': 'TP-Link',
  D0C24E: 'Samsung Electronics',
  AC5F3E: 'Samsung Electronics',
  '3C5AB4': 'Google',
  F4F5D8: 'Google',
  A483E7: 'Apple',
  F01898: 'Apple',
  '28CFE9': 'Apple',
  DCA632: 'Raspberry Pi',
  B827EB: 'Raspberry Pi',
  E45F01: 'Raspberry Pi',
  '64CC2E': 'Xiaomi',
  '482CA0': 'Xiaomi',
  '7C10C9': 'ASUSTek',
  '04D4C4': 'ASUSTek',
  '005056': 'VMware',
  '080027': 'VirtualBox',
  '18B430': 'Nest Labs',
  E8ABFA: 'Shenzhen Reolink',
  C056E3: 'Hikvision',
  '3C1E04': 'Dahua Technology',
  '1C1B0D': 'Hewlett Packard',
  '30AE7B': 'Espressif',
  '240AC4': 'Espressif',
};

const PROBE_PORTS = [
  21, 22, 23, 53, 80, 139, 443, 445, 515, 548, 554, 631,
  1935, 3000, 3389, 5000, 5555, 5900, 8000, 8001, 8002, 8008,
  8009, 8060, 8080, 8081, 8443, 8899, 9100, 34567, 37777, 62078,
];

export function vendorOf(mac) {
  const clean = String(mac || '').replace(/[:\-]/g, '').toUpperCase().slice(0, 6);
  if (clean.length < 6) return '';
  return BUILTIN_OUI[clean] || '';
}

export function isPrivateMac(mac) {
  try {
    const first = parseInt(String(mac).split(/[:-]/)[0], 16);
    return Boolean(first & 0x02);
  } catch {
    return false;
  }
}

export async function runCmd(cmd, args = [], timeout = 4000) {
  try {
    const { stdout } = await execFileAsync(cmd, args, { timeout, maxBuffer: 2 * 1024 * 1024 });
    return stdout || '';
  } catch {
    return '';
  }
}

export function estimateDistance(rssi, band5Ghz) {
  if (rssi === null || rssi === undefined || Number.isNaN(Number(rssi))) return null;
  const ref = band5Ghz ? -47 : -40;
  const d = Math.pow(10, (ref - Number(rssi)) / (10 * 3.0));
  return Math.round(Math.max(0.5, Math.min(60.0, d)) * 10) / 10;
}

export function linkSpeedToSignal(rxMbps, txMbps) {
  const eff = Math.max(
    1.0,
    rxMbps && txMbps ? rxMbps * 0.6 + txMbps * 0.4 : Math.max(rxMbps || 0, txMbps || 0, 1),
  );
  const ratio = Math.max(
    0.0,
    Math.min(1.0, (Math.log10(eff) - Math.log10(6.0)) / (Math.log10(433.0) - Math.log10(6.0))),
  );
  return {
    pct: Math.round(12 + ratio * 86),
    rssi: Math.round(-88 + ratio * 48),
  };
}

function freqToChannel(freqMhz) {
  if (freqMhz >= 2412 && freqMhz <= 2472) return Math.floor((freqMhz - 2407) / 5);
  if (freqMhz === 2484) return 14;
  if (freqMhz >= 5180 && freqMhz <= 5885) return Math.floor((freqMhz - 5000) / 5);
  return 0;
}

function parseNetshInterfaces(out) {
  const d = {};
  if (!out) return d;
  const grab = (pats) => {
    for (const re of pats) {
      const m = out.match(re);
      if (m) return m[1].trim();
    }
    return '';
  };
  d.ssid = grab([/^\s*SSID\s*:\s*(.+)$/im, /^\s*Identifiant SSID\s*:\s*(.+)$/im]);
  d.bssid = grab([/^\s*(?:AP\s+)?BSSID\s*:\s*([0-9a-f:-]+)$/im]).toUpperCase();
  d.radio = grab([/^\s*(?:Radio type|Type de radio|Funktyp|Тип радіо)\s*:\s*(.+)$/im]);
  d.auth = grab([/^\s*(?:Authentication|Authentification|Authentifizierung|Автентифікація)\s*:\s*(.+)$/im]);
  const ch = grab([/^\s*(?:Channel|Canal|Kanal|Канал)\s*:\s*(\d+)/im]);
  if (ch) d.channel = Number(ch);
  const sig = grab([/^\s*(?:Signal|Сигнал)\s*:\s*(\d+)\s*%/im]);
  if (sig) d.signalPct = Math.max(0, Math.min(100, Number(sig)));
  const rx = grab([/^\s*(?:Receive rate \(Mbps\)|Vitesse de r[eé]ception|Швидкість приймання)\s*:\s*([\d.]+)/im]);
  const tx = grab([/^\s*(?:Transmit rate \(Mbps\)|Vitesse de transmission|Швидкість передавання)\s*:\s*([\d.]+)/im]);
  if (rx) d.linkRx = Number(rx);
  if (tx) d.linkTx = Number(tx);
  d.locationBlocked = /location permission|emplacement|Standort|розташуван/i.test(out);
  return d;
}

function parseNetshNetworksBssid(out) {
  const nets = [];
  let curSsid = '';
  let curAuth = '';
  let curBssid = '';
  let curSig = 0;
  let curCh = 0;
  const flush = () => {
    if (curBssid) {
      nets.push({
        ssid: curSsid,
        bssid: curBssid.toUpperCase(),
        auth: curAuth || 'WPA2',
        signal: Math.max(0, Math.min(100, curSig)),
        channel: curCh,
      });
      curBssid = '';
      curSig = 0;
      curCh = 0;
    }
  };
  for (const raw of out.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    let m = line.match(/^SSID\s+\d+\s*:\s*(.*)$/i);
    if (m) { flush(); curSsid = m[1].trim(); curAuth = ''; continue; }
    m = line.match(/^(?:Authentication|Authentification|Authentifizierung|Автентифікація)\s*:\s*(.+)$/i);
    if (m) { curAuth = m[1].trim(); continue; }
    m = line.match(/^BSSID\s+\d+\s*:\s*([0-9a-f:.-]+)$/i);
    if (m) { flush(); curBssid = m[1].replace(/-/g, ':').trim(); continue; }
    m = line.match(/^(?:Signal|Сигнал)\s*:\s*(\d+)\s*%$/i);
    if (m) { curSig = Number(m[1]); continue; }
    m = line.match(/^(?:Channel|Canal|Kanal|Канал)\s*:\s*(\d+)$/i);
    if (m) { curCh = Number(m[1]); continue; }
  }
  flush();
  return nets;
}

function parseNmcliWifi(out) {
  const nets = [];
  for (const line of out.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split(/(?<!\\):/);
    if (parts.length < 5) continue;
    const ssid = parts[0].replace(/\\:/g, ':').trim();
    const bssid = parts[1].replace(/\\:/g, ':').trim().toUpperCase();
    const sig = Math.max(0, Math.min(100, Number.parseInt(parts[2].trim(), 10) || 0));
    const ch = Number.parseInt(parts[3].trim(), 10) || 0;
    const rawAuth = parts[4].replace(/\\:/g, ':').trim();
    const auth = !rawAuth || rawAuth === '--' ? 'Open' : rawAuth;
    if (bssid) nets.push({ ssid, bssid, signal: sig, channel: ch, auth });
  }
  return nets;
}

function parseIwScan(out) {
  const nets = [];
  let cur = null;
  const flush = () => {
    if (cur && cur.bssid) {
      const rssi = cur.rssi ?? -80;
      const pct = Math.max(0, Math.min(100, Math.round((rssi + 100) * 2)));
      nets.push({
        ssid: cur.ssid || '',
        bssid: cur.bssid.toUpperCase(),
        signal: pct,
        channel: cur.channel || freqToChannel(cur.freq || 0),
        auth: cur.auth || 'Open',
      });
    }
  };
  for (const raw of out.split(/\r?\n/)) {
    const line = raw.trim();
    const mBss = line.match(/^BSS\s+([0-9a-f:]{17})/i);
    if (mBss) { flush(); cur = { bssid: mBss[1], auth: 'Open' }; continue; }
    if (!cur) continue;
    if (line.startsWith('SSID:')) cur.ssid = line.slice(5).trim();
    else if (line.startsWith('freq:')) cur.freq = Number.parseInt(line.split(':')[1], 10) || 0;
    else if (line.startsWith('signal:')) {
      const ms = line.match(/(-?\d+(?:\.\d+)?)/);
      if (ms) cur.rssi = Number(ms[1]);
    } else if (line.includes('RSN:') || line.includes('WPA:')) cur.auth = 'WPA2';
    else if (line.startsWith('* primary channel:')) cur.channel = Number.parseInt(line.split(':')[1], 10) || 0;
  }
  flush();
  return nets;
}

// --------------------------------------------------------------------------- Live OS Network State
let cachedNetInfo = null;
let lastCounters = { t: 0, rx: 0, tx: 0 };
const proxHist = [];
const pingCache = { t: 0, val: null };
let currentMetrics = null;

function readProcNetDev(ifaceName) {
  if (IS_WIN) return null;
  try {
    const txt = fs.readFileSync('/proc/net/dev', 'utf-8');
    const lines = txt.split('\n').slice(2);
    for (const line of lines) {
      const idx = line.indexOf(':');
      if (idx === -1) continue;
      const name = line.slice(0, idx).trim();
      if (name === ifaceName || (!ifaceName && name !== 'lo')) {
        const cols = line.slice(idx + 1).trim().split(/\s+/);
        if (cols.length >= 10) {
          return {
            iface: name,
            rx: Number(cols[0]) || 0,
            rxp: Number(cols[1]) || 0,
            tx: Number(cols[8]) || 0,
            txp: Number(cols[9]) || 0,
          };
        }
      }
    }
  } catch {
    // /proc/net/dev absent
  }
  return null;
}

async function getLinuxWireless() {
  const out = {};
  if (IS_WIN) return out;
  try {
    const wireless = fs.readFileSync('/proc/net/wireless', 'utf-8').split('\n').slice(2);
    for (const line of wireless) {
      if (!line.includes(':')) continue;
      const [iface, rest] = line.split(':', 2);
      const cols = rest.trim().split(/\s+/);
      if (cols.length >= 3) {
        out.iface = iface.trim();
        const level = Number.parseFloat(cols[2].replace(/\.$/, ''));
        if (Number.isFinite(level)) {
          if (level < 0) {
            out.rssi = Math.round(level);
            out.signalPct = Math.max(0, Math.min(100, Math.round((level + 100) * 2)));
          } else {
            out.signalPct = Math.max(0, Math.min(100, Math.round(level)));
            out.rssi = Math.round(out.signalPct / 2 - 100);
          }
          out.signalSource = 'os_driver';
        }
        break;
      }
    }
  } catch {
    // no /proc/net/wireless entries
  }
  if (out.iface) {
    const iwOut = await runCmd('iw', ['dev', out.iface, 'link'], 1500);
    if (iwOut) {
      const mSsid = iwOut.match(/SSID:\s*(.+)/);
      const mBss = iwOut.match(/Connected to\s+([0-9a-f:]{17})/i);
      const mFreq = iwOut.match(/freq:\s*(\d+)/);
      const mSig = iwOut.match(/signal:\s*(-?\d+)/);
      const mRx = iwOut.match(/rx bitrate:\s*([\d.]+)/);
      const mTx = iwOut.match(/tx bitrate:\s*([\d.]+)/);
      if (mSsid) out.ssid = mSsid[1].trim();
      if (mBss) out.bssid = mBss[1].toUpperCase();
      if (mFreq) {
        const ch = freqToChannel(Number.parseInt(mFreq[1], 10));
        out.channel = ch;
        out.band = ch > 14 ? '5 GHz' : '2.4 GHz';
      }
      if (mSig) {
        out.rssi = Number.parseInt(mSig[1], 10);
        out.signalPct = Math.max(0, Math.min(100, Math.round((out.rssi + 100) * 2)));
        out.signalSource = 'os_driver';
      }
      if (mRx) out.linkRx = Number.parseFloat(mRx[1]);
      if (mTx) out.linkTx = Number.parseFloat(mTx[1]);
    }
  }
  return out;
}

function readOsInterfaces(targetIface = '') {
  const ifaces = os.networkInterfaces();
  const pick = (name, addrs) => {
    const v4 = addrs && addrs.find((a) => a.family === 'IPv4' && !a.internal);
    if (!v4) return null;
    return {
      name,
      ip: v4.address,
      cidr: v4.cidr || `${v4.address}/24`,
      mac: (v4.mac && v4.mac !== '00:00:00:00:00:00' ? v4.mac : '').toUpperCase(),
    };
  };
  if (targetIface && ifaces[targetIface]) {
    const hit = pick(targetIface, ifaces[targetIface]);
    if (hit) return hit;
  }
  for (const [name, addrs] of Object.entries(ifaces)) {
    if (name === 'lo' || !addrs) continue;
    const hit = pick(name, addrs);
    if (hit) return hit;
  }
  return { name: '', ip: '', cidr: '', mac: '' };
}

function ipToInt(ip) {
  return ip.split('.').reduce((acc, x) => ((acc << 8) | (Number(x) & 255)) >>> 0, 0);
}

function intToIp(num) {
  return [(num >>> 24) & 255, (num >>> 16) & 255, (num >>> 8) & 255, num & 255].join('.');
}

function parseSubnetInfo(cidrStr, fallbackIp) {
  const raw = String(cidrStr || '').trim();
  const m = raw.match(/^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/);
  let ip = m ? m[1] : fallbackIp;
  let prefix = m ? Number(m[2]) : 24;
  if (!ip || prefix < 8 || prefix > 30) {
    ip = fallbackIp || '192.168.1.1';
    prefix = 24;
  }
  const mask = prefix === 0 ? 0 : (~((1 << (32 - prefix)) - 1)) >>> 0;
  const netInt = (ipToInt(ip) & mask) >>> 0;
  const totalAddrs = 2 ** (32 - prefix);
  return { subnet: `${intToIp(netInt)}/${prefix}`, netInt, mask, totalAddrs, prefix };
}

export async function refreshNetInfo() {
  const info = {
    name: '',
    desc: '',
    status: 'Down',
    mac: '',
    ip: '',
    subnet: '',
    gateway: '',
    wifi: false,
    hasRealWifi: false,
    ssid: '',
    bssid: '',
    auth: '',
    vpn: '',
  };

  if (IS_WIN) {
    const ps = await runCmd(
      'powershell.exe',
      [
        '-NoProfile', '-NonInteractive', '-Command',
        "Get-NetIPConfiguration | Where-Object {$_.NetAdapter.Status -eq 'Up' -and $_.IPv4DefaultGateway} | Select-Object -First 1 | ForEach-Object { @{iface=$_.InterfaceAlias;desc=$_.InterfaceDescription;mac=$_.NetAdapter.MacAddress;ip=$_.IPv4Address.IPAddress;prefix=$_.IPv4Address.PrefixLength;gw=$_.IPv4DefaultGateway.NextHop} | ConvertTo-Json -Compress }",
      ],
      3500,
    );
    try {
      if (ps.trim()) {
        const d = JSON.parse(ps.trim());
        info.name = d.iface || '';
        info.desc = d.desc || info.name;
        info.mac = String(d.mac || '').replace(/-/g, ':').toUpperCase();
        info.ip = d.ip || '';
        info.gateway = d.gw || '';
        info.status = info.ip ? 'Up' : 'Down';
        if (info.ip) info.subnet = parseSubnetInfo(`${info.ip}/${d.prefix || 24}`, info.ip).subnet;
      }
    } catch { /* ignore */ }
    const wlan = parseNetshInterfaces(await runCmd('netsh', ['wlan', 'show', 'interfaces'], 2500));
    if (wlan.ssid || wlan.bssid) {
      info.wifi = true;
      info.hasRealWifi = true;
      info.ssid = wlan.ssid || '';
      info.bssid = wlan.bssid || '';
      info.auth = wlan.auth || '';
    }
  } else {
    const route = await runCmd('ip', ['-4', 'route', 'show', 'default'], 1500);
    const gwMatch = route.match(/default via (\S+) dev (\S+)/);
    let routeIface = '';
    if (gwMatch) {
      info.gateway = gwMatch[1];
      routeIface = gwMatch[2];
    }
    const osIf = readOsInterfaces(routeIface);
    if (osIf.name || osIf.ip) {
      info.name = osIf.name || routeIface;
      info.desc = info.name;
      info.ip = osIf.ip;
      info.mac = osIf.mac;
      info.status = osIf.ip ? 'Up' : 'Down';
      if (osIf.ip) info.subnet = parseSubnetInfo(osIf.cidr, osIf.ip).subnet;
    }
    const lw = await getLinuxWireless();
    if (lw.iface && (lw.iface === info.name || !info.name)) {
      info.wifi = true;
      info.hasRealWifi = true;
      info.ssid = lw.ssid || '';
      info.bssid = lw.bssid || '';
      info.name = info.name || lw.iface;
    }
  }

  cachedNetInfo = info;
  return cachedNetInfo;
}

export async function getNetInfo(force = false) {
  if (cachedNetInfo && !force) return cachedNetInfo;
  return refreshNetInfo();
}

export function tcpProbeMs(host, port = 443, timeoutMs = 1100) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const sock = new net.Socket();
    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(val);
    };
    sock.setTimeout(timeoutMs);
    sock.on('connect', () => finish(Math.max(0.5, Math.round((performance.now() - t0) * 10) / 10)));
    sock.on('error', (err) => {
      if (err && err.code === 'ECONNREFUSED') {
        finish(Math.max(0.5, Math.round((performance.now() - t0) * 10) / 10));
      } else {
        finish(null);
      }
    });
    sock.on('timeout', () => finish(null));
    try {
      sock.connect(port, host);
    } catch {
      finish(null);
    }
  });
}

export async function httpsProbeMs(url, timeoutMs = 1500) {
  const t0 = performance.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    await fetch(url, { method: 'HEAD', signal: ctrl.signal });
    return Math.max(1, Math.round((performance.now() - t0) * 10) / 10);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function pingMs(host) {
  if (!host) return null;
  const args = IS_WIN ? ['-n', '1', '-w', '900', host] : ['-c', '2', '-W', '1', host];
  const out = await runCmd('ping', args, 2200);
  const times = [...out.matchAll(/(?:time|temps|Zeit)[=<]\s*([\d.]+)\s*ms/gi)].map((m) => parseFloat(m[1]));
  if (times.length) return Math.max(1, Math.round(Math.min(...times)));
  for (const port of [80, 443, 53]) {
    const ms = await tcpProbeMs(host, port, 500);
    if (ms !== null) return Math.round(ms);
  }
  return null;
}

export function calcLatencyStats(samplesMs, totalSent) {
  const valid = samplesMs.filter((x) => x !== null && x !== undefined && x >= 0).map(Number);
  const sent = Math.max(1, Math.floor(totalSent));
  const lossPct = Math.round(((sent - valid.length) * 1000) / sent) / 10;
  if (!valid.length) {
    return {
      sent,
      received: 0,
      lossPct: 100.0,
      minMs: null,
      avgMs: null,
      maxMs: null,
      jitterMs: null,
      samples: [],
    };
  }
  const diffs = [];
  for (let i = 1; i < valid.length; i++) diffs.push(Math.abs(valid[i] - valid[i - 1]));
  const jitter = diffs.length ? Math.round((diffs.reduce((a, b) => a + b, 0) / diffs.length) * 10) / 10 : 0.0;
  const avg = Math.round((valid.reduce((a, b) => a + b, 0) / valid.length) * 10) / 10;
  return {
    sent,
    received: valid.length,
    lossPct,
    minMs: Math.round(Math.min(...valid) * 10) / 10,
    avgMs: avg,
    maxMs: Math.round(Math.max(...valid) * 10) / 10,
    jitterMs: jitter,
    samples: valid.map((v) => Math.round(v * 10) / 10),
  };
}

export async function probeHostSeries(host, port = 443, count = 5, timeoutSec = 1.1, pauseSec = 0.05) {
  const samples = [];
  for (let i = 0; i < count; i++) {
    let ms = await tcpProbeMs(host, port, Math.round(timeoutSec * 1000));
    if (ms === null && port === 443) ms = await httpsProbeMs(`https://${host}/`, Math.round(timeoutSec * 1000));
    samples.push(ms);
    if (i + 1 < count && pauseSec > 0) await new Promise((r) => setTimeout(r, Math.round(pauseSec * 1000)));
  }
  const res = calcLatencyStats(samples, count);
  res.resolvedIp = host;
  return res;
}

export async function probeGatewaySeries(gateway, count = 4) {
  const samples = [];
  if (gateway) {
    const args = IS_WIN ? ['-n', String(count), '-w', '900', gateway] : ['-c', String(count), '-i', '0.2', '-W', '1', gateway];
    const out = await runCmd('ping', args, 3500);
    for (const m of out.matchAll(/(?:time|temps|Zeit)[=<]\s*([\d.]+)\s*ms/gi)) {
      samples.push(parseFloat(m[1]));
    }
    if (!samples.length) {
      for (let i = 0; i < count; i++) {
        let ms = null;
        for (const p of [80, 443, 53]) {
          ms = await tcpProbeMs(gateway, p, 350);
          if (ms !== null) break;
        }
        samples.push(ms);
      }
    }
  }
  return calcLatencyStats(samples, count);
}

async function readConnections() {
  if (IS_WIN) {
    const ps = await runCmd(
      'powershell.exe',
      [
        '-NoProfile', '-NonInteractive', '-Command',
        "Get-NetTCPConnection -State Established -ErrorAction SilentlyContinue | Select-Object -First 20 | ForEach-Object { $p=(Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName; @{LocalPort=[string]$_.LocalPort;RemoteAddress=$_.RemoteAddress;RemotePort=[string]$_.RemotePort;Process=($p ? $p : 'system')} } | ConvertTo-Json -Compress",
      ],
      3000,
    );
    try {
      if (ps.trim()) {
        const parsed = JSON.parse(ps.trim());
        return (Array.isArray(parsed) ? parsed : [parsed]).slice(0, 20);
      }
    } catch { /* ignore */ }
    return [];
  }

  const ssOut = await runCmd('ss', ['-tnp', 'state', 'established'], 2000);
  const conns = [];
  for (const line of ssOut.split(/\r?\n/).slice(1)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 4) continue;
    const loc = cols[2];
    const rem = cols[3];
    if (!loc.includes(':') || !rem.includes(':')) continue;
    const lport = loc.slice(loc.lastIndexOf(':') + 1);
    const rIdx = rem.lastIndexOf(':');
    const raddr = rem.slice(0, rIdx).replace(/^\[|\]$/g, '');
    const rport = rem.slice(rIdx + 1);
    const rLower = raddr.toLowerCase();
    if (rLower === '::1' || rLower.startsWith('127.') || rLower.startsWith('::ffff:127.')) continue;
    const mProc = cols.slice(4).join(' ').match(/"([^"]+)"/);
    conns.push({
      LocalPort: lport,
      RemoteAddress: raddr,
      RemotePort: rport,
      Process: mProc ? mProc[1] : 'system',
    });
  }
  return conns.slice(0, 20);
}

export async function sampleMetrics() {
  const info = await getNetInfo();
  const now = Date.now() / 1000;
  let winWlan = {};
  let lw = {};
  if (IS_WIN) {
    winWlan = parseNetshInterfaces(await runCmd('netsh', ['wlan', 'show', 'interfaces'], 2000));
  } else {
    lw = await getLinuxWireless();
  }

  let sigPct = IS_WIN ? (winWlan.signalPct ?? null) : (lw.signalPct ?? null);
  let rssi = IS_WIN
    ? (sigPct != null ? Math.round(sigPct / 2 - 100) : null)
    : (lw.rssi ?? null);
  let sigSource = IS_WIN && sigPct != null ? 'os_pct' : (lw.signalSource || 'unavailable');

  const linkRx = winWlan.linkRx || lw.linkRx || 0;
  const linkTx = winWlan.linkTx || lw.linkTx || 0;
  const channel = winWlan.channel || lw.channel || null;
  const band = channel && channel > 14 ? '5 GHz' : (channel ? '2.4 GHz' : (lw.band || ''));

  if (rssi == null && (linkRx || linkTx)) {
    const est = linkSpeedToSignal(linkRx, linkTx);
    sigPct = est.pct;
    rssi = est.rssi;
    sigSource = 'estimated';
  } else if (sigPct == null) {
    sigPct = -1;
    rssi = null;
  }

  const is5 = Boolean(channel && channel > 14);
  const dist = rssi != null ? estimateDistance(rssi, is5) : null;

  const dt = Math.max(0.25, now - (lastCounters.t || now - 1.0));
  const procDev = readProcNetDev(info.name);
  let rxRate = 0;
  let txRate = 0;
  let rxBytes = 0;
  let txBytes = 0;
  let rxPackets = 0;
  let txPackets = 0;
  if (procDev) {
    rxBytes = procDev.rx;
    txBytes = procDev.tx;
    rxPackets = procDev.rxp;
    txPackets = procDev.txp;
    if (lastCounters.t > 0 && rxBytes >= lastCounters.rx) rxRate = Math.round((rxBytes - lastCounters.rx) / dt);
    if (lastCounters.t > 0 && txBytes >= lastCounters.tx) txRate = Math.round((txBytes - lastCounters.tx) / dt);
    lastCounters = { t: now, rx: rxBytes, tx: txBytes };
  }

  if (dist != null && rssi != null) {
    proxHist.push([now, rssi, dist, sigPct]);
    if (proxHist.length > 30) proxHist.shift();
  }

  let trend = 'steady';
  let deltaM = 0.0;
  let deltaRssi = 0.0;
  if (proxHist.length >= 4) {
    const recent = proxHist.filter((x) => now - x[0] <= 3.0);
    const older = proxHist.filter((x) => now - x[0] > 3.0 && now - x[0] <= 10.0);
    if (recent.length && older.length) {
      const avgDNew = recent.reduce((a, b) => a + b[2], 0) / recent.length;
      const avgDOld = older.reduce((a, b) => a + b[2], 0) / older.length;
      const avgRNew = recent.reduce((a, b) => a + b[1], 0) / recent.length;
      const avgROld = older.reduce((a, b) => a + b[1], 0) / older.length;
      deltaM = Math.round((avgDNew - avgDOld) * 10) / 10;
      deltaRssi = Math.round((avgRNew - avgROld) * 10) / 10;
      if (deltaM <= -0.3 || deltaRssi >= 1.5) trend = 'closer';
      else if (deltaM >= 0.3 || deltaRssi <= -1.5) trend = 'away';
    }
  }

  if (now - pingCache.t >= 2.5 && info.gateway) {
    pingCache.t = now;
    pingCache.val = await pingMs(info.gateway);
  }

  const connections = await readConnections();

  currentMetrics = {
    ts: Math.round(now * 1000),
    os: os.type() === 'Linux' ? 'Linux' : os.platform(),
    python: `Node ${process.version.replace(/^v/, '')}`,
    adapter: info.desc || info.name || 'No Adapter',
    iface: info.name || '',
    status: info.status || 'Down',
    isWifi: Boolean(info.wifi || winWlan.ssid),
    ip: info.ip || '',
    gateway: info.gateway || '',
    mac: info.mac || '',
    ssid: winWlan.ssid || lw.ssid || info.ssid || '',
    bssid: winWlan.bssid || lw.bssid || info.bssid || '',
    band,
    channel,
    radio: winWlan.radio || (info.wifi ? '802.11' : ''),
    signalPct: sigPct,
    rssi,
    signalSource: sigSource,
    locationBlocked: Boolean(winWlan.locationBlocked),
    distance: dist,
    is5Ghz: is5,
    linkRx,
    linkTx,
    ping: pingCache.val,
    vpn: info.vpn || '',
    proximity: {
      trend,
      deltaM,
      deltaRssi,
      series: proxHist.map((x) => x[2]),
    },
    traffic: {
      rxBytes,
      txBytes,
      rxRate,
      txRate,
      rxPackets,
      txPackets,
    },
    connections,
  };
  return currentMetrics;
}

export function getLatestMetrics() {
  return currentMetrics;
}

// --------------------------------------------------------------------------- History & Outage Recorder (Real telemetry only)
function downsample(points, n) {
  if (points.length <= n) return points;
  const size = points.length / n;
  const out = [];
  for (let i = 0; i < n; i++) {
    const chunk = points.slice(Math.floor(i * size), Math.floor((i + 1) * size));
    if (!chunk.length) continue;
    const pings = chunk.map((c) => c[2]).filter((p) => p >= 0);
    out.push([
      chunk[chunk.length - 1][0],
      Math.round(chunk.reduce((a, c) => a + c[1], 0) / chunk.length),
      pings.length ? Math.round(pings.reduce((a, b) => a + b, 0) / pings.length) : -1,
      Math.round(chunk.reduce((a, c) => a + c[3], 0) / chunk.length),
      Math.round(chunk.reduce((a, c) => a + c[4], 0) / chunk.length),
      Math.min(...chunk.map((c) => c[5])),
    ]);
  }
  return out;
}

export class Recorder {
  constructor() {
    this.history = [];
    this.events = [];
    this.lastState = 'ok';
  }

  start() {
    setInterval(async () => {
      const m = getLatestMetrics();
      if (!m || m.booting) return;
      const now = Date.now();
      const gwOk = m.ping !== null && m.ping !== undefined;
      const inetOk = (await tcpProbeMs('1.1.1.1', 443, 900)) !== null;
      const tr = m.traffic || {};
      this.history.push([
        now,
        Math.max(0, Number(m.signalPct) || 0),
        gwOk ? m.ping : -1,
        Math.round(tr.rxRate || 0),
        Math.round(tr.txRate || 0),
        inetOk ? 1 : 0,
      ]);
      if (this.history.length > 17280) this.history.shift();

      let kind = 'ok';
      if (!gwOk && !inetOk) kind = 'gateway';
      else if (gwOk && !inetOk) kind = 'internet';
      else if (!gwOk && inetOk) kind = 'lan';

      if (kind !== this.lastState) {
        if (this.events.length && this.events[this.events.length - 1].end == null) {
          this.events[this.events.length - 1].end = now;
        }
        if (kind !== 'ok') {
          this.events.push({ kind, start: now, end: null });
          if (this.events.length > 200) this.events.shift();
        }
        this.lastState = kind;
      }
    }, 5000);
  }

  series(hours) {
    const cutoff = Date.now() - hours * 3600 * 1000;
    return downsample(this.history.filter((p) => p[0] >= cutoff), 240);
  }

  csvText() {
    const rows = ['time,signal_pct,router_ping_ms,download_bytes_per_s,upload_bytes_per_s,internet_ok'];
    for (const p of this.history) {
      const iso = new Date(p[0]).toISOString().replace('T', ' ').slice(0, 19);
      rows.push(`${iso},${p[1]},${p[2] < 0 ? '' : p[2]},${p[3]},${p[4]},${p[5]}`);
    }
    return rows.join('\n');
  }

  recentEvents() {
    return [...this.events].reverse().slice(0, 50);
  }
}

// --------------------------------------------------------------------------- Devices & Security (Real Probes Only)
const LAST_DEVICES = { list: [] };

export function classifyDevice(d) {
  const ports = new Set(d.ports || []);
  const vendor = (d.vendor || '').toLowerCase();
  const text = [d.hostname || '', d.nbname || '', d.vendor || '', d.ssdp || ''].join(' ').toLowerCase();
  const has = (...words) => words.some((w) => text.includes(w));
  const vend = (...brands) => brands.some((b) => vendor.includes(b));

  if (d.role === 'self') return ['pc', 'laptop', 'high', ['self']];
  if (d.role === 'router') return ['router', 'router', 'high', ['gateway']];
  if (ports.has(62078)) return ['phone', has('ipad') ? 'tablet' : 'iphone', 'high', ['port_ios']];
  if (ports.has(8001) || ports.has(8002)) return ['tv', 'tv', 'high', ['port_samsung_tv']];
  if ((ports.has(3000) || ports.has(3001)) && (has('webos') || vend('lg'))) return ['tv', 'tv', 'high', ['port_lg_tv']];
  if (ports.has(8060)) return ['tv', 'streamer', 'high', ['port_roku']];
  if (ports.has(9100) || ports.has(631) || ports.has(515) || has('printer', 'laserjet', 'epson', 'canon')) {
    return ['printer', 'printer', 'high', ['port_printer']];
  }
  if (ports.has(554) || ports.has(8554) || ports.has(37777) || vend('hikvision', 'dahua', 'reolink', 'axis') || has('camera', 'ipcam')) {
    return ['camera', 'camera', 'medium', ['port_camera']];
  }
  if (ports.has(8008) || ports.has(8009)) return ['tv', 'streamer', 'medium', ['port_cast']];
  if (has('macbook', 'imac')) return ['pc', 'mac', 'high', ['kw_mac']];
  if (has('iphone')) return ['phone', 'iphone', 'high', ['kw_phone']];
  if (has('ipad', 'tablet')) return ['phone', 'tablet', 'medium', ['kw_tablet']];
  if (has('playstation', 'xbox', 'nintendo', 'switch') || vend('nintendo', 'sony interactive')) return ['console', 'console', 'high', ['port_console']];
  if (ports.has(445) || ports.has(139)) {
    if (vend('synology', 'qnap', 'western digital') || has('nas', 'diskstation')) return ['nas', 'nas', 'high', ['nas']];
    return ['pc', 'desktop', 'medium', ['smb']];
  }
  if (vend('raspberry pi')) return ['pc', 'pi', 'high', ['pi']];
  if (vend('espressif', 'tuya', 'shelly') || has('plug', 'bulb', 'switch', 'smart')) return ['iot', has('bulb') ? 'bulb' : 'plug', 'medium', ['vendor_iot']];
  if (vend('sonos', 'bose')) return ['speaker', 'speaker', 'high', ['kw_speaker']];
  if (vend('apple')) return ['phone', 'iphone', 'low', ['vendor_apple']];
  if (isPrivateMac(d.mac)) return ['phone', 'phone', 'low', ['private_mac']];
  return ['unknown', 'unknown', 'low', ['nothing_open']];
}

export function securityFindings(devices) {
  const riskPorts = {
    23: ['telnet', 'high'],
    5555: ['adb', 'high'],
    21: ['ftp', 'medium'],
    3389: ['rdp', 'medium'],
    5900: ['vnc', 'medium'],
  };
  const findings = [];
  for (const d of devices) {
    const label = d.name || d.vendor || d.ip;
    for (const [pStr, [code, sev]] of Object.entries(riskPorts)) {
      const port = Number(pStr);
      if ((d.ports || []).includes(port)) findings.push({ ip: d.ip, name: label, code, severity: sev, port });
    }
    if (d.role === 'router' && (d.ports || []).includes(80) && !(d.ports || []).includes(443)) {
      findings.push({ ip: d.ip, name: label, code: 'router_http', severity: 'low', port: 80 });
    }
  }
  const order = { high: 0, medium: 1, low: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  return findings;
}

async function ssdpDiscover(timeoutMs = 1000) {
  const msg = Buffer.from('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: ssdp:all\r\n\r\n');
  const locs = new Map();
  const sock = dgram.createSocket('udp4');
  await new Promise((resolve) => {
    const timer = setTimeout(() => { try { sock.close(); } catch { /* ignore */ } resolve(); }, timeoutMs);
    sock.on('message', (data, rinfo) => {
      const m = data.toString('utf-8').match(/^LOCATION:\s*(\S+)/im);
      if (m && !locs.has(rinfo.address)) locs.set(rinfo.address, m[1].trim());
    });
    sock.on('error', () => { clearTimeout(timer); try { sock.close(); } catch { /* ignore */ } resolve(); });
    sock.bind(() => {
      sock.send(msg, 1900, '239.255.255.250', () => {});
    });
  });

  const names = {};
  for (const [ip, loc] of [...locs.entries()].slice(0, 15)) {
    try {
      const u = new URL(loc);
      if ((u.protocol === 'http:' || u.protocol === 'https:') && u.hostname === ip) {
        const ctrl = new AbortController();
        const tm = setTimeout(() => ctrl.abort(), 900);
        const resp = await fetch(loc, { redirect: 'manual', signal: ctrl.signal });
        clearTimeout(tm);
        if (resp.ok) {
          const xml = (await resp.text()).slice(0, 16384);
          const mFn = xml.match(/<friendlyName>([^<]+)<\/friendlyName>/i);
          if (mFn) names[ip] = mFn[1].trim().slice(0, 60);
        }
      }
    } catch { /* ignore */ }
  }
  return names;
}

export async function scanDevices() {
  const started = Date.now();
  const info = await getNetInfo(true);
  const myIp = info.ip || '';
  const gwIp = info.gateway || '';
  if (!myIp) return { devices: [], error: 'no_ip', seconds: 0, subnet: '', oui: { source: 'builtin', count: Object.keys(BUILTIN_OUI).length }, security: [] };

  const netInfo = parseSubnetInfo(info.subnet || `${myIp}/24`, myIp);
  const inSubnet = (ip) => ((ipToInt(ip) & netInfo.mask) >>> 0) === netInfo.netInt;
  const hosts = [];
  if (netInfo.totalAddrs <= 1026) {
    for (let i = 1; i < netInfo.totalAddrs - 1; i++) hosts.push(intToIp((netInfo.netInt + i) >>> 0));
  } else {
    const base = myIp.split('.').slice(0, 3).join('.');
    for (let i = 1; i <= 254; i++) hosts.push(`${base}.${i}`);
    if (gwIp && !hosts.includes(gwIp)) hosts.unshift(gwIp);
  }

  const udp = dgram.createSocket('udp4');
  await new Promise((resolve) => {
    udp.bind(() => {
      let idx = 0;
      const sendBatch = () => {
        for (let k = 0; k < 40 && idx < hosts.length; k++, idx++) {
          udp.send(Buffer.from([0]), 9, hosts[idx], () => {});
        }
        if (idx < hosts.length) setTimeout(sendBatch, 5);
        else setTimeout(() => { try { udp.close(); } catch { /* ignore */ } resolve(); }, 250);
      };
      sendBatch();
    });
  });

  const arpMap = new Map();
  if (IS_WIN) {
    const arpOut = await runCmd('arp', ['-a'], 2000);
    for (const m of arpOut.matchAll(/(\d+\.\d+\.\d+\.\d+)\s+([0-9a-f-]{17})/gi)) {
      if (inSubnet(m[1])) arpMap.set(m[1], m[2].replace(/-/g, ':').toUpperCase());
    }
  } else {
    try {
      const txt = fs.readFileSync('/proc/net/arp', 'utf-8');
      for (const line of txt.split('\n').slice(1)) {
        const cols = line.trim().split(/\s+/);
        if (cols.length >= 4 && cols[3] !== '00:00:00:00:00:00' && inSubnet(cols[0])) {
          arpMap.set(cols[0], cols[3].toUpperCase());
        }
      }
    } catch { /* ignore */ }
    const neigh = await runCmd('ip', ['-4', 'neigh', 'show'], 1500);
    for (const m of neigh.matchAll(/^(\d+\.\d+\.\d+\.\d+)\s+dev\s+\S+\s+lladdr\s+([0-9a-f:]{17})/gim)) {
      if (inSubnet(m[1]) && !arpMap.has(m[1])) arpMap.set(m[1], m[2].toUpperCase());
    }
  }

  if (myIp) arpMap.set(myIp, info.mac || arpMap.get(myIp) || '');
  if (gwIp && !arpMap.has(gwIp)) arpMap.set(gwIp, '');

  const ssdpNames = await ssdpDiscover(900);
  const devices = await Promise.all(
    [...arpMap.entries()].map(async ([ip, mac]) => {
      const role = ip === myIp ? 'self' : (ip === gwIp ? 'router' : 'device');
      let hostname = '';
      try {
        const h = await Promise.race([
          dns.reverse(ip),
          new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 500)),
        ]);
        if (Array.isArray(h) && h[0]) hostname = h[0];
      } catch { /* ignore */ }

      const openPorts = [];
      if (role !== 'self') {
        const results = await Promise.all(PROBE_PORTS.map((p) => tcpProbeMs(ip, p, 240)));
        PROBE_PORTS.forEach((p, idx) => {
          if (results[idx] !== null) openPorts.push(p);
        });
      }
      const vendor = vendorOf(mac);
      const dev = {
        ip,
        mac,
        role,
        vendor,
        private: isPrivateMac(mac),
        hostname,
        nbname: '',
        ssdp: ssdpNames[ip] || '',
        ports: openPorts,
      };
      const [kind, sub, conf, ev] = classifyDevice(dev);
      return {
        ...dev,
        kind,
        sub,
        confidence: conf,
        evidence: ev,
        name: ssdpNames[ip] || hostname || vendor || '',
      };
    }),
  );

  devices.sort((a, b) => {
    const r = (d) => (d.role === 'router' ? 0 : d.role === 'self' ? 1 : 2);
    if (r(a) !== r(b)) return r(a) - r(b);
    return a.ip.split('.').reduce((acc, x) => acc * 256 + Number(x), 0) - b.ip.split('.').reduce((acc, x) => acc * 256 + Number(x), 0);
  });

  LAST_DEVICES.list = devices;
  return {
    devices,
    seconds: Math.max(0.2, Math.round((Date.now() - started) / 100) / 10),
    lanBlocked: false,
    vpn: info.vpn || '',
    subnet: netInfo.subnet,
    oui: { source: 'builtin', count: Object.keys(BUILTIN_OUI).length },
    security: securityFindings(devices),
  };
}

export function getLastDevices() {
  return LAST_DEVICES.list;
}

export async function runSecurityAudit(netInfo, devices, dnsServers = []) {
  const devs = devices || [];
  const gw = (netInfo || {}).gateway || '';
  const gwDev = devs.find((d) => d.ip === gw);
  const gwMac = gwDev ? gwDev.mac : '';
  const dupIps = gwMac ? devs.filter((d) => d.mac === gwMac && d.ip !== gw).map((d) => d.ip) : [];
  const findings = securityFindings(devs);
  const highOrMed = findings.filter((f) => f.severity === 'high' || f.severity === 'medium');

  let wifiStatus = 'ok';
  let wifiDetail = 'Wired Ethernet';
  if ((netInfo || {}).wifi) {
    const auth = String((netInfo || {}).auth || '').toUpperCase();
    if (!auth) { wifiStatus = 'warn'; wifiDetail = 'Unknown'; }
    else if (auth.includes('OPEN') || auth.includes('NONE') || auth.includes('WEP')) { wifiStatus = 'bad'; wifiDetail = `Weak (${netInfo.auth})`; }
    else wifiDetail = netInfo.auth;
  }

  let fwStatus = 'warn';
  let fwDetail = 'No active firewall detected';
  if (IS_WIN) {
    const fw = await runCmd('netsh', ['advfirewall', 'show', 'allprofiles', 'state'], 2000);
    if (!fw) fwDetail = 'Unavailable';
    else if (/\b(OFF|INACTIF|AUS|DESACTIVADO)\b/i.test(fw)) { fwStatus = 'bad'; fwDetail = 'One or more profiles OFF'; }
    else if (/\b(ON|ACTIF|EIN|ACTIVADO)\b/i.test(fw)) { fwStatus = 'ok'; fwDetail = 'All profiles active'; }
  } else {
    const ufw = await runCmd('ufw', ['status'], 1200);
    if (/Status:\s*active/i.test(ufw)) { fwStatus = 'ok'; fwDetail = 'ufw active'; }
    else if (/Status:\s*inactive/i.test(ufw)) { fwStatus = 'warn'; fwDetail = 'ufw inactive'; }
    else {
      const fwd = (await runCmd('firewall-cmd', ['--state'], 1200)).trim();
      if (fwd === 'running') { fwStatus = 'ok'; fwDetail = 'firewalld running'; }
      else {
        const nft = (await runCmd('nft', ['list', 'tables'], 1200)).trim();
        if (nft) { fwStatus = 'ok'; fwDetail = 'nftables active'; }
      }
    }
  }

  const envProxy = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy'].find((k) => process.env[k]);
  const pxStatus = envProxy ? 'warn' : 'ok';
  const pxDetail = envProxy ? `${envProxy}=${process.env[envProxy]}` : 'Direct';
  const dnsDetail = dnsServers && dnsServers.length ? dnsServers.slice(0, 3).join(', ') : 'System default';

  const checks = [
    { id: 'wifi_enc', status: wifiStatus, detail: wifiDetail },
    { id: 'firewall', status: fwStatus, detail: fwDetail },
    { id: 'proxy', status: pxStatus, detail: pxDetail },
    { id: 'dns', status: 'ok', detail: dnsDetail },
    { id: 'arp', status: dupIps.length ? 'bad' : 'ok', detail: dupIps.length ? dupIps.join(', ') : (gwMac || 'Clean') },
    {
      id: 'ports',
      status: highOrMed.length ? 'bad' : 'ok',
      detail: highOrMed.length ? highOrMed.map((f) => `${f.ip}:${f.port} (${f.code})`).join(', ') : '0',
    },
  ];
  return { checks, findings, ts: Date.now() };
}

export async function scanWifiNetworks(ourSsid = '', ourBssid = '', ourChannel = null, ifaceName = '') {
  let rawNets = [];
  let blocked = false;
  if (IS_WIN) {
    const out = await runCmd('netsh', ['wlan', 'show', 'networks', 'mode=bssid'], 3500);
    if (/location permission|emplacement|Standort|розташуван/i.test(out)) blocked = true;
    rawNets = parseNetshNetworksBssid(out);
  } else {
    const nmOut = await runCmd('nmcli', ['-t', '-f', 'SSID,BSSID,SIGNAL,CHAN,SECURITY', 'dev', 'wifi', 'list'], 4500);
    if (nmOut.trim()) rawNets = parseNmcliWifi(nmOut);
    else if (ifaceName) {
      const iwOut = await runCmd('iw', ['dev', ifaceName, 'scan'], 4500);
      if (iwOut.trim()) rawNets = parseIwScan(iwOut);
    }
  }

  const ourBssidU = (ourBssid || '').toUpperCase();
  const ourSsidL = (ourSsid || '').trim().toLowerCase();
  const cleaned = rawNets.map((n) => {
    const isOurs = (ourBssidU && n.bssid.toUpperCase() === ourBssidU)
      || (ourSsidL && n.ssid.toLowerCase() === ourSsidL && (!ourChannel || n.channel === ourChannel));
    const band = n.channel > 14 ? '5' : '2.4';
    let overlapsUs = false;
    if (!isOurs && ourChannel) {
      if (band === '2.4' && ourChannel <= 14) overlapsUs = Math.abs(n.channel - ourChannel) <= 3;
      else if (band === '5' && ourChannel > 14) overlapsUs = n.channel === ourChannel;
    }
    const authL = String(n.auth || '').toLowerCase();
    const isOpen = ['open', 'none', '--', ''].includes(authL);
    return { ...n, isOpen, band, isOurs: Boolean(isOurs), overlapsUs };
  });

  cleaned.sort((a, b) => (a.isOurs === b.isOurs ? b.signal - a.signal : a.isOurs ? -1 : 1));
  const neighbors = cleaned.filter((n) => !n.isOurs);

  const scores24 = {};
  const counts24 = {};
  for (let c = 1; c <= 13; c++) { scores24[c] = 0; counts24[c] = 0; }
  const counts5 = { 36: 0, 40: 0, 44: 0, 48: 0, 149: 0, 153: 0, 157: 0, 161: 0 };

  for (const n of neighbors) {
    const ch = n.channel;
    if (ch <= 14) {
      if (ch in counts24) counts24[ch] += 1;
      for (let c = 1; c <= 13; c++) scores24[c] += n.signal * Math.max(0, 1 - Math.abs(c - ch) / 4.5);
    } else if (ch in counts5) {
      counts5[ch] += 1;
    }
  }

  const rec24 = ourChannel && ourChannel <= 14 && scores24[ourChannel] === 0
    ? ourChannel
    : [1, 6, 11].reduce((best, c) => (scores24[c] < scores24[best] ? c : best), 1);
  const rec5 = ourChannel && ourChannel in counts5 && counts5[ourChannel] === 0
    ? ourChannel
    : Number(Object.keys(counts5).reduce((best, c) => (counts5[c] < counts5[best] ? c : best), '36'));

  const overlappingCount = neighbors.filter((n) => n.overlapsUs).length;
  const openNets = cleaned.filter((n) => n.isOpen && !n.isOurs);
  const free5 = Object.entries(counts5).filter(([, cnt]) => cnt === 0).map(([c]) => Number(c));
  const free24 = Object.entries(counts24).filter(([, cnt]) => cnt === 0).map(([c]) => Number(c)).sort((a, b) => scores24[a] - scores24[b]);

  const oursNet = cleaned.find((n) => n.isOurs);
  return {
    blocked,
    networks: cleaned,
    neighborCount: neighbors.length,
    overlappingCount,
    openCount: openNets.length,
    bestOpen: openNets[0] || null,
    free24: free24.slice(0, 4),
    free5,
    scores24: Object.fromEntries(Object.entries(scores24).map(([k, v]) => [k, Math.round(v)])),
    counts24: Object.fromEntries(Object.entries(counts24).map(([k, v]) => [k, v])),
    counts5: Object.fromEntries(Object.entries(counts5).map(([k, v]) => [k, v])),
    rec24,
    rec5,
    ours: {
      channel: ourChannel,
      ssid: ourSsid || '',
      signal: oursNet ? oursNet.signal : null,
      band: ourChannel ? (ourChannel > 14 ? '5' : '2.4') : '',
    },
  };
}

export function sendWol(mac) {
  const hex = String(mac || '').replace(/[^0-9a-fA-F]/g, '');
  if (hex.length !== 12) throw new Error('Invalid MAC address');
  const macBytes = Buffer.from(hex, 'hex');
  const packet = Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(macBytes)]);
  const sock = dgram.createSocket('udp4');
  try {
    sock.bind(() => {
      try {
        sock.setBroadcast(true);
        sock.send(packet, 9, '255.255.255.255', () => sock.close());
      } catch {
        sock.close();
      }
    });
  } catch {
    try { sock.close(); } catch { /* ignore */ }
  }
}

// --------------------------------------------------------------------------- Speed Test & ISP Detection
export const DOWNLOAD_SOURCES = [
  ['Cloudflare', 'https://speed.cloudflare.com/__down?bytes=15000000'],
  ['Hetzner', 'https://fsn1-speed.hetzner.com/100MB.bin'],
  ['OVH', 'https://proof.ovh.net/files/100Mb.dat'],
];

export const UPLOAD_TARGETS = [
  ['Cloudflare', 'https://speed.cloudflare.com/__up'],
];

export const LATENCY_TARGETS = [
  ['1.1.1.1', 443],
  ['8.8.8.8', 443],
  ['9.9.9.9', 443],
];

async function timedDownload(url, maxMs = 3500, maxBytes = 20_000_000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), maxMs + 1500);
  try {
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 WiFi-Monitor/3.0' },
      signal: ctrl.signal,
    });
    if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`);
    const reader = resp.body.getReader();
    let warmed = false;
    let start = performance.now();
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!warmed) {
        warmed = true;
        start = performance.now();
        continue;
      }
      total += value.byteLength;
      if (performance.now() - start >= maxMs || total >= maxBytes) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
    const elapsedSec = Math.max(0.05, (performance.now() - start) / 1000);
    if (total < 100_000) throw new Error('Too little data');
    return Math.round((total * 8) / elapsedSec / 1e5) / 10;
  } finally {
    clearTimeout(timer);
  }
}

export async function detectIsp() {
  for (const url of ['https://ipwho.is/', 'https://ipinfo.io/json']) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    try {
      const resp = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 WiFi-Monitor/3.0' },
        signal: ctrl.signal,
      });
      if (!resp.ok) continue;
      const d = await resp.json();
      const ip = d.ip || '';
      const isp = (d.connection && d.connection.isp) || d.org || '';
      const city = d.city || '';
      const country = d.country_code || d.country || '';
      if (ip || isp) return { ip, isp, loc: [city, country].filter(Boolean).join(', ') };
    } catch { /* try next */ } finally {
      clearTimeout(timer);
    }
  }
  return { ip: '', isp: '', loc: '' };
}

export async function speedTest() {
  const sources = [];
  const speeds = [];
  for (const [name, url] of DOWNLOAD_SOURCES) {
    try {
      const mbps = await timedDownload(url);
      sources.push({ name, ok: true, mbps });
      speeds.push(mbps);
    } catch (err) {
      sources.push({ name, ok: false, error: String(err?.message || err).slice(0, 80) });
    }
    if (speeds.length >= 2) break;
  }

  const latencies = [];
  for (const [host, port] of LATENCY_TARGETS) {
    let ms = await tcpProbeMs(host, port, 1500);
    if (ms === null) ms = await httpsProbeMs(`https://${host}/`, 1500);
    if (ms !== null) latencies.push(Math.round(ms));
  }

  if (!speeds.length) {
    const info = await getNetInfo();
    return {
      ok: false,
      sources,
      latency: latencies.length ? Math.min(...latencies) : null,
      diag: {
        adapter: Boolean(info.ip),
        vpn: info.vpn || '',
        gateway: info.gateway ? (await pingMs(info.gateway)) !== null : false,
        dns: latencies.length > 0,
        tcp: latencies.length > 0,
      },
    };
  }

  speeds.sort((a, b) => a - b);
  const down = speeds.length % 2 ? speeds[Math.floor(speeds.length / 2)] : Math.max(...speeds);
  let up = null;
  let upServer = '';
  const payload = Buffer.alloc(1_000_000, 0x61);
  for (const [uname, url] of UPLOAD_TARGETS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    try {
      const t0 = performance.now();
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'User-Agent': 'Mozilla/5.0 WiFi-Monitor/3.0' },
        body: payload,
        signal: ctrl.signal,
      });
      await resp.arrayBuffer();
      const elapsedSec = Math.max(0.05, (performance.now() - t0) / 1000);
      up = Math.round((payload.byteLength * 8) / elapsedSec / 1e5) / 10;
      upServer = uname;
      break;
    } catch { /* ignore */ } finally {
      clearTimeout(timer);
    }
  }

  latencies.sort((a, b) => a - b);
  return {
    ok: true,
    down,
    up,
    upServer,
    isp: await detectIsp(),
    latency: latencies.length ? latencies[Math.floor(latencies.length / 2)] : null,
    sources,
  };
}
