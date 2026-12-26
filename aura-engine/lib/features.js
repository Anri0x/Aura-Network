import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import QRCode from 'qrcode';
import {
  calcLatencyStats,
  httpsProbeMs,
  probeGatewaySeries,
  probeHostSeries,
  runCmd,
  scanWifiNetworks,
  tcpProbeMs,
  vendorOf,
} from './network.js';

// --------------------------------------------------------------------------- In-Memory State (ephemeral container)
const doctorHistory = [];
const speedHistory = [];
let ispProfile = {
  ispName: '',
  planDown: 100,
  planUp: 50,
  customerId: '',
  notes: '',
};

const WALL_LOSS_DB = {
  glass: 2.0,
  drywall: 3.5,
  brick: 8.0,
  concrete: 13.0,
};

const DEFAULT_HEATMAP = {
  width: 900,
  height: 520,
  rooms: [
    { id: 'r1', name: 'Living Room', x: 60, y: 60, w: 380, h: 240 },
    { id: 'r2', name: 'Bedroom', x: 440, y: 60, w: 360, h: 240 },
    { id: 'r3', name: 'Kitchen / Study', x: 60, y: 300, w: 380, h: 170 },
    { id: 'r4', name: 'Balcony / Bath', x: 440, y: 300, w: 360, h: 170 },
  ],
  walls: [
    { id: 'w1', x1: 440, y1: 60, x2: 440, y2: 470, material: 'brick' },
    { id: 'w2', x1: 60, y1: 300, x2: 800, y2: 300, material: 'drywall' },
  ],
  router: { x: 220, y: 170 },
  points: [],
  bgImage: '',
};

let heatmapState = structuredClone(DEFAULT_HEATMAP);

// --------------------------------------------------------------------------- 6. DNS Wire Protocol & Benchmark
export const PUBLIC_DNS_SERVERS = [
  { id: 'cloudflare', name: 'Cloudflare', ip: '1.1.1.1', secondary: '1.0.0.1', tag: 'fast_privacy', doh: 'https://cloudflare-dns.com/dns-query' },
  { id: 'cloudflare_alt', name: 'Cloudflare Secondary', ip: '1.0.0.1', secondary: '1.1.1.1', tag: 'fast_privacy', doh: 'https://1.0.0.1/dns-query' },
  { id: 'google', name: 'Google Public DNS', ip: '8.8.8.8', secondary: '8.8.4.4', tag: 'global', doh: 'https://dns.google/dns-query' },
  { id: 'quad9', name: 'Quad9 Security', ip: '9.9.9.9', secondary: '149.112.112.112', tag: 'malware_block', doh: 'https://dns.quad9.net/dns-query' },
  { id: 'adguard', name: 'AdGuard DNS', ip: '94.140.14.14', secondary: '94.140.15.15', tag: 'ad_block', doh: 'https://dns.adguard-dns.com/dns-query' },
  { id: 'opendns', name: 'Cisco OpenDNS', ip: '208.67.222.222', secondary: '208.67.220.220', tag: 'reliable', doh: 'https://doh.opendns.com/dns-query' },
  { id: 'cleanbrowsing', name: 'CleanBrowsing', ip: '185.228.168.9', secondary: '185.228.169.9', tag: 'family_safe', doh: 'https://doh.cleanbrowsing.org/doh/family-filter/' },
];

const DNS_TEST_DOMAINS = ['cloudflare.com', 'google.com', 'github.com', 'wikipedia.org', 'microsoft.com', 'apple.com'];

function buildDnsQuery(domain, txid = Math.floor(Math.random() * 65534) + 1) {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(txid & 0xffff, 0);
  header.writeUInt16BE(0x0100, 2); // standard query, recursion desired
  header.writeUInt16BE(1, 4); // QDCOUNT = 1

  const parts = [];
  for (const label of domain.replace(/\.+$/, '').split('.')) {
    const enc = Buffer.from(label, 'ascii');
    parts.push(Buffer.from([enc.length]), enc);
  }
  parts.push(Buffer.from([0]));
  const tail = Buffer.alloc(4);
  tail.writeUInt16BE(1, 0); // QTYPE A
  tail.writeUInt16BE(1, 2); // QCLASS IN
  return { txid, packet: Buffer.concat([header, ...parts, tail]) };
}

function dnsUdpProbe(serverIp, domain = 'cloudflare.com', timeoutMs = 1100) {
  return new Promise((resolve) => {
    const { txid, packet } = buildDnsQuery(domain);
    const sock = dgram.createSocket('udp4');
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      try { sock.close(); } catch { /* ignore */ }
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    const t0 = performance.now();
    sock.on('message', (msg) => {
      clearTimeout(timer);
      if (msg.length < 12) return finish(null);
      const rTxid = msg.readUInt16BE(0);
      const flags = msg.readUInt16BE(2);
      const rcode = flags & 0x0f;
      if (rTxid === (txid & 0xffff) && (flags & 0x8000) && (rcode === 0 || rcode === 3)) {
        finish(Math.max(0.5, Math.round((performance.now() - t0) * 10) / 10));
      } else {
        finish(null);
      }
    });
    sock.on('error', () => {
      clearTimeout(timer);
      finish(null);
    });
    sock.send(packet, 53, serverIp, (err) => {
      if (err) {
        clearTimeout(timer);
        finish(null);
      }
    });
  });
}

async function dnsDohProbe(dohUrl, domain, timeoutMs = 1500) {
  if (!dohUrl) return null;
  const { packet } = buildDnsQuery(domain);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const t0 = performance.now();
  try {
    const resp = await fetch(dohUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/dns-message',
        Accept: 'application/dns-message',
      },
      body: packet,
      signal: ctrl.signal,
    });
    if (!resp.ok) return null;
    await resp.arrayBuffer();
    return Math.max(1, Math.round((performance.now() - t0) * 10) / 10);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function detectSystemDns() {
  const found = [];
  try {
    const txt = fs.readFileSync('/etc/resolv.conf', 'utf-8');
    for (const line of txt.split('\n')) {
      const m = line.match(/^\s*nameserver\s+(\d+\.\d+\.\d+\.\d+)/);
      if (m && !found.includes(m[1])) found.push(m[1]);
    }
  } catch {
    // ignore
  }
  return found.slice(0, 3);
}

