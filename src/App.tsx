import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { AlertCircle, Menu, PanelLeft, Plus, Volume2, VolumeX, X } from 'lucide-react';
import { auth, googleProvider, testFirestoreConnection } from './lib/firebase';
import {
  createCloudConversation,
  createId,
  deleteCloudConversation,
  deleteLocalConversation,
  listCloudConversations,
  listCloudMessages,
  loadCloudPreferences,
  loadLocalConversations,
  loadLocalMessages,
  loadLocalPreferences,
  sanitizeTitle,
  saveCloudMessage,
  saveCloudPreferences,
  saveLocalConversations,
  saveLocalMessages,
  saveLocalPreferences,
  updateCloudConversationMeta,
} from './lib/storage';
import { speechPlayer, transcribeAudioBlob } from './lib/audio';
import { Sidebar } from './components/Sidebar';
import { BrandMark } from './components/BrandMark';
import { WelcomeScreen } from './components/WelcomeScreen';
import { ChatMessageItem } from './components/ChatMessageItem';
import { ChatComposer, type SelectedAttachment } from './components/ChatComposer';
import type {
  AppLanguage,
  ChatMessage,
  Conversation,
  DetectedIntent,
  InlineMediaCard,
  InputMethod,
  UserPreferences,
} from './types';

