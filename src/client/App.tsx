import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
} from 'react';
import {
  AnalyzeResponseSchema,
  MAX_ATTACHMENT_BYTES,
  MAX_TEXT_LENGTH,
  SUPPORTED_LANGUAGES,
  type ClearAnalysis,
  type LiveContext,
} from '../shared/schema';
import { Composer } from './components/Composer';
import { useWorkspacePersistence } from './hooks/useWorkspacePersistence';
import type {
  ApiErrorInfo,
  ChatSession,
  ChatTurn,
  Preferences,
  SelectedAttachment,
  ToneOption,
} from './types';

const HERO_PHRASES = [
  { lead: 'Turn chaos into', accent: ' decisions.' },
  { lead: 'Turn noise into', accent: ' next steps.' },
  { lead: 'Turn messages into', accent: ' a plan.' },
  { lead: 'Turn messy notes into', accent: ' action.' },
  { lead: 'Turn confusion into', accent: ' clarity.' },
  { lead: 'Turn long threads into', accent: ' short lists.' },
  { lead: 'Turn scribbles into', accent: ' a clear brief.' },
  { lead: 'Turn mayhem into', accent: ' a to-do list.' },
  { lead: 'Turn panic into', accent: ' priorities.' },
  { lead: 'Turn a pile of notes into', accent: ' one plan.' },
  { lead: 'Turn updates into', accent: ' an agenda.' },
  { lead: 'Turn a blur of chats into', accent: ' a briefing.' },
] as const;

const HERO_TYPE_MS = 55;

const THINKING_STEPS = [
  'Reading text & file context',
  'Quoting grounded facts',
  'Detecting unknowns & conflicts',
  'Building prioritized plan',
] as const;

const URGENCY_SEGMENTS: Record<ClearAnalysis['urgency']['level'], number> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return new Date(iso).toLocaleDateString();
}

function deriveChatTitle(analysis: ClearAnalysis, rawText: string): string {
  const base = analysis.summary.trim() || rawText.trim() || 'File analysis';
  const firstClause = base.split(/[.!?\n]/)[0]?.trim() || base;
  return firstClause.length > 44 ? `${firstClause.slice(0, 41)}…` : firstClause;
}

function formatClipboardBrief(analysis: ClearAnalysis, completedIds: Set<string>): string {
  const lines: string[] = [];
  lines.push('CLEAR BRIEF');
  lines.push('');
  lines.push(`Summary: ${analysis.summary}`);
  lines.push(`Urgency (Inferred): ${analysis.urgency.level.toUpperCase()} — ${analysis.urgency.rationale}`);
  lines.push('');
  lines.push('Prioritized Action Checklist (Suggested):');
  for (const action of analysis.actions) {
    const mark = completedIds.has(action.id) ? 'x' : ' ';
    lines.push(`- [${mark}] [${action.priority.toUpperCase()}] ${action.title} — ${action.details}`);
  }
  lines.push('');
  lines.push('Extracted Facts (With Supporting Input):');
  if (analysis.facts.length === 0) {
    lines.push('- None directly extracted.');
  } else {
    for (const fact of analysis.facts) {
      lines.push(`- ${fact.statement} (Source: "${fact.sourceQuote}")`);
    }
  }
  lines.push('');
  lines.push('Unknowns & Contradictions:');
  if (analysis.unknownsAndContradictions.length === 0) {
    lines.push('- None identified.');
  } else {
    for (const u of analysis.unknownsAndContradictions) {
      lines.push(`- [${u.kind.toUpperCase()}] ${u.item} — Impact: ${u.impact}`);
    }
  }
  lines.push('');
  lines.push(`Note: ${analysis.evidenceNote}`);
  return lines.join('\n');
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        reject(new Error('Could not read file.'));
        return;
      }
      const commaIndex = reader.result.indexOf(',');
      if (commaIndex === -1) {
        reject(new Error('Invalid data URL format.'));
        return;
      }
      resolve(reader.result.slice(commaIndex + 1));
    };
    reader.onerror = () => reject(new Error('Failed to read the selected file.'));
    reader.readAsDataURL(file);
  });
}

const MAX_IMAGE_DIMENSION = 2000;
const IMAGE_QUALITY = 0.82;

function compressImage(file: File): Promise<File> {
  return new Promise((resolve) => {
    const sourceUrl = URL.createObjectURL(file);
    const image = new Image();

    image.onload = () => {
      const scale = Math.min(1, MAX_IMAGE_DIMENSION / image.width, MAX_IMAGE_DIMENSION / image.height);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);

      canvas.toBlob(
        (blob) => {
          URL.revokeObjectURL(sourceUrl);
          if (!blob) {
            resolve(file);
            return;
          }
          resolve(new File([blob], `${file.name.replace(/\.[^.]+$/, '')}.jpg`, {
            type: 'image/jpeg',
            lastModified: file.lastModified,
          }));
        },
        'image/jpeg',
        IMAGE_QUALITY
      );
    };
    image.onerror = () => {
      URL.revokeObjectURL(sourceUrl);
      resolve(file);
    };
    image.src = sourceUrl;
  });
}

function fileToTextPreview(file: File): Promise<string | undefined> {
  const textLikeMime =
    file.type.startsWith('text/') ||
    /(json|xml|csv|markdown|x-yaml|javascript|typescript)/i.test(file.type);

  if (!textLikeMime) return Promise.resolve(undefined);

  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        resolve(undefined);
        return;
      }
      const trimmed = reader.result.slice(0, 12_000).trim();
      resolve(trimmed.length > 0 ? trimmed : undefined);
    };
    reader.onerror = () => resolve(undefined);
    reader.readAsText(file);
  });
}

const REQUEST_TIMEOUT_MS = 60_000;

function describeNetworkError(err: unknown): ApiErrorInfo {
  if (err instanceof DOMException && err.name === 'AbortError') {
    return {
      title: 'The request took too long',
      message: 'Clear stopped waiting after 60 seconds. Check your connection and try again.',
    };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      title: 'You are offline',
      message: 'Clear cannot reach the server. Connect to the internet and try again.',
    };
  }
  return {
    title: 'Cannot reach Clear',
    message: 'The server did not answer. Make sure it is running, then try again.',
  };
}

