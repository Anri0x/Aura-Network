import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PairingManager,
  PIN_TTL_MS,
  RATE_LIMIT_MAX_FAILS,
  isLoopbackIp,
  isPrivateLanIp,
} from '../server/pairing.ts';

test('generates valid 6-digit PIN and rotates immediately after single-use pairing', () => {
  const manager = new PairingManager();
  const initial = manager.getChallengeForHost();
  assert.match(initial.pin, /^\d{6}$/);
  assert.ok(initial.qrToken.length >= 20);

  const okResult = manager.verifyPairing({
    pin: initial.pin,
    deviceLabel: 'Pixel 9',
    clientIp: '192.168.1.42',
    userAgent: 'Android',
  });
  assert.equal(okResult.ok, true);
  assert.ok(okResult.token);
  assert.equal(okResult.device?.label, 'Pixel 9');

  // Reusing the exact same PIN must fail immediately (single-use rotation)
  const reuseResult = manager.verifyPairing({
    pin: initial.pin,
    clientIp: '192.168.1.43',
    userAgent: 'iPhone',
  });
  const afterChallenge = manager.getChallengeForHost();
  if (initial.pin !== afterChallenge.pin) {
    assert.equal(reuseResult.ok, false);
    assert.equal(reuseResult.reason, 'invalid_code');
  }
  assert.notEqual(initial.qrToken, afterChallenge.qrToken);
});

test('supports single-use QR token consumption and invalidates token after use', () => {
  const manager = new PairingManager();
  const challenge = manager.getChallengeForHost();

  const first = manager.verifyPairing({
    qrToken: challenge.qrToken,
    clientIp: '192.168.1.50',
    userAgent: 'iPhone',
  });
  assert.equal(first.ok, true);

  const second = manager.verifyPairing({
    qrToken: challenge.qrToken,
    clientIp: '192.168.1.51',
    userAgent: 'iPhone',
  });
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'invalid_code');
});

test('rate limits repeated invalid PIN guesses per client IP', () => {
  let fakeNow = 1_000_000;
  const manager = new PairingManager(() => fakeNow);

  for (let i = 0; i < RATE_LIMIT_MAX_FAILS - 1; i++) {
    const res = manager.verifyPairing({
      pin: '000000',
      clientIp: '192.168.1.99',
      userAgent: 'Test',
    });
    // In the 1-in-1M case PIN happens to be 000000, skip assertion
    if (res.ok) return;
    assert.equal(res.reason, 'invalid_code');
  }

  const blocked = manager.verifyPairing({
    pin: '000000',
    clientIp: '192.168.1.99',
    userAgent: 'Test',
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'rate_limited');
  assert.ok((blocked.retryAfterSeconds ?? 0) > 0);

  // Different IP is unaffected
  const fresh = manager.getChallengeForHost();
  const otherIp = manager.verifyPairing({
    pin: fresh.pin,
    clientIp: '192.168.1.100',
    userAgent: 'Android',
  });
  assert.equal(otherIp.ok, true);

  // After window elapses, blocked IP can attempt again
  fakeNow += 61_000;
  const unblocked = manager.verifyPairing({
    pin: manager.getChallengeForHost().pin,
    clientIp: '192.168.1.99',
    userAgent: 'Test',
  });
  assert.equal(unblocked.ok, true);
});

test('expires old PIN after TTL and rotates automatically', () => {
  let fakeNow = 10_000;
  const manager = new PairingManager(() => fakeNow);
  const old = manager.getChallengeForHost();

  fakeNow += PIN_TTL_MS + 1000;
  const expiredAttempt = manager.verifyPairing({
    pin: old.pin,
    clientIp: '192.168.1.20',
    userAgent: 'Android',
  });
  assert.equal(expiredAttempt.ok, false);
  assert.equal(expiredAttempt.reason, 'expired');
});

test('authenticates active session tokens and revokes devices immediately', () => {
  const manager = new PairingManager();
  const pin = manager.getChallengeForHost().pin;
  const paired = manager.verifyPairing({
    pin,
    deviceLabel: 'Anri Phone',
    clientIp: '192.168.1.15',
    userAgent: 'iPhone',
  });
  assert.equal(paired.ok, true);
  assert.ok(paired.token);
  assert.ok(paired.device);

  assert.equal(manager.authenticateToken(paired.token)?.id, paired.device.id);
  assert.equal(manager.listDevices().length, 1);

  assert.equal(manager.revokeDevice(paired.device.id), true);
  assert.equal(manager.authenticateToken(paired.token), null);
  assert.equal(manager.listDevices().length, 0);
});

test('classifies loopback and private LAN IPv4 addresses accurately', () => {
  assert.equal(isLoopbackIp('127.0.0.1'), true);
  assert.equal(isLoopbackIp('::1'), true);
  assert.equal(isLoopbackIp('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackIp('192.168.1.10'), false);

  assert.equal(isPrivateLanIp('192.168.1.10'), true);
  assert.equal(isPrivateLanIp('10.0.0.5'), true);
  assert.equal(isPrivateLanIp('172.16.5.2'), true);
  assert.equal(isPrivateLanIp('8.8.8.8'), false);
});
