import { useCallback, useEffect, useRef, useState } from 'react';
import type { Language } from '../types';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

interface StartListeningOptions {
  continuous?: boolean;
}

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function useVoiceAssistant(options: {
  language: Language;
  useLocalTts: boolean;
  authToken: string | null;
}) {
  const { language, useLocalTts, authToken } = options;
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [mouthLevel, setMouthLevel] = useState(0);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const continuousListeningRef = useRef(false);
  const listeningSessionRef = useRef(0);
  const mouthTimerRef = useRef<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);

  const sttSupported = Boolean(getSpeechRecognitionCtor());
  const ttsSupported = typeof window !== 'undefined' && 'speechSynthesis' in window;
  const isSecureContext = typeof window !== 'undefined' ? window.isSecureContext : true;

  const stopMouth = useCallback(() => {
    if (mouthTimerRef.current !== null) {
      window.clearInterval(mouthTimerRef.current);
      mouthTimerRef.current = null;
    }
    setMouthLevel(0);
  }, []);

  const startMouth = useCallback(() => {
    stopMouth();
    const start = performance.now();
    mouthTimerRef.current = window.setInterval(() => {
      const t = (performance.now() - start) / 1000;
      const wave = 0.35 + 0.3 * Math.abs(Math.sin(t * 9.2)) + 0.25 * Math.abs(Math.sin(t * 14.5 + 0.7));
      setMouthLevel(Math.min(1, wave));
    }, 55);
  }, [stopMouth]);

  const stopSpeaking = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    if (ttsSupported) {
      window.speechSynthesis.cancel();
    }
    stopMouth();
    setIsSpeaking(false);
  }, [stopMouth, ttsSupported]);

  const stopListening = useCallback(() => {
    continuousListeningRef.current = false;
    listeningSessionRef.current += 1;
    if (recognitionRef.current) {
      try {
        // abort prevents a late onend callback from leaving the UI in a
        // listening state on mobile Chromium/Safari.
        recognitionRef.current.abort();
      } catch {
        // already stopped
      }
      recognitionRef.current = null;
    }
    setIsListening(false);
    setInterimTranscript('');
  }, []);

  const startListening = useCallback(
    (
      onFinalText: (text: string) => void,
      onError: (msg: string) => void,
      options: StartListeningOptions = {}
    ) => {
      const Ctor = getSpeechRecognitionCtor();
      if (!Ctor) {
        onError(
          language === 'ka'
            ? 'ბრაუზერს არ აქვს ხმოვანი ამოცნობის მხარდაჭერა.'
            : 'Speech recognition is not supported in this browser.'
        );
        return;
      }
      stopSpeaking();
      stopListening();
      continuousListeningRef.current = Boolean(options.continuous);
      const sessionId = listeningSessionRef.current + 1;
      listeningSessionRef.current = sessionId;

      const rec = new Ctor();
      rec.lang = language === 'ka' ? 'ka-GE' : 'en-US';
      rec.continuous = Boolean(options.continuous);
      rec.interimResults = true;
      rec.maxAlternatives = 1;

      let finalText = '';
      rec.onresult = (event) => {
        let interim = '';
        for (let i = 0; i < event.results.length; i++) {
          const res = event.results[i];
          const text = res[0]?.transcript || '';
          if (res.isFinal) {
            finalText += text;
          } else {
            interim += text;
          }
        }
        setInterimTranscript((finalText + ' ' + interim).trim());
      };

      rec.onerror = (event) => {
        setIsListening(false);
        setInterimTranscript('');
        if (event.error !== 'no-speech' && event.error !== 'aborted') {
          continuousListeningRef.current = false;
          const networkMessage =
            event.error === 'network'
              ? language === 'ka'
                ? 'ბრაუზერის ხმოვანი სერვისი მიუწვდომელია. ტექსტით საუბარი და პასუხების მოსმენა მაინც მუშაობს.'
                : 'The browser speech service is unavailable. Text chat and spoken replies still work.'
              : null;
          const serviceMessage =
            event.error === 'service-not-allowed'
              ? language === 'ka'
                ? 'ამ ბრაუზერმა ხმოვანი ამოცნობა დაბლოკა. მობილურზე გახსენით Aura Chrome/Safari-ში, მიკროფონს მიეცით უფლება და გამოიყენეთ HTTPS. ტექსტური ჩათი კვლავ მუშაობს.'
                : 'This browser blocked speech recognition. On mobile, open Aura in Chrome/Safari, allow the microphone, and use HTTPS. Text chat still works.'
              : null;
          onError(
            networkMessage || serviceMessage || (language === 'ka'
              ? `მიკროფონის შეცდომა: ${event.error}`
              : `Microphone error: ${event.error}`)
          );
        }
      };

      rec.onend = () => {
        setIsListening(false);
        const committed = finalText.trim();
        setInterimTranscript('');
        recognitionRef.current = null;
        if (committed) {
          onFinalText(committed);
        }
        if (continuousListeningRef.current && listeningSessionRef.current === sessionId) {
          finalText = '';
          window.setTimeout(() => {
            if (!continuousListeningRef.current) return;
            try {
              recognitionRef.current = rec;
              setIsListening(true);
              rec.start();
            } catch {
              continuousListeningRef.current = false;
              setIsListening(false);
              onError(
                language === 'ka'
                  ? 'ცოცხალი ხმოვანი რეჟიმი შეწყდა. მიკროფონის ხელახლა ჩასართავად დააჭირეთ ღილაკს.'
                  : 'Live voice stopped. Press the microphone button to start it again.'
              );
            }
          }, 180);
        }
      };

      try {
        recognitionRef.current = rec;
        setIsListening(true);
        rec.start();
      } catch {
        setIsListening(false);
        onError(
          language === 'ka'
            ? 'მიკროფონის გაშვება ვერ მოხერხდა (HTTP LAN-ზე HTTPS სჭირდება).'
            : 'Could not start microphone. On HTTP LAN origins, enable Chrome insecure-origin flag or HTTPS.'
        );
      }
    },
    [language, stopListening, stopSpeaking]
  );

  const speak = useCallback(
    async (text: string) => {
      if (!text.trim()) return;
      stopSpeaking();

      if (useLocalTts) {
        try {
          const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            'X-Requested-With': 'aura-app',
          };
          if (authToken) headers.Authorization = `Bearer ${authToken}`;
          const res = await fetch('/api/aura-ai/tts', {
            method: 'POST',
            headers,
            body: JSON.stringify({ text }),
          });
          if (res.ok && res.status === 200) {
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            audioUrlRef.current = url;
            const audio = new Audio(url);
            audioRef.current = audio;
            setIsSpeaking(true);
            startMouth();
            audio.onended = () => stopSpeaking();
            audio.onerror = () => stopSpeaking();
            await audio.play();
            return;
          }
        } catch {
          // Fall back to browser SpeechSynthesis
        }
      }

      if (!ttsSupported) return;
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = language === 'ka' ? 'ka-GE' : 'en-US';
      utter.rate = 1.0;
      utter.pitch = 1.0;
      const voices = window.speechSynthesis.getVoices();
      const targetPrefix = language === 'ka' ? 'ka' : 'en';
      const preferred = voices.find((v) => v.lang.toLowerCase().startsWith(targetPrefix));
      if (preferred) utter.voice = preferred;
      utter.onstart = () => {
        setIsSpeaking(true);
        startMouth();
      };
      utter.onend = () => stopSpeaking();
      utter.onerror = () => stopSpeaking();
      window.speechSynthesis.speak(utter);
    },
    [authToken, language, startMouth, stopSpeaking, ttsSupported, useLocalTts]
  );

  useEffect(() => {
    return () => {
      stopListening();
      stopSpeaking();
    };
  }, [stopListening, stopSpeaking]);

  return {
    sttSupported,
    ttsSupported,
    isSecureContext,
    isListening,
    isSpeaking,
    interimTranscript,
    mouthLevel,
    startListening,
    stopListening,
    speak,
    stopSpeaking,
  };
}