export async function runDnsBenchmark(ifaceName = 'wlan0', customDns = '') {
  const sysDns = detectSystemDns();
  const candidates = [];
  const seen = new Set();

  sysDns.slice(0, 2).forEach((ip, idx) => {
    seen.add(ip);
    candidates.push({
      id: `system_${idx + 1}`,
      name: idx === 0 ? 'Current System / ISP DNS' : 'System Secondary DNS',
      ip,
      secondary: idx === 0 && sysDns.length > 1 ? sysDns[1] : '',
      tag: 'current',
      isCurrent: true,
      doh: '',
    });
  });

  const isValidIpv4 = (s) => {
    const parts = String(s || '').trim().split('.');
    if (parts.length !== 4) return false;
    return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
  };

  if (customDns && isValidIpv4(customDns)) {
    const cip = customDns.trim();
    if (!seen.has(cip)) {
      seen.add(cip);
      candidates.push({
        id: 'custom',
        name: `Custom DNS (${cip})`,
        ip: cip,
        secondary: '',
        tag: 'custom',
        isCurrent: sysDns.includes(cip),
        doh: '',
      });
    }
  }

  for (const srv of PUBLIC_DNS_SERVERS) {
    if (seen.has(srv.ip)) {
      const existing = candidates.find((c) => c.ip === srv.ip);
      if (existing) {
        existing.name = `${srv.name} (Current)`;
        existing.secondary = srv.secondary;
        existing.tag = srv.tag;
        existing.doh = srv.doh;
      }
      continue;
    }
    seen.add(srv.ip);
    candidates.push({ ...srv, isCurrent: sysDns.includes(srv.ip) });
  }

  const uncached = `bench-${Date.now() % 1000000}.cloudflare.com`;
  const domains = [...DNS_TEST_DOMAINS, uncached];

  // Probe UDP 53 first; if sandbox blocks UDP 53, probe via DoH for public resolvers
  const results = await Promise.all(
    candidates.map(async (srv) => {
      const samples = [];
      let udpBlocked = false;
      const firstUdp = await dnsUdpProbe(srv.ip, domains[0], 700);
      if (firstUdp !== null) {
        samples.push(firstUdp);
        for (let i = 1; i < domains.length; i++) {
          samples.push(await dnsUdpProbe(srv.ip, domains[i], 900));
        }
      } else if (srv.doh) {
        udpBlocked = true;
        for (const dom of domains.slice(0, 4)) {
          samples.push(await dnsDohProbe(srv.doh, dom, 1200));
        }
      } else if (srv.isCurrent) {
        // Measure Node system dns.lookup latency if system DNS is local stub
        for (const dom of domains.slice(0, 4)) {
          const t0 = performance.now();
          try {
            await dns.lookup(dom);
            samples.push(Math.max(1, Math.round((performance.now() - t0) * 10) / 10));
          } catch {
            samples.push(null);
          }
        }
      }

      const valid = samples.filter((x) => x !== null).sort((a, b) => a - b);
      const testedCount = udpBlocked ? 4 : domains.length;
      if (!valid.length) {
        return { ...srv, ok: false, avgMs: null, medianMs: null, minMs: null, maxMs: null, p95Ms: null, successPct: 0.0, samples: [] };
      }
      const avgMs = Math.round((valid.reduce((a, b) => a + b, 0) / valid.length) * 10) / 10;
      const mid = Math.floor(valid.length / 2);
      const medianMs = valid.length % 2 ? valid[mid] : Math.round(((valid[mid - 1] + valid[mid]) / 2) * 10) / 10;
      const p95Idx = Math.min(valid.length - 1, Math.max(0, Math.ceil(valid.length * 0.95) - 1));
      return {
        ...srv,
        ok: true,
        avgMs,
        medianMs,
        minMs: valid[0],
        maxMs: valid[valid.length - 1],
        p95Ms: valid[p95Idx],
        successPct: Math.round((valid.length * 1000) / testedCount) / 10,
        samples: valid,
      };
    }),
  );

  results.sort((a, b) => {
    if (a.ok !== b.ok) return a.ok ? -1 : 1;
    return (a.avgMs ?? 99999) - (b.avgMs ?? 99999);
  });
  results.forEach((r, idx) => {
    r.rank = r.ok ? idx + 1 : null;
  });

  const winner = results.find((r) => r.ok) || null;
  const currentRes = results.find((r) => r.isCurrent && r.ok) || null;
  let speedupMs = 0.0;
  let speedupPct = 0.0;
  if (winner && currentRes && currentRes.avgMs && winner.ip !== currentRes.ip) {
    speedupMs = Math.round(Math.max(0, currentRes.avgMs - winner.avgMs) * 10) / 10;
    if (currentRes.avgMs > 0) speedupPct = Math.round((speedupMs * 1000) / currentRes.avgMs) / 10;
  }

  const rawIface = String(ifaceName || 'Wi-Fi').replace(/[^\w\-. ]+/g, '').trim() || 'Wi-Fi';
  const psQuote = (s) => String(s).replace(/'/g, "''");
  const shQuote = (s) => String(s).replace(/'/g, "'\"'\"'");
  const ifaceDisp = rawIface;
  const commands = winner
    ? {
        windows: `Set-DnsClientServerAddress -InterfaceAlias '${psQuote(ifaceDisp)}' -ServerAddresses ('${winner.ip}'${winner.secondary ? `,'${winner.secondary}'` : ''})`,
        windowsReset: `Set-DnsClientServerAddress -InterfaceAlias '${psQuote(ifaceDisp)}' -ResetServerAddresses`,
        linux: `nmcli connection modify '${shQuote(ifaceDisp)}' ipv4.dns '${winner.ip}${winner.secondary ? ` ${winner.secondary}` : ''}' && nmcli connection up '${shQuote(ifaceDisp)}'`,
      }
    : {};

  return {
    ts: Date.now(),
    iface: ifaceDisp,
    systemDns: sysDns,
    domainsTested: domains.length,
    winner,
    current: currentRes,
    speedupMs,
    speedupPct,
    commands,
    results,
  };
}

// --------------------------------------------------------------------------- 1. Smart Network Doctor
export function classifyDoctor(snap) {
  const layers = [];
  const actions = [];
  let penalties = 0;

  const connected = snap.status === 'Up' && Boolean(snap.ip);
  const isWifi = Boolean(snap.isWifi);
  const sigPct = snap.signalPct ?? -1;
  const rssi = snap.rssi ?? -70;
  const band = snap.band || '';
  const channel = snap.channel;
  const linkRx = snap.linkRx || 0;
  const vpn = snap.vpn || '';

  const gw = snap.gatewayStats || {};
  const isp = snap.internetStats || {};
  const dnsStats = snap.dnsStats || {};
  const ch = snap.channelStats || {};
  const apps = snap.appStats || {};

  if (!connected) {
    layers.push({ id: 'wifi', status: 'bad', code: 'disconnected', metric: 'Offline' });
    actions.push({ code: 'reconnect_wifi', priority: 'high', params: {} });
    return { healthScore: 0, severity: 'bad', verdictCode: 'no_connection', verdictParams: {}, layers, actions };
  }

  // Layer 1: Wi-Fi
  if (isWifi) {
    if (sigPct < 42 || (rssi !== null && rssi <= -76)) {
      layers.push({ id: 'wifi', status: 'bad', code: 'weak_signal', metric: `${sigPct}% (${rssi} dBm)` });
      penalties += 35;
      actions.push({ code: 'move_closer_router', priority: 'high', params: { rssi, pct: sigPct } });
    } else if (sigPct < 62 || (rssi !== null && rssi <= -68)) {
      layers.push({ id: 'wifi', status: 'warn', code: 'fair_signal', metric: `${sigPct}% (${rssi} dBm)` });
      penalties += 14;
      actions.push({ code: 'check_walls_5ghz', priority: 'medium', params: { rssi, band } });
    } else {
      layers.push({ id: 'wifi', status: 'ok', code: 'strong_signal', metric: `${sigPct}% (${rssi} dBm · ${linkRx} Mbps)` });
    }
  } else {
    layers.push({ id: 'wifi', status: 'ok', code: 'wired_link', metric: `Ethernet (${linkRx} Mbps)` });
  }

  // Layer 2: Router
  const gwLoss = gw.lossPct ?? 100;
  const gwAvg = gw.avgMs;
  const gwJit = gw.jitterMs || 0;
  if (gwAvg == null || gwLoss >= 50) {
    if (vpn && isp.avgMs != null) {
      layers.push({ id: 'router', status: 'warn', code: 'vpn_blocks_lan', metric: `VPN (${vpn})` });
      penalties += 10;
      actions.push({ code: 'enable_vpn_lan', priority: 'medium', params: { vpn } });
    } else {
      layers.push({ id: 'router', status: 'bad', code: 'router_unreachable', metric: `${gwLoss}% loss` });
      penalties += 45;
      actions.push({ code: 'reboot_router', priority: 'high', params: {} });
    }
  } else if (gwAvg > 35 || gwJit > 20 || gwLoss > 0) {
    layers.push({ id: 'router', status: 'warn', code: 'router_jitter', metric: `${gwAvg} ms (jitter ${gwJit} ms · loss ${gwLoss}%)` });
    penalties += 20;
    actions.push({ code: 'stabilize_local_wifi', priority: 'high', params: { ms: gwAvg, jitter: gwJit } });
  } else {
    layers.push({ id: 'router', status: 'ok', code: 'router_fast', metric: `${gwAvg} ms (jitter ${gwJit} ms)` });
  }

  // Layer 3: Channel
  const overlaps = ch.overlappingCount || 0;
  const recCh = channel && channel > 14 ? ch.rec5 : ch.rec24;
  if (isWifi && overlaps >= 4 && recCh && recCh !== channel) {
    layers.push({ id: 'channel', status: 'warn', code: 'crowded_channel', metric: `Ch ${channel} · ${overlaps} overlapping` });
    penalties += 15;
    actions.push({ code: 'switch_wifi_channel', priority: 'medium', params: { current: channel, recommended: recCh, overlaps } });
  } else if (isWifi && channel && channel <= 14 && (ch.free5 || []).length) {
    layers.push({ id: 'channel', status: 'ok', code: 'on_24ghz_5ghz_free', metric: `2.4 GHz Ch ${channel} (${overlaps} overlap)` });
    if (sigPct >= 65) actions.push({ code: 'use_5ghz_band', priority: 'low', params: { rec5: ch.rec5 || 36 } });
  } else {
    layers.push({ id: 'channel', status: 'ok', code: 'clean_channel', metric: `Ch ${channel || 'Auto'} (${overlaps} overlap)` });
  }

  // Layer 4: ISP
  const ispLoss = isp.lossPct ?? 100;
  const ispAvg = isp.avgMs;
  const ispJit = isp.jitterMs || 0;
  if (ispAvg == null || ispLoss >= 40) {
    layers.push({ id: 'isp', status: 'bad', code: 'isp_down', metric: `${ispLoss}% loss` });
    penalties += 50;
    actions.push({ code: 'contact_isp_outage', priority: 'high', params: { loss: ispLoss } });
  } else if (ispLoss >= 5) {
    layers.push({ id: 'isp', status: 'bad', code: 'isp_packet_loss', metric: `${ispAvg} ms · ${ispLoss}% loss` });
    penalties += 35;
    actions.push({ code: 'contact_isp_loss', priority: 'high', params: { loss: ispLoss, ms: ispAvg } });
  } else if (ispAvg > 115 || ispJit > 35) {
    layers.push({ id: 'isp', status: 'warn', code: 'isp_high_latency', metric: `${ispAvg} ms (jitter ${ispJit} ms)` });
    penalties += 22;
    actions.push({ code: 'isp_latency_report', priority: 'medium', params: { ms: ispAvg, jitter: ispJit } });
  } else {
    layers.push({ id: 'isp', status: 'ok', code: 'isp_healthy', metric: `${ispAvg} ms (0% loss)` });
  }

  // Layer 5: DNS
  const sysDnsMs = dnsStats.sysDnsMs;
  const fastDnsMs = dnsStats.fastDnsMs;
  if (!dnsStats.dnsOk) {
    layers.push({ id: 'dns', status: 'bad', code: 'dns_failed', metric: 'Timeout' });
    penalties += 35;
    actions.push({ code: 'switch_to_fast_dns', priority: 'high', params: { ip: '1.1.1.1' } });
  } else if (sysDnsMs && sysDnsMs > 110) {
    layers.push({ id: 'dns', status: 'warn', code: 'dns_slow', metric: `${sysDnsMs} ms` });
    penalties += 14;
    actions.push({
      code: 'switch_to_fast_dns',
      priority: 'medium',
      params: { ip: dnsStats.fastDnsIp || '1.1.1.1', currentMs: sysDnsMs, fastMs: fastDnsMs || 18 },
    });
  } else {
    layers.push({ id: 'dns', status: 'ok', code: 'dns_fast', metric: sysDnsMs != null ? `${sysDnsMs} ms` : 'OK' });
  }

  // Layer 6: Local Traffic
  const rxMbps = Math.round(((apps.rxBytesPerSec || 0) * 8) / 1e5) / 10;
  const txMbps = Math.round(((apps.txBytesPerSec || 0) * 8) / 1e5) / 10;
  const topApp = apps.topProcess || '';
  const topConns = apps.topCount || 0;
  if (rxMbps + txMbps > 35 || topConns >= 28) {
    layers.push({ id: 'apps', status: 'warn', code: 'heavy_local_traffic', metric: `${rxMbps}↓ / ${txMbps}↑ Mbps (${topApp || 'Apps'})` });
    penalties += 12;
    actions.push({ code: 'pause_background_downloads', priority: 'medium', params: { app: topApp || 'system', mbps: Math.round((rxMbps + txMbps) * 10) / 10 } });
  } else {
    layers.push({ id: 'apps', status: 'ok', code: 'apps_normal', metric: `${rxMbps}↓ / ${txMbps}↑ Mbps` });
  }

  const gwHealthy = gwAvg != null && gwAvg <= 25 && gwLoss === 0;
  let verdict = ['healthy', { gwMs: gwAvg || 1, ispMs: ispAvg || 15 }];
  if (gwAvg == null && !vpn && ispAvg == null) verdict = ['router_unreachable', {}];
  else if ((ispAvg == null || ispLoss >= 40) && (gwHealthy || vpn)) verdict = ['isp_outage', { gwMs: gwAvg || 2 }];
  else if (!dnsStats.dnsOk && ispAvg != null) verdict = ['dns_broken', {}];
  else if (isWifi && (sigPct < 42 || (rssi !== null && rssi <= -76))) verdict = ['weak_wifi_signal', { pct: sigPct, rssi }];
  else if (ispLoss >= 5 && gwHealthy) verdict = ['isp_packet_loss', { loss: ispLoss, gwMs: gwAvg }];
  else if (!gwHealthy && !vpn && ((gwAvg && gwAvg > 35) || gwLoss > 0)) verdict = ['local_wifi_instability', { gwMs: gwAvg, loss: gwLoss }];
  else if (ispAvg && ispAvg > 115 && gwHealthy) verdict = ['isp_high_latency', { ispMs: ispAvg, gwMs: gwAvg }];
  else if (rxMbps + txMbps > 35) verdict = ['local_bandwidth_hog', { app: topApp || 'App', mbps: Math.round((rxMbps + txMbps) * 10) / 10 }];
  else if (isWifi && overlaps >= 4 && recCh && recCh !== channel) verdict = ['channel_congestion', { channel, rec: recCh, overlaps }];
  else if (sysDnsMs && sysDnsMs > 110) verdict = ['dns_slow', { ms: sysDnsMs }];

  let score = Math.max(5, Math.min(100, 100 - penalties));
  if (verdict[0] === 'healthy') score = Math.max(score, 88);
  const severity = score >= 80 ? 'good' : score >= 50 ? 'warn' : 'bad';

  return { healthScore: score, severity, verdictCode: verdict[0], verdictParams: verdict[1], layers, actions };
}

export async function runDoctor(metrics) {
  const m = metrics || {};
  const gwIp = m.gateway || '';
  const [gwStats, cfStats, ggStats, cfDnsMs, chStats] = await Promise.all([
    probeGatewaySeries(gwIp, 4),
    probeHostSeries('1.1.1.1', 443, 3, 1.0, 0.03),
    probeHostSeries('8.8.8.8', 443, 3, 1.0, 0.03),
    dnsDohProbe('https://cloudflare-dns.com/dns-query', 'cloudflare.com', 1200),
    scanWifiNetworks(m.ssid || '', m.bssid || '', m.channel || null, m.iface || ''),
  ]);
  const sysDnsIps = detectSystemDns();
  let sysDnsMs = null;
  let dnsOk = false;
  const t0 = performance.now();
  try {
    await dns.lookup('cloudflare.com');
    sysDnsMs = Math.max(1, Math.round((performance.now() - t0) * 10) / 10);
    dnsOk = true;
  } catch {
    dnsOk = cfDnsMs !== null;
    sysDnsMs = cfDnsMs;
  }

  const extSamples = [...(cfStats.samples || []), ...(ggStats.samples || [])];
  const ispStats = calcLatencyStats(extSamples, (cfStats.sent || 3) + (ggStats.sent || 3));

  const conns = m.connections || [];
  const counts = {};
  for (const c of conns) {
    const p = c.Process || 'system';
    counts[p] = (counts[p] || 0) + 1;
  }
  let topProc = '';
  let topCnt = 0;
  for (const [k, v] of Object.entries(counts)) {
    if (v > topCnt) {
      topProc = k;
      topCnt = v;
    }
  }

  const tr = m.traffic || {};
  const snap = {
    status: m.status || 'Up',
    isWifi: m.isWifi ?? true,
    ip: m.ip || '',
    gateway: gwIp,
    ssid: m.ssid || '',
    band: m.band || '',
    channel: m.channel,
    signalPct: m.signalPct ?? -1,
    rssi: m.rssi,
    linkRx: m.linkRx || 0,
    vpn: m.vpn || '',
    gatewayStats: gwStats,
    internetStats: ispStats,
    dnsStats: {
      dnsOk,
      systemDns: sysDnsIps,
      sysDnsMs,
      fastDnsIp: '1.1.1.1',
      fastDnsMs: cfDnsMs,
    },
    channelStats: {
      neighborCount: chStats.neighborCount,
      overlappingCount: chStats.overlappingCount,
      rec24: chStats.rec24,
      rec5: chStats.rec5,
      free5: chStats.free5,
    },
    appStats: {
      rxBytesPerSec: tr.rxRate || 0,
      txBytesPerSec: tr.txRate || 0,
      topProcess: topProc,
      topCount: topCnt,
      totalConnections: conns.length,
    },
  };

  const diagnosis = classifyDoctor(snap);
  const result = { ...diagnosis, ts: Date.now(), telemetry: snap };
  doctorHistory.unshift({
    ts: result.ts,
    healthScore: result.healthScore,
    severity: result.severity,
    verdictCode: result.verdictCode,
    verdictParams: result.verdictParams,
    gwMs: gwStats.avgMs,
    ispMs: ispStats.avgMs,
    ispLoss: ispStats.lossPct,
  });
  if (doctorHistory.length > 25) doctorHistory.pop();
  result.history = doctorHistory.slice(0, 10);
  return result;
}

export function getDoctorHistory() {
  return doctorHistory.slice(0, 25);
}

// --------------------------------------------------------------------------- 2. ISP Evidence Report
export function saveIspProfile(payload) {
  if ('ispName' in payload) ispProfile.ispName = String(payload.ispName || '').trim().slice(0, 80);
  if ('planDown' in payload) {
    const v = Number(payload.planDown);
    if (Number.isFinite(v)) ispProfile.planDown = Math.max(1, Math.min(10000, Math.round(v)));
  }
  if ('planUp' in payload) {
    const v = Number(payload.planUp);
    if (Number.isFinite(v)) ispProfile.planUp = Math.max(1, Math.min(10000, Math.round(v)));
  }
  if ('customerId' in payload) ispProfile.customerId = String(payload.customerId || '').trim().slice(0, 60);
  if ('notes' in payload) ispProfile.notes = String(payload.notes || '').trim().slice(0, 400);
  return { ...ispProfile };
}

export function recordSpeedRun(speedRes) {
  if (!speedRes || !speedRes.ok) return;
  const ispInfo = speedRes.isp || {};
  speedHistory.unshift({
    ts: Date.now(),
    down: speedRes.down,
    up: speedRes.up,
    latency: speedRes.latency,
    isp: ispInfo.isp || '',
    publicIp: ispInfo.ip || '',
  });
  if (speedHistory.length > 100) speedHistory.pop();
}

export function buildIspReport(recorder, metrics, liveProbe = null) {
  const profile = { ...ispProfile };
  const nowMs = Date.now();
  const cutoff24h = nowMs - 24 * 3600 * 1000;
  const pts = recorder ? recorder.series(24) : [];
  const events = recorder ? recorder.recentEvents() : [];
  const events24h = events.filter((e) => (e.end || nowMs) >= cutoff24h);

  const totalPts = pts.length;
  const netOkPts = pts.filter((p) => p.length >= 6 && p[5] === 1).length;
  const uptimePct = totalPts ? Math.round((netOkPts * 10000) / totalPts) / 100 : 100.0;

  const gwPings = pts.filter((p) => p.length >= 3 && p[2] >= 0).map((p) => p[2]).sort((a, b) => a - b);
  const avgGwPing = gwPings.length ? Math.round((gwPings.reduce((a, b) => a + b, 0) / gwPings.length) * 10) / 10 : (metrics || {}).ping ?? null;
  const p95GwPing = gwPings.length ? gwPings[Math.min(gwPings.length - 1, Math.floor(gwPings.length * 0.95))] : avgGwPing;

  const ispOutages = [];
  const gwOutages = [];
  let ispDownSec = 0;
  let totalDownSec = 0;
  for (const ev of events24h) {
    const st = Math.max(cutoff24h, ev.start || nowMs);
    const en = ev.end || nowMs;
    const dur = Math.max(0, Math.round((en - st) / 1000));
    const item = { kind: ev.kind, start: ev.start, end: ev.end, durationSec: dur };
    totalDownSec += dur;
    if (ev.kind === 'internet') {
      ispOutages.push(item);
      ispDownSec += dur;
    } else if (ev.kind === 'gateway') {
      gwOutages.push(item);
    }
  }

  const downs = speedHistory.map((r) => r.down).filter((v) => typeof v === 'number').sort((a, b) => a - b);
  const ups = speedHistory.map((r) => r.up).filter((v) => typeof v === 'number').sort((a, b) => a - b);
  const planDown = Math.max(1, profile.planDown);
  const planUp = Math.max(1, profile.planUp);

  const median = (arr) => {
    if (!arr.length) return null;
    const mid = Math.floor(arr.length / 2);
    return arr.length % 2 ? arr[mid] : Math.round(((arr[mid - 1] + arr[mid]) / 2) * 10) / 10;
  };
  const medianDown = median(downs);
  const avgDown = downs.length ? Math.round((downs.reduce((a, b) => a + b, 0) / downs.length) * 10) / 10 : null;
  const minDown = downs.length ? Math.round(Math.min(...downs) * 10) / 10 : null;
  const medianUp = median(ups);

  const downPct = medianDown != null ? Math.round((medianDown * 1000) / planDown) / 10 : null;
  const upPct = medianUp != null ? Math.round((medianUp * 1000) / planUp) / 10 : null;

  const detectedIsp = (speedHistory.find((r) => r.isp) || {}).isp || '';
  const publicIp = (speedHistory.find((r) => r.publicIp) || {}).publicIp || '';
  if (!profile.ispName && detectedIsp) profile.ispName = detectedIsp;

  const localHealthy = avgGwPing != null && avgGwPing <= 18 && gwOutages.length === 0;
  const liveExtLoss = ((liveProbe || {}).internet || {}).lossPct || 0;

  let slaStatus = 'compliant';
  if ((downPct != null && downPct < 55) || ispOutages.length >= 2 || liveExtLoss >= 5) slaStatus = 'breach';
  else if ((downPct != null && downPct < 80) || ispOutages.length === 1 || uptimePct < 99) slaStatus = 'degraded';

  const m = metrics || {};
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const reportId = `ISP-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;

  return {
    ts: nowMs,
    reportId,
    profile,
    detectedIsp,
    publicIp,
    localNetwork: {
      ssid: m.ssid || '',
      band: m.band || '',
      signalPct: m.signalPct,
      rssi: m.rssi,
      linkRxMbps: m.linkRx,
      gatewayIp: m.gateway || '',
      avgRouterPingMs: avgGwPing,
      p95RouterPingMs: p95GwPing,
      localHealthy,
    },
    availability24h: {
      samples: totalPts,
      uptimePct,
      ispOutageCount: ispOutages.length,
      gatewayOutageCount: gwOutages.length,
      ispDowntimeSec: ispDownSec,
      totalDowntimeSec: totalDownSec,
      ispOutages: ispOutages.slice(0, 15),
      allEvents: events24h.slice(0, 20),
    },
    speedAudit: {
      runCount: speedHistory.length,
      medianDown,
      avgDown,
      minDown,
      medianUp,
      planDown,
      planUp,
      downDeliveryPct: downPct,
      upDeliveryPct: upPct,
      runs: speedHistory.slice(0, 15),
    },
    liveProbe,
    slaStatus,
  };
}

// --------------------------------------------------------------------------- 3. Floorplan Heatmap
function ccw(ax, ay, bx, by, cx, cy) {
  return (cy - ay) * (bx - ax) > (by - ay) * (cx - ax);
}

function segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
  if (Math.max(ax, bx) < Math.min(cx, dx) || Math.max(cx, dx) < Math.min(ax, bx)) return false;
  if (Math.max(ay, by) < Math.min(cy, dy) || Math.max(cy, dy) < Math.min(ay, by)) return false;
  return ccw(ax, ay, cx, cy, dx, dy) !== ccw(bx, by, cx, cy, dx, dy) && ccw(ax, ay, bx, by, cx, cy) !== ccw(ax, ay, bx, by, dx, dy);
}

function wallAttenuationBetween(ax, ay, bx, by, walls) {
  let loss = 0;
  for (const w of walls || []) {
    if (segmentsIntersect(ax, ay, bx, by, w.x1, w.y1, w.x2, w.y2)) {
      loss += WALL_LOSS_DB[w.material || 'drywall'] || 4.0;
    }
  }
  return loss;
}

function predictRssiFromSource(sx, sy, tx, ty, walls, pxPerMeter = 48.0, txRefDbm = -36.0) {
  const distPx = Math.hypot(tx - sx, ty - sy);
  const distM = Math.max(0.6, distPx / pxPerMeter);
  const freeLoss = 20.0 * Math.log10(distM) * 1.35;
  const wLoss = wallAttenuationBetween(sx, sy, tx, ty, walls);
  return Math.round(Math.max(-95.0, Math.min(-30.0, txRefDbm - freeLoss - wLoss)) * 10) / 10;
}

function estimateFieldRssi(x, y, points, router, walls) {
  if (!points.length && !router) return -65.0;
  if (!points.length && router) return predictRssiFromSource(router.x, router.y, x, y, walls);
  let num = 0;
  let den = 0;
  for (const p of points) {
    const d = Math.hypot(x - p.x, y - p.y);
    if (d < 6.0) return Number(p.rssi);
    const crossLoss = wallAttenuationBetween(p.x, p.y, x, y, walls);
    const effD = d + crossLoss * 18.0;
    const w = 1.0 / Math.pow(effD / 55.0, 2.1);
    num += w * (Number(p.rssi) - crossLoss * 0.45);
    den += w;
  }
  if (router) {
    num += 0.18 * predictRssiFromSource(router.x, router.y, x, y, walls);
    den += 0.18;
  }
  return Math.round(Math.max(-95.0, Math.min(-30.0, num / den)) * 10) / 10;
}

export function analyzeHeatmap(state) {
  const w = Math.max(300, Math.round(state.width || 900));
  const h = Math.max(240, Math.round(state.height || 520));
  const rooms = state.rooms || [];
  const walls = state.walls || [];
  const points = state.points || [];
  const router = state.router;

  let minX = 60, minY = 60, maxX = w - 60, maxY = h - 60;
  if (rooms.length) {
    minX = Math.max(20, Math.min(...rooms.map((r) => Math.round(r.x))));
    minY = Math.max(20, Math.min(...rooms.map((r) => Math.round(r.y))));
    maxX = Math.min(w - 20, Math.max(...rooms.map((r) => Math.round(r.x + r.w))));
    maxY = Math.min(h - 20, Math.max(...rooms.map((r) => Math.round(r.y + r.h))));
  } else if (points.length) {
    minX = Math.max(30, Math.min(...points.map((p) => Math.round(p.x))) - 60);
    minY = Math.max(30, Math.min(...points.map((p) => Math.round(p.y))) - 60);
    maxX = Math.min(w - 30, Math.max(...points.map((p) => Math.round(p.x))) + 60);
    maxY = Math.min(h - 30, Math.max(...points.map((p) => Math.round(p.y))) + 60);
  }
  if (maxX <= minX + 40) { minX = 50; maxX = w - 50; }
  if (maxY <= minY + 40) { minY = 50; maxY = h - 50; }

  const cols = 16, rows = 10;
  const stepX = (maxX - minX) / cols;
  const stepY = (maxY - minY) / rows;
  const sampleCells = [];
  for (let gy = 0; gy < rows; gy++) {
    const cy = Math.round(minY + (gy + 0.5) * stepY);
    for (let gx = 0; gx < cols; gx++) {
      const cx = Math.round(minX + (gx + 0.5) * stepX);
      if (rooms.length) {
        const inside = rooms.some((r) => cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h);
        if (!inside) continue;
      }
      sampleCells.push([cx, cy, estimateFieldRssi(cx, cy, points, router, walls)]);
    }
  }
  if (!sampleCells.length) sampleCells.push([Math.floor(w / 2), Math.floor(h / 2), -60.0]);

  const rssis = sampleCells.map((c) => c[2]);
  const total = rssis.length;
  const good = rssis.filter((v) => v >= -67.0).length;
  const fair = rssis.filter((v) => v >= -75.0 && v < -67.0).length;
  const dead = rssis.filter((v) => v < -75.0).length;
  const deadPct = Math.round((dead * 1000) / total) / 10;
  const weakestPt = points.length ? points.reduce((a, b) => ((b.rssi ?? 0) < (a.rssi ?? 0) ? b : a)) : null;

  const candCoords = sampleCells.filter((_, idx) => idx % 2 === 0).map((c) => [c[0], c[1]]);
  if (!candCoords.length) candCoords.push([Math.floor(w / 2), Math.floor(h / 2)]);
  const evalTargets = sampleCells.map((c) => [c[0], c[1]]);

  let bestRouter = null;
  let bestRouterScore = -1e9;
  for (const [rx, ry] of candCoords) {
    const sim = evalTargets.map(([tx, ty]) => predictRssiFromSource(rx, ry, tx, ty, walls));
    const simAvg = sim.reduce((a, b) => a + b, 0) / sim.length;
    const simMin = Math.min(...sim);
    const simDead = sim.filter((v) => v < -75.0).length;
    const score = simAvg + simMin * 0.55 - simDead * 1.5;
    if (score > bestRouterScore) {
      bestRouterScore = score;
      bestRouter = {
        x: rx,
        y: ry,
        expectedAvgRssi: Math.round(simAvg * 10) / 10,
        expectedDeadZonePct: Math.round((simDead * 1000) / sim.length) / 10,
      };
    }
  }

  let optRepeater = null;
  const activeRouter = router || bestRouter;
  const deadCells = sampleCells.filter((c) => c[2] < -73.0);
  if (activeRouter && (deadCells.length || (weakestPt && (weakestPt.rssi ?? 0) < -72))) {
    let bestRepScore = -1e9;
    for (const [mx, my] of candCoords) {
      const backhaul = predictRssiFromSource(activeRouter.x, activeRouter.y, mx, my, walls);
      if (backhaul < -69.0 || Math.hypot(mx - activeRouter.x, my - activeRouter.y) < 75) continue;
      const combined = evalTargets.map(([tx, ty]) =>
        Math.max(
          estimateFieldRssi(tx, ty, points, activeRouter, walls),
          predictRssiFromSource(mx, my, tx, ty, walls, 48.0, -39.0),
        ),
      );
      const newDead = combined.filter((v) => v < -75.0).length;
      const score = combined.reduce((a, b) => a + b, 0) / combined.length - newDead * 2.0 + (backhaul + 70) * 0.25;
      if (score > bestRepScore) {
        bestRepScore = score;
        optRepeater = {
          x: mx,
          y: my,
          backhaulRssi: backhaul,
          newDeadZonePct: Math.round((newDead * 1000) / combined.length) / 10,
        };
      }
    }
  }

  return {
    stats: {
      pointCount: points.length,
      avgRssi: Math.round((rssis.reduce((a, b) => a + b, 0) / total) * 10) / 10,
      minRssi: Math.round(Math.min(...rssis) * 10) / 10,
      maxRssi: Math.round(Math.max(...rssis) * 10) / 10,
      goodCoveragePct: Math.round((good * 1000) / total) / 10,
      fairCoveragePct: Math.round((fair * 1000) / total) / 10,
      deadZonePct: deadPct,
      weakestPoint: weakestPt,
    },
    optimalRouter: bestRouter,
    optimalRepeater: optRepeater,
    config: {
      pxPerMeter: 48.0,
      txRefDbm: -36.0,
      wallLoss: WALL_LOSS_DB,
    },
  };
}

export function loadHeatmap() {
  return { heatmap: structuredClone(heatmapState), analysis: analyzeHeatmap(heatmapState) };
}

export function saveHeatmap(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('Invalid heatmap payload');
  const cur = structuredClone(heatmapState);
  for (const dim of ['width', 'height']) {
    if (dim in payload) cur[dim] = Math.max(240, Math.min(2000, Math.round(Number(payload[dim]) || cur[dim])));
  }
  if (Array.isArray(payload.rooms)) {
    cur.rooms = payload.rooms.slice(0, 30).map((r, idx) => ({
      id: String(r.id || `r${idx + 1}`).slice(0, 24),
      name: String(r.name || `Room ${idx + 1}`).slice(0, 40),
      x: Math.round(Number(r.x || 0) * 10) / 10,
      y: Math.round(Number(r.y || 0) * 10) / 10,
      w: Math.max(20, Math.round(Number(r.w || 100) * 10) / 10),
      h: Math.max(20, Math.round(Number(r.h || 100) * 10) / 10),
    }));
  }
  if (Array.isArray(payload.walls)) {
    cur.walls = payload.walls.slice(0, 80).map((w, idx) => ({
      id: String(w.id || `w${idx + 1}`).slice(0, 24),
      x1: Math.round(Number(w.x1 || 0) * 10) / 10,
      y1: Math.round(Number(w.y1 || 0) * 10) / 10,
      x2: Math.round(Number(w.x2 || 0) * 10) / 10,
      y2: Math.round(Number(w.y2 || 0) * 10) / 10,
      material: w.material in WALL_LOSS_DB ? w.material : 'drywall',
    }));
  }
  if ('router' in payload) {
    if (payload.router && typeof payload.router === 'object' && 'x' in payload.router && 'y' in payload.router) {
      cur.router = { x: Math.round(Number(payload.router.x) * 10) / 10, y: Math.round(Number(payload.router.y) * 10) / 10 };
    } else if (payload.router === null) {
      cur.router = null;
    }
  }
  if (Array.isArray(payload.points)) {
    cur.points = payload.points.slice(0, 150).map((p, idx) => ({
      id: String(p.id || `p${idx + 1}`).slice(0, 28),
      x: Math.round(Number(p.x || 0) * 10) / 10,
      y: Math.round(Number(p.y || 0) * 10) / 10,
      label: String(p.label || '').slice(0, 36),
      rssi: Math.round(Number(p.rssi ?? -65)),
      signalPct: Math.round(Number(p.signalPct ?? 70)),
      ping: p.ping ?? null,
      linkMbps: p.linkMbps ?? 0,
      ts: Number(p.ts || Date.now()),
    }));
  }
  if ('bgImage' in payload) {
    const bg = String(payload.bgImage || '');
    if (bg && !/^data:image\/(png|jpeg|jpg|webp);base64,/i.test(bg)) {
      throw new Error('Only PNG, JPEG, or WebP floorplan images are allowed');
    }
    if (bg.length <= 2_600_000) {
      cur.bgImage = bg;
    }
  }
  heatmapState = cur;
  return { ok: true, heatmap: structuredClone(cur), analysis: analyzeHeatmap(cur) };
}

// --------------------------------------------------------------------------- 4. Guest Wi-Fi QR Studio
function escapeWifiField(val) {
  return String(val || '').replace(/[\\;,"\:]/g, (c) => `\\${c}`);
}

export function wifiQrPayload(ssid, password = '', auth = 'WPA', hidden = false) {
  const authU = String(auth || 'WPA').toUpperCase().trim();
  let authNorm = 'WPA';
  if (['OPEN', 'NONE', 'NOPASS', ''].includes(authU)) authNorm = 'nopass';
  else if (authU.includes('WEP')) authNorm = 'WEP';

  const parts = [`WIFI:T:${authNorm};S:${escapeWifiField(ssid)};`];
  if (authNorm !== 'nopass' && password) parts.push(`P:${escapeWifiField(password)};`);
  if (hidden) parts.push('H:true;');
  parts.push(';');
  return parts.join('');
}

export async function getWifiCredentials(currentSsid = '') {
  const ssid = String(currentSsid || '').trim();
  if (!ssid) {
    return { ok: false, ssid: '', auth: 'WPA', password: '', hasPassword: false };
  }
  let auth = 'WPA';
  let password = '';
  if (process.platform === 'win32') {
    const out = await runCmd('netsh', ['wlan', 'show', 'profile', `name=${ssid}`, 'key=clear'], 3000);
    const mKey = out.match(/(?:Key Content|Contenu de la cl[eé]|Schl[uü]sselinhalt|Contenido de la clave|Вміст ключа|გასაღების შიგთავსი)\s*:\s*(.+)/i);
    if (mKey) password = mKey[1].trim();
    if (!password && /(?:Authentication|Автентифікація|ავთენტიფიკაცია)\s*:\s*(?:Open|Відкрита|ღია)/i.test(out)) {
      auth = 'nopass';
    }
  } else {
    const out = await runCmd('nmcli', ['-s', '-g', '802-11-wireless-security.psk', 'connection', 'show', ssid], 3000);
    const line = out.trim().split(/\r?\n/)[0] || '';
    if (line && line !== '--') password = line.trim();
  }
  return {
    ok: true,
    ssid,
    auth,
    password,
    hasPassword: Boolean(password),
  };
}

export function generateWifiQr(ssid, password = '', auth = 'WPA', hidden = false) {
  const ssidClean = String(ssid || '').trim();
  if (!ssidClean) throw new Error('SSID is required');
  if (ssidClean.length > 64 || String(password || '').length > 128) {
    throw new Error('SSID or password exceeds maximum length');
  }
  const payload = wifiQrPayload(ssidClean, password, auth, Boolean(hidden));
  const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
  const size = qr.modules.size;
  const matrix = [];
  for (let r = 0; r < size; r++) {
    const row = [];
    for (let c = 0; c < size; c++) {
      row.push(Boolean(qr.modules.get(r, c)));
    }
    matrix.push(row);
  }
  const border = 4;
  const dim = size + border * 2;
  const pathD = [];
  for (let r = 0; r < size; r++) {
    const y = r + border;
    let c = 0;
    while (c < size) {
      if (matrix[r][c]) {
        const start = c;
        while (c < size && matrix[r][c]) c++;
        pathD.push(`M${start + border},${y}h${c - start}v1h-${c - start}z`);
      } else {
        c++;
      }
    }
  }
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges" stroke="none">`,
    `<rect width="${dim}" height="${dim}" fill="#ffffff"/>`,
    pathD.length ? `<path d="${pathD.join('')}" fill="#111827"/>` : '',
    '</svg>',
  ].join('');

  const normAuth = ['nopass', 'open', 'none'].includes(String(auth || '').toLowerCase())
    ? 'nopass'
    : String(auth || '').toUpperCase() === 'WEP'
      ? 'WEP'
      : 'WPA';

  return {
    ok: true,
    ssid: ssidClean,
    auth: normAuth,
    hidden: Boolean(hidden),
    payload,
    size,
    matrix,
    svg,
  };
}

