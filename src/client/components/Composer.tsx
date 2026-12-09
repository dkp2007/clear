import { useId, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent, type KeyboardEvent } from 'react';
import { MAX_TEXT_LENGTH } from '../../shared/schema';
import type { SelectedAttachment } from '../types';

type SpeechResultEvent = { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }>> };
type SpeechErrorEvent = { error?: string };
type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  processLocally?: boolean;
  start: () => void;
  stop: () => void;
  onstart: (() => void) | null;
  onresult: ((event: SpeechResultEvent) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: SpeechErrorEvent) => void) | null;
};

type SpeechRecognitionConstructor = (new () => SpeechRecognitionLike) & {
  available?: (options: { langs: string[]; processLocally: boolean }) => Promise<string>;
  install?: (options: { langs: string[]; processLocally: boolean }) => Promise<boolean>;
};

interface ComposerProps {
  compact: boolean;
  text: string;
  attachment: SelectedAttachment | null;
  isLoading: boolean;
  isDragging: boolean;
  validationError: string | null;
  formatBytes: (bytes: number) => string;
  onTextChange: (text: string) => void;
  onSubmit: () => void;
  onFileChange: (file: File | undefined) => void;
  onDrop: (event: DragEvent<HTMLDivElement>) => void;
  onRemoveAttachment: () => void;
  onClear: () => void;
  onDragStateChange: (dragging: boolean) => void;
}

