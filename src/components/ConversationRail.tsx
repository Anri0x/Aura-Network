import { Trash2, Volume2, X } from 'lucide-react';
import type { ChatMessage, Language } from '../types';

interface ConversationRailProps {
  messages: ChatMessage[];
  language: Language;
  onReplay: (msg: ChatMessage) => void;
  onClear: () => void;
  onCloseMobile?: () => void;
  isSheet?: boolean;
}

export function ConversationRail({
  messages,
  language,
  onReplay,
  onClear,
  onCloseMobile,
  isSheet = false,
}: ConversationRailProps) {
  const isKa = language === 'ka';

  const content = (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-slate-200/70 dark:border-slate-800 px-5 py-4">
        <h2 className="font-display text-base font-semibold text-[#162235] dark:text-slate-100">
          {isKa ? 'საუბარი' : 'Conversation'}
        </h2>
        <div className="flex items-center gap-1">
          {messages.length > 0 && (
            <button
              type="button"
              onClick={onClear}
              aria-label={isKa ? 'ისტორიის გასუფთავება' : 'Clear conversation'}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-slate-500 dark:text-slate-400 transition-colors hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-slate-100 whitespace-nowrap cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {isKa ? 'გასუფთავება' : 'Clear'}
            </button>
          )}
          {isSheet && onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close history"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-slate-100 cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>
      </div>

      <div className="subtle-scroll flex-1 overflow-y-auto px-5 py-4 space-y-3.5">
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center py-10">
            <p className="text-sm font-medium text-slate-600 dark:text-slate-300">
              {isKa ? 'საუბარი ჯერ არ დაწყებულა' : 'No messages yet'}
            </p>
            <p className="mt-1 max-w-[220px] text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              {isKa
                ? 'დააჭირეთ გაღვიძებას ან მიწერეთ აურას ქვემოთ.'
                : 'Tap Wake Up, press the mic, or type below to start talking with Aura.'}
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const isUser = msg.role === 'user';
            const timeStr = new Date(msg.timestamp).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            });

            return (
              <div
                key={msg.id}
                className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[88%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                    isUser
                      ? 'bg-[#162235] dark:bg-blue-600 text-white'
                      : 'bg-white/95 dark:bg-slate-800 text-[#162235] dark:text-slate-100 border border-transparent dark:border-slate-700/70 shadow-[0_6px_20px_rgba(40,74,118,0.08)] dark:shadow-none'
                  }`}
                >
                  <p className="break-words">{msg.text}</p>
                </div>

                <div className="mt-1 flex items-center gap-2 px-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                  <span>{timeStr}</span>
                  {!isUser && msg.provider && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{msg.provider === 'ollama' ? msg.model || 'Ollama' : 'Gemini'}</span>
                    </>
                  )}
                  {!isUser && (
                    <button
                      type="button"
                      onClick={() => onReplay(msg)}
                      aria-label={isKa ? 'თავიდან მოსმენა' : 'Replay reply'}
                      className="inline-flex min-h-[28px] min-w-[28px] items-center justify-center rounded-md text-slate-500 dark:text-slate-400 hover:bg-white/80 dark:hover:bg-slate-800 hover:text-sky-700 dark:hover:text-sky-400 cursor-pointer"
                    >
                      <Volume2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  if (isSheet) {
    return (
      <div
        className="fixed inset-0 z-50 flex items-end bg-[#162235]/30 dark:bg-black/55 backdrop-blur-[2px] lg:hidden"
        onClick={onCloseMobile}
        role="dialog"
        aria-modal="true"
        aria-label={isKa ? 'საუბრის ისტორია' : 'Conversation history'}
      >
        <div
          className="anim-sheet-up safe-sheet-bottom flex h-[78dvh] w-full flex-col rounded-t-3xl bg-[#f5f8fc] dark:bg-slate-900 border-t border-transparent dark:border-slate-700/80 shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="mx-auto mt-3 h-1.5 w-10 rounded-full bg-slate-300 dark:bg-slate-700" aria-hidden="true" />
          <div className="flex-1 overflow-hidden">{content}</div>
        </div>
      </div>
    );
  }

  return content;
}