export default function App() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [desktopSidebarVisible, setDesktopSidebarVisible] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);

  const [preferences, setPreferences] = useState<UserPreferences>(() =>
    loadLocalPreferences()
  );
  const [conversations, setConversations] = useState<Conversation[]>(() =>
    loadLocalConversations()
  );
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);

  const [isStreaming, setIsStreaming] = useState(false);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [loadingAudioId, setLoadingAudioId] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [lastFailedRequest, setLastFailedRequest] = useState<{
    content: string;
    inputMethod: InputMethod;
    language: AppLanguage;
    attachment?: SelectedAttachment;
  } | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const bottomAnchorRef = useRef<HTMLDivElement | null>(null);
  const userScrolledUpRef = useRef(false);

  // Sync light / dark theme class and browser theme-color
  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove('theme-light', 'theme-dark');
    root.classList.add(preferences.theme === 'light' ? 'theme-light' : 'theme-dark');
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', preferences.theme === 'light' ? '#F8FAFC' : '#060D1F');
    }
  }, [preferences.theme]);

  // Validate Firestore connectivity once on boot
  useEffect(() => {
    void testFirestoreConnection();
  }, []);

  // Subscribe to Firebase auth state
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);

      if (nextUser) {
        try {
          const [cloudPrefs, cloudConvs] = await Promise.all([
            loadCloudPreferences(nextUser.uid),
            listCloudConversations(nextUser.uid),
          ]);
          if (cloudPrefs) {
            setPreferences(cloudPrefs);
            saveLocalPreferences(cloudPrefs);
          }
          setConversations(cloudConvs);
          setActiveConversationId((prev) =>
            prev && cloudConvs.some((c) => c.id === prev) ? prev : null
          );
          if (!cloudConvs.some((c) => c.id === activeConversationId)) {
            setMessages([]);
          }
        } catch (err) {
          console.error('Failed to sync cloud data:', err);
          setBannerError(
            'Impossible de charger votre historique synchronisé. Vérifiez votre connexion.'
          );
        }
      } else {
        const localConvs = loadLocalConversations();
        setConversations(localConvs);
        setActiveConversationId(null);
        setMessages([]);
      }
    });
    return unsubscribe;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-scroll smoothly when new content arrives
  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    if (!userScrolledUpRef.current) {
      bottomAnchorRef.current?.scrollIntoView({ behavior, block: 'end' });
    }
  }, []);

  useEffect(() => {
    scrollToBottom(isStreaming ? 'auto' : 'smooth');
  }, [messages, isStreaming, scrollToBottom]);

  // Stop audio playback on unmount
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      speechPlayer.stop();
    };
  }, []);

  const handleScroll = () => {
    const el = scrollAreaRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    userScrolledUpRef.current = distanceFromBottom > 120;
  };

  const handleUpdatePreferences = useCallback(
    (patch: Partial<UserPreferences>) => {
      setPreferences((prev) => {
        const next: UserPreferences = { ...prev, ...patch };
        saveLocalPreferences(next);
        if (
          user &&
          user.emailVerified &&
          (patch.preferredLanguage !== undefined ||
            patch.autoReadAloud !== undefined ||
            patch.voiceName !== undefined)
        ) {
          void saveCloudPreferences(user.uid, next).catch((err) => {
            console.error('Failed to save preferences:', err);
          });
        }
        return next;
      });
    },
    [user]
  );

  const handleSelectConversation = useCallback(
    async (convId: string) => {
      if (convId === activeConversationId && messages.length > 0) return;
      speechPlayer.stop();
      setSpeakingMessageId(null);
      setLoadingAudioId(null);
      abortControllerRef.current?.abort();
      setIsStreaming(false);
      setBannerError(null);
      setLastFailedRequest(null);
      userScrolledUpRef.current = false;

      setActiveConversationId(convId);
      setLoadingMessages(true);
      try {
        if (user) {
          const cloudMsgs = await listCloudMessages(user.uid, convId);
          setMessages(cloudMsgs);
        } else {
          setMessages(loadLocalMessages(convId));
        }
      } catch (err) {
        console.error('Error loading conversation messages:', err);
        setBannerError('Impossible d’ouvrir cette conversation pour le moment.');
        setMessages([]);
      } finally {
        setLoadingMessages(false);
      }
    },
    [activeConversationId, messages.length, user]
  );

  const handleNewConversation = useCallback(() => {
    speechPlayer.stop();
    setSpeakingMessageId(null);
    setLoadingAudioId(null);
    abortControllerRef.current?.abort();
    setIsStreaming(false);
    setBannerError(null);
    setLastFailedRequest(null);
    setActiveConversationId(null);
    setMessages([]);
    userScrolledUpRef.current = false;
  }, []);

  const handleDeleteConversation = useCallback(
    async (convId: string) => {
      setBannerError(null);
      const prevConvs = conversations;
      setConversations((list) => list.filter((c) => c.id !== convId));
      if (activeConversationId === convId) {
        handleNewConversation();
      }

      try {
        if (user && user.emailVerified) {
          await deleteCloudConversation(user.uid, convId);
        } else {
          deleteLocalConversation(convId);
        }
      } catch (err) {
        console.error('Failed to delete conversation:', err);
        setConversations(prevConvs);
        setBannerError('La suppression de la conversation a échoué.');
      }
    },
    [activeConversationId, conversations, handleNewConversation, user]
  );

  const handleSignIn = useCallback(async () => {
    setAuthBusy(true);
    setBannerError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err ? String(err.code) : '';
      if (code !== 'auth/popup-closed-by-user') {
        setBannerError('La connexion Google n’a pas abouti. Veuillez réessayer.');
      }
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    setAuthBusy(true);
    setBannerError(null);
    speechPlayer.stop();
    setSpeakingMessageId(null);
    try {
      await signOut(auth);
    } catch {
      setBannerError('Erreur lors de la déconnexion.');
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const handleToggleSpeak = useCallback(
    async (message: ChatMessage) => {
      if (speakingMessageId === message.id) {
        speechPlayer.stop();
        setSpeakingMessageId(null);
        setLoadingAudioId(null);
        return;
      }

      setBannerError(null);
      setLoadingAudioId(message.id);
      setSpeakingMessageId(null);

      try {
        await speechPlayer.playMessage(
          message.id,
          message.content,
          message.language || preferences.preferredLanguage,
          preferences.voiceName,
          () => {
            setSpeakingMessageId(null);
            setLoadingAudioId(null);
          }
        );
        if (speechPlayer.getActiveId() === message.id) {
          setLoadingAudioId(null);
          setSpeakingMessageId(message.id);
        }
      } catch (err) {
        setLoadingAudioId(null);
        setSpeakingMessageId(null);
        setBannerError(
          err instanceof Error ? err.message : 'Lecture vocale indisponible.'
        );
      }
    },
    [preferences.preferredLanguage, preferences.voiceName, speakingMessageId]
  );

  const handleStopStreaming = useCallback(() => {
    abortControllerRef.current?.abort();
    setIsStreaming(false);
  }, []);

  const handleSendMessage = useCallback(
    async (
      rawContent: string,
      inputMethod: InputMethod,
      overrideLanguage?: AppLanguage,
      attachment?: SelectedAttachment
    ) => {
      const content = rawContent.trim();
      if ((!content && !attachment) || isStreaming) return;

      const activeLang = overrideLanguage ?? preferences.preferredLanguage;
      if (overrideLanguage && overrideLanguage !== preferences.preferredLanguage) {
        handleUpdatePreferences({ preferredLanguage: overrideLanguage });
      }

      setBannerError(null);
      setLastFailedRequest(null);
      userScrolledUpRef.current = false;
      speechPlayer.stop();
      setSpeakingMessageId(null);

      const useCloud = Boolean(user && user.emailVerified);
      let convId = activeConversationId;
      let nextConvs = conversations;
      const now = Date.now();

      // Create a new conversation immediately (non-blocking cloud persistence)
      if (!convId) {
        convId = createId('conv');
        const newTitle = sanitizeTitle(content.slice(0, 64));
        const newConv: Conversation = {
          id: convId,
          title: newTitle,
          language: activeLang,
          messageCount: 0,
          createdAt: now,
          updatedAt: now,
          isLocal: !useCloud,
        };
        nextConvs = [newConv, ...conversations];
        setConversations(nextConvs);
        setActiveConversationId(convId);

        if (useCloud && user) {
          void createCloudConversation(user.uid, convId, newTitle, activeLang).catch((err) => {
            console.error('Failed to create cloud conversation:', err);
          });
        } else {
          saveLocalConversations(nextConvs);
        }
      }

      const userMsgId = createId('msg');
      const assistantMsgId = createId('msg');

      const uiAttachment = attachment
        ? [
            {
              id: attachment.id,
              kind: attachment.kind,
              name: attachment.name,
              mimeType: attachment.mimeType,
              sizeBytes: attachment.sizeBytes,
              previewUrl: attachment.previewUrl,
            },
          ]
        : undefined;

      const userMsg: ChatMessage = {
        id: userMsgId,
        conversationId: convId,
        role: 'user',
        content,
        language: activeLang,
        inputMethod,
        createdAt: now,
        attachments: uiAttachment,
      };

      const assistantPlaceholder: ChatMessage = {
        id: assistantMsgId,
        conversationId: convId,
        role: 'assistant',
        content: '',
        language: activeLang,
        inputMethod: 'text',
        createdAt: now + 1,
      };

      setMessages((prev) => [...prev, userMsg, assistantPlaceholder]);
      setIsStreaming(true);

      // Persist user message immediately (non-blocking)
      if (useCloud && user) {
        void saveCloudMessage(user.uid, convId, {
          id: userMsgId,
          role: 'user',
          content,
          language: activeLang,
          inputMethod,
        }).catch((err) => console.error('Save user message error:', err));
      } else {
        saveLocalMessages(convId, [...messages, userMsg]);
      }

      let promptForApi = content;
      let apiAttachment: Record<string, unknown> | undefined;

      // Handle attached audio: transcribe with free Gemini transcribe route if size permits
      if (attachment?.kind === 'audio' && attachment.rawFile) {
        if (attachment.rawFile.size <= 4_200_000) {
          try {
            const transcript = await transcribeAudioBlob(attachment.rawFile, activeLang);
            if (transcript.trim()) {
              promptForApi = `${content}\n\n[Transcription de l’audio joint « ${attachment.name} »]\n${transcript.trim()}`;
            }
          } catch (err) {
            const warn =
              err instanceof Error
                ? err.message
                : 'Impossible de transcrire ce fichier audio.';
            setBannerError(`${warn} L’audio reste affiché dans la discussion.`);
          }
        }
      } else if (attachment?.kind === 'image' && attachment.dataBase64) {
        apiAttachment = {
          kind: 'image',
          mimeType: attachment.mimeType,
          dataBase64: attachment.dataBase64,
        };
      } else if (
        attachment?.kind === 'file' &&
        attachment.mimeType === 'application/pdf' &&
        attachment.dataBase64
      ) {
        apiAttachment = {
          kind: 'pdf',
          name: attachment.name,
          mimeType: 'application/pdf',
          dataBase64: attachment.dataBase64,
        };
      } else if (attachment?.kind === 'file' && attachment.textContent) {
        apiAttachment = {
          kind: 'file',
          name: attachment.name,
          textContent: attachment.textContent,
        };
      }

      const historyForApi = [
        ...messages.map((m) => {
          if (
            m.role === 'assistant' &&
            m.inlineCard?.kind === 'image' &&
            m.inlineCard.promptEnglish
          ) {
            return {
              role: m.role,
              content: `${m.content}\n[Dernière image générée — prompt anglais: ${m.inlineCard.promptEnglish} | format: ${m.inlineCard.aspectRatio || '1:1'}]`,
            };
          }
          return { role: m.role, content: m.content };
        }),
        { role: 'user' as const, content: promptForApi },
      ];

      const controller = new AbortController();
      abortControllerRef.current = controller;
      let timedOut = false;
      let stoppedByUser = false;
      const timeoutId = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, 45_000);

      let accumulated = '';
      let detectedIntent: DetectedIntent | undefined;
      let detectedIntentLabel: string | undefined;
      let inlineCard: InlineMediaCard | undefined;
      let streamError: string | null = null;

      const processSseChunk = (rawBlock: string) => {
        const lines = rawBlock.split('\n');
        for (const rawLine of lines) {
          const line = rawLine.trimEnd();
          if (!line.startsWith('data: ')) continue;
          const jsonText = line.slice(6).trim();
          if (!jsonText) continue;
          try {
            const evt = JSON.parse(jsonText) as {
              type?: string;
              text?: string;
              message?: string;
              error?: string;
              intent?: DetectedIntent;
              label?: string;
              card?: InlineMediaCard;
            };
            if (evt.type === 'intent' && evt.intent) {
              detectedIntent = evt.intent;
              detectedIntentLabel = evt.label;
              const intentSnap = evt.intent;
              const labelSnap = evt.label;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId
                    ? { ...m, intent: intentSnap, intentLabel: labelSnap }
                    : m
                )
              );
            } else if (evt.type === 'inline_card' && evt.card) {
              const enrichedCard: InlineMediaCard = {
                ...evt.card,
                sourceImageUrl:
                  attachment?.kind === 'image' ? attachment.previewUrl : undefined,
                sourceImageName:
                  attachment?.kind === 'image' ? attachment.name : undefined,
              };
              inlineCard = enrichedCard;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId ? { ...m, inlineCard: enrichedCard } : m
                )
              );
            } else if (evt.type === 'delta' && evt.text) {
              accumulated += evt.text;
              const snapshot = accumulated;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId ? { ...m, content: snapshot } : m
                )
              );
            } else if (evt.type === 'error') {
              streamError = evt.message || evt.error || 'Erreur lors de la génération.';
            }
          } catch {
            // Ignore malformed SSE chunk
          }
        }
      };

      try {
        const response = await fetch('/api/chat', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream, application/json',
          },
          body: JSON.stringify({
            messages: historyForApi,
            language: activeLang,
            ...(apiAttachment ? { attachment: apiAttachment } : {}),
          }),
          signal: controller.signal,
        });

        if (!response.ok) {
          const rawErr = await response.text().catch(() => '');
          let parsedErr = '';
          try {
            const errJson = JSON.parse(rawErr) as { error?: string; message?: string };
            parsedErr = errJson.error || errJson.message || '';
          } catch {
            // Gateway HTML/text error
          }
          throw new Error(
            parsedErr ||
              (response.status === 502 || response.status === 504
                ? 'Le serveur n’a pas répondu à temps. Veuillez réessayer.'
                : `Le serveur a renvoyé une erreur (${response.status}). Veuillez réessayer.`)
          );
        }

        const contentType = (response.headers.get('content-type') || '').toLowerCase();
        if (contentType.includes('application/json')) {
          const data = (await response.json().catch(() => ({}))) as {
            text?: string;
            error?: string;
            message?: string;
          };
          if (data.error) throw new Error(data.error);
          const reply = (data.text || data.message || '').trim();
          if (reply) {
            accumulated = reply;
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantMsgId ? { ...m, content: reply } : m))
            );
          }
        } else if (response.body) {
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });

            const blocks = buffer.split(/\r?\n\r?\n/);
            buffer = blocks.pop() ?? '';

            for (const block of blocks) {
              processSseChunk(block);
            }
          }

          if (buffer.trim()) {
            processSseChunk(buffer);
          }
        } else {
          const fallbackText = await response.text().catch(() => '');
          if (fallbackText.trim()) processSseChunk(fallbackText);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          if (timedOut) {
            streamError =
              'Le délai d’attente a été dépassé (45 s). Vérifiez votre connexion et réessayez.';
          } else {
            stoppedByUser = true;
          }
        } else {
          streamError =
            err instanceof Error
              ? err.message
              : 'Connexion interrompue avec BLANCH IA.';
        }
      } finally {
        window.clearTimeout(timeoutId);
        abortControllerRef.current = null;
        setIsStreaming(false);
      }

      if (!streamError && !stoppedByUser && !accumulated.trim()) {
        streamError =
          'Aucune réponse n’a été reçue de BLANCH IA. Vérifiez la configuration Gemini et réessayez.';
      }

      if (streamError) {
        setBannerError(streamError);
        setLastFailedRequest({ content, inputMethod, language: activeLang, attachment });
      }

      const finalAssistantText = accumulated.trim();
      const updatedCount = messages.length + (finalAssistantText ? 2 : 1);

      if (finalAssistantText) {
        const finalizedAssistant: ChatMessage = {
          ...assistantPlaceholder,
          content: finalAssistantText,
          intent: detectedIntent,
          intentLabel: detectedIntentLabel,
          inlineCard,
        };
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantMsgId ? finalizedAssistant : m))
        );

        if (useCloud && user) {
          void saveCloudMessage(user.uid, convId, {
            id: assistantMsgId,
            role: 'assistant',
            content: finalAssistantText,
            language: activeLang,
            inputMethod: 'text',
          }).catch((err) => console.error('Save assistant message error:', err));

          void updateCloudConversationMeta(convId, {
            language: activeLang,
            messageCount: updatedCount,
          }).catch((err) => console.error('Update conversation meta error:', err));
        } else {
          saveLocalMessages(convId, [...messages, userMsg, finalizedAssistant]);
          const updatedConvs = nextConvs.map((c) =>
            c.id === convId
              ? { ...c, language: activeLang, messageCount: updatedCount, updatedAt: Date.now() }
              : c
          );
          setConversations(updatedConvs.sort((a, b) => b.updatedAt - a.updatedAt));
          saveLocalConversations(updatedConvs);
        }

        if (useCloud) {
          setConversations((prev) =>
            prev
              .map((c) =>
                c.id === convId
                  ? { ...c, language: activeLang, messageCount: updatedCount, updatedAt: Date.now() }
                  : c
              )
              .sort((a, b) => b.updatedAt - a.updatedAt)
          );
        }

        if (preferences.autoReadAloud && !streamError) {
          void handleToggleSpeak(finalizedAssistant);
        }
      } else {
        setMessages((prev) => prev.filter((m) => m.id !== assistantMsgId));
        if (!useCloud) {
          saveLocalMessages(convId, [...messages, userMsg]);
        }
      }
    },
    [
      activeConversationId,
      conversations,
      handleToggleSpeak,
      handleUpdatePreferences,
      isStreaming,
      messages,
      preferences.autoReadAloud,
      preferences.preferredLanguage,
      user,
    ]
  );

  const handleUpdateMessageCard = useCallback(
    (messageId: string, nextCard: InlineMediaCard) => {
      setMessages((prev) => {
        const updated = prev.map((m) =>
          m.id === messageId ? { ...m, inlineCard: nextCard } : m
        );
        if (activeConversationId && !(user && user.emailVerified)) {
          saveLocalMessages(activeConversationId, updated);
        }
        return updated;
      });
    },
    [activeConversationId, user]
  );

  const activeConversation = conversations.find((c) => c.id === activeConversationId) ?? null;

  return (
    <div className="h-dvh w-full flex overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <div className={`${desktopSidebarVisible ? 'md:flex' : 'md:hidden'} shrink-0`}>
        <Sidebar
          isOpen={sidebarOpen}
          onClose={() => setSidebarOpen(false)}
          conversations={conversations}
          activeConversationId={activeConversationId}
          onSelectConversation={(id) => void handleSelectConversation(id)}
          onNewConversation={handleNewConversation}
          onDeleteConversation={(id) => void handleDeleteConversation(id)}
          user={user}
          authBusy={!authReady || authBusy}
          onSignIn={() => void handleSignIn()}
          onSignOut={() => void handleSignOut()}
          preferences={preferences}
          onUpdatePreferences={handleUpdatePreferences}
        />
      </div>

      {/* Single unified ChatGPT-style conversation page */}
      <main className="flex-1 min-w-0 flex flex-col h-full overflow-hidden">
        <header
          className="shrink-0 h-14 px-3 sm:px-5 flex items-center justify-between gap-2 backdrop-blur-md border-b border-[var(--border-subtle)] pt-safe"
          style={{ backgroundColor: 'var(--bg-header)' }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {/* Mobile drawer button */}
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="md:hidden min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-strong)] hover:bg-[var(--hover-ghost)] transition-colors shrink-0"
              aria-label="Ouvrir l’historique"
            >
              <Menu className="w-5 h-5" />
            </button>

            {/* Desktop sidebar toggle (ChatGPT-style) */}
            <button
              type="button"
              onClick={() => setDesktopSidebarVisible((v) => !v)}
              className="hidden md:flex min-h-[38px] min-w-[38px] items-center justify-center rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-strong)] hover:bg-[var(--hover-ghost)] transition-colors shrink-0"
              aria-label={desktopSidebarVisible ? 'Masquer la barre latérale' : 'Afficher la barre latérale'}
              title={desktopSidebarVisible ? 'Masquer l’historique' : 'Afficher l’historique'}
            >
              <PanelLeft className="w-5 h-5" />
            </button>

            {/* Original BLANCH IA logo always visible at top (mobile + collapsed desktop sidebar) */}
            <button
              type="button"
              onClick={handleNewConversation}
              className={`${
                desktopSidebarVisible ? 'flex md:hidden' : 'flex'
              } items-center gap-2.5 min-w-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8]`}
              aria-label="BLANCH IA — Nouvelle conversation"
            >
              <BrandMark size="sm" />
              <span className="font-display font-bold text-sm sm:text-[15px] tracking-tight text-[var(--text-strong)] whitespace-nowrap shrink-0">
                BLANCH IA
              </span>
            </button>

            <span
              className={`${
                desktopSidebarVisible ? 'hidden md:inline' : activeConversation ? 'hidden sm:inline pl-2 border-l border-[var(--border-subtle)]' : 'hidden'
              } text-xs sm:text-sm font-medium text-[var(--text-secondary)] truncate max-w-[260px] lg:max-w-[420px]`}
            >
              {activeConversation ? activeConversation.title : 'BLANCH IA'}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {/* Quick auto-read toggle */}
            <button
              type="button"
              onClick={() =>
                handleUpdatePreferences({ autoReadAloud: !preferences.autoReadAloud })
              }
              className={`min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-xs font-medium transition-colors whitespace-nowrap ${
                preferences.autoReadAloud
                  ? 'bg-[var(--accent-tint)] text-[var(--text-accent)] border border-[var(--border-accent-strong)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-strong)] hover:bg-[var(--hover-ghost)] border border-transparent'
              }`}
              aria-label={
                preferences.autoReadAloud
                  ? 'Désactiver la lecture automatique'
                  : 'Activer la lecture automatique'
              }
              title={
                preferences.autoReadAloud
                  ? 'Lecture automatique activée'
                  : 'Lecture automatique désactivée'
              }
            >
              {preferences.autoReadAloud ? (
                <Volume2 className="w-4 h-4" />
              ) : (
                <VolumeX className="w-4 h-4" />
              )}
            </button>

            {/* New conversation icon button */}
            <button
              type="button"
              onClick={handleNewConversation}
              className="min-h-[40px] min-w-[40px] px-2.5 flex items-center justify-center gap-1.5 rounded-xl bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-accent)] text-[var(--text-strong)] text-xs font-semibold transition-colors whitespace-nowrap"
              aria-label="Nouvelle conversation"
              title="Nouvelle conversation"
            >
              <Plus className="w-4 h-4 text-[var(--text-accent)] shrink-0" />
              <span className="hidden sm:inline">Nouvelle</span>
            </button>
          </div>
        </header>

        {/* Dismissible inline error banner with one-tap Retry */}
        {bannerError && (
          <div className="shrink-0 px-3 sm:px-6 pt-3">
            <div
              role="alert"
              className="max-w-3xl mx-auto flex flex-wrap items-center justify-between gap-2.5 px-4 py-3 rounded-xl text-xs sm:text-sm border"
              style={{
                backgroundColor: 'var(--bg-alert-error)',
                borderColor: 'var(--border-alert-error)',
                color: 'var(--text-alert-error)',
              }}
            >
              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="leading-snug">{bannerError}</span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {lastFailedRequest && !isStreaming && (
                  <button
                    type="button"
                    onClick={() => {
                      const req = lastFailedRequest;
                      setBannerError(null);
                      setLastFailedRequest(null);
                      void handleSendMessage(
                        req.content,
                        req.inputMethod,
                        req.language,
                        req.attachment
                      );
                    }}
                    className="min-h-[34px] px-3 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold transition-colors whitespace-nowrap"
                  >
                    Réessayer
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setBannerError(null);
                    setLastFailedRequest(null);
                  }}
                  className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg hover:bg-rose-500/20 transition-colors shrink-0"
                  aria-label="Fermer le message"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Messages or Welcome screen */}
        {messages.length === 0 && !loadingMessages ? (
          <WelcomeScreen
            theme={preferences.theme}
            onSelectPrompt={(prompt, lang) => {
              void handleSendMessage(prompt, 'text', lang);
            }}
          />
        ) : (
          <div
            ref={scrollAreaRef}
            onScroll={handleScroll}
            className="flex-1 overflow-y-auto scrollbar-midnight px-3 sm:px-6 py-5"
          >
            <div className="max-w-3xl mx-auto space-y-6 pb-4">
              {loadingMessages ? (
                <div className="space-y-4 py-6">
                  <div className="h-14 w-2/3 ml-auto rounded-2xl bg-[var(--bg-surface-elevated)] animate-pulse" />
                  <div className="h-24 w-5/6 rounded-2xl bg-[var(--bg-surface-elevated)] animate-pulse" />
                </div>
              ) : (
                messages.map((msg, idx) => (
                  <ChatMessageItem
                    key={msg.id}
                    message={msg}
                    isStreaming={
                      isStreaming && idx === messages.length - 1 && msg.role === 'assistant'
                    }
                    isSpeaking={speakingMessageId === msg.id}
                    isLoadingAudio={loadingAudioId === msg.id}
                    onToggleSpeak={(m) => void handleToggleSpeak(m)}
                    onUpdateCard={handleUpdateMessageCard}
                  />
                ))
              )}
              <div ref={bottomAnchorRef} />
            </div>
          </div>
        )}

        {/* Single unified bottom input dock */}
        <ChatComposer
          language={preferences.preferredLanguage}
          onLanguageChange={(lang) => handleUpdatePreferences({ preferredLanguage: lang })}
          isStreaming={isStreaming}
          onSendMessage={(content, method, overrideLang, att) =>
            void handleSendMessage(content, method, overrideLang, att)
          }
          onStopStreaming={handleStopStreaming}
          onVoiceError={(msg) => setBannerError(msg)}
        />
      </main>
    </div>
  );
}