export function Composer({
  compact,
  text,
  attachment,
  isLoading,
  isDragging,
  validationError,
  formatBytes,
  onTextChange,
  onSubmit,
  onFileChange,
  onDrop,
  onRemoveAttachment,
  onClear,
  onDragStateChange,
}: ComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaId = useId();
  const errorId = useId();
  const fileInputId = useId();
  const [isListening, setIsListening] = useState(false);
  const [speechError, setSpeechError] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  const toggleSpeech = async () => {
    if (isListening) {
      recognitionRef.current?.stop();
      return;
    }
    const speechWindow = window as typeof window & {
      SpeechRecognition?: SpeechRecognitionConstructor;
      webkitSpeechRecognition?: SpeechRecognitionConstructor;
    };
    const Recognition = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!Recognition) {
      setSpeechError('Voice input is not supported in this browser.');
      return;
    }
    setSpeechError(null);
    const language = navigator.language || 'en-US';
    if (Recognition.available) {
      try {
        let availability = await Recognition.available({ langs: [language], processLocally: true });
        if (availability === 'downloadable' && Recognition.install) {
          setSpeechError('Brave is preparing its on-device speech model…');
          await Recognition.install({ langs: [language], processLocally: true });
          availability = await Recognition.available({ langs: [language], processLocally: true });
        }
        if (availability !== 'available') {
          setSpeechError('Brave needs its on-device speech model. Enable it in brave://settings/languages, then try again.');
          return;
        }
      } catch {
        setSpeechError('Brave could not prepare on-device speech. Enable it in brave://settings/languages, then try again.');
        return;
      }
    }
    const recognition = new Recognition();
    recognition.lang = language;
    if (Recognition.available) recognition.processLocally = true;
    recognition.interimResults = false;
    recognition.continuous = false;
    recognition.onstart = () => {
      setIsListening(true);
    };
    recognition.onresult = (event) => {
      const transcript = Array.from({ length: event.results.length - event.resultIndex }, (_, index) =>
        event.results[event.resultIndex + index]?.[0]?.transcript ?? ''
      ).join(' ').trim();
      if (transcript) onTextChange(`${text.trim()} ${transcript}`.trim());
    };
    recognition.onerror = (event) => {
      setIsListening(false);
      const messages: Record<string, string> = {
        'not-allowed': 'Microphone access was blocked. Allow microphone permission for this site, then try again.',
        'service-not-allowed': 'This browser blocked its speech service. Try Chrome or Edge.',
        'audio-capture': 'No microphone was found. Connect or enable a microphone, then try again.',
        'no-speech': 'No speech was detected. Speak closer to the microphone and try again.',
        network: 'The browser speech service was unavailable. Check your connection and try again.',
        aborted: 'Voice input was stopped.',
      };
      setSpeechError(messages[event.error ?? ''] ?? 'Voice input failed. Check microphone permission and try again.');
    };
    recognition.onend = () => setIsListening(false);
    recognitionRef.current = recognition;
    try {
      recognition.start();
      setIsListening(true);
    } catch {
      setIsListening(false);
      setSpeechError('Voice input could not start. Allow microphone permission and try again.');
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      onSubmit();
    }
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    onFileChange(event.target.files?.[0]);
    event.target.value = '';
  };

  return (
    <form className="composer-wrap" onSubmit={handleSubmit} noValidate>
      <div
        className={`composer-frame ${isDragging ? 'composer-frame--dragging' : ''} ${
          isLoading ? 'composer-frame--thinking' : ''
        }`}
        onDragOver={(event) => {
          event.preventDefault();
          onDragStateChange(true);
        }}
        onDragLeave={() => onDragStateChange(false)}
        onDrop={onDrop}
      >
        <div className="composer-inner">
          <label htmlFor={textareaId} className="sr-only">
            Paste messy notes, emails, or messages for Clear
          </label>
          <textarea
            ref={textareaRef}
            id={textareaId}
            className={`composer-textarea ${compact ? 'composer-textarea--compact' : ''}`}
            value={text}
            onChange={(event) => onTextChange(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              compact
                ? 'Add follow-up notes, paste another message, or drop a file…'
                : 'Paste messy notes, conflicting emails, chat threads, or drag a file here…'
            }
            aria-describedby={validationError ? errorId : undefined}
            aria-invalid={Boolean(validationError)}
          />

          {attachment && (
            <div className="composer-attachment">
              {attachment.previewUrl ? (
                <img src={attachment.previewUrl} alt={`Preview of ${attachment.name}`} className="photo-thumb" />
              ) : (
                <div className="photo-thumb" aria-hidden="true" style={{ display: 'grid', placeItems: 'center', fontSize: '0.66rem', fontWeight: 700 }}>
                  FILE
                </div>
              )}
              <div className="photo-info">
                <p className="photo-name">{attachment.name}</p>
                <p className="photo-size">{attachment.mimeType || 'unknown'} · {formatBytes(attachment.sizeBytes)}</p>
              </div>
              <button type="button" className="btn btn-ghost" onClick={onRemoveAttachment} aria-label={`Remove ${attachment.name}`}>
                Remove
              </button>
            </div>
          )}

          <div className="composer-toolbar">
            <div className="toolbar-left">
              <input ref={fileInputRef} id={fileInputId} type="file" className="sr-only" onChange={handleFileChange} />
              <button type="button" className="btn btn-glass attach-icon-btn" onClick={() => fileInputRef.current?.click()} aria-label={attachment ? 'Change attached file' : 'Add a file'} title={attachment ? 'Change attached file' : 'Add a file'}>
                <span aria-hidden="true">+</span>
              </button>
              <button type="button" className={`btn btn-glass voice-btn ${isListening ? 'voice-btn--active' : ''}`} onClick={toggleSpeech} aria-pressed={isListening} aria-label={isListening ? 'Stop voice input' : 'Start voice input'} title={isListening ? 'Stop voice input' : 'Start voice input'}>
                <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="9" y="3" width="6" height="11" rx="3" />
                  <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M8.5 21h7" />
                </svg>
              </button>
              <span className={`char-counter ${text.length > MAX_TEXT_LENGTH ? 'char-counter--limit' : ''}`}>
                {text.length.toLocaleString()} / {MAX_TEXT_LENGTH.toLocaleString()}
              </span>
            </div>
            <div className="toolbar-right">
              {(text.length > 0 || attachment) && (
                <button type="button" className="btn btn-ghost" onClick={onClear}>Clear</button>
              )}
              <button type="submit" className="btn btn-glow" disabled={isLoading}>
                {isLoading && <span className="spinner" aria-hidden="true" />}
                {isLoading ? 'Thinking…' : 'Make it Clear'}
              </button>
            </div>
          </div>

          {speechError && <p className="field-error" role="alert">{speechError}</p>}

          {validationError && <p id={errorId} className="field-error" role="alert">{validationError}</p>}
        </div>
      </div>
    </form>
  );
}
