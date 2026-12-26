import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectAuraAction,
  parseAuraJson,
  stripMarkdownForSpeech,
} from '../server/auraActions.ts';

test('routes Georgian voice/text commands to exact Aura visual tools', () => {
  assert.equal(detectAuraAction('გახსენი Wi-Fi რადარი'), '/aura');
  assert.equal(detectAuraAction('გაუშვი დოქტორი'), '/doctor');
  assert.equal(detectAuraAction('გააკეთე ISP რეპორტი'), '/isp-report');
  assert.equal(detectAuraAction('მაჩვენე ბინის რუკა'), '/heatmap');
  assert.equal(detectAuraAction('სტუმრის Wi-Fi QR'), '/wifi-qr');
  assert.equal(detectAuraAction('შეამოწმე გეიმინგი და bufferbloat'), '/gaming');
  assert.equal(detectAuraAction('DNS ტესტი გაუშვი'), '/dns');
  assert.equal(detectAuraAction('შეამოწმე ფარული კამერები'), '/cameras');
  assert.equal(detectAuraAction('მაჩვენე მცველის გაფრთხილებები'), 'guardian');
  assert.equal(detectAuraAction('მობილურის QR კოდი'), 'pair');
  assert.equal(detectAuraAction('Ubuntu გაშვება და Ollama autostart'), 'setup');
  assert.equal(detectAuraAction('დახურე პანელი'), 'close');
  assert.equal(detectAuraAction('გამარჯობა, როგორ ხარ?'), 'none');
});

test('routes English voice/text commands to exact Aura visual tools', () => {
  assert.equal(detectAuraAction('Show Wi-Fi spectrum radar'), '/aura');
  assert.equal(detectAuraAction('Run network doctor'), '/doctor');
  assert.equal(detectAuraAction('Check hidden cameras and BLE'), '/cameras');
  assert.equal(detectAuraAction('Open guardian alerts'), 'guardian');
  assert.equal(detectAuraAction('Pair my phone'), 'pair');
  assert.equal(detectAuraAction('Back to Aura'), 'close');
});

test('parses valid structured JSON and rejects unknown action values safely', () => {
  const valid = parseAuraJson('{"reply":"**Opening** DNS benchmark.","action":"/dns"}', 'none');
  assert.equal(valid.reply, 'Opening DNS benchmark.');
  assert.equal(valid.action, '/dns');

  const guardian = parseAuraJson('{"reply":"Opening guardian.","action":"guardian"}', 'none');
  assert.equal(guardian.action, 'guardian');

  const unknownAction = parseAuraJson('{"reply":"Checking radar.","action":"/evil"}', '/aura');
  assert.equal(unknownAction.reply, 'Checking radar.');
  assert.equal(unknownAction.action, '/aura');

  const fallbackOnPlain = parseAuraJson('Sure, opening cameras now.', '/cameras');
  assert.equal(fallbackOnPlain.reply, 'Sure, opening cameras now.');
  assert.equal(fallbackOnPlain.action, '/cameras');
});

test('normalizes panel-shaped model JSON and never exposes raw control JSON', () => {
  const panel = parseAuraJson('{"action":"pair","panel":"guardian"}', 'none');
  assert.equal(panel.action, 'guardian');
  assert.equal(panel.reply, 'მოთხოვნილ პანელს ვხსნი.');
});

test('hides raw check result JSON from the speech bubble', () => {
  const result = parseAuraJson(
    '{"check":[{"id":"dns","status":"ok","detail":"DNS speed test complete, latency is 2ms"}]}',
    '/dns'
  );
  assert.equal(result.action, '/dns');
  assert.equal(result.reply, 'სტატუსი მიღებულია და ეკრანზე გამოჩნდება.');
});

test('strips markdown symbols for clean spoken TTS output', () => {
  const out = stripMarkdownForSpeech('### Title\n- **Ping**: `12ms`\n```js\nx=1\n```');
  assert.equal(out, 'Title Ping: 12ms');
});
