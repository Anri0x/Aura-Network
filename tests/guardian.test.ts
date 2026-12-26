import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GuardianMonitor,
  extractDevicesFromMetrics,
  extractLatencyFromMetrics,
  extractSecurityFindingsCount,
} from '../server/guardian.ts';

test('baseline scan records real state cleanly with zero false alarms', () => {
  const g = new GuardianMonitor({ enabled: true, intervalSeconds: 60 });
  const events = g.ingestSnapshot({
    timestamp: 1000,
    engineReady: true,
    devices: [{ id: 'aa:bb:cc:11:22:33', label: 'router' }],
    securityFindings: 1,
    internetReachable: true,
    averageLatencyMs: 14.2,
    source: 'aura-engine',
  });
  assert.equal(events.length, 0);
  const status = g.getStatus();
  assert.equal(status.baselineReady, true);
  assert.equal(status.unreadCount, 0);
  assert.equal(status.current.deviceCount, 1);
  assert.equal(status.events.length, 1);
  assert.equal(status.events[0].kind, 'baseline');
});

test('detects new LAN devices, security escalation, and connectivity drops accurately', () => {
  const g = new GuardianMonitor();
  g.ingestSnapshot({
    timestamp: 1000,
    engineReady: true,
    devices: [{ id: 'aa:bb:cc:11:22:33', label: 'router' }],
    securityFindings: 0,
    internetReachable: true,
    averageLatencyMs: 12,
    source: 'aura-engine',
  });

  const emitted = g.ingestSnapshot({
    timestamp: 2000,
    engineReady: true,
    devices: [
      { id: 'aa:bb:cc:11:22:33', label: 'router' },
      { id: 'dd:ee:ff:44:55:66', label: 'unknown-phone' },
    ],
    securityFindings: 2,
    internetReachable: false,
    averageLatencyMs: null,
    source: 'aura-engine',
  });

  const kinds = emitted.map((e) => e.kind);
  assert.ok(kinds.includes('new_device'));
  assert.ok(kinds.includes('security_increase'));
  assert.ok(kinds.includes('connectivity_down'));
  assert.equal(g.getStatus().unreadCount, 3);

  const afterAck = g.acknowledgeAll();
  assert.equal(afterAck.unreadCount, 0);
});

test('clamps interval settings safely and extracts real telemetry shapes', () => {
  const g = new GuardianMonitor();
  assert.equal(g.updateSettings({ intervalSeconds: 5 }).intervalSeconds, 30);
  assert.equal(g.updateSettings({ intervalSeconds: 9999 }).intervalSeconds, 300);
  assert.equal(g.updateSettings({ enabled: false }).enabled, false);

  const devices = extractDevicesFromMetrics({
    devices: [
      { mac: 'AA:BB:CC:00:00:01', hostname: 'laptop' },
      { mac: 'aa:bb:cc:00:00:01', hostname: 'duplicate' },
      { ip: '192.168.1.50', vendor: 'Apple' },
    ],
  });
  assert.equal(devices.length, 2);
  assert.equal(extractSecurityFindingsCount({ findings: [{ id: 1 }, { id: 2 }] }), 2);
  assert.equal(extractSecurityFindingsCount(null), null);
  assert.deepEqual(extractLatencyFromMetrics({ ping: { avg_ms: 18.44, reachable: true } }), {
    internetReachable: true,
    averageLatencyMs: 18.4,
  });
});