// --------------------------------------------------------------------------- 5. Gaming & Video-Call Stability
export const GAMING_TARGETS = [
  { id: 'eu_frankfurt', name: 'EU Central (Frankfurt)', games: 'CS2 · Valorant · AWS', host: 'dynamodb.eu-central-1.amazonaws.com', port: 443 },
  { id: 'eu_warsaw', name: 'EU Central-2 (Zurich / East)', games: 'EA FC · Cloud EU', host: 'dynamodb.eu-central-2.amazonaws.com', port: 443 },
  { id: 'eu_stockholm', name: 'EU North (Stockholm)', games: 'CS2 · Dota 2 · Valve', host: 'dynamodb.eu-north-1.amazonaws.com', port: 443 },
  { id: 'eu_london', name: 'EU West (London)', games: 'LoL · Apex · Warzone', host: 'dynamodb.eu-west-2.amazonaws.com', port: 443 },
  { id: 'eu_paris', name: 'EU West (Paris)', games: 'Ubisoft · Fortnite EU', host: 'dynamodb.eu-west-3.amazonaws.com', port: 443 },
  { id: 'cloudflare_edge', name: 'Cloudflare Edge', games: 'GeForce NOW · Anti-DDoS', host: '1.1.1.1', port: 443 },
  { id: 'google_meet', name: 'Google Meet / YouTube', games: 'Meet · Workspace · Cloud', host: '8.8.8.8', port: 443 },
  { id: 'discord_voice', name: 'Discord / Voice Edge', games: 'Discord Voice & Stream', host: 'discord.com', port: 443 },
];

