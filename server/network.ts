import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import dgram from 'node:dgram';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface NetworkInterfaceInfo {
  name: string;
  address: string;
  netmask: string;
  mac: string;
  internal: boolean;
  family: string;
}

export interface WifiTelemetry {
  available: boolean;
  reason?: string;
  interfaceName?: string;
  ssid?: string;
  bssid?: string;
  signalPercent?: number | null;
  rssiDbm?: number | null;
  frequencyMhz?: number | null;
  channel?: number | null;
  linkRateMbps?: number | null;
}

export interface LatencyProbe {
  id: string;
  label: string;
  host: string;
  port: number;
  reachable: boolean;
  latencyMs: number | null;
}

export interface LanNeighbor {
  ip: string;
  mac: string;
  interfaceName: string;
  state: string;
  vendor: string;
}

export interface NetworkSummary {
  timestamp: number;
  hostname: string;
  platform: string;
  uptimeSeconds: number;
  lanAddresses: string[];
  interfaces: NetworkInterfaceInfo[];
  wifi: WifiTelemetry;
  probes: LatencyProbe[];
  neighbors: LanNeighbor[];
  securityChecks: SecurityCheckItem[];
  averageLatencyMs: number | null;
}

export interface SecurityCheckItem {
  id: string;
  labelEn: string;
  labelKa: string;
  status: 'pass' | 'warn' | 'info';
  detailEn: string;
  detailKa: string;
}

export interface DnsBenchmarkEntry {
  id: string;
  name: string;
  server: string;
  domain: string;
  latencyMs: number | null;
  ok: boolean;
  error?: string;
}

export interface DoctorLayer {
  id: string;
  layerEn: string;
  layerKa: string;
  status: 'good' | 'warn' | 'unavailable';
  value: string;
  detailEn: string;
  detailKa: string;
}

const BUILTIN_OUI: Record<string, string> = {
  '00:1A:2B': 'Cisco',
  '00:17:88': 'Philips Hue',
  'B8:27:EB': 'Raspberry Pi',
  'DC:A6:32': 'Raspberry Pi',
  'E4:5F:01': 'Raspberry Pi',
  '28:6C:07': 'Xiaomi',
  '34:CE:00': 'Xiaomi',
  'F0:9F:C2': 'Ubiquiti',
  '78:8A:20': 'Ubiquiti',
  '24:5A:4C': 'Ubiquiti',
  '18:E8:29': 'Ubiquiti',
  'A4:83:E7': 'Apple',
  '3C:22:FB': 'Apple',
  'F0:18:98': 'Apple',
  '50:C7:BF': 'TP-Link',
  'C0:25:E9': 'TP-Link',
  'E8:DE:27': 'TP-Link',
  '00:E0:4C': 'Realtek',
  'B0:6E:BF': 'ASUSTeK',
  '04:D4:C4': 'ASUSTeK',
  '00:0C:29': 'VMware',
  '08:00:27': 'VirtualBox',
  '52:54:00': 'QEMU / KVM',
  '10:02:B5': 'Intel',
  '3C:FD:FE': 'Intel',
  '84:3A:4B': 'Intel',
  'FC:F8:AE': 'Intel',
  'AC:BC:32': 'Apple',
  '00:1D:6A': 'LG / Home',
  '64:16:66': 'Nest / Google',
  'F4:F5:D8': 'Google',
  '44:07:0B': 'Google',
};

function lookupVendor(mac: string): string {
  const prefix = mac.toUpperCase().replace(/-/g, ':').slice(0, 8);
  return BUILTIN_OUI[prefix] || 'Unknown vendor';
}

export function getLocalIpv4Addresses(): string[] {
  const interfaces = os.networkInterfaces();
  const addresses: string[] = [];
  for (const name of Object.keys(interfaces)) {
    const list = interfaces[name];
    if (!list) continue;
    for (const info of list) {
      if (info.family === 'IPv4' && !info.internal) {
        addresses.push(info.address);
      }
    }
  }
  return Array.from(new Set(addresses));
}

