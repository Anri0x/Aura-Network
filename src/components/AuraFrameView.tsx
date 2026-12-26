import { ArrowLeft, ExternalLink, QrCode, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AURA_TOOLS, type AuraPagePath, type Language, type ThemeMode } from '../types';

interface AuraFrameViewProps {
  language: Language;
  theme: ThemeMode;
  path: AuraPagePath;
  auraReady: boolean;
  auraError?: string | null;
  onSelectPath: (path: AuraPagePath) => void;
  onBackToAura: () => void;
  onOpenPair: () => void;
}

function writeShellPreferences(language: Language, theme: ThemeMode): void {
  try {
    // aura-engine/shell.js reads JSON-encoded "theme" and "lang" from same-origin localStorage
    localStorage.setItem('theme', JSON.stringify(theme));
    localStorage.setItem('lang', JSON.stringify(language));
  } catch {
    // ignore storage errors
  }
}

export function AuraFrameView({
  language,
  theme,
  path,
  auraReady,
  auraError,
  onSelectPath,
  onBackToAura,
  onOpenPair,
}: AuraFrameViewProps) {
  const isKa = language === 'ka';
  const [reloadNonce, setReloadNonce] = useState(0);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const prevLangRef = useRef<Language>(language);

  // Sync theme & language into same-origin localStorage before and after iframe loads
  useEffect(() => {
    writeShellPreferences(language, theme);
    const doc = iframeRef.current?.contentDocument;
    if (doc?.documentElement) {
      doc.documentElement.dataset.theme = theme;
    }
  }, [theme, language]);

  // Trigger a clean reload when language switches so Aura's own i18n text updates immediately
  useEffect(() => {
    if (prevLangRef.current !== language) {
      prevLangRef.current = language;
      writeShellPreferences(language, theme);
      setReloadNonce((n) => n + 1);
    }
  }, [language, theme]);

  const handleLoad = () => {
    writeShellPreferences(language, theme);
    const doc = iframeRef.current?.contentDocument;
    if (doc?.documentElement) {
      doc.documentElement.dataset.theme = theme;
      doc.documentElement.classList.add('aura-embed');
    }
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 bg-[var(--bg)]">
      {/* Slim contextual switcher for all 8 original Aura tools */}
      <div className="px-3 sm:px-5 py-2 border-b border-[var(--line)] bg-[var(--panel)] flex items-center gap-2 overflow-x-auto shrink-0">
        <button
          type="button"
          onClick={onBackToAura}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--line)] hover:bg-[var(--panel-muted)] text-[var(--ink)] whitespace-nowrap shrink-0 cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          {isKa ? 'აურა' : 'Aura'}
        </button>

        <div className="w-px h-5 bg-[var(--line)] shrink-0 mx-0.5" />

        <div className="flex items-center gap-1 flex-1 min-w-0">
          {AURA_TOOLS.map((tool) => {
            const active = path === tool.path;
            return (
              <button
                key={tool.path}
                type="button"
                onClick={() => onSelectPath(tool.path)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  active
                    ? 'bg-blue-600 text-white'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--panel-muted)]'
                }`}
              >
                {isKa ? tool.labelKa : tool.labelEn}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 shrink-0 pl-2">
          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            aria-label="Reload Aura page"
            className="w-8 h-8 rounded-lg border border-[var(--line)] flex items-center justify-center text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--panel-muted)] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
          <a
            href={path}
            target="_blank"
            rel="noreferrer"
            aria-label="Open tool in new tab"
            className="w-8 h-8 rounded-lg border border-[var(--line)] flex items-center justify-center text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--panel-muted)]"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <button
            type="button"
            onClick={onOpenPair}
            aria-label="Open mobile pairing QR"
            className="w-8 h-8 rounded-lg border border-[var(--line)] flex items-center justify-center text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--panel-muted)] cursor-pointer"
          >
            <QrCode className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {!auraReady ? (
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-[var(--panel)] border border-[var(--line)] rounded-xl p-6 text-center space-y-2">
            <h2 className="text-base font-semibold text-[var(--ink)]">
              {isKa ? 'Aura Python ძრავი ვერ ჩაირთო' : 'Aura Python engine is not running'}
            </h2>
            <p className="text-xs text-[var(--ink-muted)] leading-relaxed">
              {auraError ||
                (isKa
                  ? 'დარწმუნდით, რომ Python 3 დაყენებულია Windows-ზე ან Ubuntu-ზე და გაუშვით start-windows.bat / start-ubuntu.sh.'
                  : 'Ensure Python 3 is installed on Windows or Ubuntu and run start-windows.bat or start-ubuntu.sh.')}
            </p>
          </div>
        </div>
      ) : (
        <iframe
          ref={iframeRef}
          key={`${path}-${reloadNonce}`}
          src={path}
          onLoad={handleLoad}
          title={`Aura ${path}`}
          className="flex-1 w-full border-0 min-h-0 bg-[var(--bg)]"
        />
      )}
    </div>
  );
}
