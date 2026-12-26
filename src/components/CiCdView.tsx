import { useState } from 'react';
import { Check, Copy, GitBranch, Terminal } from 'lucide-react';
import type { Language } from '../types';

interface CiCdViewProps {
  language: Language;
  lanIp: string;
  port: number;
  auraReady: boolean;
}

export function CiCdView({ language, lanIp, port, auraReady }: CiCdViewProps) {
  const isKa = language === 'ka';
  const [copiedId, setCopiedId] = useState<string | null>(null);

  async function copy(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // ignore
    }
  }

  const commands = [
    {
      id: 'ubuntu',
      titleEn: 'Ubuntu / Linux (1-Click Launcher + Optional Local LLM)',
      titleKa: 'Ubuntu / Linux (1-კლიკით გაშვება + ლოკალური LLM)',
      code: `chmod +x start-ubuntu.sh install-autostart-ubuntu.sh\n./start-ubuntu.sh\n\n# Auto-start on laptop login (systemd user service):\n./install-autostart-ubuntu.sh\n\n# With local Ollama LLM download (llama3.2):\n./start-ubuntu.sh --with-llm\n\n# Open mobile port in ufw firewall:\nsudo ufw allow 8000/tcp`,
    },
    {
      id: 'windows',
      titleEn: 'Windows 10 / 11 (1-Click Launcher + Autostart)',
      titleKa: 'Windows 10 / 11 (გაშვება + ავტო-ჩართვა)',
      code: `start-windows.bat\n\n:: Auto-start silently on Windows login (no admin):\ninstall-autostart-windows.bat\n\n:: Or with local Ollama LLM pull:\nstart-windows.bat --with-llm`,
    },
    {
      id: 'tests',
      titleEn: 'Run Full CI Checks (TypeScript + Node + 30 Python Tests)',
      titleKa: 'ყველა ტესტის გაშვება (TS + Node + 30 Python ტესტი)',
      code: `npm run lint\nnpm test\nnpm run test:python\nnpm run build`,
    },
    {
      id: 'ollama',
      titleEn: 'Local Offline LLM (Ollama) Setup',
      titleKa: 'ოფლაინ AI (Ollama) ჩამოტვირთვა და გაშვება',
      code: `# Install Ollama from https://ollama.com\nollama serve\nollama pull llama3.2`,
    },
  ];

  const stages = [
    {
      name: isKa ? '1. TypeScript შემოწმება' : '1. Typecheck (npm run lint)',
      detail: isKa
        ? 'ამოწმებს React, Node და Shared ტიპებს.'
        : 'Validates React, Express server, and shared TypeScript definitions.',
    },
    {
      name: isKa ? '2. PIN / QR უსაფრთხოების ტესტები' : '2. One-Time PIN & QR Tests (npm test)',
      detail: isKa
        ? 'ამოწმებს ერთჯერად კოდს, QR ტოკენის მოხმარებას, ლიმიტირებას და მოწყობილობის გათიშვას.'
        : 'Tests single-use PIN rotation, QR consumption, rate limiting, expiry, and revocation.',
    },
    {
      name: isKa ? '3. Aura-ს 30 ორიგინალი Python ტესტი' : '3. Original Aura Python Test Suite (30 tests)',
      detail: isKa
        ? 'ამოწმებს aura-engine/server.py, DNS, Doctor, Heatmap, Wi-Fi QR, i18n და უსაფრთხოებას Ubuntu & Windows-ზე.'
        : 'Runs all 30 original Aura unittest checks across Ubuntu and Windows runners.',
    },
    {
      name: isKa ? '4. Windows & Ubuntu Release არქივი (CD)' : '4. Ready-to-Run Release Bundle (CD)',
      detail: isKa
        ? 'ქმნის aura-bundle.zip პაკეტს Aura-ს სრული ძრავით, ტესტებითა და ავტო-ჩართვის სკრიპტებით.'
        : 'Packages dist/, server/, aura-engine/, tests/, launchers, and autostart scripts into a release zip.',
    },
  ];

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-xl font-semibold tracking-tight text-[var(--ink)]">
            {isKa ? 'Windows / Ubuntu გაშვება, LLM და CI/CD' : 'Windows / Ubuntu Launch, LLM & CI/CD'}
          </h2>
          <p className="text-sm text-[var(--ink-muted)]">
            {isKa
              ? `მობილური წვდომა იმავე Wi-Fi-ზე: http://${lanIp}:${port} · Aura Python ძრავი: ${
                  auraReady ? 'აქტიურია' : 'მოლოდინშია'
                }`
              : `Mobile LAN URL: http://${lanIp}:${port} · Aura Python engine: ${
                  auraReady ? 'active' : 'standby'
                }`}
          </p>
        </div>
      </div>

      <div className="bg-[var(--panel)] border border-[var(--line)] rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[var(--line)] flex items-center gap-2 text-sm font-semibold text-[var(--ink)]">
          <GitBranch className="w-4 h-4 text-blue-500" />
          .github/workflows/ci.yml — Aura
        </div>
        <div className="divide-y divide-[var(--line)]">
          {stages.map((s) => (
            <div key={s.name} className="px-5 py-3.5 space-y-0.5">
              <div className="text-sm font-medium text-[var(--ink)]">{s.name}</div>
              <div className="text-xs text-[var(--ink-muted)]">{s.detail}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {commands.map((cmd) => (
          <div key={cmd.id} className="bg-[var(--panel)] border border-[var(--line)] rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--ink)]">
                <Terminal className="w-3.5 h-3.5 text-[var(--ink-muted)]" />
                {isKa ? cmd.titleKa : cmd.titleEn}
              </span>
              <button
                type="button"
                onClick={() => copy(cmd.id, cmd.code)}
                className="inline-flex items-center gap-1 text-xs text-[var(--ink-muted)] hover:text-[var(--ink)] transition-colors cursor-pointer"
              >
                {copiedId === cmd.id ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {copiedId === cmd.id ? (isKa ? 'კოპირებულია' : 'Copied') : isKa ? 'კოპი' : 'Copy'}
              </button>
            </div>
            <pre className="p-4 text-xs font-mono-tabular text-[var(--ink)] bg-[var(--panel-muted)] overflow-x-auto leading-relaxed">
              {cmd.code}
            </pre>
          </div>
        ))}
      </div>
    </div>
  );
}
