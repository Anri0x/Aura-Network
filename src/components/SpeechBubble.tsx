import type { Language, RobotState } from '../types';

interface SpeechBubbleProps {
  text: string;
  state: RobotState;
  language: Language;
  quickActions?: string[];
  onQuickAction?: (prompt: string) => void;
  showWakeAction?: boolean;
  onWakeUp?: () => void;
}

const STATE_LABELS: Record<Language, Record<RobotState, string>> = {
  en: {
    sleeping: 'Ready',
    waking: 'Systems online',
    idle: 'Assistant',
    listening: 'Listening…',
    thinking: 'Thinking…',
    speaking: 'Speaking…',
    error: 'Notice',
  },
  ka: {
    sleeping: 'მზადყოფნა',
    waking: 'სისტემები ჩართულია',
    idle: 'ასისტენტი',
    listening: 'გისმენთ…',
    thinking: 'ვფიქრობ…',
    speaking: 'ვსაუბრობ…',
    error: 'შენიშვნა',
  },
};

export function SpeechBubble({
  text,
  state,
  language,
  quickActions = [],
  onQuickAction,
  showWakeAction = false,
  onWakeUp,
}: SpeechBubbleProps) {
  const label = STATE_LABELS[language][state];
  const isActive = state === 'listening' || state === 'thinking' || state === 'speaking';

  return (
    <div
      key={`${state}-${text.slice(0, 28)}`}
      className="anim-bubble-in relative w-full max-w-[min(320px,calc(100vw-1.5rem))] sm:max-w-[270px] lg:max-w-[300px] xl:max-w-[310px] 2xl:max-w-[340px]"
    >
      {/* Trailing dots pointing toward visor corner when placed beside robot */}
      <div
        aria-hidden="true"
        className="pointer-events-none hidden sm:flex lg:hidden xl:flex items-center gap-1 absolute -left-6 top-7"
      >
        <span className="block h-2 w-2 rounded-full bg-white dark:bg-slate-800/95 shadow-sm border border-transparent dark:border-slate-700/70" />
        <span className="block h-3 w-3 rounded-full bg-white dark:bg-slate-800/95 shadow-sm border border-transparent dark:border-slate-700/70" />
      </div>

      <div className="relative rounded-[20px] sm:rounded-[22px] bg-white/95 dark:bg-slate-900/90 border border-white/60 dark:border-slate-700/80 px-4 py-3 sm:px-5 sm:py-4 shadow-[0_14px_36px_rgba(40,74,118,0.12)] dark:shadow-[0_18px_42px_rgba(0,0,0,0.45)] backdrop-blur-md">
        {(isActive || state === 'error' || state === 'waking') && (
          <p
            className={`mb-1 text-[11px] font-medium tracking-wide ${
              state === 'error'
                ? 'text-amber-700 dark:text-amber-400'
                : state === 'listening'
                ? 'text-sky-700 dark:text-sky-400'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            {label}
          </p>
        )}

        <p className="subtle-scroll max-h-[22svh] overflow-y-auto text-[14px] sm:text-[15px] md:max-h-[34vh] leading-[1.45] text-[#162235] dark:text-slate-100 font-medium break-words">
          {text}
        </p>

        {showWakeAction && onWakeUp && (
          <div className="mt-2.5 sm:mt-3.5">
            <button
              type="button"
              onClick={onWakeUp}
              className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-[#162235] dark:bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white transition-all duration-150 hover:bg-[#1e2f4a] dark:hover:bg-blue-500 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900 whitespace-nowrap cursor-pointer"
            >
              {language === 'ka' ? 'გაღვიძება' : 'Wake Up'}
            </button>
          </div>
        )}

        {!showWakeAction && quickActions.length > 0 && onQuickAction && state === 'idle' && (
          <div className="mt-2.5 sm:mt-3 flex flex-wrap gap-1.5">
            {quickActions.map((action) => (
              <button
                key={action}
                type="button"
                onClick={() => onQuickAction(action)}
                className="min-h-[36px] max-w-full rounded-lg bg-[#eef4fc] dark:bg-slate-800/90 border border-transparent dark:border-slate-700/80 px-3 py-1.5 text-left text-xs font-medium text-[#1e3a5f] dark:text-sky-200 transition-colors duration-150 hover:bg-[#dceafb] dark:hover:bg-slate-700 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 leading-snug cursor-pointer"
              >
                {action}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
