let sharedCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedCtx) {
    sharedCtx = new Ctor();
  }
  if (sharedCtx.state === 'suspended') {
    sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

export function unlockAudio(): void {
  getAudioContext();
}

function playTone(
  ctx: AudioContext,
  freq: number,
  startOffset: number,
  duration: number,
  gainPeak: number,
  type: OscillatorType = 'sine'
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  const now = ctx.currentTime + startOffset;

  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.025);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(now);
  osc.stop(now + duration + 0.02);
}

export function playWakeChime(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  playTone(ctx, 440, 0.0, 0.24, 0.06, 'sine');
  playTone(ctx, 554.37, 0.09, 0.26, 0.055, 'sine');
  playTone(ctx, 659.25, 0.18, 0.38, 0.065, 'triangle');
  playTone(ctx, 880, 0.28, 0.52, 0.05, 'sine');
}

export function playListenChime(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  playTone(ctx, 587.33, 0.0, 0.14, 0.05, 'sine');
  playTone(ctx, 880, 0.07, 0.18, 0.045, 'sine');
}

export function playStopChime(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  playTone(ctx, 659.25, 0.0, 0.12, 0.04, 'sine');
  playTone(ctx, 493.88, 0.07, 0.16, 0.035, 'sine');
}

export function playPairSuccessChime(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  playTone(ctx, 523.25, 0.0, 0.15, 0.045, 'triangle');
  playTone(ctx, 659.25, 0.08, 0.18, 0.045, 'triangle');
  playTone(ctx, 783.99, 0.16, 0.28, 0.05, 'sine');
}
