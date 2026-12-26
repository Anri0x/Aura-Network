export type GuardianSeverity = 'info' | 'warn' | 'critical';

export type GuardianEventKind =
  | 'baseline'
  | 'new_device'
  | 'device_left'
  | 'security_increase'
  | 'security_resolved'
  | 'connectivity_down'
  | 'connectivity_up'
  | 'engine_down'
  | 'engine_up';

export interface GuardianSnapshot {
  timestamp: number;
  engineReady: boolean;
  devices: Array<{ id: string; label: string }>;
  securityFindings: number | null;
  internetReachable: boolean | null;
  averageLatencyMs: number | null;
  source: 'aura-engine' | 'os-fallback';
}

export interface GuardianEvent {
  id: string;
  kind: GuardianEventKind;
  severity: GuardianSeverity;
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
  events: GuardianEvent[];
}

const MAX_EVENTS = 50;
const MIN_INTERVAL_SECONDS = 30;
const MAX_INTERVAL_SECONDS = 300;

export class GuardianMonitor {
  private enabled: boolean;
  private intervalSeconds: number;
  private lastSnapshot: GuardianSnapshot | null = null;
  private events: GuardianEvent[] = [];
  private seq = 0;

  constructor(options?: { enabled?: boolean; intervalSeconds?: number }) {
    this.enabled = options?.enabled ?? true;
    this.intervalSeconds = this.clampInterval(options?.intervalSeconds ?? 60);
  }

  private clampInterval(value: number): number {
    if (!Number.isFinite(value)) return 60;
    return Math.min(MAX_INTERVAL_SECONDS, Math.max(MIN_INTERVAL_SECONDS, Math.round(value)));
  }

  private nextId(): string {
    this.seq += 1;
    return `g-${Date.now()}-${this.seq}`;
  }

  private pushEvent(event: Omit<GuardianEvent, 'id' | 'acknowledged'>): void {
    this.events.unshift({
      ...event,
      id: this.nextId(),
      acknowledged: false,
    });
    if (this.events.length > MAX_EVENTS) {
      this.events.length = MAX_EVENTS;
    }
  }

  updateSettings(patch: { enabled?: boolean; intervalSeconds?: number }): GuardianStatus {
    if (typeof patch.enabled === 'boolean') {
      this.enabled = patch.enabled;
    }
    if (typeof patch.intervalSeconds === 'number') {
      this.intervalSeconds = this.clampInterval(patch.intervalSeconds);
    }
    return this.getStatus();
  }

  acknowledgeAll(): GuardianStatus {
    for (const ev of this.events) {
      ev.acknowledged = true;
    }
    return this.getStatus();
  }

  clearEvents(): GuardianStatus {
    this.events = [];
    return this.getStatus();
  }