export function evaluateReadiness(avgMs, jitterMs, lossPct) {
  if (avgMs == null || lossPct >= 50) {
    return {
      fps: { status: 'poor', score: 0 },
      moba: { status: 'poor', score: 0 },
      cloud: { status: 'poor', score: 0 },
      calls: { status: 'poor', score: 0 },
    };
  }
  const gradeProfile = (maxOptMs, maxGoodMs, maxOptJit, maxGoodJit, maxGoodLoss) => {
    if (avgMs <= maxOptMs && jitterMs <= maxOptJit && lossPct === 0) return { status: 'optimal', score: 96 };
    if (avgMs <= maxGoodMs && jitterMs <= maxGoodJit && lossPct <= maxGoodLoss) return { status: 'good', score: 80 };
    if (avgMs <= maxGoodMs * 1.55 && jitterMs <= maxGoodJit * 1.8 && lossPct <= Math.max(2.5, maxGoodLoss * 2)) {
      return { status: 'playable', score: 56 };
    }
    return { status: 'poor', score: 25 };
  };
  return {
    fps: gradeProfile(45, 72, 8, 15, 0.0),
    moba: gradeProfile(65, 95, 12, 22, 1.0),
    cloud: gradeProfile(40, 68, 8, 14, 0.5),
    calls: gradeProfile(90, 145, 20, 35, 2.0),
  };
}