export function getNetworkInterfacesList(): NetworkInterfaceInfo[] {
  const interfaces = os.networkInterfaces();
  const result: NetworkInterfaceInfo[] = [];
  for (const name of Object.keys(interfaces)) {
    const list = interfaces[name];
    if (!list) continue;
    for (const info of list) {
      if (info.family === 'IPv4') {
        result.push({
          name,
          address: info.address,
          netmask: info.netmask,
          mac: info.mac,
          internal: info.internal,
          family: info.family,
        });
      }
    }
  }
  return result;
}

function dbmToPercent(dbm: number): number {
  if (dbm <= -100) return 0;
  if (dbm >= -45) return 100;
  return Math.round(((dbm + 100) / 55) * 100);
}

function freqToChannel(mhz: number): number | null {
  if (mhz >= 2412 && mhz <= 2472) return Math.round((mhz - 2407) / 5);
  if (mhz === 2484) return 14;
  if (mhz >= 5180 && mhz <= 5825) return Math.round((mhz - 5000) / 5);
  return null;
}

export async function readWifiTelemetry(): Promise<WifiTelemetry> {
  if (process.platform === 'linux') {
    // 1. Check /proc/net/wireless first (fast, no subprocess)
    try {
      const content = fs.readFileSync('/proc/net/wireless', 'utf8');
      const lines = content
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.includes(':'));
      if (lines.length > 0) {
        const parts = lines[0].split(/\s+/);
        const iface = parts[0].replace(':', '');
        const linkQuality = parseFloat(parts[2] || '0');
        const levelVal = parseFloat(parts[3] || '0');
        const rssiDbm = levelVal < 0 ? Math.round(levelVal) : null;
        const signalPercent =
          rssiDbm !== null ? dbmToPercent(rssiDbm) : Math.min(100, Math.round((linkQuality / 70) * 100));

        let ssid: string | undefined;
        let bssid: string | undefined;
        let frequencyMhz: number | null = null;
        let linkRateMbps: number | null = null;

        try {
          const { stdout } = await execFileAsync('iw', ['dev', iface, 'link'], { timeout: 1500 });
          const ssidMatch = stdout.match(/SSID:\s*(.+)/);
          const bssidMatch = stdout.match(/Connected to\s+([0-9a-f:]{17})/i);
          const freqMatch = stdout.match(/freq:\s*(\d+)/);
          const rateMatch = stdout.match(/tx bitrate:\s*([\d.]+)/);
          if (ssidMatch) ssid = ssidMatch[1].trim();
          if (bssidMatch) bssid = bssidMatch[1].toUpperCase();
          if (freqMatch) frequencyMhz = Number(freqMatch[1]);
          if (rateMatch) linkRateMbps = Number(rateMatch[1]);
        } catch {
          // iw not installed or restricted; keep /proc/net/wireless metrics
        }

        return {
          available: true,
          interfaceName: iface,
          ssid,
          bssid,
          rssiDbm,
          signalPercent,
          frequencyMhz,
          channel: frequencyMhz ? freqToChannel(frequencyMhz) : null,
          linkRateMbps,
        };
      }
    } catch {
      // Fall through to nmcli
    }

    // 2. Fallback to nmcli if present on Ubuntu/Fedora desktops
    try {
      const { stdout } = await execFileAsync(
        'nmcli',
        ['-t', '-f', 'ACTIVE,SSID,BSSID,SIGNAL,FREQ,RATE', 'dev', 'wifi'],
        { timeout: 2000 }
      );
      const activeLine = stdout
        .split('\n')
        .find((line) => line.startsWith('yes:'));
      if (activeLine) {
        const fields = activeLine.split(/(?<!\\):/);
        const signalPercent = Number(fields[3]);
        const freqNum = parseInt((fields[4] || '').replace(/\D/g, ''), 10) || null;
        const rateNum = parseFloat((fields[5] || '').replace(/[^\d.]/g, '')) || null;
        return {
          available: true,
          ssid: (fields[1] || '').replace(/\\:/g, ':') || undefined,
          bssid: (fields[2] || '').replace(/\\:/g, ':') || undefined,
          signalPercent: Number.isFinite(signalPercent) ? signalPercent : null,
          rssiDbm: Number.isFinite(signalPercent) ? Math.round(-100 + signalPercent * 0.55) : null,
          frequencyMhz: freqNum,
          channel: freqNum ? freqToChannel(freqNum) : null,
          linkRateMbps: rateNum,
        };
      }
    } catch {
      // No nmcli or no Wi-Fi radio
    }

    return {
      available: false,
      reason: 'no_wifi_radio',
    };
  }

  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync('netsh', ['wlan', 'show', 'interfaces'], {
        timeout: 2500,
      });
      const ssidMatch = stdout.match(/^\s*SSID\s*:\s*(.+)$/m);
      const bssidMatch = stdout.match(/^\s*BSSID\s*:\s*([0-9a-f:]{17})/im);
      const sigMatch = stdout.match(/^\s*Signal\s*:\s*(\d+)%/m);
      const chMatch = stdout.match(/^\s*Channel\s*:\s*(\d+)/m);
      const rxMatch = stdout.match(/Receive rate \(Mbps\)\s*:\s*([\d.]+)/m);
      if (ssidMatch || sigMatch) {
        const pct = sigMatch ? Number(sigMatch[1]) : null;
        return {
          available: true,
          ssid: ssidMatch?.[1].trim(),
          bssid: bssidMatch?.[1].toUpperCase(),
          signalPercent: pct,
          rssiDbm: pct !== null ? Math.round(-100 + pct * 0.55) : null,
          channel: chMatch ? Number(chMatch[1]) : null,
          linkRateMbps: rxMatch ? Number(rxMatch[1]) : null,
        };
      }
    } catch {
      // Fall through
    }
    return { available: false, reason: 'no_wifi_radio' };
  }

  return { available: false, reason: 'unsupported_os' };
}