  /**
   * Compare a real telemetry snapshot against the previous real snapshot.
   * Never fabricates alerts; baseline scan records real state cleanly with zero false alarms.
   */
  ingestSnapshot(snapshot: GuardianSnapshot): GuardianEvent[] {
    const beforeLen = this.events.length;
    const prev = this.lastSnapshot;
    const nextDeviceMap = new Map(snapshot.devices.map((d) => [d.id, d.label]));

    if (!prev) {
      this.lastSnapshot = snapshot;
      this.pushEvent({
        kind: 'baseline',
        severity: 'info',
        timestamp: snapshot.timestamp,
        titleEn: 'Guardian baseline recorded',
        titleKa: 'მცველის საწყისი სურათი ჩაიწერა',
        detailEn: `Tracking ${snapshot.devices.length} visible device(s) from ${snapshot.source}.`,
        detailKa: `კონტროლდება ${snapshot.devices.length} რეალური მოწყობილობა (${snapshot.source}).`,
      });
      // Baseline is informational, mark it acknowledged so it doesn't trigger a false warning badge
      if (this.events[0]) this.events[0].acknowledged = true;
      return [];
    }

    // 1. Engine availability transitions
    if (prev.engineReady && !snapshot.engineReady) {
      this.pushEvent({
        kind: 'engine_down',
        severity: 'warn',
        timestamp: snapshot.timestamp,
        titleEn: 'Aura Python engine offline',
        titleKa: 'Aura Python ძრავი გაჩერდა',
        detailEn: 'Switched to fallback OS probes until the engine restarts.',
        detailKa: 'სანამ ძრავი განახლდება, მუშაობს სისტემური სარეზერვო შემოწმება.',
      });
    } else if (!prev.engineReady && snapshot.engineReady) {
      this.pushEvent({
        kind: 'engine_up',
        severity: 'info',
        timestamp: snapshot.timestamp,
        titleEn: 'Aura Python engine online',
        titleKa: 'Aura Python ძრავი კვლავ ჩაირთო',
        detailEn: 'Full Wi-Fi, LAN, and security telemetry restored.',
        detailKa: 'სრული Wi-Fi, LAN და უსაფრთხოების მონიტორინგი აღდგა.',
      });
    }

    // 2. Connectivity transitions (only when both probes produced real boolean results)
    if (prev.internetReachable === true && snapshot.internetReachable === false) {
      this.pushEvent({
        kind: 'connectivity_down',
        severity: 'critical',
        timestamp: snapshot.timestamp,
        titleEn: 'Internet connectivity lost',
        titleKa: 'ინტერნეტთან კავშირი გაწყდა',
        detailEn: 'Outbound probes stopped responding. Aura will use local Ollama if available.',
        detailKa: 'გარე შემოწმებები აღარ პასუხობს. ხელმისაწვდომობისას Aura ლოკალურ Ollama-ზე გადაერთვება.',
      });
    } else if (prev.internetReachable === false && snapshot.internetReachable === true) {
      this.pushEvent({
        kind: 'connectivity_up',
        severity: 'info',
        timestamp: snapshot.timestamp,
        titleEn: 'Internet connectivity restored',
        titleKa: 'ინტერნეტთან კავშირი აღდგა',
        detailEn:
          snapshot.averageLatencyMs !== null
            ? `Outbound probes responding (avg ${snapshot.averageLatencyMs} ms).`
            : 'Outbound probes are responding again.',
        detailKa:
          snapshot.averageLatencyMs !== null
            ? `გარე კავშირი აღდგა (საშ. ${snapshot.averageLatencyMs} მწმ).`
            : 'გარე კავშირი კვლავ პასუხობს.',
      });
    }

    // 3. New LAN devices appeared
    const prevDeviceMap = new Map(prev.devices.map((d) => [d.id, d.label]));
    const added: string[] = [];
    for (const [id, label] of nextDeviceMap.entries()) {
      if (!prevDeviceMap.has(id)) {
        added.push(label || id);
      }
    }
    if (added.length > 0) {
      const preview = added.slice(0, 3).join(', ') + (added.length > 3 ? ` +${added.length - 3}` : '');
      this.pushEvent({
        kind: 'new_device',
        severity: 'warn',
        timestamp: snapshot.timestamp,
        titleEn: `${added.length} new device(s) on LAN`,
        titleKa: `ქსელში ${added.length} ახალი მოწყობილობა გამოჩნდა`,
        detailEn: `Detected: ${preview}`,
        detailKa: `აღმოჩენილია: ${preview}`,
      });
    }

    // 4. Security findings escalation / resolution
    if (
      prev.securityFindings !== null &&
      snapshot.securityFindings !== null &&
      snapshot.securityFindings > prev.securityFindings
    ) {
      const delta = snapshot.securityFindings - prev.securityFindings;
      this.pushEvent({
        kind: 'security_increase',
        severity: 'critical',
        timestamp: snapshot.timestamp,
        titleEn: 'Security findings increased',
        titleKa: 'უსაფრთხოების შენიშვნები გაიზარდა',
        detailEn: `Findings rose from ${prev.securityFindings} to ${snapshot.securityFindings} (+${delta}). Open Wi-Fi Radar audit.`,
        detailKa: `შენიშვნები გაიზარდა ${prev.securityFindings}-დან ${snapshot.securityFindings}-მდე (+${delta}). შეამოწმეთ Wi-Fi რადარის აუდიტი.`,
      });
    } else if (
      prev.securityFindings !== null &&
      snapshot.securityFindings !== null &&
      snapshot.securityFindings < prev.securityFindings
    ) {
      this.pushEvent({
        kind: 'security_resolved',
        severity: 'info',
        timestamp: snapshot.timestamp,
        titleEn: 'Security findings reduced',
        titleKa: 'უსაფრთხოების შენიშვნები შემცირდა',
        detailEn: `Findings dropped from ${prev.securityFindings} to ${snapshot.securityFindings}.`,
        detailKa: `შენიშვნები შემცირდა ${prev.securityFindings}-დან ${snapshot.securityFindings}-მდე.`,
      });
    }

    this.lastSnapshot = snapshot;
    const addedCount = Math.max(0, this.events.length - beforeLen);
    return addedCount > 0 ? this.events.slice(0, addedCount) : [];
  }