export async function probeLiveJitter(gateway) {
  const [ext0, gw] = await Promise.all([
    probeHostSeries('1.1.1.1', 443, 4, 0.9, 0.03),
    probeGatewaySeries(gateway, 2),
  ]);
  const ext = ext0.received === 0 ? await probeHostSeries('8.8.8.8', 443, 4, 0.9, 0.03) : ext0;
  const spikes = (ext.samples || []).filter((s) => s > 100.0).length;
  return {
    ts: Date.now(),
    internet: ext,
    routerMs: gw.avgMs,
    spikes,
    readiness: evaluateReadiness(ext.avgMs, ext.jitterMs || 0, ext.lossPct ?? 100),
  };
}

export async function probeGamingRegions() {
  const rows = await Promise.all(
    GAMING_TARGETS.map(async (t) => {
      const st = await probeHostSeries(t.host, t.port, 3, 1.1, 0.02);
      let tier = 'poor';
      if (st.avgMs != null) {
        if (st.avgMs <= 50 && (st.jitterMs || 0) <= 10) tier = 'optimal';
        else if (st.avgMs <= 85) tier = 'good';
        else if (st.avgMs <= 135) tier = 'playable';
      }
      return { ...t, ...st, tier };
    }),
  );
  rows.sort((a, b) => {
    if ((a.avgMs == null) !== (b.avgMs == null)) return a.avgMs == null ? 1 : -1;
    return (a.avgMs ?? 99999) - (b.avgMs ?? 99999);
  });
  return { ts: Date.now(), best: rows.find((r) => r.avgMs != null) || null, regions: rows };
}

