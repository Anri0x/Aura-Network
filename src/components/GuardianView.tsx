import { CheckCheck, RefreshCw, Shield, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { GuardianStatus, Language } from '../types';

interface GuardianViewProps {
  language: Language;
  status: GuardianStatus | null;
  onScanNow: () => Promise<void>;
  onToggleEnabled: (enabled: boolean) => Promise<void>;
  onIntervalChange: (seconds: number) => Promise<void>;
  onAckAll: () => Promise<void>;
  onClearEvents: () => Promise<void>;
}

export function GuardianView({
  language,
  status,
  onScanNow,
  onToggleEnabled,
  onIntervalChange,
  onAckAll,
  onClearEvents,
}: GuardianViewProps) {
  const isKa = language === 'ka';
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  }

  const events = status?.events ?? [];
  const enabled = status?.enabled ?? true;
  const unread = status?.unreadCount ?? 0;

  return (
    <div className="aura-terminal-page max-w-5xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            {unread > 0 ? (
              <ShieldAlert className="w-5 h-5 text-amber-500" />
            ) : enabled ? (
              <ShieldCheck className="w-5 h-5 text-emerald-500" />
            ) : (
              <Shield className="w-5 h-5 text-[var(--ink-muted)]" />
            )}
            <h2 className="text-xl font-semibold tracking-tight text-[var(--ink)]">
              {isKa ? 'უსაფრთხოების მცველი' : 'Security Guardian'}
            </h2>
          </div>
          <p className="text-sm text-[var(--ink-muted)]">
            {isKa
              ? 'აკონტროლებს რეალურ LAN მოწყობილობებს, უსაფრთხოების შენიშვნებს და კავშირის სტაბილურობას.'
              : 'Monitors real LAN devices, security findings, and connectivity shifts automatically.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => run(onScanNow)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border border-cyan-500/50 bg-cyan-500/10 text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
            {isKa ? 'შემოწმება ახლა' : 'Scan now'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => run(() => onToggleEnabled(!enabled))}
            className="px-3.5 py-2 text-xs font-medium border border-[var(--line)] bg-transparent hover:bg-[var(--panel-muted)] text-[var(--ink)] disabled:opacity-50 cursor-pointer"
          >
            {enabled ? (isKa ? 'პაუზა' : 'Pause') : isKa ? 'ჩართვა' : 'Enable'}
          </button>
        </div>
      </div>

      {/* Real-time snapshot cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="aura-terminal-cell">
          <div className="text-[11px] uppercase tracking-wide text-[var(--ink-muted)]">
            {isKa ? 'სტატუსი' : 'Monitor'}
          </div>
          <div className="mt-1 text-base font-semibold text-[var(--ink)]">
            {enabled ? (isKa ? 'აქტიურია' : 'Active') : isKa ? 'შეჩერებულია' : 'Paused'}
          </div>
        </div>
        <div className="aura-terminal-cell">
          <div className="text-[11px] uppercase tracking-wide text-[var(--ink-muted)]">
            {isKa ? 'მოწყობილობები' : 'Visible devices'}
          </div>
          <div className="mt-1 text-base font-semibold font-mono-tabular text-[var(--ink)]">
            {status?.baselineReady ? status.current.deviceCount : '—'}
          </div>
        </div>
        <div className="aura-terminal-cell">
          <div className="text-[11px] uppercase tracking-wide text-[var(--ink-muted)]">
            {isKa ? 'შენიშვნები' : 'Findings'}
          </div>
          <div className="mt-1 text-base font-semibold font-mono-tabular text-[var(--ink)]">
            {status?.current.securityFindings !== null && status?.current.securityFindings !== undefined
              ? status.current.securityFindings
              : '—'}
          </div>
        </div>
        <div className="aura-terminal-cell">
          <div className="text-[11px] uppercase tracking-wide text-[var(--ink-muted)]">
            {isKa ? 'დაყოვნება' : 'Avg latency'}
          </div>
          <div className="mt-1 text-base font-semibold font-mono-tabular text-[var(--ink)]">
            {status?.current.averageLatencyMs !== null && status?.current.averageLatencyMs !== undefined
              ? `${status.current.averageLatencyMs} ms`
              : isKa
              ? 'უცნობია'
              : 'N/A'}
          </div>
        </div>
      </div>

      {/* Interval selector */}
      <div className="aura-terminal-block px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-[var(--ink-muted)]">
          {isKa ? 'ავტომატური შემოწმების ინტერვალი' : 'Automatic scan interval'}
          {status?.lastScanAt && (
            <span className="ml-2 font-mono-tabular text-[var(--ink)]">
              · {isKa ? 'ბოლო:' : 'Last:'}{' '}
              {new Date(status.lastScanAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
              })}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {[30, 60, 120, 300].map((sec) => {
            const active = (status?.intervalSeconds ?? 60) === sec;
            return (
              <button
                key={sec}
                type="button"
                disabled={busy}
                onClick={() => run(() => onIntervalChange(sec))}
                className={`px-2.5 py-1 text-xs font-medium rounded-lg border cursor-pointer ${
                  active
                    ? 'border-blue-500 bg-blue-600 text-white'
                    : 'border-[var(--line)] text-[var(--ink-muted)] hover:text-[var(--ink)]'
                }`}
              >
                {sec < 60 ? `${sec}s` : `${sec / 60}m`}
              </button>
            );
          })}
        </div>
      </div>

      {/* Real event feed */}
      <div className="aura-terminal-block overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--line)] flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-semibold text-[var(--ink)]">
            {isKa ? 'რეალური მოვლენების ჟურნალი' : 'Live Event Log'}
            {unread > 0 && (
              <span className="ml-2 text-xs font-medium text-amber-500">
                ({unread} {isKa ? 'წაუკითხავი' : 'unread'})
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {unread > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => run(onAckAll)}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg border border-[var(--line)] text-[var(--ink)] hover:bg-[var(--panel-muted)] cursor-pointer"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                {isKa ? 'ყველა წაკითხულია' : 'Mark read'}
              </button>
            )}
            {events.length > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => run(onClearEvents)}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {isKa ? 'გასუფთავება' : 'Clear'}
              </button>
            )}
          </div>
        </div>

        {events.length === 0 ? (
          <div className="px-4 py-10 text-center text-sm text-[var(--ink-muted)]">
            {isKa
              ? 'მოვლენები ჯერ არ არის. დააჭირეთ „შემოწმება ახლა“ რეალური საწყისი სურათისთვის.'
              : 'No events recorded yet. Run a scan to capture the real baseline.'}
          </div>
        ) : (
          <div className="divide-y divide-[var(--line)]">
            {events.map((ev) => {
              const bar =
                ev.severity === 'critical'
                  ? 'bg-red-500'
                  : ev.severity === 'warn'
                  ? 'bg-amber-500'
                  : 'bg-blue-500';
              return (
                <div key={ev.id} className="px-4 py-3 flex items-start gap-3">
                  <span className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${bar}`} />
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-medium text-[var(--ink)]">
                        {isKa ? ev.titleKa : ev.titleEn}
                      </span>
                      <span className="text-[11px] font-mono-tabular text-[var(--ink-muted)]">
                        {new Date(ev.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-[var(--ink-muted)] break-words">
                      {isKa ? ev.detailKa : ev.detailEn}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