export function readLanNeighbors(): LanNeighbor[] {
  const neighbors: LanNeighbor[] = [];
  if (process.platform === 'linux') {
    try {
      const arp = fs.readFileSync('/proc/net/arp', 'utf8');
      const lines = arp.split('\n').slice(1);
      for (const line of lines) {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 6) continue;
        const [ip, , flags, mac, , iface] = parts;
        if (!mac || mac === '00:00:00:00:00:00') continue;
        neighbors.push({
          ip,
          mac: mac.toUpperCase(),
          interfaceName: iface,
          state: flags === '0x2' ? 'reachable' : 'stale',
          vendor: lookupVendor(mac),
        });
      }
    } catch {
      // ignore if unavailable
    }
  }
  return neighbors;
}

function tcpProbe(host: string, port: number, timeoutMs = 1500): Promise<number | null> {
  return new Promise((resolve) => {
    const start = process.hrtime.bigint();
    const socket = new net.Socket();
    let settled = false;

    const done = (val: number | null) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(val);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => {
      const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
      done(Math.round(elapsedMs * 10) / 10);
    });
    socket.once('timeout', () => done(null));
    socket.once('error', () => done(null));
    socket.connect(port, host);
  });
}

export async function runLatencyProbes(): Promise<LatencyProbe[]> {
  const targets = [
    { id: 'cloudflare', label: 'Cloudflare', host: '1.1.1.1', port: 443 },
    { id: 'google', label: 'Google', host: '8.8.8.8', port: 443 },
    { id: 'quad9', label: 'Quad9', host: '9.9.9.9', port: 443 },
  ];
  return Promise.all(
    targets.map(async (target) => {
      const latencyMs = await tcpProbe(target.host, target.port, 1600);
      return {
        ...target,
        reachable: latencyMs !== null,
        latencyMs,
      };
    })
  );
}