export function gradeBufferbloat(idleMs, downLoadedMs, upLoadedMs) {
  if (idleMs == null) return { grade: 'F', deltaDownMs: null, deltaUpMs: null, maxDeltaMs: null };
  const dDown = Math.round(Math.max(0, (downLoadedMs ?? idleMs) - idleMs) * 10) / 10;
  const dUp = Math.round(Math.max(0, (upLoadedMs ?? idleMs) - idleMs) * 10) / 10;
  const peak = Math.max(dDown, dUp);
  let grade = 'F';
  if (peak <= 5) grade = 'A+';
  else if (peak <= 15) grade = 'A';
  else if (peak <= 30) grade = 'B';
  else if (peak <= 60) grade = 'C';
  else if (peak <= 150) grade = 'D';
  return { grade, deltaDownMs: dDown, deltaUpMs: dUp, maxDeltaMs: peak };
}

export async function runBufferbloatTest(downloadSources, uploadTargets) {
  let idleStats = await probeHostSeries('1.1.1.1', 443, 5, 1.0, 0.04);
  if (idleStats.avgMs == null) idleStats = await probeHostSeries('8.8.8.8', 443, 5, 1.0, 0.04);
  const idleMs = idleStats.avgMs;
  if (idleMs == null) return { ok: false, error: 'offline' };

  // Multi-stream download saturation (up to 3 concurrent sources)
  const dlCtrl = new AbortController();
  let dlBytes = 0;
  const dlT0 = performance.now();
  const dlUrls = (downloadSources || []).slice(0, 3).map((x) => x[1]).filter(Boolean);
  const dlPromises = dlUrls.map(async (url) => {
    try {
      const resp = await fetch(url, { signal: dlCtrl.signal });
      if (!resp.body) return;
      const reader = resp.body.getReader();
      while (!dlCtrl.signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        dlBytes += value.byteLength;
      }
    } catch {
      // ignore
    }
  });
  await new Promise((r) => setTimeout(r, 350));
  const downPing = await probeHostSeries('1.1.1.1', 443, 5, 1.1, 0.1);
  dlCtrl.abort();
  await Promise.allSettled(dlPromises);
  const dlElapsed = Math.max(0.1, (performance.now() - dlT0) / 1000);
  const downMbps = dlBytes > 50_000 ? Math.round((dlBytes * 8) / dlElapsed / 1e5) / 10 : null;

  // Multi-stream upload saturation (up to 2 concurrent streams)
  const ulCtrl = new AbortController();
  let ulBytes = 0;
  const ulT0 = performance.now();
  let ulUrls = (uploadTargets || []).slice(0, 2).map((x) => x[1]).filter(Boolean);
  if (ulUrls.length === 1) ulUrls = [ulUrls[0], ulUrls[0]];
  let ulPromises = [];
  if (ulUrls.length) {
    const payload = Buffer.alloc(1_500_000, 0x61);
    ulPromises = ulUrls.map(async (url) => {
      try {
        await fetch(url, { method: 'POST', body: payload, signal: ulCtrl.signal });
        ulBytes += payload.byteLength;
      } catch {
        // ignore
      }
    });
    await new Promise((r) => setTimeout(r, 250));
  }
  const upPing = await probeHostSeries('1.1.1.1', 443, 5, 1.1, 0.1);
  ulCtrl.abort();
  await Promise.allSettled(ulPromises);
  const ulElapsed = Math.max(0.1, (performance.now() - ulT0) / 1000);
  const upMbps = ulBytes > 50_000 ? Math.round((ulBytes * 8) / ulElapsed / 1e5) / 10 : null;

  const downLoadedMs = downPing.avgMs ?? idleMs;
  const upLoadedMs = upPing.avgMs ?? idleMs;
  const grading = gradeBufferbloat(idleMs, downLoadedMs, upLoadedMs);

  return {
    ok: true,
    ts: Date.now(),
    idleMs,
    idleJitterMs: idleStats.jitterMs || 0,
    downLoadedMs,
    downJitterMs: downPing.jitterMs || 0,
    upLoadedMs,
    upJitterMs: upPing.jitterMs || 0,
    downMbps,
    upMbps,
    ...grading,
  };
}

