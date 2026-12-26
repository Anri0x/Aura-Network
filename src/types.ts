export type RobotState =
  | 'sleeping'
  | 'waking'
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'error';

export type Language = 'en' | 'ka';
export type Provider = 'gemini' | 'ollama';
export type ThemeMode = 'dark' | 'light';

export type AppView =
  | { kind: 'aura-home' }
  | { kind: 'aura'; path: AuraPagePath }
  | { kind: 'guardian' }
  | { kind: 'pair' }
  | { kind: 'setup' };

export type AuraAction = 'none' | 'close' | AuraPagePath | 'guardian' | 'pair' | 'setup';

export type AuraPagePath =
  | '/aura'
  | '/doctor'
  | '/isp-report'
  | '/heatmap'
  | '/wifi-qr'
  | '/gaming'
  | '/dns'
  | '/cameras';

export interface AuraToolItem {
  path: AuraPagePath;
  labelEn: string;
  labelKa: string;
  descEn: string;
  descKa: string;
}

export const AURA_TOOLS: AuraToolItem[] = [
  {
    path: '/aura',
    labelEn: 'Wi-Fi Radar & Live',
    labelKa: 'Wi-Fi რადარი',
    descEn: 'Spectrum analyzer, LAN devices & security audit',
    descKa: 'სპექტრი, LAN მოწყობილობები და აუდიტი',
  },
  {
    path: '/doctor',
    labelEn: 'Network Diagnostics',
    labelKa: 'ქსელის დიაგნოსტიკა',
    descEn: 'Real checks for Wi-Fi, router, ISP, DNS and local traffic',
    descKa: 'რეალური შემოწმება Wi-Fi-ს, როუტერის, ISP-ის, DNS-ის და ტრაფიკისთვის',
  },
  {
    path: '/isp-report',
    labelEn: 'ISP SLA Report',
    labelKa: 'ISP რეპორტი',
    descEn: 'Evidence report, outage log & printable PDF',
    descKa: 'პროვაიდერის მტკიცებულებები და PDF',
  },
  {
    path: '/heatmap',
    labelEn: 'Floorplan Heatmap',
    labelKa: 'ბინის რუკა',
    descEn: 'Draw walls, pin dBm & optimal router spot',
    descKa: 'კედლები, dBm წერტილები და როუტერის ადგილი',
  },
  {
    path: '/wifi-qr',
    labelEn: 'Guest Wi-Fi QR',
    labelKa: 'Wi-Fi QR სტუდია',
    descEn: 'Share saved OS Wi-Fi profiles via QR card',
    descKa: 'სტუმრის Wi-Fi QR ბარათი',
  },
  {
    path: '/gaming',
    labelEn: 'Gaming & Bufferbloat',
    labelKa: 'გეიმინგი და Jitter',
    descEn: 'Jitter stream, EU regions & A+–F bufferbloat',
    descKa: 'Jitter, EU სერვერები და Bufferbloat',
  },
  {
    path: '/dns',
    labelEn: 'DNS Benchmark',
    labelKa: 'DNS ტესტი',
    descEn: 'Raw UDP/53 timing across public resolvers',
    descKa: 'UDP/53 სიჩქარის შედარება',
  },
  {
    path: '/cameras',
    labelEn: 'Camera & BLE Scan',
    labelKa: 'კამერები და BLE',
    descEn: 'ONVIF, RTSP, hidden Wi-Fi & BLE beacon sweep',
    descKa: 'ONVIF, RTSP და Bluetooth ტრეკერები',
  },
];

export interface PairedDevice {
  id: string;
  label: string;
  ip: string;
  userAgent: string;
  pairedAt: number;
  lastSeenAt: number;
  expiresAt: number;
}

export interface PairStatus {
  isHostTrusted: boolean;
  isPaired: boolean;
  authorized: boolean;
  clientIp: string;
  device: PairedDevice | null;
  lanAddresses: string[];
  port: number;
  auraEngineReady: boolean;
  auraEngineError?: string | null;
}

export interface PairHostInfo {
  pin: string;
  expiresAt: number;
  ttlSeconds: number;
  pairUrl: string;
  baseUrl: string;
  lanAddresses: string[];
  port: number;
  qrDataUrl: string;
  devices: PairedDevice[];
  requireLocalhostPin: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  language: Language;
  provider?: Provider;
  model?: string;
  timestamp: number;
}

export interface AuraAiConfig {
  geminiConfigured: boolean;
  ollamaUrl: string;
  ollamaDefaultModel: string;
  ollamaAvailable: boolean;
  ollamaModels: string[];
  defaultProvider: Provider;
  ttsEngine: 'local' | 'browser';
  lanAddresses: string[];
  port: number;
  auraEngineReady: boolean;
}

export interface GuardianEventItem {
  id: string;
  kind: string;
  severity: 'info' | 'warn' | 'critical';
  timestamp: number;
  titleEn: string;
  titleKa: string;
  detailEn: string;
  detailKa: string;
  acknowledged: boolean;
}

export interface GuardianStatus {
  enabled: boolean;
  intervalSeconds: number;
  lastScanAt: number | null;
  baselineReady: boolean;
  unreadCount: number;
  current: {
    engineReady: boolean;
    deviceCount: number;
    securityFindings: number | null;
    internetReachable: boolean | null;
    averageLatencyMs: number | null;
    source: 'aura-engine' | 'os-fallback' | null;
  };
  events: GuardianEventItem[];
}
