import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Activity,
  Camera,
  FileText,
  Gamepad2,
  GitBranch,
  Globe,
  LayoutGrid,
  LogOut,
  Map,
  Mic,
  MicOff,
  Moon,
  QrCode,
  Radio,
  Send,
  Settings,
  Shield,
  ShieldAlert,
  Square,
  Sun,
  Wifi,
  X,
} from 'lucide-react';
import { AuraFrameView } from './components/AuraFrameView';
import { CiCdView } from './components/CiCdView';
import { GuardianView } from './components/GuardianView';
import { MobilePairView } from './components/MobilePairView';
import { NovaRobot } from './components/NovaRobot';
import { PairGate } from './components/PairGate';
import { SpeechBubble } from './components/SpeechBubble';
import { useVoiceAssistant } from './hooks/useVoiceAssistant';
import {
  AURA_TOOLS,
  type AuraAction,
  type AuraAiConfig,
  type AuraPagePath,
  type ChatMessage,
  type GuardianStatus,
  type Language,
  type PairStatus,
  type Provider,
  type RobotState,
  type ThemeMode,
} from './types';
import {
  playListenChime,
  playStopChime,
  playWakeChime,
  unlockAudio,
} from './utils/audioChimes';

const PREF_KEY = 'aura_net_intel_prefs_v1';

const TOOL_ICONS: Record<AuraPagePath, typeof Radio> = {
  '/aura': Radio,
  '/doctor': Activity,
  '/isp-report': FileText,
  '/heatmap': Map,
  '/wifi-qr': Wifi,
  '/gaming': Gamepad2,
  '/dns': Globe,
  '/cameras': Camera,
};

type ActivePanel =
  | null
  | { kind: 'aura'; path: AuraPagePath }
  | { kind: 'guardian' }
  | { kind: 'pair' }
  | { kind: 'setup' };

const INTRO_TEXT: Record<Language, string> = {
  ka: 'სისტემები ჩართულია. გამარჯობა, მე ვარ აურა. მითხარით რა შევამოწმო — Wi‑Fi რადარი, უსაფრთხოების მცველი, ქსელის დიაგნოსტიკა, DNS, კამერები, ბინის რუკა, გეიმინგი, ISP რეპორტი თუ მობილურის QR.',
  en: 'Systems online. I am Aura. Ask me to open any tool — radar, guardian alerts, doctor, DNS, cameras, heatmap, gaming, ISP report, or mobile QR.',
};

const WELCOME_BUBBLE: Record<Language, string> = {
  ka: 'გამარჯობა! მზად ვარ. დააჭირეთ გაღვიძებას.',
  en: 'Hello! Ready when you are. Tap Wake Up to start.',
};

const QUICK_ACTIONS: Record<Language, string[]> = {
  ka: ['გახსენი Wi‑Fi რადარი', 'გახსენი Guardian-ის გაფრთხილებები', 'DNS ტესტი', 'მობილურის QR'],
  en: ['Open Wi-Fi radar', 'Guardian alerts', 'DNS benchmark', 'Mobile QR'],
};

interface Prefs {
  language: Language;
  theme: ThemeMode;
  provider: Provider;
  ollamaModel: string;
  autoSpeak: boolean;
}

interface LiveMetrics {
  adapter?: string;
  iface?: string;
  status?: string;
  ssid?: string;
  signalPct?: number;
  ip?: string;
  gateway?: string;
  traffic?: { rxRate?: number; txRate?: number };
}

interface ActivityEvent {
  id: number;
  timestamp: number;
  text: string;
}

function loadPrefs(): Prefs {
  try {
    const raw = window.localStorage.getItem(PREF_KEY);
    if (!raw) {
      return { language: 'ka', theme: 'light', provider: 'gemini', ollamaModel: 'llama3.2', autoSpeak: true };
    }
    const p = JSON.parse(raw) as Partial<Prefs>;
    return {
      language: p.language === 'en' ? 'en' : 'ka',
      theme: p.theme === 'dark' ? 'dark' : 'light',
      provider: p.provider === 'ollama' ? 'ollama' : 'gemini',
      ollamaModel:
        typeof p.ollamaModel === 'string' && p.ollamaModel.trim() ? p.ollamaModel.trim() : 'llama3.2',
      autoSpeak: typeof p.autoSpeak === 'boolean' ? p.autoSpeak : true,
    };
  } catch {
    return { language: 'ka', theme: 'light', provider: 'gemini', ollamaModel: 'llama3.2', autoSpeak: true };
  }
}