function buildDnsQueryPacket(domain: string): { packet: Buffer; txId: number } {
  const txId = Math.floor(Math.random() * 65535);
  const labels = domain.split('.');
  const questionLength = labels.reduce((sum, l) => sum + 1 + l.length, 0) + 1 + 4;
  const buf = Buffer.alloc(12 + questionLength);
  buf.writeUInt16BE(txId, 0);
  buf.writeUInt16BE(0x0100, 2); // standard query, recursion desired
  buf.writeUInt16BE(1, 4); // QDCOUNT = 1
  let offset = 12;
  for (const label of labels) {
    buf.writeUInt8(label.length, offset++);
    buf.write(label, offset, 'ascii');
    offset += label.length;
  }
  buf.writeUInt8(0, offset++);
  buf.writeUInt16BE(1, offset); // QTYPE = A
  buf.writeUInt16BE(1, offset + 2); // QCLASS = IN
  return { packet: buf, txId };
}

function probeDnsUdp(server: string, domain: string, timeoutMs = 1500): Promise<number | null> {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const { packet, txId } = buildDnsQueryPacket(domain);
    const start = process.hrtime.bigint();
    let settled = false;

    const finish = (ms: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // already closed
      }
      resolve(ms);
    };

    const timer = setTimeout(() => finish(null), timeoutMs);
    socket.on('error', () => finish(null));
    socket.on('message', (msg) => {
      if (msg.length >= 2 && msg.readUInt16BE(0) === txId) {
        const ms = Number(process.hrtime.bigint() - start) / 1e6;
        finish(Math.round(ms * 10) / 10);
      }
    });
    socket.send(packet, 53, server, (err) => {
      if (err) finish(null);
    });
  });
}

export async function runDnsBenchmark(): Promise<DnsBenchmarkEntry[]> {
  const resolvers = [
    { id: 'cloudflare', name: 'Cloudflare', server: '1.1.1.1', domain: 'example.com' },
    { id: 'google', name: 'Google DNS', server: '8.8.8.8', domain: 'example.com' },
    { id: 'quad9', name: 'Quad9', server: '9.9.9.9', domain: 'example.com' },
    { id: 'opendns', name: 'OpenDNS', server: '208.67.222.222', domain: 'example.com' },
    { id: 'adguard', name: 'AdGuard DNS', server: '94.140.14.14', domain: 'example.com' },
  ];

  return Promise.all(
    resolvers.map(async (r) => {
      const latencyMs = await probeDnsUdp(r.server, r.domain, 1400);
      return {
        ...r,
        latencyMs,
        ok: latencyMs !== null,
        error: latencyMs === null ? 'timeout_or_blocked' : undefined,
      };
    })
  );
}