// --------------------------------------------------------------------------- 7. Hidden Camera & Spy Device Hunter
const CAMERA_PORTS = new Set([554, 8554, 37777, 37778, 34567, 8000, 8899, 1935, 8080, 8081, 81]);
const HIGH_CONF_CAMERA_PORTS = new Set([554, 8554, 37777, 37778, 34567, 8000, 8899, 1935]);
const DEDICATED_CAM_VENDORS = ['hikvision', 'dahua', 'reolink', 'ezviz', 'foscam', 'amcrest', 'wyze', 'axis', 'vivotek', 'hanwha', 'uniview', 'arlo', 'ring', 'eufy', 'blink', 'lorex', 'swann', 'annke', 'imou', 'yi technology', 'ants', 'vstarcam'];
const IOT_SUSPECT_VENDORS = ['espressif', 'tuya', 'hangzhou', 'shenzhen', 'shelly', 'sonoff', 'ewelink', 'beken', 'realtek semiconductor', 'broadlink', 'tp-link'];
const CAMERA_KEYWORDS = ['ipcam', 'ip-cam', 'camera', 'webcam', 'netcam', 'hikvision', 'dahua', 'reolink', 'ezviz', 'foscam', 'amcrest', 'wyze', 'tapo', 'onvif', 'rtsp', 'nvr', 'dvr', 'mjpg', 'mjpeg', 'baby monitor', 'doorbell', 'spy', 'arlo'];
const SPY_AP_PREFIXES = ['v380', 'lookcam', 'hdwificam', 'ipc-', 'ipcam', 'ycc365', 'bhc-', 'dg-', 'mv-', 'hi3518', 'wifi-cam', 'minicam', 'fhd-', 'ezviz', 'tapo_cam'];

function classifyCameraCandidate(dev) {
  const ports = [...new Set(dev.ports || [])].sort((a, b) => a - b);
  const vendor = (dev.vendor || '').toLowerCase();
  const name = (dev.name || '').toLowerCase();
  const kind = (dev.kind || '').toLowerCase();

  const evidence = [];
  let score = 0;
  const highPorts = ports.filter((p) => HIGH_CONF_CAMERA_PORTS.has(p));
  if (highPorts.length) {
    score += 45;
    evidence.push('cam_stream_port');
  }
  if (DEDICATED_CAM_VENDORS.some((v) => vendor.includes(v))) {
    score += 40;
    evidence.push('cam_vendor');
  }
  if (kind === 'camera' || CAMERA_KEYWORDS.some((kw) => name.includes(kw))) {
    score += 30;
    evidence.push('cam_name_or_kind');
  }
  const isIotChip = IOT_SUSPECT_VENDORS.some((v) => vendor.includes(v));
  if (isIotChip && !evidence.length) {
    score += 18;
    evidence.push('iot_pinhole_chip');
  }
  if (score <= 0) return null;

  const risk = score >= 55 || highPorts.length ? 'high' : score >= 30 ? 'medium' : 'low';
  const adminPort = [80, 8080, 8081, 81, 443].find((p) => ports.includes(p));
  return {
    ip: dev.ip || '',
    mac: dev.mac || '',
    name: dev.name || dev.vendor || dev.ip || '',
    vendor: dev.vendor || '',
    kind: dev.kind || 'unknown',
    risk,
    score: Math.min(100, score),
    ports,
    cameraPorts: ports.filter((p) => CAMERA_PORTS.has(p)),
    evidence,
    rtspStatus: '',
    httpTitle: '',
    onvif: false,
    adminUrl: adminPort && dev.ip ? `http://${dev.ip}:${adminPort}` : '',
  };
}

function classifyRadioCamera(net, vendor = '') {
  if (net.isOurs) return null;
  const ssid = (net.ssid || '').trim();
  const ssidL = ssid.toLowerCase();
  const bssid = (net.bssid || '').toUpperCase();
  const vendL = (vendor || '').toLowerCase();
  const sig = Number(net.signal || 0);
  const rssi = sig > 0 ? Math.round(sig / 2.0 - 100.0) : -90;

  const evidence = [];
  let score = 0;
  if (ssidL && SPY_AP_PREFIXES.some((p) => ssidL.startsWith(p) || ssidL.includes(p))) {
    score += 65;
    evidence.push('spy_ap_ssid');
  }
  if (vendL && DEDICATED_CAM_VENDORS.some((v) => vendL.includes(v))) {
    score += 50;
    evidence.push('cam_vendor');
  } else if (vendL && IOT_SUSPECT_VENDORS.some((v) => vendL.includes(v)) && sig >= 60) {
    score += 24;
    evidence.push('iot_pinhole_chip');
  }
  if (!ssid && sig >= 72) {
    score += 36;
    evidence.push('hidden_close_ap');
  }
  if (score <= 0) return null;

  let proximity = 'nearby';
  if (sig >= 82) { proximity = 'in_room'; score += 15; }
  else if (sig >= 68) { proximity = 'very_close'; score += 8; }

  const risk = score >= 55 ? 'high' : score >= 32 ? 'medium' : 'low';
  return {
    ssid,
    bssid,
    vendor,
    signal: sig,
    rssi,
    channel: net.channel || 0,
    proximity,
    risk,
    score: Math.min(100, score),
    evidence,
  };
}

async function onvifWsDiscover(timeoutMs = 1200) {
  const probeId = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const msg = Buffer.from(
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" ' +
    'xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" ' +
    'xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" ' +
    'xmlns:dn="http://www.onvif.org/ver10/network/wsdl">' +
    `<e:Header><w:MessageID>uuid:${probeId}</w:MessageID>` +
    '<w:To e:mustUnderstand="true">urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>' +
    '<w:Action a:mustUnderstand="true" xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing">' +
    'http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header>' +
    '<e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body></e:Envelope>',
    'utf-8',
  );
  const found = new Set();
  const sock = dgram.createSocket('udp4');
  await new Promise((resolve) => {
    const timer = setTimeout(() => { try { sock.close(); } catch { /* ignore */ } resolve(); }, timeoutMs);
    sock.on('message', (_buf, rinfo) => found.add(rinfo.address));
    sock.on('error', () => { clearTimeout(timer); try { sock.close(); } catch { /* ignore */ } resolve(); });
    sock.bind(() => sock.send(msg, 3702, '239.255.255.250', () => {}));
  });
  return found;
}

const TRACKER_BLE_KEYWORDS = ['airtag', 'findmy', 'tile', 'smarttag', 'chipolo', 'nut', 'itag'];

