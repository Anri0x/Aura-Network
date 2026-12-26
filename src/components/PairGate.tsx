import { useState, type FormEvent } from 'react';
import { ArrowLeft, KeyRound, ShieldCheck, Smartphone } from 'lucide-react';
import type { Language, PairedDevice } from '../types';
import { playPairSuccessChime } from '../utils/audioChimes';

interface PairGateProps {
  language: Language;
  clientIp?: string;
  qrToken?: string;
  previewMode?: boolean;
  onExitPreview?: () => void;
  onPaired: (token: string, device: PairedDevice) => void;
}

export function PairGate({
  language,
  clientIp,
  qrToken,
  previewMode = false,
  onExitPreview,
  onPaired,
}: PairGateProps) {
  const [pin, setPin] = useState('');
  const [deviceLabel, setDeviceLabel] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isKa = language === 'ka';

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const digits = pin.replace(/\D/g, '').slice(0, 6);
    if (digits.length !== 6) {
      setError(
        isKa ? 'შეიყვანეთ 6-ნიშნა ერთჯერადი კოდი.' : 'Enter the 6-digit one-time pairing code.'
      );
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/pair/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'aura-app',
        },
        body: JSON.stringify({
          pin: digits,
          qrToken,
          deviceLabel: deviceLabel.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (data.reason === 'rate_limited') {
          setError(
            isKa
              ? `ზედმეტი ცდა. სცადეთ ${data.retryAfterSeconds ?? 60} წამში.`
              : `Too many attempts. Try again in ${data.retryAfterSeconds ?? 60}s.`
          );
        } else if (data.reason === 'expired') {
          setError(
            isKa
              ? 'კოდს ვადა გაუვიდა. ნახეთ ახალი კოდი კომპიუტერის ეკრანზე.'
              : 'Code expired. Check the fresh PIN displayed on the host computer.'
          );
        } else {
          setError(
            isKa
              ? 'არასწორი კოდი. შეამოწმეთ კომპიუტერის ეკრანზე.'
              : 'Invalid pairing code. Check the host computer screen.'
          );
        }
        return;
      }

      playPairSuccessChime();
      onPaired(data.token, data.device);
    } catch {
      setError(
        isKa
          ? 'სერვერთან კავშირი ვერ მოხერხდა.'
          : 'Could not reach the local host server.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--bg)] text-[var(--ink)]">
      <div className="w-full max-w-md bg-[var(--panel)] border border-[var(--line)] rounded-2xl p-6 sm:p-8 space-y-6">
        {previewMode && onExitPreview && (
          <button
            type="button"
            onClick={onExitPreview}
            className="inline-flex items-center gap-2 text-xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink)] transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            {isKa ? 'უკან ჰოსტზე დაბრუნება' : 'Back to host dashboard'}
          </button>
        )}

        <div className="space-y-2">
          <div className="w-11 h-11 rounded-xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center text-blue-500">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <h1 className="text-xl font-semibold tracking-tight">
            {isKa ? 'მოწყობილობის დაწყვილება' : 'Pair this device'}
          </h1>
          <p className="text-sm text-[var(--ink-muted)] leading-relaxed">
            {isKa
              ? qrToken
                ? 'QR მიღებულია. უსაფრთხოებისთვის შეიყვანეთ კომპიუტერის ეკრანზე ნაჩვენები ერთჯერადი 6-ნიშნა PIN-იც.'
                : 'შეიყვანეთ ერთჯერადი 6-ნიშნა კოდი, რომელიც ჩანს კომპიუტერის ეკრანზე.'
              : qrToken
              ? 'QR received. For security, also enter the one-time 6-digit PIN shown on the host computer.'
              : 'Enter the single-use 6-digit code shown on your computer screen.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="pair-pin" className="block text-xs font-medium text-[var(--ink-muted)]">
              {isKa ? 'ერთჯერადი 6-ნიშნა PIN კოდი' : 'One-time 6-digit PIN'}
            </label>
            <div className="relative">
              <KeyRound className="w-4 h-4 text-[var(--ink-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                id="pair-pin"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="000000"
                value={pin}
                onChange={(e) => {
                  setPin(e.target.value.replace(/\D/g, '').slice(0, 6));
                  if (error) setError(null);
                }}
                className="w-full h-12 pl-10 pr-4 bg-[var(--panel-muted)] border border-[var(--line)] rounded-lg text-center text-2xl font-mono-tabular tracking-[0.35em] focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="pair-label" className="block text-xs font-medium text-[var(--ink-muted)]">
              {isKa ? 'მოწყობილობის სახელი (არასავალდებულო)' : 'Device name (optional)'}
            </label>
            <div className="relative">
              <Smartphone className="w-4 h-4 text-[var(--ink-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                id="pair-label"
                type="text"
                maxLength={40}
                placeholder={isKa ? 'მაგ. ჩემი ტელეფონი' : 'e.g. My Phone'}
                value={deviceLabel}
                onChange={(e) => setDeviceLabel(e.target.value)}
                className="w-full h-10 pl-10 pr-3 bg-[var(--panel-muted)] border border-[var(--line)] rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

          {error && (
            <div className="text-xs text-red-500 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2.5">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || pin.length !== 6}
            className="w-full h-11 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-medium transition-colors cursor-pointer"
          >
            {submitting
              ? isKa
                ? 'მოწმდება...'
                : 'Verifying...'
              : isKa
              ? 'დაკავშირება'
              : 'Verify & Connect'}
          </button>
        </form>

        <div className="pt-3 border-t border-[var(--line)] flex items-center justify-between text-xs text-[var(--ink-muted)]">
          <span>{isKa ? 'ლოკალური Wi-Fi დაცვა' : 'Same Wi-Fi pairing guard'}</span>
          {clientIp && <span className="font-mono-tabular">{clientIp}</span>}
        </div>
      </div>
    </div>
  );
}