function buildSecurityChecks(
  wifi: WifiTelemetry,
  neighbors: LanNeighbor[],
  probes: LatencyProbe[],
  lanAddresses: string[]
): SecurityCheckItem[] {
  const checks: SecurityCheckItem[] = [
    {
      id: 'pairing_guard',
      labelEn: 'One-Time PIN & QR LAN Guard',
      labelKa: 'ერთჯერადი PIN და QR დაცვა',
      status: 'pass',
      detailEn: 'LAN devices must verify a rotating 6-digit single-use code before accessing APIs.',
      detailKa: 'ლოკალურ ქსელში მოწყობილობამ უნდა შეიყვანოს ერთჯერადი 6-ნიშნა კოდი.',
    },
    {
      id: 'lan_exposure',
      labelEn: 'Local Network Binding',
      labelKa: 'ლოკალური IP მისამართები',
      status: lanAddresses.length > 0 ? 'pass' : 'info',
      detailEn:
        lanAddresses.length > 0
          ? `Ready on ${lanAddresses.join(', ')}`
          : 'Only loopback address detected in this environment.',
      detailKa:
        lanAddresses.length > 0
          ? `მზადაა მისამართებზე: ${lanAddresses.join(', ')}`
          : 'ამ გარემოში მხოლოდ ლოკალური loopback მისამართია.',
    },
    {
      id: 'arp_spoof',
      labelEn: 'ARP Duplicate MAC Check',
      labelKa: 'ARP Spoofing შემოწმება',
      status: (() => {
        const macCount = new Map<string, number>();
        for (const n of neighbors) {
          macCount.set(n.mac, (macCount.get(n.mac) || 0) + 1);
        }
        return Array.from(macCount.values()).some((c) => c > 1) ? 'warn' : 'pass';
      })(),
      detailEn:
        neighbors.length > 0
          ? `Checked ${neighbors.length} LAN ARP entries.`
          : 'No external ARP neighbors observed in this container.',
      detailKa:
        neighbors.length > 0
          ? `შემოწმდა ${neighbors.length} ARP ჩანაწერი.`
          : 'ამ გარემოში გარე ARP მეზობლები არ ფიქსირდება.',
    },
    {
      id: 'wifi_radio',
      labelEn: 'Wi-Fi Radio Telemetry',
      labelKa: 'Wi-Fi რადიო სიგნალი',
      status: wifi.available ? 'pass' : 'info',
      detailEn: wifi.available
        ? `Connected to ${wifi.ssid || 'Wi-Fi'} (${wifi.signalPercent ?? '—'}%).`
        : 'No physical Wi-Fi adapter in this environment. Runs fully on Ubuntu/Windows PC.',
      detailKa: wifi.available
        ? `დაკავშირებულია: ${wifi.ssid || 'Wi-Fi'} (${wifi.signalPercent ?? '—'}%).`
        : 'ამ გარემოში Wi-Fi ადაპტერი არ არის. სრულად მუშაობს Ubuntu/Windows კომპიუტერზე.',
    },
    {
      id: 'upstream_reachability',
      labelEn: 'Upstream TLS/443 Reachability',
      labelKa: 'ინტერნეტთან კავშირი (TCP/443)',
      status: probes.some((p) => p.reachable) ? 'pass' : 'warn',
      detailEn: probes.some((p) => p.reachable)
        ? `${probes.filter((p) => p.reachable).length}/${probes.length} global endpoints responded.`
        : 'External TCP/443 probes blocked or offline.',
      detailKa: probes.some((p) => p.reachable)
        ? `${probes.filter((p) => p.reachable).length}/${probes.length} გლობალური სერვერი ხელმისაწვდომია.`
        : 'გარე TCP/443 კავშირი შეზღუდულია ან გათიშულია.',
    },
  ];
  return checks;
}

export async function collectNetworkSummary(): Promise<NetworkSummary> {
  const [wifi, probes] = await Promise.all([readWifiTelemetry(), runLatencyProbes()]);
  const lanAddresses = getLocalIpv4Addresses();
  const interfaces = getNetworkInterfacesList();
  const neighbors = readLanNeighbors();
  const reachableLatencies = probes
    .map((p) => p.latencyMs)
    .filter((v): v is number => typeof v === 'number');
  const averageLatencyMs =
    reachableLatencies.length > 0
      ? Math.round((reachableLatencies.reduce((a, b) => a + b, 0) / reachableLatencies.length) * 10) / 10
      : null;

  return {
    timestamp: Date.now(),
    hostname: os.hostname(),
    platform: `${process.platform} (${os.arch()})`,
    uptimeSeconds: Math.round(os.uptime()),
    lanAddresses,
    interfaces,
    wifi,
    probes,
    neighbors,
    securityChecks: buildSecurityChecks(wifi, neighbors, probes, lanAddresses),
    averageLatencyMs,
  };
}