async function scanBleDevices() {
  const devices = [];
  if (process.platform === 'win32') {
    const psScript =
      "$ErrorActionPreference='Stop';" +
      "Add-Type -AssemblyName System.Runtime.WindowsRuntime;" +
      "$w=[Windows.Devices.Bluetooth.Advertisement.BluetoothLEAdvertisementWatcher,Windows.Devices.Bluetooth,ContentType=WindowsRuntime]::new();" +
      "$list=New-Object System.Collections.Concurrent.ConcurrentDictionary[string,object];" +
      "$h=$w.add_Received({param($s,$a);$m=('{0:X12}' -f $a.BluetoothAddress) -replace '..(?!$)','$0:';" +
      "$n=$a.Advertisement.LocalName;$list[$m]=[pscustomobject]@{mac=$m;name=$n;rssi=$a.RawSignalStrengthInDBm}|Out-Null});" +
      "$w.Start();Start-Sleep -Milliseconds 1800;$w.Stop();" +
      "$list.Values|ConvertTo-Json -Compress";
    const enc = Buffer.from(psScript, 'utf16le').toString('base64');
    const txt = (await runCmd('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', enc], 6000)).trim();
    if (txt) {
      try {
        let parsed = JSON.parse(txt);
        if (!Array.isArray(parsed)) parsed = [parsed];
        for (const item of parsed) {
          const mac = String(item.mac || '').toUpperCase();
          const name = String(item.name || '');
          const rssi = item.rssi ?? null;
          const vend = vendorOf(mac);
          const low = `${name} ${vend}`.toLowerCase();
          const isCamOrTrk = [...TRACKER_BLE_KEYWORDS, ...CAMERA_KEYWORDS, ...DEDICATED_CAM_VENDORS].some((k) => low.includes(k));
          const risk = isCamOrTrk ? 'high' : (rssi !== null && rssi >= -55 ? 'low' : 'safe');
          devices.push({ mac, name, vendor: vend, rssi, risk, evidence: isCamOrTrk ? ['ble_cam_or_tracker'] : (risk === 'low' ? ['ble_very_close'] : []) });
        }
        return { ok: true, source: 'winrt_watcher', devices, totalCount: devices.length, suspiciousCount: devices.filter((d) => d.risk !== 'safe').length };
      } catch {
        // ignore parse failure
      }
    }
    return { ok: false, source: 'winrt_unavailable', devices: [], totalCount: 0, suspiciousCount: 0 };
  }

  if (process.platform === 'linux') {
    const showOut = await runCmd('bluetoothctl', ['show'], 2000);
    if (!showOut || !/Powered:\s*yes/i.test(showOut)) {
      return { ok: false, source: 'bluez_unavailable', devices: [], totalCount: 0, suspiciousCount: 0 };
    }
    await runCmd('bluetoothctl', ['--timeout', '2', 'scan', 'on'], 3200);
    const out = await runCmd('bluetoothctl', ['devices'], 2500);
    const raw = [];
    for (const line of out.split(/\r?\n/)) {
      const m = line.trim().match(/^Device\s+([0-9A-Fa-f:]{17})\s*(.*)$/);
      if (m) raw.push([m[1].toUpperCase(), (m[2] || '').trim()]);
    }
    for (const [mac, initName] of raw.slice(0, 15)) {
      const infoTxt = await runCmd('bluetoothctl', ['info', mac], 1500);
      let name = initName;
      const mName = infoTxt.match(/^\s*(?:Name|Alias):\s*(.+)$/m);
      if (mName && (!name || name.replace(/-/g, ':') === mac)) name = mName[1].trim();
      const mRssi = infoTxt.match(/^\s*RSSI:\s*(?:0x[0-9a-fA-F]+\s*\()?(-?\d+)\)?/m);
      const rssi = mRssi ? Number.parseInt(mRssi[1], 10) : null;
      const vend = vendorOf(mac);
      const low = `${name} ${vend} ${infoTxt}`.toLowerCase();
      const isCamOrTrk = [...TRACKER_BLE_KEYWORDS, ...CAMERA_KEYWORDS, ...DEDICATED_CAM_VENDORS].some((k) => low.includes(k));
      const risk = isCamOrTrk ? 'high' : (rssi !== null && rssi >= -55 ? 'low' : 'safe');
      devices.push({
        mac,
        name,
        vendor: vend,
        rssi,
        risk,
        evidence: isCamOrTrk ? ['ble_cam_or_tracker'] : (risk === 'low' ? ['ble_very_close'] : []),
      });
    }
    return { ok: true, source: 'bluez_active_scan', devices, totalCount: devices.length, suspiciousCount: devices.filter((d) => d.risk !== 'safe').length };
  }
  return { ok: false, source: 'ble_unavailable', devices: [], totalCount: 0, suspiciousCount: 0 };
}

export async function scanHiddenCameras(devRes, metrics) {
  const started = Date.now();
  const m = metrics || {};
  const devices = (devRes && devRes.devices) || [];
  const targets = devices.filter((d) => d.role !== 'self' && d.role !== 'router' && d.ip);
  const onvifIps = await onvifWsDiscover(1100);

  const candidates = [];
  const safeDevices = [];
  for (const d of targets) {
    const cand = classifyCameraCandidate(d);
    if (cand) {
      if (onvifIps.has(cand.ip)) {
        cand.onvif = true;
        if (!cand.evidence.includes('onvif_confirmed')) cand.evidence.unshift('onvif_confirmed');
        cand.risk = 'high';
        cand.score = Math.min(100, cand.score + 35);
      }
      candidates.push(cand);
    } else if (onvifIps.has(d.ip)) {
      candidates.push({
        ip: d.ip,
        mac: d.mac || '',
        name: d.name || d.vendor || d.ip,
        vendor: d.vendor || '',
        kind: d.kind || 'camera',
        risk: 'high',
        score: 75,
        ports: d.ports || [],
        cameraPorts: (d.ports || []).filter((p) => CAMERA_PORTS.has(p)),
        evidence: ['onvif_confirmed'],
        rtspStatus: '',
        httpTitle: '',
        onvif: true,
        adminUrl: '',
      });
    } else {
      safeDevices.push({
        ip: d.ip || '',
        mac: d.mac || '',
        name: d.name || d.vendor || d.ip || '',
        vendor: d.vendor || '',
        kind: d.kind || 'unknown',
      });
    }
  }

  const order = { high: 0, medium: 1, low: 2 };
  candidates.sort((a, b) => (order[a.risk] ?? 3) - (order[b.risk] ?? 3) || b.score - a.score);

  const radioRes = await scanWifiNetworks(m.ssid || '', m.bssid || '', m.channel || null, m.iface || '');
  const radioCandidates = [];
  const trackableAps = [];
  for (const net of radioRes.networks || []) {
    const bssid = (net.bssid || '').toUpperCase();
    const vend = bssid ? vendorOf(bssid) : '';
    if (!net.isOurs && bssid) {
      trackableAps.push({
        ssid: net.ssid || '',
        bssid,
        signal: net.signal || 0,
        channel: net.channel || 0,
        vendor: vend,
      });
    }
    const rc = classifyRadioCamera(net, vend);
    if (rc) radioCandidates.push(rc);
  }
  radioCandidates.sort((a, b) => (order[a.risk] ?? 3) - (order[b.risk] ?? 3) || b.score - a.score);

  const bleRes = await scanBleDevices();

  const highCnt = candidates.filter((c) => c.risk === 'high').length + radioCandidates.filter((c) => c.risk === 'high').length;
  const medCnt = candidates.filter((c) => c.risk === 'medium').length + radioCandidates.filter((c) => c.risk === 'medium').length;
  const lowCnt = candidates.filter((c) => c.risk === 'low').length + radioCandidates.filter((c) => c.risk === 'low').length;

  let riskLevel = 'clear';
  if (highCnt > 0 || medCnt > 0) riskLevel = 'alert';
  else if (lowCnt > 0) riskLevel = 'caution';

  return {
    ok: true,
    ts: Date.now(),
    seconds: Math.max(0.2, Math.round((Date.now() - started) / 100) / 10),
    subnet: (devRes && devRes.subnet) || '',
    riskLevel,
    highCount: highCnt,
    mediumCount: medCnt,
    lowCount: lowCnt,
    onvifCount: onvifIps.size,
    totalScanned: devices.length,
    candidates,
    safeDevices,
    radioCandidates,
    radioScannedCount: (radioRes.networks || []).length,
    trackableAps: trackableAps.slice(0, 20),
    ble: bleRes,
  };
}

export async function trackWifiBssid(targetBssid, metrics) {
  const tb = String(targetBssid || '').trim().toUpperCase();
  if (!tb) return { ok: false, found: false, error: 'missing_bssid' };
  const m = metrics || {};
  const res = await scanWifiNetworks(m.ssid || '', m.bssid || '', m.channel || null, m.iface || '');
  const match = (res.networks || []).find((n) => (n.bssid || '').toUpperCase() === tb);
  if (!match) return { ok: true, found: false, bssid: tb, ts: Date.now() };

  const sig = Math.max(5, Math.min(100, Number(match.signal || 50)));
  const rssi = Math.round(sig / 2.0 - 100.0);
  const is5 = (match.channel || 0) > 14;
  const ref = is5 ? -47 : -40;
  const distM = Math.round(Math.max(0.4, Math.min(40.0, Math.pow(10, (ref - rssi) / 30.0))) * 10) / 10;
  const zone = sig >= 78 ? 'hot' : sig >= 55 ? 'warm' : 'cold';
  return {
    ok: true,
    found: true,
    ts: Date.now(),
    bssid: tb,
    ssid: match.ssid || '',
    channel: match.channel,
    signalPct: sig,
    rssi,
    distanceM: distM,
    zone,
  };
}