function describeHttpError(status: number, serverMessage?: string): ApiErrorInfo {
  const text = (fallback: string) =>
    serverMessage && serverMessage.trim().length > 0 ? serverMessage : fallback;

  if (status === 400) {
    return {
      title: 'Check your input',
      message: text('Some input was not valid. Review it and try again.'),
    };
  }
  if (status === 413) {
    return {
      title: 'File is too large',
      message: text('The file is larger than 10 MB. Use a smaller file.'),
    };
  }
  if (status === 429) {
    return {
      title: 'Too many requests',
      message: text('Clear is busy right now. Wait a moment, then try again.'),
    };
  }
  if (status === 503) {
    return {
      title: 'Clear is not ready',
      message: text('The server has no Gemini key. Add GEMINI_API_KEY to .env and restart.'),
    };
  }
  if (status === 504) {
    return {
      title: 'Gemini timed out',
      message: text('Gemini took too long to answer. Try again.'),
    };
  }
  if (status >= 500) {
    return {
      title: 'Clear could not finish',
      message: text('The server had a problem. Try again in a moment.'),
    };
  }
  return {
    title: 'Request failed',
    message: text(`The server answered with status ${status}.`),
  };
}

export default function App() {
  const {
    chats,
    setChats,
    persistLocally,
    setPersistLocally,
    theme,
    setTheme,
    preferences,
    setPreferences,
  } = useWorkspacePersistence();
  // Every refresh opens a fresh chat page; saved chats stay in the sidebar.
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  // The panel starts closed; the icon rail and the menu button open it.
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(false);

  const [text, setText] = useState('');
  const [heroPhraseIndex, setHeroPhraseIndex] = useState(() =>
    Math.floor(Math.random() * HERO_PHRASES.length)
  );
  const [heroChars, setHeroChars] = useState(0);
  const [historyQuery, setHistoryQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [attachment, setAttachment] = useState<SelectedAttachment | null>(null);
  const [liveContext, setLiveContext] = useState<LiveContext | null>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [heroClosing, setHeroClosing] = useState(false);
  const [streamScrolled, setStreamScrolled] = useState(false);
  const submitLockRef = useRef(false);
  const heroComposerRectRef = useRef<DOMRect | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [thinkingStep, setThinkingStep] = useState(0);
  const [pendingUserTurn, setPendingUserTurn] = useState<{
    text: string;
    attachmentName?: string;
    attachmentPreviewUrl?: string;
  } | null>(null);
  const [apiError, setApiError] = useState<ApiErrorInfo | null>(null);

  const [expandedTurnIds, setExpandedTurnIds] = useState<Set<string>>(new Set());
  const [expandedActionTurnIds, setExpandedActionTurnIds] = useState<Set<string>>(new Set());
  const [detailTurnIds, setDetailTurnIds] = useState<Set<string>>(new Set());
  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const chatListRef = useRef<HTMLDivElement>(null);
  const settingsCloseRef = useRef<HTMLButtonElement>(null);
  const threadEndRef = useRef<HTMLDivElement>(null);
  const sidebarId = useId();

  // Type the chosen hero line once, then stop on the full sentence.
  useEffect(() => {
    if (preferences.reducedMotion) return;

    const phrase = HERO_PHRASES[heroPhraseIndex];
    const fullLength = phrase.lead.length + phrase.accent.length;
    if (heroChars >= fullLength) return;

    const timer = window.setTimeout(
      () => setHeroChars((c) => Math.min(c + 1, fullLength)),
      HERO_TYPE_MS
    );
    return () => window.clearTimeout(timer);
  }, [heroChars, heroPhraseIndex, preferences.reducedMotion]);

  useEffect(() => {
    if (!isLoading) {
      setThinkingStep(0);
      return;
    }
    const timer = setInterval(() => {
      setThinkingStep((prev) => (prev < THINKING_STEPS.length - 1 ? prev + 1 : prev));
    }, 650);
    return () => clearInterval(timer);
  }, [isLoading]);

  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (settingsOpen) {
          setSettingsOpen(false);
          return;
        }
        if (window.innerWidth < 900 && sidebarOpen) {
          closeSidebar();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sidebarOpen, settingsOpen]);

  useEffect(() => {
    if (!settingsOpen) {
      setConfirmClearAll(false);
      return;
    }
    settingsCloseRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [settingsOpen]);

  const activeChat = chats.find((c) => c.id === activeChatId) ?? null;

  const visibleChats = chats.filter((chat) => {
    const query = historyQuery.trim().toLowerCase();
    if (!query) return true;
    if (chat.title.toLowerCase().includes(query)) return true;
    return chat.turns.some((turn) => turn.userText.toLowerCase().includes(query));
  });

  const openSidebar = () => setSidebarOpen(true);

  const closeSidebar = () => {
    setSidebarOpen(false);
    // Move focus out of the panel before it becomes hidden.
    window.setTimeout(() => {
      document.querySelector<HTMLButtonElement>('.rail-logo-btn')?.focus();
    }, 0);
  };

  const openSidebarSearch = () => {
    setSidebarOpen(true);
    setSearchOpen(true);
    setTimeout(() => searchInputRef.current?.focus(), 140);
  };

  const handleFileAttachment = async (file: File | undefined) => {
    if (!file) return;
    setValidationError(null);

    if (file.size > MAX_ATTACHMENT_BYTES) {
      setValidationError('File exceeds the 5 MB limit. Please upload a smaller file.');
      return;
    }

    try {
      const uploadFile = file.type.startsWith('image/') ? await compressImage(file) : file;
      const [base64Data, textPreview] = await Promise.all([
        fileToBase64(uploadFile),
        fileToTextPreview(file),
      ]);
      const previewUrl = uploadFile.type.startsWith('image/')
        ? URL.createObjectURL(uploadFile)
        : undefined;
      setAttachment({
        name: file.name,
        sizeBytes: uploadFile.size,
        mimeType: uploadFile.type || file.type || 'application/octet-stream',
        base64Data,
        textPreview,
        previewUrl,
      });
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : 'Unable to read file.');
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    void handleFileAttachment(e.dataTransfer.files?.[0]);
  };

  const removeAttachment = () => {
    setAttachment(null);
    setValidationError(null);
  };

  const handleNewChat = () => {
    setActiveChatId(null);
    setHeroClosing(false);
    setText('');
    setAttachment(null);
    setLiveContext(null);
    setValidationError(null);
    setApiError(null);
    setPendingUserTurn(null);
    if (window.innerWidth < 900) {
      setSidebarOpen(false);
    }
    setTimeout(() => document.querySelector<HTMLTextAreaElement>('.composer-textarea')?.focus(), 40);
  };

  const handleSelectChat = (chatId: string) => {
    setActiveChatId(chatId);
    setValidationError(null);
    setApiError(null);
    setPendingUserTurn(null);
    if (window.innerWidth < 900) {
      setSidebarOpen(false);
    }
  };

  const handleDeleteChat = (chatId: string) => {
    setChats((prev) => prev.filter((c) => c.id !== chatId));
    if (activeChatId === chatId) {
      setActiveChatId(null);
      setApiError(null);
      setPendingUserTurn(null);
    }
  };

  const handleClearAllChats = () => {
    setChats([]);
    setActiveChatId(null);
    setApiError(null);
    setPendingUserTurn(null);
  };

  const runAnalysis = async () => {
    setValidationError(null);
    setApiError(null);

    const trimmed = text.trim();
    if (trimmed.length === 0 && !attachment && !liveContext) {
      setValidationError('Paste notes, upload a file, or add live weather context before asking Clear.');
      return;
    }

    if (text.length > MAX_TEXT_LENGTH) {
      setValidationError(`Text exceeds ${MAX_TEXT_LENGTH.toLocaleString()} characters.`);
      return;
    }

    if (submitLockRef.current) return;
    submitLockRef.current = true;

    // Let the greeting fade out before the chat replaces it.
    const shouldAnimateExit = !isThreadActive && !preferences.reducedMotion;
    if (shouldAnimateExit) {
      const heroFrame = document.querySelector<HTMLElement>(
        '.hero-stage .composer-frame'
      );
      heroComposerRectRef.current = heroFrame ? heroFrame.getBoundingClientRect() : null;
      setHeroClosing(true);
      await new Promise((resolve) => window.setTimeout(resolve, 280));
    }

    const submittedText = text;
    const submittedAttachment = attachment;
    const submittedLiveContext = liveContext;
    const priorSummary =
      activeChat && activeChat.turns.length > 0
        ? activeChat.turns[activeChat.turns.length - 1].analysis.summary
        : undefined;

    setPendingUserTurn({
      text: trimmed || (attachment ? '(File attachment)' : '(Live weather context)'),
      attachmentName: submittedAttachment?.name,
      attachmentPreviewUrl: submittedAttachment?.previewUrl,
    });
    setIsLoading(true);
    setText('');
    setAttachment(null);

    setTimeout(() => {
      threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }, 60);

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch('/api/analyze', {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: submittedText,
          attachment: submittedAttachment
            ? {
                fileName: submittedAttachment.name,
                mimeType: submittedAttachment.mimeType,
                data: submittedAttachment.base64Data,
                textPreview: submittedAttachment.textPreview,
              }
            : undefined,
          contextSummary: priorSummary,
          liveContext: submittedLiveContext ?? undefined,
          language: preferences.language,
          detail: preferences.detail,
          tone: preferences.tone,
        }),
      });

      const rawJson: unknown = await response.json().catch(() => null);

      if (!response.ok) {
        const serverMessage =
          rawJson &&
          typeof rawJson === 'object' &&
          'error' in rawJson &&
          rawJson.error &&
          typeof (rawJson as { error: { message?: unknown } }).error.message === 'string'
            ? (rawJson as { error: { message: string } }).error.message
            : undefined;
        setApiError(describeHttpError(response.status, serverMessage));
        setText(submittedText);
        if (submittedAttachment) setAttachment(submittedAttachment);
        return;
      }

      const validated = AnalyzeResponseSchema.safeParse(rawJson);
      if (!validated.success) {
        setApiError({
          title: 'Unexpected answer',
          message:
            'Clear got an answer that did not match its strict output format, so it did not show it. Try again.',
        });
        setText(submittedText);
        if (submittedAttachment) setAttachment(submittedAttachment);
        return;
      }

      setLiveContext(null);

      const nowIso = new Date().toISOString();
      const newTurn: ChatTurn = {
        id: `turn-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        userText: trimmed || '(File attachment)',
        imageName: submittedAttachment?.name,
        imagePreviewUrl: submittedAttachment?.previewUrl,
        analysis: validated.data.analysis,
        liveContext: validated.data.meta.liveContext,
        createdAt: nowIso,
        completedActionIds: [],
      };

      if (activeChat) {
        setChats((prev) =>
          prev.map((c) =>
            c.id === activeChat.id
              ? { ...c, updatedAt: nowIso, turns: [...c.turns, newTurn] }
              : c
          )
        );
      } else {
        const newChatId = `chat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const newSession: ChatSession = {
          id: newChatId,
          title: deriveChatTitle(validated.data.analysis, trimmed),
          createdAt: nowIso,
          updatedAt: nowIso,
          turns: [newTurn],
        };
        setChats((prev) => [newSession, ...prev]);
        setActiveChatId(newChatId);
      }

      setPendingUserTurn(null);
    } catch (err) {
      setApiError(describeNetworkError(err));
      setText(submittedText);
      if (submittedAttachment) setAttachment(submittedAttachment);
    } finally {
      window.clearTimeout(timeoutId);
      setIsLoading(false);
      setHeroClosing(false);
      submitLockRef.current = false;
    }
  };

  const toggleActionComplete = (turnId: string, actionId: string) => {
    if (!activeChat) return;
    setChats((prev) =>
      prev.map((chat) => {
        if (chat.id !== activeChat.id) return chat;
        return {
          ...chat,
          turns: chat.turns.map((turn) => {
            if (turn.id !== turnId) return turn;
            const exists = turn.completedActionIds.includes(actionId);
            return {
              ...turn,
              completedActionIds: exists
                ? turn.completedActionIds.filter((id) => id !== actionId)
                : [...turn.completedActionIds, actionId],
            };
          }),
        };
      })
    );
  };

  const handleCopyBrief = async (turn: ChatTurn) => {
    const textToCopy = formatClipboardBrief(
      turn.analysis,
      new Set(turn.completedActionIds)
    );
    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopiedTurnId(turn.id);
      setTimeout(() => setCopiedTurnId((curr) => (curr === turn.id ? null : curr)), 2200);
    } catch {
      // Clipboard unavailable
    }
  };

  const isThreadActive = Boolean(activeChat || pendingUserTurn || isLoading || apiError);

  // Each fresh visit or new chat types one new random line.
  useEffect(() => {
    if (isThreadActive) return;
    setHeroClosing(false);
    setHeroPhraseIndex(Math.floor(Math.random() * HERO_PHRASES.length));
    setHeroChars(0);
  }, [isThreadActive]);

  // Glide the composer from its greeting spot down to the chat dock.
  useLayoutEffect(() => {
    if (!isThreadActive || !heroComposerRectRef.current) return;
    const from = heroComposerRectRef.current;
    heroComposerRectRef.current = null;
    if (preferences.reducedMotion) return;
    const frame = document.querySelector<HTMLElement>(
      '.thread-composer-dock .composer-frame'
    );
    if (!frame) return;
    const to = frame.getBoundingClientRect();
    frame.animate(
      [
        { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` },
        { transform: 'translate(0, 0)' },
      ],
      { duration: 360, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
    );
  }, [isThreadActive, preferences.reducedMotion]);

  const heroPhrase = HERO_PHRASES[heroPhraseIndex];
  const heroFullText = heroPhrase.lead + heroPhrase.accent;
  const heroVisibleChars = preferences.reducedMotion
    ? heroFullText.length
    : Math.min(heroChars, heroFullText.length);
  const heroLeadTyped = heroPhrase.lead.slice(
    0,
    Math.min(heroVisibleChars, heroPhrase.lead.length)
  );
  const heroAccentTyped = heroPhrase.accent.slice(
    0,
    Math.max(0, heroVisibleChars - heroPhrase.lead.length)
  );

  const renderComposer = (compact: boolean) => (
    <Composer
      compact={compact}
      text={text}
      attachment={attachment}
      isLoading={isLoading}
      isDragging={isDragging}
      validationError={validationError}
      formatBytes={formatBytes}
      onTextChange={(nextText) => {
        setText(nextText);
        if (validationError) setValidationError(null);
      }}
      onSubmit={() => void runAnalysis()}
      onFileChange={(file) => void handleFileAttachment(file)}
      onDrop={handleDrop}
      onRemoveAttachment={removeAttachment}
      onClear={() => {
        setText('');
        setAttachment(null);
        setValidationError(null);
      }}
      onDragStateChange={setIsDragging}
    />
  );

  return (
    <>
      <div className="ambient-canvas" aria-hidden="true">
        <div className="ambient-orb ambient-orb--cyan" />
        <div className="ambient-orb ambient-orb--mint" />
        <div className="ambient-orb ambient-orb--soft" />
        <div className="ambient-grid" />
      </div>

      <div className="workspace-layout">
        {sidebarOpen && (
          <div
            className="sidebar-backdrop"
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
        )}

        {/* Chat History Sidebar */}
        <aside
          id={sidebarId}
          className={`chat-sidebar ${sidebarOpen ? '' : 'chat-sidebar--collapsed'}`}
          aria-label="Chat history"
        >
          <div className="sidebar-rail" aria-label="Sidebar quick actions">
            <button
              type="button"
              className="rail-logo-btn"
              onClick={openSidebar}
              aria-expanded={sidebarOpen}
              aria-controls={sidebarId}
              aria-label="Open sidebar panel"
              title="Open sidebar panel"
            >
              <span className="brand-orb brand-orb--sidebar">
                <img src="/clear-icon.png" alt="" className="brand-logo" />
              </span>
            </button>

            <div className="rail-actions" role="group" aria-label="Primary actions">
              <button
                type="button"
                className="rail-icon-btn"
                onClick={handleNewChat}
                aria-label="New chat"
                title="New chat"
              >
                <svg
                  width="19"
                  height="19"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3z" />
                  <path d="m14.5 6.5 3 3" />
                </svg>
              </button>
              <button
                type="button"
                className="rail-icon-btn"
                onClick={openSidebarSearch}
                aria-label="Search chats"
                title="Search chats"
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="6.5" />
                  <path d="m16 16 4.5 4.5" />
                </svg>
              </button>
            </div>

            <div className="rail-footer" role="group" aria-label="Workspace">
              <button
                type="button"
                className="rail-avatar-btn"
                onClick={openSidebar}
                aria-label="Open your workspace settings"
                title="Your workspace"
              >
                <span className="rail-avatar" aria-hidden="true">
                  C
                </span>
              </button>
            </div>
          </div>

          <div className="sidebar-panel" aria-hidden={!sidebarOpen}>
            <div className="sidebar-brand">
              <span className="brand-orb brand-orb--sidebar" aria-hidden="true">
                <img src="/clear-icon.png" alt="" className="brand-logo" />
              </span>
              <span className="sidebar-brand-name">Clear</span>
              <button
                type="button"
                className="sidebar-icon-btn"
                onClick={() => {
                  setSearchOpen((v) => !v);
                  setTimeout(() => searchInputRef.current?.focus(), 140);
                }}
                aria-label="Search chats"
                aria-pressed={searchOpen}
                title="Search chats"
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="6.5" />
                  <path d="m16 16 4.5 4.5" />
                </svg>
              </button>
              <button
                type="button"
                className="sidebar-close-btn"
                onClick={closeSidebar}
                aria-label="Close sidebar"
                title="Close sidebar"
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="3" y="4" width="18" height="16" rx="3" />
                  <path d="M9 4v16M15.5 9.5 13 12l2.5 2.5" />
                </svg>
              </button>
            </div>

            <nav className="sidebar-menu" aria-label="Workspace actions">
              <button
                type="button"
                className="sidebar-menu-row sidebar-menu-row--primary"
                onClick={handleNewChat}
              >
                <svg
                  width="19"
                  height="19"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3z" />
                  <path d="m14.5 6.5 3 3" />
                </svg>
                <span>New chat</span>
              </button>
            </nav>

            {searchOpen && (
              <label className="history-search-wrap" htmlFor="history-search">
                <span className="sr-only">Search chat history</span>
                <input
                  id="history-search"
                  ref={searchInputRef}
                  type="search"
                  className="history-search"
                  value={historyQuery}
                  onChange={(e) => setHistoryQuery(e.target.value)}
                  placeholder="Search chat history..."
                />
              </label>
            )}

            <div className="sidebar-section-head">
              <span className="sidebar-heading">Chats</span>
              {chats.length > 0 && (
                <button
                  type="button"
                  className="sidebar-link-btn"
                  onClick={handleClearAllChats}
                >
                  Clear all
                </button>
              )}
            </div>

            <div className="sidebar-scroll" ref={chatListRef}>
              {chats.length === 0 ? (
                <div className="sidebar-empty">
                  No chats yet. Start a clarity session and it will appear here.
                </div>
              ) : visibleChats.length === 0 ? (
                <div className="sidebar-empty">No matches for “{historyQuery.trim()}”.</div>
              ) : (
                visibleChats.map((chat) => {
                  const latestTurn = chat.turns[chat.turns.length - 1];
                  const urgency = latestTurn?.analysis.urgency.level ?? 'medium';
                  const isActive = chat.id === activeChatId;
                  return (
                    <div
                      key={chat.id}
                      className={`history-item ${isActive ? 'history-item--active' : ''}`}
                    >
                      <button
                        type="button"
                        className="history-select-btn"
                        onClick={() => handleSelectChat(chat.id)}
                        aria-current={isActive ? 'page' : undefined}
                      >
                        <span className={`history-dot history-dot--${urgency}`} aria-hidden="true" />
                        <span className="history-meta">
                          <span className="history-title">{chat.title}</span>
                          <span className="history-sub">
                            {chat.turns.length} {chat.turns.length === 1 ? 'turn' : 'turns'} ·{' '}
                            {formatRelativeTime(chat.updatedAt)}
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="history-del-btn"
                        onClick={() => handleDeleteChat(chat.id)}
                        aria-label={`Delete chat ${chat.title}`}
                        title="Delete chat"
                      >
                        ×
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            <div className="sidebar-footer">
              <div className="sidebar-user">
                <span className="sidebar-user-avatar" aria-hidden="true">
                  C
                </span>
                <span className="sidebar-user-meta">
                  <span className="sidebar-user-name">Clear workspace</span>
                  <span className="sidebar-user-sub">
                    {persistLocally ? 'Saved in this browser' : 'Private session'}
                  </span>
                </span>
                <button
                  type="button"
                  className="sidebar-icon-btn"
                  onClick={() => setSettingsOpen(true)}
                  aria-label="Open settings"
                  aria-haspopup="dialog"
                  title="Open settings"
                >
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="3" />
                    <path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z" />
                  </svg>
                </button>
              </div>
            </div>
          </div>
        </aside>

        {/* Main Workspace */}
        <div className="agent-shell">
          <a href="#main-content" className="skip-link">
            Skip to workspace
          </a>

          <header
            className={`agent-topbar ${isThreadActive ? 'agent-topbar--thread' : ''}`}
          >
            <div className="topbar-left">
              <button
                type="button"
                className="icon-btn topbar-menu-btn"
                onClick={() => setSidebarOpen(true)}
                aria-label="Open sidebar"
                aria-expanded={sidebarOpen}
                aria-controls={sidebarId}
                title="Open sidebar"
              >
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="M4 7h16M4 12h16M4 17h16" />
                </svg>
              </button>

              <div className="brand-group">
                <div className="brand-orb">
                  <img src="/clear-icon.png" alt="Clear logo" className="brand-logo" />
                </div>
                <h1 className="brand-title">Clear</h1>
              </div>
            </div>

            <div className="topbar-right">
              <button
                type="button"
                className="theme-toggle"
                onClick={() => setTheme((curr) => (curr === 'light' ? 'dark' : 'light'))}
                aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
                title={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
              >
                {theme === 'light' ? (
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
                  </svg>
                ) : (
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="4" />
                    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
                  </svg>
                )}
                <span className="theme-toggle-label">
                  {theme === 'light' ? 'Dark mode' : 'Light mode'}
                </span>
              </button>
              <button
                type="button"
                className="icon-btn topbar-new-chat"
                onClick={handleNewChat}
                aria-label="New chat"
                title="New chat"
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3z" />
                  <path d="m14.5 6.5 3 3" />
                </svg>
              </button>
              <button
                type="button"
                className="rail-avatar-btn topbar-avatar"
                onClick={() => setSidebarOpen(true)}
                aria-label="Open workspace menu"
                title="Workspace menu"
              >
                <span className="rail-avatar" aria-hidden="true">
                  C
                </span>
              </button>
              {isThreadActive && (
                <button type="button" className="btn btn-glass" onClick={handleNewChat}>
                  + New chat
                </button>
              )}
            </div>
          </header>

          <main id="main-content" className={`agent-main ${isThreadActive ? 'agent-main--thread' : ''}`}>
            {!isThreadActive ? (
              <section
                className={`hero-stage ${heroClosing ? 'hero-stage--exit' : ''}`}
                aria-labelledby="hero-heading"
              >
                <div className="hero-header">
                  <h2 id="hero-heading" className="hero-title">
                    <span className="sr-only">{heroFullText}</span>
                    <span aria-hidden="true">
                      {heroLeadTyped}
                      <span className="hero-gradient-word">{heroAccentTyped}</span>
                    </span>
                    {!preferences.reducedMotion && (
                      <span className="type-caret" aria-hidden="true" />
                    )}
                  </h2>
                </div>

                {renderComposer(false)}

              </section>
            ) : (
              <div className="thread-wrap" aria-live="polite">
                <div
                  className={`thread-stream ${
                    streamScrolled ? 'thread-stream--scrolled' : ''
                  }`}
                  onScroll={(e) => setStreamScrolled(e.currentTarget.scrollTop > 8)}
                >
                {activeChat?.turns.map((turn) => {
                  const analysis = turn.analysis;
                  const completedSet = new Set(turn.completedActionIds);
                  const completedCount = analysis.actions.filter((a) =>
                    completedSet.has(a.id)
                  ).length;
                  const actionsOpen = expandedActionTurnIds.has(turn.id);
                  const visibleActions = actionsOpen ? analysis.actions : analysis.actions.slice(0, 3);
                  const detailsOpen = detailTurnIds.has(turn.id);
                  const isExpanded = expandedTurnIds.has(turn.id);

                  return (
                    <div key={turn.id} className="turn-block">
                      <article className="user-bubble" aria-label="Your submitted input">
                        <div className="user-bubble-head">
                          <span className="user-bubble-label">You</span>
                          <button
                            type="button"
                            className="btn btn-ghost"
                            style={{ padding: '2px 8px', fontSize: '0.75rem' }}
                            onClick={() =>
                              setExpandedTurnIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(turn.id)) next.delete(turn.id);
                                else next.add(turn.id);
                                return next;
                              })
                            }
                          >
                            {isExpanded ? 'Collapse' : 'Expand'}
                          </button>
                        </div>
                        <p
                          className={`user-bubble-text ${
                            isExpanded ? 'user-bubble-text--expanded' : ''
                          }`}
                        >
                          {turn.userText}
                        </p>
                        {turn.imageName && (
                          <div className="composer-attachment" style={{ marginTop: '0.6rem' }}>
                            {turn.imagePreviewUrl ? (
                              <img
                                src={turn.imagePreviewUrl}
                                alt={turn.imageName ?? 'Attached file'}
                                className="photo-thumb"
                              />
                            ) : (
                              <div
                                className="photo-thumb"
                                aria-hidden="true"
                                style={{ display: 'grid', placeItems: 'center', fontSize: '0.66rem', fontWeight: 700 }}
                              >
                                FILE
                              </div>
                            )}
                            <span className="photo-name">{turn.imageName}</span>
                          </div>
                        )}
                      </article>

                      <div className="agent-stream">
                        {turn.liveContext && (
                          <div className="live-context-output result-enter" role="status">
                            <div className="live-context-output__label">Live weather context</div>
                            <div className="live-context-output__meta">
                              {turn.liveContext.location} · {turn.liveContext.provider} · {formatRelativeTime(turn.liveContext.observedAt)}
                            </div>
                            <p>{turn.liveContext.summary}</p>
                            <ul className="live-context-checks">
                              {turn.liveContext.checks.map((check) => (
                                <li key={`${check.label}-${check.source}`}>
                                  <span className={`live-check-status live-check-status--${check.status}`}>{check.status.replace('-', ' ')}</span>
                                  <span><strong>{check.label}:</strong> {check.detail}</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {analysis.safetyNotice.applicable && (
                          <div
                            className={`banner banner--safety-${analysis.safetyNotice.category} result-enter`}
                            role="alert"
                          >
                            <div>
                              <p className="banner-title">
                                Important {analysis.safetyNotice.category} safety notice
                              </p>
                              <p className="banner-body">{analysis.safetyNotice.message}</p>
                            </div>
                          </div>
                        )}

                        {/* Clarity Briefing */}
                        <article className="glass-card glass-card--hero result-enter">
                          <div className="card-header">
                            <h2 className="section-heading">Summary</h2>
                            <div className="card-tools">
                              {copiedTurnId === turn.id && (
                                <span className="badge badge--low" role="status">
                                  Copied
                                </span>
                              )}
                              <button
                                type="button"
                                className="btn btn-ghost"
                                onClick={() => void handleCopyBrief(turn)}
                              >
                                Copy
                              </button>
                            </div>
                          </div>

                          <p className="summary-text">{analysis.summary}</p>

                          <div className="urgency-box">
                            <div className="urgency-top">
                              <div className="urgency-tags">
                                <span className={`badge badge--${analysis.urgency.level}`}>
                                  Urgency: {analysis.urgency.level.toUpperCase()}
                                </span>
                                <span className="badge badge--neutral">Inferred</span>
                              </div>

                              <div
                                className="urgency-meter"
                                aria-label={`Urgency level ${analysis.urgency.level}`}
                              >
                                {[1, 2, 3, 4].map((step) => (
                                  <span
                                    key={step}
                                    className={`urgency-seg ${
                                      step <= URGENCY_SEGMENTS[analysis.urgency.level]
                                        ? `urgency-seg--${analysis.urgency.level}`
                                        : ''
                                    }`}
                                  />
                                ))}
                              </div>
                            </div>
                            <p className="urgency-rationale">{analysis.urgency.rationale}</p>
                          </div>
                        </article>

                        {/* Next steps */}
                        <article className="glass-card result-enter result-enter-delay-1">
                          <div className="card-header">
                            <div>
                              <h2 className="section-heading">What to do next</h2>
                              <p className="section-helper">Suggested actions, ordered by urgency.</p>
                            </div>
                            <span className="badge badge--neutral">
                              {completedCount}/{analysis.actions.length} done
                            </span>
                          </div>

                          <ul className="checklist">
                            {visibleActions.map((action) => {
                              const isDone = completedSet.has(action.id);
                              return (
                                <li
                                  key={action.id}
                                  className={`checklist-item ${
                                    isDone ? 'checklist-item--done' : ''
                                  }`}
                                >
                                  <label className="checklist-label">
                                    <span className="check-control">
                                      <input
                                        type="checkbox"
                                        className="check-input"
                                        checked={isDone}
                                        onChange={() =>
                                          toggleActionComplete(turn.id, action.id)
                                        }
                                      />
                                      <span className="check-box" aria-hidden="true">
                                        <svg viewBox="0 0 16 16" className="check-icon">
                                          <path
                                            d="M3.2 8.4 6.5 11.6 12.8 4.6"
                                            strokeLinecap="round"
                                            strokeLinejoin="round"
                                          />
                                        </svg>
                                      </span>
                                    </span>
                                    <span className="check-content">
                                      <span className="check-top">
                                        <span className="check-title">{action.title}</span>
                                        <span className={`badge badge--${action.priority}`}>
                                          {action.priority.toUpperCase()}
                                        </span>
                                      </span>
                                      <p className="check-details">{action.details}</p>
                                      {action.dependsOnUnknown && (
                                        <p className="check-dep">
                                          Depends on unknown: {action.dependsOnUnknown}
                                        </p>
                                      )}
                                    </span>
                                  </label>
                                </li>
                              );
                            })}
                          </ul>
                          {analysis.actions.length > 3 && (
                            <button
                              type="button"
                              className="btn btn-ghost action-more-toggle"
                              aria-expanded={actionsOpen}
                              onClick={() =>
                                setExpandedActionTurnIds((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(turn.id)) next.delete(turn.id);
                                  else next.add(turn.id);
                                  return next;
                                })
                              }
                            >
                              {actionsOpen
                                ? 'Show fewer actions'
                                : `Show all ${analysis.actions.length} actions`}
                            </button>
                          )}
                        </article>

                        <button
                          type="button"
                          className="btn btn-glass details-toggle"
                          aria-expanded={detailsOpen}
                          onClick={() =>
                            setDetailTurnIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(turn.id)) next.delete(turn.id);
                              else next.add(turn.id);
                              return next;
                            })
                          }
                        >
                          {detailsOpen ? 'Hide evidence & reasoning' : 'Show evidence & reasoning'}
                        </button>

                        {detailsOpen && (
                          <div className="two-col-cards result-enter">
                            {(
                              <article className="glass-card">
                                <div className="card-header">
                                  <div>
                                    <h2 className="section-heading">Extracted facts</h2>
                                    <p className="section-helper">
                                      Grounded directly in supporting input.
                                    </p>
                                  </div>
                                  <span className="badge badge--neutral">
                                    {analysis.facts.length}
                                  </span>
                                </div>

                                {analysis.facts.length === 0 ? (
                                  <p className="section-helper">
                                    No direct factual statements with supporting quotes could be
                                    extracted.
                                  </p>
                                ) : (
                                  <ul className="item-list">
                                    {analysis.facts.map((fact, idx) => (
                                      <li key={idx} className="fact-card">
                                        <span className="badge badge--neutral">
                                          Supporting input ({fact.sourceType})
                                        </span>
                                        <p className="fact-statement">{fact.statement}</p>
                                        <blockquote className="source-quote">
                                          <span className="source-quote-label">Excerpt: </span>“
                                          {fact.sourceQuote}”
                                        </blockquote>
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </article>
                            )}

                            {(
                              <article className="glass-card">
                                <div className="card-header">
                                  <div>
                                    <h2 className="section-heading">
                                      Unknowns &amp; contradictions
                                    </h2>
                                    <p className="section-helper">
                                      Gaps, ambiguities, or conflicting statements.
                                    </p>
                                  </div>
                                  <span className="badge badge--neutral">
                                    {analysis.unknownsAndContradictions.length}
                                  </span>
                                </div>

                                {analysis.unknownsAndContradictions.length === 0 ? (
                                  <p className="section-helper">
                                    No obvious contradictions or gaps detected.
                                  </p>
                                ) : (
                                  <ul className="item-list">
                                    {analysis.unknownsAndContradictions.map((u, idx) => (
                                      <li key={idx} className="unknown-card">
                                        <span
                                          className={`badge ${
                                            u.kind === 'contradiction'
                                              ? 'badge--high'
                                              : 'badge--neutral'
                                          }`}
                                        >
                                          {u.kind.toUpperCase()}
                                        </span>
                                        <p className="unknown-title">{u.item}</p>
                                        <p className="unknown-impact">
                                          Why it matters: {u.impact}
                                        </p>
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </article>
                            )}
                          </div>
                        )}

                        {detailsOpen && (
                          <article className="glass-card result-enter result-enter-delay-3">
                            <div className="card-header">
                              <div>
                                <h2 className="section-heading">
                                  Inferences &amp; suggestions
                                </h2>
                                <p className="section-helper">
                                  Reasoned interpretations—distinct from verified facts.
                                </p>
                              </div>
                              <span className="badge badge--neutral">Inferred</span>
                            </div>

                            {analysis.inferencesAndSuggestions.length > 0 && (
                              <ul className="item-list">
                                {analysis.inferencesAndSuggestions.map((inf, idx) => (
                                  <li key={idx} className="unknown-card">
                                    <span className="badge badge--medium">
                                      {inf.kind === 'inference' ? 'INFERENCE' : 'SUGGESTION'}
                                    </span>
                                    <p className="unknown-title">{inf.statement}</p>
                                    <p className="unknown-impact">Basis: {inf.basis}</p>
                                  </li>
                                ))}
                              </ul>
                            )}

                            <div className="evidence-footer">
                              <strong>Evidence boundary:</strong> {analysis.evidenceNote}
                            </div>
                          </article>
                        )}
                      </div>
                    </div>
                  );
                })}

                {pendingUserTurn && isLoading && (
                  <div className="turn-block">
                    <article className="user-bubble" aria-label="Your submitted input">
                      <div className="user-bubble-head">
                        <span className="user-bubble-label">You</span>
                      </div>
                      <p className="user-bubble-text">{pendingUserTurn.text}</p>
                      {pendingUserTurn.attachmentName && (
                        <div className="composer-attachment" style={{ marginTop: '0.6rem' }}>
                          {pendingUserTurn.attachmentPreviewUrl ? (
                            <img
                              src={pendingUserTurn.attachmentPreviewUrl}
                              alt={pendingUserTurn.attachmentName ?? 'Attached file'}
                              className="photo-thumb"
                            />
                          ) : (
                            <div
                              className="photo-thumb"
                              aria-hidden="true"
                              style={{ display: 'grid', placeItems: 'center', fontSize: '0.66rem', fontWeight: 700 }}
                            >
                              FILE
                            </div>
                          )}
                          <span className="photo-name">{pendingUserTurn.attachmentName}</span>
                        </div>
                      )}
                    </article>

                    <section
                      className="thinking-card"
                      aria-busy="true"
                      aria-label="Clear is analyzing"
                    >
                      <div className="thinking-head">
                        <div className="brand-orb" aria-hidden="true">
                          <img src="/clear-icon.png" alt="" className="brand-logo" />
                        </div>
                        <div>
                          <h2 className="thinking-title">Clear is structuring your input…</h2>
                          <p className="thinking-sub">
                            Validating strict schema and source-quote grounding.
                          </p>
                        </div>
                      </div>

                      <ol className="thinking-steps">
                        {THINKING_STEPS.map((label, idx) => {
                          const stateClass =
                            idx < thinkingStep
                              ? 'thinking-step--done'
                              : idx === thinkingStep
                                ? 'thinking-step--active'
                                : '';
                          return (
                            <li key={label} className={`thinking-step ${stateClass}`}>
                              <span className="step-dot" aria-hidden="true" />
                              <span>{label}</span>
                            </li>
                          );
                        })}
                      </ol>

                      <div className="skeleton-line" style={{ width: '92%' }} />
                      <div className="skeleton-line" style={{ width: '74%' }} />
                    </section>
                  </div>
                )}

                {apiError && !isLoading && (
                  <div className="banner banner--error result-enter" role="alert">
                    <div>
                      <p className="banner-title">{apiError.title}</p>
                      <p className="banner-body">{apiError.message}</p>
                    </div>
                    <div className="card-tools">
                      <button type="button" className="btn btn-glass" onClick={() => void runAnalysis()}>
                        Retry
                      </button>
                    </div>
                  </div>
                )}

                <div ref={threadEndRef} />
                </div>

                <div className="thread-composer-dock">{renderComposer(true)}</div>
              </div>
            )}
          </main>
        </div>
      </div>

      {settingsOpen && (
        <div className="settings-layer">
          <div
            className="settings-backdrop"
            onClick={() => setSettingsOpen(false)}
            aria-hidden="true"
          />
          <section
            className="settings-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-title"
          >
            <div className="settings-head">
              <div>
                <h2 id="settings-title" className="settings-title">
                  Settings
                </h2>
                <p className="settings-sub">Make Clear work the way you like.</p>
              </div>
              <button
                ref={settingsCloseRef}
                type="button"
                className="settings-close"
                onClick={() => setSettingsOpen(false)}
                aria-label="Close settings"
                title="Close settings"
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="m6 6 12 12M18 6 6 18" />
                </svg>
              </button>
            </div>

            <div className="settings-body">
            <div className="settings-section">
              <p className="settings-label">Theme</p>
              <div className="settings-segmented" role="group" aria-label="Theme">
                <button
                  type="button"
                  className={`settings-segment ${
                    theme === 'dark' ? 'settings-segment--on' : ''
                  }`}
                  aria-pressed={theme === 'dark'}
                  onClick={() => setTheme('dark')}
                >
                  Dark
                </button>
                <button
                  type="button"
                  className={`settings-segment ${
                    theme === 'light' ? 'settings-segment--on' : ''
                  }`}
                  aria-pressed={theme === 'light'}
                  onClick={() => setTheme('light')}
                >
                  Light
                </button>
              </div>
            </div>

            <div className="settings-section">
              <p className="settings-label">Language</p>
              <label className="settings-field" htmlFor="settings-language">
                <span className="settings-field-label">Summary and action language</span>
                <select
                  id="settings-language"
                  className="settings-select"
                  value={preferences.language}
                  onChange={(e) =>
                    setPreferences((prev) => ({
                      ...prev,
                      language: e.target.value as Preferences['language'],
                    }))
                  }
                >
                  {SUPPORTED_LANGUAGES.map((language) => (
                    <option key={language} value={language}>
                      {language}
                    </option>
                  ))}
                </select>
              </label>
              <p className="settings-desc">
                Clear writes the summary, facts and action steps in this language.
              </p>
            </div>

            <div className="settings-section">
              <p className="settings-label">Response detail</p>
              <div className="settings-segmented" role="group" aria-label="Response detail">
                <button
                  type="button"
                  className={`settings-segment ${
                    preferences.detail === 'quick' ? 'settings-segment--on' : ''
                  }`}
                  aria-pressed={preferences.detail === 'quick'}
                  onClick={() =>
                    setPreferences((prev) => ({ ...prev, detail: 'quick' }))
                  }
                >
                  Quick
                </button>
                <button
                  type="button"
                  className={`settings-segment ${
                    preferences.detail === 'detailed' ? 'settings-segment--on' : ''
                  }`}
                  aria-pressed={preferences.detail === 'detailed'}
                  onClick={() =>
                    setPreferences((prev) => ({ ...prev, detail: 'detailed' }))
                  }
                >
                  Detailed
                </button>
              </div>
              <p className="settings-desc">
                Quick keeps it short. Detailed gives more facts and action steps.
              </p>
            </div>

            <div className="settings-section">
              <p className="settings-label">Answer tone</p>
              <label className="settings-field" htmlFor="settings-tone">
                <span className="settings-field-label">How the answer sounds</span>
                <select
                  id="settings-tone"
                  className="settings-select"
                  value={preferences.tone}
                  onChange={(e) =>
                    setPreferences((prev) => ({
                      ...prev,
                      tone: e.target.value as ToneOption,
                    }))
                  }
                >
                  <option value="friendly">Friendly</option>
                  <option value="professional">Professional</option>
                  <option value="concise">Concise</option>
                  <option value="direct">Direct</option>
                </select>
              </label>
            </div>

            <div className="settings-section">
              <p className="settings-label">Data &amp; privacy</p>
              <label className="persist-toggle settings-row">
                <span>Save chat history in this browser</span>
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={persistLocally}
                  onChange={(e) => setPersistLocally(e.target.checked)}
                />
                <span
                  className={`switch-track ${persistLocally ? 'switch-track--on' : ''}`}
                  aria-hidden="true"
                >
                  <span className="switch-thumb" />
                </span>
              </label>
              <button
                type="button"
                className={`settings-danger ${
                  confirmClearAll ? 'settings-danger--confirm' : ''
                }`}
                disabled={chats.length === 0}
                onClick={() => {
                  if (!confirmClearAll) {
                    setConfirmClearAll(true);
                    return;
                  }
                  handleClearAllChats();
                  setConfirmClearAll(false);
                }}
              >
                {chats.length === 0
                  ? 'No chats to clear'
                  : confirmClearAll
                    ? 'Click again to delete every chat'
                    : 'Clear all chats'}
              </button>
              <p className="settings-hint">
                Clearing removes every chat from this browser. You cannot undo it.
              </p>
            </div>

            <div className="settings-section">
              <p className="settings-label">Accessibility</p>
              <p className="settings-field-label">Text size</p>
              <div className="settings-segmented" role="group" aria-label="Text size">
                {(
                  [
                    { id: 'compact', label: 'Compact' },
                    { id: 'default', label: 'Default' },
                    { id: 'large', label: 'Large' },
                  ] as const
                ).map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    className={`settings-segment ${
                      preferences.textSize === option.id ? 'settings-segment--on' : ''
                    }`}
                    aria-pressed={preferences.textSize === option.id}
                    onClick={() =>
                      setPreferences((prev) => ({ ...prev, textSize: option.id }))
                    }
                  >
                    {option.label}
                  </button>
                ))}
              </div>

              <label className="persist-toggle settings-row settings-row--spaced">
                <span>High contrast</span>
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={preferences.highContrast}
                  onChange={(e) =>
                    setPreferences((prev) => ({
                      ...prev,
                      highContrast: e.target.checked,
                    }))
                  }
                />
                <span
                  className={`switch-track ${
                    preferences.highContrast ? 'switch-track--on' : ''
                  }`}
                  aria-hidden="true"
                >
                  <span className="switch-thumb" />
                </span>
              </label>

              <label className="persist-toggle settings-row">
                <span>Reduce motion</span>
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={preferences.reducedMotion}
                  onChange={(e) =>
                    setPreferences((prev) => ({
                      ...prev,
                      reducedMotion: e.target.checked,
                    }))
                  }
                />
                <span
                  className={`switch-track ${
                    preferences.reducedMotion ? 'switch-track--on' : ''
                  }`}
                  aria-hidden="true"
                >
                  <span className="switch-thumb" />
                </span>
              </label>
            </div>

            <div className="settings-section">
              <p className="settings-label">About</p>
              <p className="settings-desc">
                Clear turns messy notes, messages and files into facts, unknowns and a short
                action list. Your inputs are not stored on the server.
              </p>
            </div>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