export async function runNetworkDoctor(): Promise<{
  timestamp: number;
  layers: DoctorLayer[];
  dns: DnsBenchmarkEntry[];
}> {
  const [summary, dns] = await Promise.all([collectNetworkSummary(), runDnsBenchmark()]);
  const okDns = dns.filter((d) => d.ok && d.latencyMs !== null);
  const bestDns = okDns.sort((a, b) => (a.latencyMs ?? 9999) - (b.latencyMs ?? 9999))[0];

  const layers: DoctorLayer[] = [
    {
      id: 'wifi',
      layerEn: '1. Wi-Fi Signal Layer',
      layerKa: '1. Wi-Fi სიგნალი',
      status: !summary.wifi.available
        ? 'unavailable'
        : (summary.wifi.signalPercent ?? 0) >= 60
        ? 'good'
        : 'warn',
      value: summary.wifi.available ? `${summary.wifi.signalPercent ?? '—'}%` : 'N/A',
      detailEn: summary.wifi.available
        ? `${summary.wifi.ssid || 'AP'} · ${summary.wifi.rssiDbm ?? '—'} dBm`
        : 'No Wi-Fi hardware attached in this runtime.',
      detailKa: summary.wifi.available
        ? `${summary.wifi.ssid || 'AP'} · ${summary.wifi.rssiDbm ?? '—'} dBm`
        : 'ამ გარემოში ფიზიკური Wi-Fi რადიო არ არის.',
    },
    {
      id: 'lan',
      layerEn: '2. Local LAN Interface',
      layerKa: '2. ლოკალური LAN ინტერფეისი',
      status: summary.lanAddresses.length > 0 ? 'good' : 'warn',
      value: summary.lanAddresses[0] || 'Loopback',
      detailEn: `${summary.interfaces.length} IPv4 interfaces detected.`,
      detailKa: `აღმოჩენილია ${summary.interfaces.length} IPv4 ინტერფეისი.`,
    },
    {
      id: 'arp',
      layerEn: '3. LAN Neighbors (ARP)',
      layerKa: '3. LAN მოწყობილობები (ARP)',
      status: summary.neighbors.length > 0 ? 'good' : 'unavailable',
      value: `${summary.neighbors.length} hosts`,
      detailEn:
        summary.neighbors.length > 0
          ? 'Neighbor MAC table populated.'
          : 'Empty ARP table in isolated runtime.',
      detailKa:
        summary.neighbors.length > 0
          ? 'ARP ცხრილი აქტიურია.'
          : 'იზოლირებულ გარემოში ARP ცხრილი ცარიელია.',
    },
    {
      id: 'upstream',
      layerEn: '4. Upstream TLS/443 Reachability',
      layerKa: '4. გარე ინტერნეტი (TCP/443)',
      status: summary.averageLatencyMs !== null ? (summary.averageLatencyMs < 80 ? 'good' : 'warn') : 'unavailable',
      value: summary.averageLatencyMs !== null ? `${summary.averageLatencyMs} ms` : 'Blocked',
      detailEn:
        summary.averageLatencyMs !== null
          ? 'Measured live TCP/443 handshake latency.'
          : 'Outbound TCP/443 unavailable here.',
      detailKa:
        summary.averageLatencyMs !== null
          ? 'გაზომილია რეალური TCP/443 დაყოვნება.'
          : 'გარე TCP/443 კავშირი მიუწვდომელია.',
    },
    {
      id: 'dns',
      layerEn: '5. DNS Resolver Latency',
      layerKa: '5. DNS სისწრაფე',
      status: bestDns ? ((bestDns.latencyMs ?? 999) < 60 ? 'good' : 'warn') : 'unavailable',
      value: bestDns ? `${bestDns.name} (${bestDns.latencyMs} ms)` : 'Blocked',
      detailEn: bestDns
        ? `Fastest UDP/53 response from ${bestDns.server}.`
        : 'UDP/53 probes blocked in this sandbox.',
      detailKa: bestDns
        ? `ყველაზე სწრაფი UDP/53: ${bestDns.server}.`
        : 'UDP/53 ტესტი ამ გარემოში შეზღუდულია.',
    },
    {
      id: 'pairing',
      layerEn: '6. Mobile Pairing Guard',
      layerKa: '6. მობილური დაკავშირების დაცვა',
      status: 'good',
      value: 'One-Time PIN',
      detailEn: 'Single-use 6-digit PIN + QR token active with rate limiting.',
      detailKa: 'აქტიურია ერთჯერადი 6-ნიშნა PIN და QR კოდი ლიმიტირებით.',
    },
  ];

  return { timestamp: Date.now(), layers, dns };
}