export default function App() {
  const initial = loadPrefs();
  const [language, setLanguage] = useState<Language>(initial.language);
  const [theme, setTheme] = useState<ThemeMode>(initial.theme);
  const [provider, setProvider] = useState<Provider>(initial.provider);
  const [ollamaModel, setOllamaModel] = useState<string>(initial.ollamaModel);
  const [autoSpeak, setAutoSpeak] = useState<boolean>(initial.autoSpeak);
  const [liveVoice, setLiveVoice] = useState(false);

  // On boot: pure original Nova ONLY (`activePanel === null`)
  const [activePanel, setActivePanel] = useState<ActivePanel>(null);
  const [toolsDrawerOpen, setToolsDrawerOpen] = useState(false);

  const [authToken, setAuthToken] = useState<string | null>(null);
  const [pairStatus, setPairStatus] = useState<PairStatus | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [previewMobileLock, setPreviewMobileLock] = useState(false);
  const [pendingQrToken, setPendingQrToken] = useState<string | null>(null);

  const [aiConfig, setAiConfig] = useState<AuraAiConfig | null>(null);
  const [guardianStatus, setGuardianStatus] = useState<GuardianStatus | null>(null);
  const [liveMetrics, setLiveMetrics] = useState<LiveMetrics | null>(null);
  const [hasWoken, setHasWoken] = useState(true);
  const [visualState, setVisualState] = useState<RobotState>('idle');
  const [bubbleText, setBubbleText] = useState<string>(INTRO_TEXT[initial.language]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activityLog, setActivityLog] = useState<ActivityEvent[]>([]);
  const wakeTimerRef = useRef<number | null>(null);

  const isKa = language === 'ka';
  const voice = useVoiceAssistant({
    language,
    useLocalTts: aiConfig?.ttsEngine === 'local',
    authToken,
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      window.localStorage.setItem(
        PREF_KEY,
        JSON.stringify({ language, theme, provider, ollamaModel, autoSpeak })
      );
    } catch {
      // ignore
    }
  }, [language, theme, provider, ollamaModel, autoSpeak]);

  const fetchPairStatus = useCallback(async (tokOverride?: string | null) => {
    const headers: Record<string, string> = {};
    const tok = tokOverride !== undefined ? tokOverride : authToken;
    if (tok) headers.Authorization = `Bearer ${tok}`;
    const res = await fetch('/api/pair/status', { headers });
    if (res.ok) {
      const data = (await res.json()) as PairStatus;
      setPairStatus(data);
      return data;
    }
    return null;
  }, [authToken]);

  const fetchAiConfig = useCallback(async (tokOverride?: string | null) => {
    const headers: Record<string, string> = {};
    const tok = tokOverride !== undefined ? tokOverride : authToken;
    if (tok) headers.Authorization = `Bearer ${tok}`;
    const res = await fetch('/api/aura-ai/config', { headers });
    if (res.ok) {
      const data = (await res.json()) as AuraAiConfig;
      setAiConfig(data);
      if (!data.geminiConfigured && data.ollamaAvailable) setProvider('ollama');
      if (data.ollamaDefaultModel) setOllamaModel(data.ollamaDefaultModel);
    }
  }, [authToken]);

  const fetchGuardianStatus = useCallback(async (tokOverride?: string | null) => {
    const headers: Record<string, string> = {};
    const tok = tokOverride !== undefined ? tokOverride : authToken;
    if (tok) headers.Authorization = `Bearer ${tok}`;
    const res = await fetch('/api/guardian/status', { headers });
    if (res.ok) {
      const data = (await res.json()) as GuardianStatus;
      setGuardianStatus(data);
      return data;
    }
    return null;
  }, [authToken]);

  const fetchLiveMetrics = useCallback(async (tokOverride?: string | null) => {
    const headers: Record<string, string> = {};
    const tok = tokOverride !== undefined ? tokOverride : authToken;
    if (tok) headers.Authorization = `Bearer ${tok}`;
    const res = await fetch('/api/metrics', { headers, cache: 'no-store' });
    if (res.ok) {
      const data = (await res.json()) as LiveMetrics;
      setLiveMetrics(data);
      return data;
    }
    return null;
  }, [authToken]);

  useEffect(() => {
    let cancelled = false;
    async function boot() {
      try {
        const params = new URLSearchParams(window.location.search);
        const qrToken = params.get('pair');
        if (qrToken) {
          window.history.replaceState({}, document.title, window.location.pathname + window.location.hash);
          setPendingQrToken(qrToken);
        }
        const status = await fetchPairStatus(null);
        if (!cancelled && status?.authorized) {
          await Promise.all([fetchAiConfig(null), fetchGuardianStatus(null), fetchLiveMetrics(null)]);
        }
      } finally {
        if (!cancelled) setCheckingAuth(false);
      }
    }
    boot();
    return () => {
      cancelled = true;
    };
  }, [fetchAiConfig, fetchGuardianStatus, fetchLiveMetrics, fetchPairStatus]);

  // Keep real Guardian alert badge fresh while authorized
  useEffect(() => {
    if (!pairStatus?.authorized) return;
    const id = window.setInterval(() => {
      void fetchGuardianStatus();
      void fetchLiveMetrics();
    }, 10000);
    return () => window.clearInterval(id);
  }, [fetchGuardianStatus, fetchLiveMetrics, pairStatus?.authorized]);

  useEffect(() => {
    return () => {
      if (wakeTimerRef.current !== null) window.clearTimeout(wakeTimerRef.current);
    };
  }, []);

  const applyAuraAction = useCallback((action: AuraAction | undefined) => {
    if (!action || action === 'none') return;
    if (action === 'close') {
      setActivePanel(null);
      return;
    }
    if (action === 'guardian') {
      setActivePanel({ kind: 'guardian' });
      return;
    }
    if (action === 'pair') {
      if (pairStatus?.isHostTrusted) setActivePanel({ kind: 'pair' });
      return;
    }
    if (action === 'setup') {
      setActivePanel({ kind: 'setup' });
      return;
    }
    setActivePanel({ kind: 'aura', path: action });
  }, [pairStatus?.isHostTrusted]);

  const addActivity = useCallback((text: string) => {
    setActivityLog((prev) => [
      { id: Date.now() + Math.random(), timestamp: Date.now(), text },
      ...prev,
    ].slice(0, 8));
  }, []);

  const progressFor = useCallback((text: string) => {
    const normalized = text.toLowerCase();
    if (/(dns|დნს)/.test(normalized)) return isKa ? 'ვამოწმებ DNS-ის რეალურ დაყოვნებას…' : 'Checking live DNS latency…';
    if (/(კამერ|camera|rtsp|onvif)/.test(normalized)) return isKa ? 'ვამოწმებ LAN-ს კამერებისა და IoT მოწყობილობებისთვის…' : 'Auditing the LAN for cameras and IoT devices…';
    if (/(guardian|მცველ|უსაფრთხოებ|სკან)/.test(normalized)) return isKa ? 'ვუშვებ Guardian-ის რეალურ სკანს…' : 'Running a live Guardian scan…';
    if (/(wifi|ვაიფაი|რადარ|signal|სიგნალ)/.test(normalized)) return isKa ? 'ვკითხულობ Wi‑Fi რადიოსა და LAN ტელემეტრიას…' : 'Reading live Wi-Fi and LAN telemetry…';
    return isKa ? 'ვამოწმებ მოთხოვნას და ვამზადებ პასუხს…' : 'Checking your request and preparing an answer…';
  }, [isKa]);

  const robotState: RobotState = voice.isListening
    ? 'listening'
    : isSending
    ? 'thinking'
    : voice.isSpeaking && visualState !== 'waking'
    ? 'speaking'
    : activePanel?.kind === 'aura' && activePanel.path === '/aura'
    ? 'thinking'
    : activePanel?.kind === 'guardian' && (guardianStatus?.unreadCount ?? 0) > 0
    ? 'error'
    : visualState;

  const activeBubbleText = voice.isListening
    ? voice.interimTranscript || (isKa ? 'გისმენთ… ისაუბრეთ.' : 'Listening… go ahead.')
    : bubbleText;

  const handleWakeUp = useCallback(() => {
    unlockAudio();
    playWakeChime();
    setHasWoken(true);
    setVisualState('waking');
    const text = INTRO_TEXT[language];
    setBubbleText(text);
    if (autoSpeak) voice.speak(text);
    if (wakeTimerRef.current !== null) window.clearTimeout(wakeTimerRef.current);
    wakeTimerRef.current = window.setTimeout(() => {
      setVisualState('idle');
    }, 1800);
  }, [autoSpeak, language, voice]);

  const sendMessage = useCallback(async (raw: string) => {
    const text = raw.trim();
    if (!text || isSending) return;
    unlockAudio();
    if (!hasWoken) setHasWoken(true);

    const userMsg: ChatMessage = {
      id: `${Date.now()}-u`,
      role: 'user',
      text,
      language,
      timestamp: Date.now(),
    };
    const prevHistory = messages.slice(-8).map((m) => ({ role: m.role, text: m.text }));
    setMessages((prev) => [...prev, userMsg]);
    setInputText('');
    setIsSending(true);
    setVisualState('thinking');
    const progress = progressFor(text);
    setBubbleText(progress);
    addActivity(progress);

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'aura-app',
      };
      if (authToken) headers.Authorization = `Bearer ${authToken}`;

      const res = await fetch('/api/aura-ai/chat', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          message: text,
          language,
          provider,
          ollamaModel,
          history: prevHistory,
        }),
      });
      const data = await res.json();

      // Even if LLM key isn't set or errors out, still honor direct Aura tool commands
      if (data.action) {
        applyAuraAction(data.action as AuraAction);
        if (data.action !== 'none') {
          addActivity(isKa ? `გაიხსნა: ${data.action}` : `Opened: ${data.action}`);
        }
      }

      if (!res.ok) {
        const errMsg =
          data.action && data.action !== 'none'
            ? isKa
              ? 'გავხსენი მოთხოვნილი Aura ინსტრუმენტი.'
              : 'Opened the requested Aura tool. (Configure Gemini or Ollama for spoken AI replies.)'
            : data.error || `HTTP ${res.status}`;
        setVisualState(data.action && data.action !== 'none' ? 'idle' : 'error');
        setBubbleText(errMsg);
        return;
      }

      const replyMsg: ChatMessage = {
        id: `${Date.now()}-a`,
        role: 'assistant',
        text: data.reply,
        language,
        provider: data.provider,
        model: data.model,
        timestamp: Date.now(),
      };
      setMessages((prev) => [...prev, replyMsg]);
      setBubbleText(data.reply);
      addActivity(data.reply);
      setVisualState('idle');
      if (autoSpeak) voice.speak(data.reply);
    } catch {
      setVisualState('error');
      setBubbleText(isKa ? 'სერვერთან კავშირი ვერ მოხერხდა.' : 'Could not reach the server.');
    } finally {
      setIsSending(false);
    }
  }, [addActivity, applyAuraAction, authToken, autoSpeak, hasWoken, isKa, isSending, language, messages, ollamaModel, progressFor, provider, voice]);

  function handleMicToggle() {
    unlockAudio();
    if (!hasWoken) setHasWoken(true);
    if (voice.isListening) {
      voice.stopListening();
      playStopChime();
      return;
    }
    playListenChime();
    voice.startListening(
      (spoken) => sendMessage(spoken),
      (err) => {
        setVisualState('error');
        setBubbleText(err);
      },
      { continuous: liveVoice }
    );
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    sendMessage(inputText);
  }

  function handleToggleLang() {
    const next: Language = language === 'ka' ? 'en' : 'ka';
    voice.stopListening();
    voice.stopSpeaking();
    setLanguage(next);
    if (!hasWoken) setBubbleText(WELCOME_BUBBLE[next]);
  }

  async function guardianRequest(path: string, method: 'POST' | 'DELETE', body?: object) {
    const headers: Record<string, string> = { 'X-Requested-With': 'aura-app' };
    if (body) headers['Content-Type'] = 'application/json';
    if (authToken) headers.Authorization = `Bearer ${authToken}`;
    const res = await fetch(path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.ok) {
      const data = (await res.json()) as GuardianStatus;
      setGuardianStatus(data);
    }
  }

  async function handleLogout() {
    const headers: Record<string, string> = { 'X-Requested-With': 'aura-app' };
    if (authToken) headers.Authorization = `Bearer ${authToken}`;
    await fetch('/api/pair/logout', { method: 'POST', headers });
    setAuthToken(null);
    setActivePanel(null);
    await fetchPairStatus(null);
  }

  if (checkingAuth) {
    return (
      <div className="min-h-screen flex items-center justify-center studio-backdrop text-sm">
        {isKa ? 'იტვირთება…' : 'Loading…'}
      </div>
    );
  }

  if (previewMobileLock || pendingQrToken || (pairStatus && !pairStatus.authorized)) {
    return (
      <PairGate
        language={language}
        clientIp={pairStatus?.clientIp}
        qrToken={pendingQrToken || undefined}
        previewMode={previewMobileLock}
        onExitPreview={() => setPreviewMobileLock(false)}
        onPaired={async (token) => {
          if (previewMobileLock) {
            setPreviewMobileLock(false);
            setPendingQrToken(null);
            await Promise.all([fetchAiConfig(token), fetchGuardianStatus(token), fetchLiveMetrics(token)]);
            return;
          }
          setAuthToken(token);
          setPendingQrToken(null);
          await fetchPairStatus(token);
          await Promise.all([fetchAiConfig(token), fetchGuardianStatus(token), fetchLiveMetrics(token)]);
        }}
      />
    );
  }

  const primaryLanIp = pairStatus?.lanAddresses[0] || '127.0.0.1';
  const port = pairStatus?.port || 3000;

  const liveTerminal = (
    <section className="aura-terminal" aria-label={isKa ? 'Aura ცოცხალი სტატუსი' : 'Aura live status'}>
      <div className="aura-terminal-head">
        <span className="aura-terminal-dot" />
        <span>AURA // LIVE</span>
      </div>
      <div className="aura-terminal-lines">
        <div><span>engine</span><b>{pairStatus?.auraEngineReady ? 'online' : 'offline'}</b></div>
        <div><span>llm</span><b>{aiConfig?.ollamaAvailable ? `ollama · ${aiConfig.ollamaDefaultModel}` : 'standby'}</b></div>
        <div><span>guardian</span><b>{guardianStatus?.enabled ? 'watching' : 'paused'}</b></div>
        <div><span>lan</span><b>{liveMetrics?.ip || primaryLanIp}:{port}</b></div>
        <div><span>adapter</span><b>{liveMetrics?.adapter || liveMetrics?.iface || 'unavailable'}</b></div>
        <div><span>ssid</span><b>{liveMetrics?.ssid || 'unavailable'}</b></div>
        <div><span>signal</span><b>{typeof liveMetrics?.signalPct === 'number' ? `${liveMetrics.signalPct}%` : 'unavailable'}</b></div>
        <div><span>traffic</span><b>{liveMetrics?.traffic ? `${liveMetrics.traffic.rxRate ?? 0}↓ / ${liveMetrics.traffic.txRate ?? 0}↑ B/s` : 'unavailable'}</b></div>
        <div><span>voice</span><b>{liveVoice && voice.sttSupported ? 'live' : voice.sttSupported && voice.ttsSupported ? 'browser-ready' : voice.ttsSupported ? 'output-only' : 'text-only'}</b></div>
        <div><span>devices</span><b>{guardianStatus?.baselineReady ? guardianStatus.current.deviceCount : 'not scanned'}</b></div>
      </div>
      {activityLog.length > 0 && (
        <div className="aura-terminal-events" aria-label={isKa ? 'მოქმედებების ჟურნალი' : 'Activity log'}>
          {activityLog.slice(0, 4).map((event) => (
            <div key={event.id}><span>{new Date(event.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span><b>{event.text}</b></div>
          ))}
        </div>
      )}
    </section>
  );

  // Compact composer used on both pure Nova landing AND docked Aura-inside-Nova rail
  const composer = (
    <div className="w-full flex items-center gap-2">
      <form
        onSubmit={handleSubmit}
        className="flex-1 flex items-center gap-1.5 bg-white/88 dark:bg-slate-900/82 backdrop-blur-md border border-slate-200/80 dark:border-slate-700/80 rounded-2xl p-1.5 shadow-sm"
      >
        <button
          type="button"
          onClick={voice.isSpeaking ? voice.stopSpeaking : handleMicToggle}
          aria-label={voice.isListening ? 'Stop listening' : 'Speak to Aura'}
          className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
            voice.isListening
              ? 'bg-red-500 text-white'
              : voice.isSpeaking
              ? 'bg-amber-500 text-white'
              : 'bg-sky-500 text-white hover:bg-sky-600'
          }`}
        >
          {voice.isSpeaking ? (
            <Square className="w-4 h-4" />
          ) : voice.isListening ? (
            <MicOff className="w-4 h-4" />
          ) : (
            <Mic className="w-4 h-4" />
          )}
        </button>

        <input
          type="text"
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          placeholder={isKa ? 'მითხარით რა გავხსნა ან მკითხეთ…' : 'Ask Aura or open any tool…'}
          className="flex-1 min-w-0 h-10 px-2 bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
        />

        <button
          type="submit"
          disabled={isSending || !inputText.trim()}
          aria-label="Send"
          className="w-10 h-10 rounded-xl bg-slate-900 dark:bg-blue-600 text-white flex items-center justify-center shrink-0 disabled:opacity-40 hover:opacity-90 cursor-pointer"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>

      <button
        type="button"
        onClick={() => setToolsDrawerOpen(true)}
        aria-label={isKa ? 'Aura ინსტრუმენტები' : 'Aura tools'}
        title={isKa ? 'Aura ინსტრუმენტები' : 'Aura tools'}
        className="relative w-11 h-11 rounded-2xl bg-white/85 dark:bg-slate-900/78 border border-slate-200/80 dark:border-slate-700/80 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800 cursor-pointer shrink-0 shadow-sm"
      >
        <LayoutGrid className="w-4 h-4" />
        {(guardianStatus?.unreadCount ?? 0) > 0 && (
          <span
            aria-label="Unread Guardian alerts"
            className="absolute top-2 right-2 w-2 h-2 rounded-full bg-amber-500 ring-2 ring-white dark:ring-slate-900"
          />
        )}
      </button>

    </div>
  );

  // Subtle on-demand Aura tool palette (only visible when user clicks the Grid button)
  const toolsDrawer = toolsDrawerOpen && (
    <div
      className="fixed inset-0 z-50 bg-slate-950/40 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-3 sm:p-6"
      onClick={() => setToolsDrawerOpen(false)}
    >
      <div
        className="w-full max-w-2xl bg-[var(--panel)] border border-[var(--line)] rounded-2xl p-5 space-y-4 shadow-2xl anim-sheet-up"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-[var(--ink)]">
              {isKa ? 'Aura Network Intelligence — ინსტრუმენტები' : 'Aura Network Intelligence — Tools'}
            </h2>
            <p className="text-xs text-[var(--ink-muted)]">
              {pairStatus?.auraEngineReady
                ? isKa
                  ? 'ყველა 8 ორიგინალი მოდული აქტიურია'
                  : 'All 8 original Aura modules live'
                : isKa
                ? 'Python ძრავი მოლოდინშია'
                : 'Python engine standby'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setToolsDrawerOpen(false)}
            aria-label="Close"
            className="w-8 h-8 rounded-lg border border-[var(--line)] flex items-center justify-center text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {AURA_TOOLS.map((tool) => {
            const Icon = TOOL_ICONS[tool.path];
            const isSelected = activePanel?.kind === 'aura' && activePanel.path === tool.path;
            return (
              <button
                key={tool.path}
                type="button"
                onClick={() => {
                  setActivePanel({ kind: 'aura', path: tool.path });
                  setToolsDrawerOpen(false);
                }}
                className={`text-left p-3 rounded-xl border transition-colors cursor-pointer space-y-1 ${
                  isSelected
                    ? 'border-blue-500 bg-blue-500/10'
                    : 'border-[var(--line)] bg-[var(--panel-muted)] hover:border-blue-500/60'
                }`}
              >
                <Icon className="w-4 h-4 text-blue-500" />
                <div className="text-xs font-semibold text-[var(--ink)] truncate">
                  {isKa ? tool.labelKa : tool.labelEn}
                </div>
                <div className="text-[11px] text-[var(--ink-muted)] line-clamp-2 leading-tight">
                  {isKa ? tool.descKa : tool.descEn}
                </div>
              </button>
            );
          })}
        </div>

        <div className="pt-3 border-t border-[var(--line)] flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setActivePanel({ kind: 'guardian' });
              setToolsDrawerOpen(false);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-[var(--line)] hover:bg-[var(--panel-muted)] text-[var(--ink)] cursor-pointer"
          >
            {(guardianStatus?.unreadCount ?? 0) > 0 ? (
              <ShieldAlert className="w-3.5 h-3.5 text-amber-500" />
            ) : (
              <Shield className="w-3.5 h-3.5 text-blue-500" />
            )}
            {isKa ? 'მცველი' : 'Guardian'}
            {(guardianStatus?.unreadCount ?? 0) > 0 && (
              <span className="ml-0.5 text-[11px] font-semibold text-amber-500">
                ({guardianStatus?.unreadCount})
              </span>
            )}
          </button>
          {pairStatus?.isHostTrusted && (
            <button
              type="button"
              onClick={() => {
                setActivePanel({ kind: 'pair' });
                setToolsDrawerOpen(false);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-[var(--line)] hover:bg-[var(--panel-muted)] text-[var(--ink)] cursor-pointer"
            >
              <QrCode className="w-3.5 h-3.5 text-blue-500" />
              {isKa ? 'მობილური QR / PIN' : 'Mobile QR / PIN'}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setActivePanel({ kind: 'setup' });
              setToolsDrawerOpen(false);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-[var(--line)] hover:bg-[var(--panel-muted)] text-[var(--ink)] cursor-pointer"
          >
            <GitBranch className="w-3.5 h-3.5 text-blue-500" />
            {isKa ? 'Windows / Ubuntu & CI/CD' : 'Windows / Ubuntu & CI/CD'}
          </button>
          {activePanel && (
            <button
              type="button"
              onClick={() => {
                setActivePanel(null);
                setToolsDrawerOpen(false);
              }}
              className="ml-auto px-3 py-2 text-xs font-medium rounded-lg text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              {isKa ? 'მთავარი ეკრანი' : 'Return to Aura'}
            </button>
          )}
        </div>
      </div>
    </div>
  );

  // Settings popover (shared)
  const settingsModal = settingsOpen && (
    <div
      className="fixed inset-0 z-50 bg-slate-950/35 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={() => setSettingsOpen(false)}
    >
      <div
        className="w-full max-w-sm bg-[var(--panel)] border border-[var(--line)] rounded-2xl p-5 space-y-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-[var(--ink)]">
            {isKa ? 'აურას პარამეტრები' : 'Aura Settings'}
          </h3>
          <button
            type="button"
            onClick={() => setSettingsOpen(false)}
            className="w-8 h-8 rounded-lg border border-[var(--line)] flex items-center justify-center text-[var(--ink-muted)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-2 text-xs">
          <div className="text-[var(--ink-muted)] font-medium">
            {isKa ? 'AI ძრავი (LLM)' : 'AI Provider (LLM)'}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setProvider('gemini')}
              className={`py-2 rounded-lg font-medium border cursor-pointer ${
                provider === 'gemini'
                  ? 'border-blue-500 bg-blue-600 text-white'
                  : 'border-[var(--line)] text-[var(--ink-muted)]'
              }`}
            >
              Gemini
            </button>
            <button
              type="button"
              onClick={() => setProvider('ollama')}
              className={`py-2 rounded-lg font-medium border cursor-pointer ${
                provider === 'ollama'
                  ? 'border-blue-500 bg-blue-600 text-white'
                  : 'border-[var(--line)] text-[var(--ink-muted)]'
              }`}
            >
              Ollama (Local)
            </button>
          </div>
          {provider === 'ollama' && (
            <input
              type="text"
              value={ollamaModel}
              onChange={(e) => setOllamaModel(e.target.value)}
              placeholder="llama3.2"
              className="w-full h-9 px-3 rounded-lg bg-[var(--panel-muted)] border border-[var(--line)] font-mono-tabular text-xs text-[var(--ink)]"
            />
          )}
          {aiConfig && (
            <p className="text-[11px] leading-relaxed text-[var(--ink-muted)]">
              {aiConfig.ollamaAvailable
                ? isKa
                  ? `ლოკალური Ollama აქტიურია (${aiConfig.ollamaModels.slice(0, 2).join(', ') || ollamaModel}). ინტერნეტის გაწყვეტისას ავტომატურად ჩაერთვება.`
                  : `Local Ollama detected (${aiConfig.ollamaModels.slice(0, 2).join(', ') || ollamaModel}). Automatic fallback enabled if Gemini is unreachable.`
                : isKa
                ? 'ლოკალური Ollama ამჟამად გამორთულია; ინტერნეტის გარეშე სამუშაოდ გაუშვით ollama serve.'
                : 'Local Ollama is not currently running. Start "ollama serve" for offline fallback.'}
            </p>
          )}
        </div>

        <label className="flex items-center justify-between text-xs text-[var(--ink)] cursor-pointer pt-1">
          <span>{isKa ? 'ავტომატური ხმოვანი პასუხი' : 'Speak replies automatically'}</span>
          <input
            type="checkbox"
            checked={autoSpeak}
            onChange={(e) => setAutoSpeak(e.target.checked)}
          />
        </label>

        <label className="flex items-center justify-between text-xs text-[var(--ink)] cursor-pointer pt-1">
          <span>{isKa ? 'Live voice — უწყვეტი მოსმენა' : 'Live voice — continuous listening'}</span>
          <input
            type="checkbox"
            checked={liveVoice}
            onChange={(e) => setLiveVoice(e.target.checked)}
          />
        </label>

        {pairStatus?.isPaired && !pairStatus.isHostTrusted && (
          <button
            type="button"
            onClick={handleLogout}
            className="w-full py-2 text-xs font-medium text-red-500 border border-red-500/30 rounded-lg hover:bg-red-500/10 cursor-pointer flex items-center justify-center gap-1.5"
          >
            <LogOut className="w-3.5 h-3.5" />
            {isKa ? 'მოწყობილობის გათიშვა' : 'Disconnect this device'}
          </button>
        )}
      </div>
    </div>
  );

  // ---- STATE A: PURE ORIGINAL NOVA LANDING (NO NAVBAR, NO 8-CARD GRID!) ----
  if (!activePanel) {
    return (
      <div className="min-h-screen h-[100svh] studio-backdrop flex flex-col justify-between overflow-hidden relative">
        {/* Minimal floating corner controls — identical calm spirit to TBL-AI */}
        <div className="w-full px-4 sm:px-6 pt-4 flex items-center justify-between z-10">
          <span className="font-display text-sm font-semibold tracking-tight opacity-80">
            Aura
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleToggleLang}
              className="h-8 px-2.5 text-xs font-medium rounded-xl bg-white/65 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-700/70 backdrop-blur-sm cursor-pointer hover:bg-white dark:hover:bg-slate-800"
            >
              {language === 'ka' ? 'EN' : 'ქართ'}
            </button>
            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              aria-label="Toggle theme"
              className="w-8 h-8 rounded-xl bg-white/65 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-700/70 backdrop-blur-sm flex items-center justify-center cursor-pointer hover:bg-white dark:hover:bg-slate-800"
            >
              {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label="Settings"
              className="w-8 h-8 rounded-xl bg-white/65 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-700/70 backdrop-blur-sm flex items-center justify-center cursor-pointer hover:bg-white dark:hover:bg-slate-800"
            >
              <Settings className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Center Hero: Pure Floating Aura Companion + SpeechBubble */}
        <main className="flex-1 flex items-center justify-center px-4">
          <div className="nova-stage-layout w-full max-w-5xl justify-center">
            <NovaRobot
              state={robotState}
              mouthLevel={voice.mouthLevel}
              onTap={hasWoken ? handleMicToggle : handleWakeUp}
              ariaLabel={isKa ? 'აურა ასისტენტი' : 'Aura AI Companion'}
            />
            <div className="nova-bubble-offset">
              <SpeechBubble
                text={activeBubbleText}
                state={robotState}
                language={language}
                quickActions={hasWoken ? QUICK_ACTIONS[language] : undefined}
                onQuickAction={(prompt) => sendMessage(prompt)}
                showWakeAction={!hasWoken}
                onWakeUp={handleWakeUp}
              />
            </div>
            {liveTerminal}
          </div>
        </main>

        {/* Bottom Floating Voice & Command Composer */}
        <footer className="w-full max-w-xl mx-auto px-4 pb-6 z-10">{composer}</footer>

        {toolsDrawer}
        {settingsModal}
      </div>
    );
  }

  // ---- STATE B: AURA LIVE VISUAL WORKSPACE ----
  return (
    <div className="min-h-screen h-[100svh] flex flex-col lg:flex-row bg-[var(--bg)] text-[var(--ink)] overflow-hidden">
      {/* Docked Aura Companion Sidebar (desktop) */}
      <aside className="hidden lg:flex w-[310px] shrink-0 studio-backdrop border-r border-[var(--line)] flex-col justify-between p-4 gap-3">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => setActivePanel(null)}
            className="font-display text-xs font-semibold tracking-tight opacity-80 hover:opacity-100 cursor-pointer"
          >
            ← {isKa ? 'მხოლოდ აურა' : 'Full Aura'}
          </button>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handleToggleLang}
              className="h-7 px-2 text-[11px] font-medium rounded-lg bg-white/65 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-700/70 cursor-pointer"
            >
              {language === 'ka' ? 'EN' : 'ქართ'}
            </button>
            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              aria-label="Toggle theme"
              className="w-7 h-7 rounded-lg bg-white/65 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-700/70 flex items-center justify-center cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label="Settings"
              className="w-7 h-7 rounded-lg bg-white/65 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-700/70 flex items-center justify-center cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="flex-1 flex flex-col items-center justify-center gap-3 overflow-hidden">
          <div className="w-[185px] h-[200px] flex items-center justify-center [&_.nova-robot-frame]:!w-[185px] [&_.nova-robot-frame]:!h-[200px]">
            <NovaRobot
              state={robotState}
              mouthLevel={voice.mouthLevel}
              onTap={handleMicToggle}
              ariaLabel={isKa ? 'აურა' : 'Aura'}
            />
          </div>

          <div className="w-full max-h-40 overflow-y-auto subtle-scroll rounded-2xl bg-white/80 dark:bg-slate-900/75 border border-slate-200/70 dark:border-slate-700/70 px-3.5 py-2.5 text-xs leading-relaxed text-slate-800 dark:text-slate-100">
            {activeBubbleText}
          </div>

          <div className="w-full flex flex-wrap gap-1.5 justify-center">
            {QUICK_ACTIONS[language].slice(0, 3).map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => sendMessage(q)}
                className="px-2.5 py-1 text-[11px] rounded-lg bg-white/70 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-700/70 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
              >
                {q}
              </button>
            ))}
          </div>
        </div>

        {composer}
      </aside>

      {/* Main Visual Stage hosting the LIVE Original Aura Tool / Guardian / QR / CI-CD */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
        {/* Compact mobile bar for theme, language, and settings while inside a tool */}
        <div className="lg:hidden px-3 py-2 border-b border-[var(--line)] bg-[var(--panel)] flex items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setActivePanel(null)}
            className="font-display text-xs font-semibold text-[var(--ink)] cursor-pointer"
          >
            ← Aura
          </button>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleToggleLang}
              className="h-7 px-2 text-[11px] font-medium rounded-lg border border-[var(--line)] text-[var(--ink)] cursor-pointer"
            >
              {language === 'ka' ? 'EN' : 'ქართ'}
            </button>
            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              aria-label="Toggle theme"
              className="w-7 h-7 rounded-lg border border-[var(--line)] flex items-center justify-center text-[var(--ink)] cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label="Settings"
              className="w-7 h-7 rounded-lg border border-[var(--line)] flex items-center justify-center text-[var(--ink)] cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {activePanel.kind === 'aura' && (
          <AuraFrameView
            language={language}
            theme={theme}
            path={activePanel.path}
            auraReady={Boolean(pairStatus?.auraEngineReady)}
            auraError={pairStatus?.auraEngineError}
            onSelectPath={(path) => setActivePanel({ kind: 'aura', path })}
            onBackToAura={() => setActivePanel(null)}
            onOpenPair={() => setActivePanel({ kind: 'pair' })}
          />
        )}

        {activePanel.kind === 'guardian' && (
          <div className="flex-1 overflow-y-auto">
            <div className="px-4 sm:px-6 pt-4 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setActivePanel(null)}
                className="hidden lg:inline text-xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                ← {isKa ? 'აურაზე დაბრუნება' : 'Back to Aura'}
              </button>
            </div>
            <div className="pb-24 lg:pb-8">
              <GuardianView
                language={language}
                status={guardianStatus}
                onScanNow={() => guardianRequest('/api/guardian/scan', 'POST')}
                onToggleEnabled={(enabled) => guardianRequest('/api/guardian/settings', 'POST', { enabled })}
                onIntervalChange={(intervalSeconds) =>
                  guardianRequest('/api/guardian/settings', 'POST', { intervalSeconds })
                }
                onAckAll={() => guardianRequest('/api/guardian/ack', 'POST')}
                onClearEvents={() => guardianRequest('/api/guardian/events', 'DELETE')}
              />
            </div>
          </div>
        )}

        {activePanel.kind === 'pair' && (
          <div className="flex-1 overflow-y-auto">
            <div className="px-4 sm:px-6 pt-4 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setActivePanel(null)}
                className="hidden lg:inline text-xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                ← {isKa ? 'აურაზე დაბრუნება' : 'Back to Aura'}
              </button>
              <button
                type="button"
                onClick={() => setToolsDrawerOpen(true)}
                className="text-xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                {isKa ? 'Aura ინსტრუმენტები' : 'Aura tools'}
              </button>
            </div>
            <div className="max-w-5xl mx-auto px-4 sm:px-6 py-4 pb-24 lg:pb-8">
              <MobilePairView
                language={language}
                onOpenMobilePreview={() => setPreviewMobileLock(true)}
              />
            </div>
          </div>
        )}

        {activePanel.kind === 'setup' && (
          <div className="flex-1 overflow-y-auto">
            <div className="px-4 sm:px-6 pt-4 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setActivePanel(null)}
                className="hidden lg:inline text-xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                ← {isKa ? 'აურაზე დაბრუნება' : 'Back to Aura'}
              </button>
            </div>
            <div className="pb-24 lg:pb-8">
              <CiCdView
                language={language}
                lanIp={primaryLanIp}
                port={port}
                auraReady={Boolean(pairStatus?.auraEngineReady)}
              />
            </div>
          </div>
        )}

        {/* Mobile Floating Voice Bar over active Aura tool */}
        <div className="lg:hidden px-3 py-2 border-t border-[var(--line)] bg-[var(--panel)] shrink-0">
          {composer}
        </div>
      </div>

      {toolsDrawer}
      {settingsModal}
    </div>
  );
}
