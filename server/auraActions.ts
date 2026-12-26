export type AuraAction =
  | 'none'
  | 'close'
  | '/aura'
  | '/doctor'
  | '/isp-report'
  | '/heatmap'
  | '/wifi-qr'
  | '/gaming'
  | '/dns'
  | '/cameras'
  | 'guardian'
  | 'pair'
  | 'setup';

export const ALLOWED_AURA_ACTIONS = new Set<AuraAction>([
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
]);

export function stripMarkdownForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/^#+\s+/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectAuraAction(message: string): AuraAction {
  const m = message.toLowerCase();
  if (/(დახურე|უკან აურა|უკან ნოვა|გასვლა|მხოლოდ აურა|მხოლოდ ნოვა|close panel|back to aura|back to nova|hide panel|only aura|only nova)/.test(m)) {
    return 'close';
  }
  if (/(მცველ|დარაჯ|გაფრთხილებ|შეტყობინებ|ანომალი|guardian|alerts?|watch|sentinel|intruder|monitor mode)/.test(m)) {
    return 'guardian';
  }
  if (/(კამერ|ფარულ|ტრეკერ|bluetooth|\bble\b|onvif|rtsp|camera|hidden cam|spy)/.test(m)) {
    return '/cameras';
  }
  if (/(dns|დნს|რეზოლვერ|1\.1\.1\.1|8\.8\.8\.8|cloudflare)/.test(m)) {
    return '/dns';
  }
  if (/(გეიმ|თამაშ|ჯიტერ|jitter|bufferbloat|ბაფერ|პინგ|latency|gaming|video call)/.test(m)) {
    return '/gaming';
  }
  if (/(wifi[\s-]?qr|ვაიფაი[\s-]?qr|სტუმრ.*qr|პაროლ.*qr|guest wi-?fi)/.test(m)) {
    return '/wifi-qr';
  }
  if (/(heatmap|ჰიტმეპ|ბინის რუკა|რუკა|კედლ|როუტერის ადგილი|floorplan|coverage map)/.test(m)) {
    return '/heatmap';
  }
  if (/(isp|პროვაიდერ|სლა|sla|რეპორტ|მტკიცებულებ|outage|provider report)/.test(m)) {
    return '/isp-report';
  }
  if (/(დოქტორ|დიაგნოსტ|შეამოწმე ქსელ|რა სჭირს|doctor|diagnos|health check)/.test(m)) {
    return '/doctor';
  }
  if (/(მობილურ|ტელეფონ|დაწყვილ|პინ|\bpin\b|ერთჯერად|qr კოდ|დაკავშირ|pair|phone|qr code)/.test(m)) {
    return 'pair';
  }
  if (/(windows|ubuntu|linux|ლინუქს|ვინდოუს|ci\/cd|ollama|ოლამა|ავტო|autostart|systemd|ჩამოტვირთ|setup|install)/.test(m)) {
    return 'setup';
  }
  if (/(რადარ|სპექტრ|არხ|მოწყობილობ|უსაფრთხოებ|სკან|wi-?fi|ვაიფაი|სიგნალ|radar|spectrum|dashboard|lan devices|security)/.test(m)) {
    return '/aura';
  }
  return 'none';
}

export function parseAuraJson(raw: string, fallbackAction: AuraAction): { reply: string; action: AuraAction } {
  const cleaned = raw.trim();
  const jsonStart = cleaned.indexOf('{');
  const jsonEnd = cleaned.lastIndexOf('}');
  if (jsonStart !== -1 && jsonEnd > jsonStart) {
    try {
      const parsed = JSON.parse(cleaned.slice(jsonStart, jsonEnd + 1)) as {
        reply?: unknown;
        action?: unknown;
        panel?: unknown;
        status?: unknown;
        battery_level?: unknown;
        cpu_usage?: unknown;
        memory_usage?: unknown;
        check?: unknown;
      };
      const requestedAction =
        typeof parsed.panel === 'string' && ALLOWED_AURA_ACTIONS.has(parsed.panel as AuraAction)
          ? parsed.panel
          : parsed.action;
      const candidateAction =
        typeof requestedAction === 'string' && ALLOWED_AURA_ACTIONS.has(requestedAction as AuraAction)
          ? (requestedAction as AuraAction)
          : fallbackAction;
      const reply = stripMarkdownForSpeech(typeof parsed.reply === 'string' ? parsed.reply : '');
      if (reply) {
        return {
          reply,
          action: candidateAction !== 'none' ? candidateAction : fallbackAction,
        };
      }
      if (
        typeof parsed.status === 'string' ||
        typeof parsed.battery_level === 'string' ||
        typeof parsed.cpu_usage === 'string' ||
        typeof parsed.memory_usage === 'string'
        || Array.isArray(parsed.check)
      ) {
        return {
          reply: 'სტატუსი მიღებულია და ეკრანზე გამოჩნდება.',
          action: fallbackAction,
        };
      }
      if (typeof parsed.action === 'string' || typeof parsed.panel === 'string') {
        return {
          reply: 'მოთხოვნილ პანელს ვხსნი.',
          action: candidateAction,
        };
      }
    } catch {
      // fall through to plain text
    }
  }
  return {
    reply: stripMarkdownForSpeech(cleaned),
    action: fallbackAction,
  };
}
