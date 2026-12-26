import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
} from 'lucide-react';
import type { Language, PairHostInfo } from '../types';

interface MobilePairViewProps {
  language: Language;
  onOpenMobilePreview: () => void;
}

function formatClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function MobilePairView({ language, onOpenMobilePreview }: MobilePairViewProps) {
  const isKa = language === 'ka';
  const [info, setInfo] = useState<PairHostInfo | null>(null);
  const [selectedIp, setSelectedIp] = useState<string>('');
  const [secondsLeft, setSecondsLeft] = useState(300);
  const [loading, setLoading] = useState(true);
  const [rotating, setRotating] = useState(false);
  const [copiedKey, setCopiedKey] = useState<'url' | 'pin' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadInfo = useCallback(async (ipOverride?: string) => {
    setError(null);
    try {
      const q = ipOverride ? `?ip=${encodeURIComponent(ipOverride)}` : '';
      const res = await fetch(`/api/pair/info${q}`);
      if (!res.ok) {
        if (res.status === 403) {
          setError(
            isKa
              ? 'QR და PIN კოდის მართვა მხოლოდ ჰოსტ-კომპიუტერიდანაა ხელმისაწვდომი.'
              : 'Pairing codes and QR management are only accessible from the host computer.'
          );
        } else {
          setError(`HTTP ${res.status}`);
        }
        return;
      }
      const data = (await res.json()) as PairHostInfo;
      setInfo(data);
      setSecondsLeft(data.ttlSeconds);
      if (!ipOverride && data.lanAddresses.length > 0) {
        setSelectedIp(data.lanAddresses[0]);
      }
    } catch {
      setError(isKa ? 'მონაცემების ჩატვირთვა ვერ მოხერხდა.' : 'Failed to load pairing details.');
    } finally {
      setLoading(false);
    }
  }, [isKa]);

  useEffect(() => {
    loadInfo();
  }, [loadInfo]);

  useEffect(() => {
    if (!info) return;
    const timer = window.setInterval(() => {
      const remaining = Math.ceil((info.expiresAt - Date.now()) / 1000);
      if (remaining <= 0) {
        loadInfo(selectedIp || undefined);
      } else {
        setSecondsLeft(remaining);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [info, loadInfo, selectedIp]);

  async function handleRotate() {
    setRotating(true);
    try {
      const res = await fetch('/api/pair/rotate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'aura-app',
        },
        body: JSON.stringify({ ip: selectedIp || undefined }),
      });
      if (res.ok) {
        const data = await res.json();
        setInfo((prev) =>
          prev
            ? {
                ...prev,
                pin: data.pin,
                expiresAt: data.expiresAt,
                ttlSeconds: data.ttlSeconds,
                pairUrl: data.pairUrl,
                baseUrl: data.baseUrl,
                qrDataUrl: data.qrDataUrl,
              }
            : prev
        );
        setSecondsLeft(data.ttlSeconds);
      }
    } finally {
      setRotating(false);
    }
  }

  async function handleRevoke(deviceId: string) {
    const res = await fetch(`/api/pair/devices/${encodeURIComponent(deviceId)}`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'aura-app' },
    });
    if (res.ok) {
      const data = await res.json();
      setInfo((prev) => (prev ? { ...prev, devices: data.devices } : prev));
    }
  }

  async function copyText(text: string, key: 'url' | 'pin') {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      // ignore clipboard restrictions
    }
  }

  if (loading) {
    return (
      <div className="p-6 text-sm text-[var(--ink-muted)]">
        {isKa ? 'QR კოდი მზადდება...' : 'Generating QR pairing credentials...'}
      </div>
    );
  }

  if (error || !info) {
    return (
      <div className="bg-[var(--panel)] border border-[var(--line)] rounded-xl p-6 space-y-2">
        <h2 className="text-base font-semibold">
          {isKa ? 'მობილური დაკავშირება (PIN / QR)' : 'Mobile Pairing (PIN & QR)'}
        </h2>
        <p className="text-sm text-[var(--ink-muted)]">{error}</p>
      </div>
    );
  }

  const spacedPin = `${info.pin.slice(0, 3)} ${info.pin.slice(3, 6)}`;
  const pct = Math.max(0, Math.min(100, (secondsLeft / 300) * 100));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-xl font-semibold tracking-tight">
            {isKa ? 'მობილური დაწყვილება (ერთჯერადი PIN და QR)' : 'Mobile Pairing (One-Time PIN & QR)'}
          </h2>
          <p className="text-sm text-[var(--ink-muted)]">
            {isKa
              ? 'ტელეფონით იმავე Wi-Fi-ზე აკრიფეთ ქვემოთ მითითებული IP მისამართი და შეიყვანეთ 6-ნიშნა კოდი, ან უბრალოდ დაასკანერეთ QR.'
              : 'Open the local IP address from your phone on the same Wi-Fi and enter the 6-digit PIN, or scan the QR code for instant single-use pairing.'}
          </p>
        </div>

        <button
          type="button"
          onClick={onOpenMobilePreview}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-[var(--line)] bg-[var(--panel)] hover:bg-[var(--panel-muted)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Eye className="w-3.5 h-3.5" />
          {isKa ? 'მობილური PIN ეკრანის ტესტი' : 'Test Mobile PIN Screen'}
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* QR Code Card */}
        <div className="lg:col-span-5 bg-[var(--panel)] border border-[var(--line)] rounded-xl p-6 flex flex-col items-center justify-between gap-5">
          <div className="w-full flex items-center justify-between text-xs text-[var(--ink-muted)]">
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--ink)]">
              <QrCode className="w-4 h-4 text-blue-500" />
              {isKa ? 'სწრაფი დაკავშირების QR' : 'Instant Pair QR Code'}
            </span>
            <span className="font-mono-tabular">{isKa ? 'ერთჯერადი' : 'Single-use'}</span>
          </div>

          <div className="bg-white p-3.5 rounded-xl border border-slate-200">
            <img
              src={info.qrDataUrl}
              alt="One-time LAN pairing QR code"
              className="w-[210px] h-[210px] block"
            />
          </div>

          <div className="w-full space-y-2">
            {info.lanAddresses.length > 1 && (
              <div className="flex items-center gap-2 text-xs">
                <span className="text-[var(--ink-muted)] shrink-0">
                  {isKa ? 'აირჩიეთ IP:' : 'Network IP:'}
                </span>
                <select
                  value={selectedIp}
                  onChange={(e) => {
                    setSelectedIp(e.target.value);
                    loadInfo(e.target.value);
                  }}
                  className="flex-1 bg-[var(--panel-muted)] border border-[var(--line)] rounded-md px-2 py-1 font-mono-tabular text-xs"
                >
                  {info.lanAddresses.map((ip) => (
                    <option key={ip} value={ip}>
                      {ip}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={info.baseUrl}
                className="flex-1 h-9 px-3 bg-[var(--panel-muted)] border border-[var(--line)] rounded-lg text-xs font-mono-tabular truncate"
              />
              <button
                type="button"
                onClick={() => copyText(info.baseUrl, 'url')}
                className="h-9 px-3 inline-flex items-center gap-1.5 text-xs font-medium rounded-lg border border-[var(--line)] hover:bg-[var(--panel-muted)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedKey === 'url' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedKey === 'url' ? (isKa ? 'კოპირებულია' : 'Copied') : isKa ? 'კოპი' : 'Copy'}
              </button>
            </div>
          </div>
        </div>

        {/* One-Time 6-Digit PIN Card */}
        <div className="lg:col-span-7 bg-[var(--panel)] border border-[var(--line)] rounded-xl p-6 flex flex-col justify-between gap-6">
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--ink)]">
                <ShieldCheck className="w-4 h-4 text-emerald-500" />
                {isKa ? 'აქტიური ერთჯერადი PIN კოდი' : 'Active One-Time Pairing PIN'}
              </span>
              <span className="text-xs text-[var(--ink-muted)] font-mono-tabular">
                {isKa ? `ვადა: ${formatClock(secondsLeft)}` : `Expires in ${formatClock(secondsLeft)}`}
              </span>
            </div>

            <div className="py-6 px-4 bg-[var(--panel-muted)] border border-[var(--line)] rounded-xl flex items-center justify-center gap-4">
              <span className="text-4xl sm:text-5xl font-semibold tracking-[0.22em] font-mono-tabular text-[var(--ink)] select-all">
                {spacedPin}
              </span>
            </div>

            <div className="w-full h-1.5 bg-[var(--panel-muted)] rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-500 transition-transform origin-left duration-500"
                style={{ transform: `scaleX(${pct / 100})` }}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={handleRotate}
                disabled={rotating}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${rotating ? 'animate-spin' : ''}`} />
                {isKa ? 'კოდის განახლება' : 'Rotate Code Now'}
              </button>

              <button
                type="button"
                onClick={() => copyText(info.pin, 'pin')}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-[var(--line)] hover:bg-[var(--panel-muted)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedKey === 'pin' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedKey === 'pin' ? (isKa ? 'PIN კოპირებულია' : 'PIN Copied') : isKa ? 'PIN-ის კოპირება' : 'Copy PIN'}
              </button>
            </div>
          </div>

          <div className="pt-4 border-t border-[var(--line)] space-y-2 text-xs text-[var(--ink-muted)] leading-relaxed">
            <p>
              {isKa
                ? '1. ყოველი წარმატებული დაკავშირებისთანავე PIN და QR კოდი ავტომატურად იცვლება (ერთჯერადი გამოყენება).'
                : '1. Both the PIN and QR token rotate automatically immediately after a single successful pairing.'}
            </p>
            <p>
              {isKa
                ? '2. 5 არასწორი ცდის შემდეგ მოწყობილობის IP იბლოკება 60 წამით brute-force შეტევებისგან დასაცავად.'
                : '2. After 5 failed attempts, that IP is rate-limited for 60 seconds to prevent guessing.'}
            </p>
          </div>
        </div>
      </div>

      {/* Paired Devices Table */}
      <div className="bg-[var(--panel)] border border-[var(--line)] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--line)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Smartphone className="w-4 h-4 text-[var(--ink-muted)]" />
            <h3 className="text-sm font-semibold">
              {isKa ? 'დაკავშირებული მოწყობილობები' : 'Paired Devices'}
            </h3>
          </div>
          <span className="text-xs text-[var(--ink-muted)] font-mono-tabular">
            {info.devices.length} {isKa ? 'აქტიური' : 'active'}
          </span>
        </div>

        {info.devices.length === 0 ? (
          <div className="px-5 py-10 text-center space-y-1.5">
            <p className="text-sm font-medium">
              {isKa ? 'ჯერ არცერთი მობილური არ არის დაკავშირებული' : 'No mobile devices paired yet'}
            </p>
            <p className="text-xs text-[var(--ink-muted)]">
              {isKa
                ? 'დაასკანერეთ QR კოდი ან შეიყვანეთ PIN ტელეფონზე.'
                : 'Scan the QR code above or click "Test Mobile PIN Screen" to try the one-time flow.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead>
                <tr className="border-b border-[var(--line)] text-xs text-[var(--ink-muted)]">
                  <th className="px-5 py-2.5 font-medium">{isKa ? 'მოწყობილობა' : 'Device'}</th>
                  <th className="px-5 py-2.5 font-medium">IP</th>
                  <th className="px-5 py-2.5 font-medium">{isKa ? 'დაწყვილდა' : 'Paired'}</th>
                  <th className="px-5 py-2.5 font-medium text-right">{isKa ? 'მოქმედება' : 'Action'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {info.devices.map((d) => (
                  <tr key={d.id} className="hover:bg-[var(--panel-muted)] transition-colors">
                    <td className="px-5 py-3 font-medium">{d.label}</td>
                    <td className="px-5 py-3 font-mono-tabular text-xs text-[var(--ink-muted)]">{d.ip}</td>
                    <td className="px-5 py-3 font-mono-tabular text-xs text-[var(--ink-muted)]">
                      {new Date(d.pairedAt).toLocaleTimeString()}
                    </td>
                    <td className="px-5 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleRevoke(d.id)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-red-500 hover:bg-red-500/10 rounded-md transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        {isKa ? 'გათიშვა' : 'Revoke'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