  getStatus(): GuardianStatus {
    const unreadCount = this.events.filter((e) => !e.acknowledged && e.severity !== 'info').length;
    return {
      enabled: this.enabled,
      intervalSeconds: this.intervalSeconds,
      lastScanAt: this.lastSnapshot?.timestamp ?? null,
      baselineReady: this.lastSnapshot !== null,
      unreadCount,
      current: {
        engineReady: this.lastSnapshot?.engineReady ?? false,
        deviceCount: this.lastSnapshot?.devices.length ?? 0,
        securityFindings: this.lastSnapshot?.securityFindings ?? null,
        internetReachable: this.lastSnapshot?.internetReachable ?? null,
        averageLatencyMs: this.lastSnapshot?.averageLatencyMs ?? null,
        source: this.lastSnapshot?.source ?? null,
      },
      events: this.events.slice(0, MAX_EVENTS),
    };
  }
}

export function extractDevicesFromMetrics(metrics: Record<string, unknown> | null): Array<{ id: string; label: string }> {
  if (!metrics) return [];
  const rawList =
    (Array.isArray(metrics.devices) && metrics.devices) ||
    (metrics.network && typeof metrics.network === 'object' && Array.isArray((metrics.network as Record<string, unknown>).devices)
      ? ((metrics.network as Record<string, unknown>).devices as unknown[])
      : null) ||
    [];

  const seen = new Set<string>();
  const devices: Array<{ id: string; label: string }> = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const mac = typeof obj.mac === 'string' ? obj.mac.trim().toLowerCase() : '';
    const ip = typeof obj.ip === 'string' ? obj.ip.trim() : '';
    const id = mac || ip;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name =
      (typeof obj.hostname === 'string' && obj.hostname.trim()) ||
      (typeof obj.vendor === 'string' && obj.vendor.trim()) ||
      (typeof obj.label === 'string' && obj.label.trim()) ||
      ip ||
      mac;
    devices.push({ id, label: name });
  }
  return devices;
}

export function extractSecurityFindingsCount(security: Record<string, unknown> | null): number | null {
  if (!security) return null;
  if (Array.isArray(security.findings)) return security.findings.length;
  if (typeof security.finding_count === 'number') return security.finding_count;
  if (typeof security.warnings === 'number') return security.warnings;
  return null;
}

export function extractLatencyFromMetrics(metrics: Record<string, unknown> | null): {
  internetReachable: boolean | null;
  averageLatencyMs: number | null;
} {
  if (!metrics || !metrics.ping || typeof metrics.ping !== 'object') {
    return { internetReachable: null, averageLatencyMs: null };
  }
  const ping = metrics.ping as Record<string, unknown>;
  const avgCandidate =
    typeof ping.avg_ms === 'number'
      ? ping.avg_ms
      : typeof ping.rtt_ms === 'number'
      ? ping.rtt_ms
      : typeof ping.latency_ms === 'number'
      ? ping.latency_ms
      : null;
  const okCandidate =
    typeof ping.reachable === 'boolean'
      ? ping.reachable
      : typeof ping.ok === 'boolean'
      ? ping.ok
      : avgCandidate !== null
      ? true
      : null;
  return {
    internetReachable: okCandidate,
    averageLatencyMs: avgCandidate !== null ? Math.round(avgCandidate * 10) / 10 : null,
  };
}
