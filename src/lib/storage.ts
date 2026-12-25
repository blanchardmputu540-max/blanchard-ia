import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import type {
  AppLanguage,
  ChatMessage,
  Conversation,
  InputMethod,
  ThemeMode,
  UserPreferences,
  VoiceName,
} from '../types';

const LOCAL_CONVS_KEY = 'blanchard_ai_local_convs_v1';
const LOCAL_MSGS_PREFIX = 'blanchard_ai_local_msgs_v1_';
const LOCAL_PREFS_KEY = 'blanchard_ai_prefs_v1';

const DEFAULT_PREFS: UserPreferences = {
  preferredLanguage: 'auto',
  autoReadAloud: false,
  voiceName: 'Kore',
  theme: 'dark',
};

const VALID_LANGUAGES = new Set<AppLanguage>(['auto', 'fr', 'ln', 'kg']);
const VALID_VOICES = new Set<VoiceName>(['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr']);
const VALID_THEMES = new Set<ThemeMode>(['dark', 'light']);

function sanitizeId(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
  return cleaned || createId('id');
}

export function createId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}_${rand}`.slice(0, 120);
}

export function sanitizeTitle(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) return 'Nouvelle conversation';
  return collapsed.slice(0, 118);
}

function toEpochMs(value: unknown): number {
  if (value instanceof Timestamp) return value.toMillis();
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return Date.now();
}

// -------------------------------------------------------------
// Local storage helpers (guest mode + preferences fallback)
// -------------------------------------------------------------
export function loadLocalPreferences(): UserPreferences {
  try {
    const raw = localStorage.getItem(LOCAL_PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<UserPreferences>;
    return {
      preferredLanguage:
        parsed.preferredLanguage && VALID_LANGUAGES.has(parsed.preferredLanguage)
          ? parsed.preferredLanguage
          : 'auto',
      autoReadAloud: Boolean(parsed.autoReadAloud),
      voiceName:
        parsed.voiceName && VALID_VOICES.has(parsed.voiceName) ? parsed.voiceName : 'Kore',
      theme: parsed.theme && VALID_THEMES.has(parsed.theme) ? parsed.theme : 'dark',
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function saveLocalPreferences(prefs: UserPreferences): void {
  try {
    localStorage.setItem(LOCAL_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadLocalConversations(): Conversation[] {
  try {
    const raw = localStorage.getItem(LOCAL_CONVS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((c): c is Conversation => c && typeof c.id === 'string' && typeof c.title === 'string')
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

export function saveLocalConversations(convs: Conversation[]): void {
  try {
    localStorage.setItem(LOCAL_CONVS_KEY, JSON.stringify(convs.slice(0, 100)));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadLocalMessages(conversationId: string): ChatMessage[] {
  try {
    const raw = localStorage.getItem(`${LOCAL_MSGS_PREFIX}${conversationId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (m): m is ChatMessage =>
        m && typeof m.id === 'string' && typeof m.content === 'string' && (m.role === 'user' || m.role === 'assistant')
    );
  } catch {
    return [];
  }
}

export function saveLocalMessages(conversationId: string, messages: ChatMessage[]): void {
  try {
    const compact = messages.slice(-200).map((m) => ({
      ...m,
      attachments: m.attachments?.map((a) => ({
        id: a.id,
        kind: a.kind,
        name: a.name,
        mimeType: a.mimeType,
        sizeBytes: a.sizeBytes,
      })),
      inlineCard: m.inlineCard
        ? {
            kind: m.inlineCard.kind,
            status: m.inlineCard.status,
            title: m.inlineCard.title,
            message: m.inlineCard.message,
            aspectRatio: m.inlineCard.aspectRatio,
            showFreeVideoLinks: m.inlineCard.showFreeVideoLinks,
            promptEnglish: m.inlineCard.promptEnglish,
            provider: m.inlineCard.provider,
            originalPrompt: m.inlineCard.originalPrompt,
            directUrl: m.inlineCard.directUrl,
            errorCode: m.inlineCard.errorCode,
            retryAfterSec: m.inlineCard.retryAfterSec,
            generatedImageMime: m.inlineCard.generatedImageMime,
            generatedImageUrl:
              m.inlineCard.generatedImageUrl && m.inlineCard.generatedImageUrl.length <= 1_800_000
                ? m.inlineCard.generatedImageUrl
                : undefined,
            imageWidth: m.inlineCard.imageWidth,
            imageHeight: m.inlineCard.imageHeight,
            imageBytes: m.inlineCard.imageBytes,
            qualityTier: m.inlineCard.qualityTier,
            qualityLabel: m.inlineCard.qualityLabel,
            qualityNote: m.inlineCard.qualityNote,
            brandName: m.inlineCard.brandName,
            posterData: m.inlineCard.posterData,
            svgMarkup:
              m.inlineCard.svgMarkup && m.inlineCard.svgMarkup.length <= 60_000
                ? m.inlineCard.svgMarkup
                : undefined,
            svgDataUrl:
              m.inlineCard.svgDataUrl && m.inlineCard.svgDataUrl.length <= 90_000
                ? m.inlineCard.svgDataUrl
                : undefined,
            videoMotionPreset: m.inlineCard.videoMotionPreset,
            videoDurationSec: m.inlineCard.videoDurationSec,
            videoOverlayText: m.inlineCard.videoOverlayText,
          }
        : undefined,
    }));
    localStorage.setItem(`${LOCAL_MSGS_PREFIX}${conversationId}`, JSON.stringify(compact));
  } catch {
    // Ignore storage quota errors
  }
}

export function deleteLocalConversation(conversationId: string): void {
  const next = loadLocalConversations().filter((c) => c.id !== conversationId);
  saveLocalConversations(next);
  try {
    localStorage.removeItem(`${LOCAL_MSGS_PREFIX}${conversationId}`);
  } catch {
    // Ignore
  }
}

// -------------------------------------------------------------
// Firestore helpers (authenticated cross-device sync)
// -------------------------------------------------------------
export async function loadCloudPreferences(uid: string): Promise<UserPreferences | null> {
  const safeUid = sanitizeId(uid);
  const path = `users/${safeUid}`;
  try {
    const snap = await getDoc(doc(db, 'users', safeUid));
    if (!snap.exists()) return null;
    const data = snap.data();
    const localTheme = loadLocalPreferences().theme;
    return {
      preferredLanguage: VALID_LANGUAGES.has(data.preferredLanguage) ? data.preferredLanguage : 'auto',
      autoReadAloud: Boolean(data.autoReadAloud),
      voiceName: VALID_VOICES.has(data.voiceName) ? data.voiceName : 'Kore',
      theme: localTheme,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveCloudPreferences(uid: string, prefs: UserPreferences): Promise<void> {
  const safeUid = sanitizeId(uid);
  const path = `users/${safeUid}`;
  try {
    await setDoc(doc(db, 'users', safeUid), {
      ownerId: safeUid,
      preferredLanguage: VALID_LANGUAGES.has(prefs.preferredLanguage) ? prefs.preferredLanguage : 'auto',
      autoReadAloud: Boolean(prefs.autoReadAloud),
      voiceName: VALID_VOICES.has(prefs.voiceName) ? prefs.voiceName : 'Kore',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function listCloudConversations(uid: string): Promise<Conversation[]> {
  const safeUid = sanitizeId(uid);
  const path = 'conversations';
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', safeUid),
      limit(60)
    );
    const snap = await getDocs(q);
    const rows: Conversation[] = snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        title: typeof data.title === 'string' ? data.title : 'Nouvelle conversation',
        language: VALID_LANGUAGES.has(data.language) ? data.language : 'auto',
        messageCount: typeof data.messageCount === 'number' ? data.messageCount : 0,
        createdAt: toEpochMs(data.createdAt),
        updatedAt: toEpochMs(data.updatedAt),
        isLocal: false,
      };
    });
    return rows.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createCloudConversation(
  uid: string,
  conversationId: string,
  title: string,
  language: AppLanguage
): Promise<Conversation> {
  const safeUid = sanitizeId(uid);
  const safeConvId = sanitizeId(conversationId);
  const safeTitle = sanitizeTitle(title);
  const safeLang = VALID_LANGUAGES.has(language) ? language : 'auto';
  const path = `conversations/${safeConvId}`;

  try {
    await setDoc(doc(db, 'conversations', safeConvId), {
      ownerId: safeUid,
      title: safeTitle,
      language: safeLang,
      messageCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const now = Date.now();
    return {
      id: safeConvId,
      title: safeTitle,
      language: safeLang,
      messageCount: 0,
      createdAt: now,
      updatedAt: now,
      isLocal: false,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateCloudConversationMeta(
  conversationId: string,
  updates: { title?: string; language?: AppLanguage; messageCount?: number }
): Promise<void> {
  const safeConvId = sanitizeId(conversationId);
  const path = `conversations/${safeConvId}`;
  const payload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (updates.title !== undefined) payload.title = sanitizeTitle(updates.title);
  if (updates.language !== undefined) {
    payload.language = VALID_LANGUAGES.has(updates.language) ? updates.language : 'auto';
  }
  if (updates.messageCount !== undefined) {
    payload.messageCount = Math.max(0, Math.min(5000, Math.floor(updates.messageCount)));
  }

  try {
    await updateDoc(doc(db, 'conversations', safeConvId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function listCloudMessages(uid: string, conversationId: string): Promise<ChatMessage[]> {
  const safeUid = sanitizeId(uid);
  const safeConvId = sanitizeId(conversationId);
  const path = `conversations/${safeConvId}/messages`;
  try {
    const q = query(
      collection(db, 'conversations', safeConvId, 'messages'),
      where('ownerId', '==', safeUid),
      limit(150)
    );
    const snap = await getDocs(q);
    const rows: ChatMessage[] = snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        conversationId: safeConvId,
        role: data.role === 'assistant' ? 'assistant' : 'user',
        content: typeof data.content === 'string' ? data.content : '',
        language: VALID_LANGUAGES.has(data.language) ? data.language : 'auto',
        inputMethod: data.inputMethod === 'voice' ? 'voice' : 'text',
        createdAt: toEpochMs(data.createdAt),
      };
    });
    return rows.sort((a, b) => a.createdAt - b.createdAt);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveCloudMessage(
  uid: string,
  conversationId: string,
  message: {
    id: string;
    role: 'user' | 'assistant';
    content: string;
    language: AppLanguage;
    inputMethod: InputMethod;
  }
): Promise<void> {
  const safeUid = sanitizeId(uid);
  const safeConvId = sanitizeId(conversationId);
  const safeMsgId = sanitizeId(message.id);
  const safeContent = message.content.trim().slice(0, 31950);
  if (!safeContent) return;

  const path = `conversations/${safeConvId}/messages/${safeMsgId}`;
  try {
    await setDoc(doc(db, 'conversations', safeConvId, 'messages', safeMsgId), {
      ownerId: safeUid,
      conversationId: safeConvId,
      role: message.role,
      content: safeContent,
      language: VALID_LANGUAGES.has(message.language) ? message.language : 'auto',
      inputMethod: message.inputMethod === 'voice' ? 'voice' : 'text',
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteCloudConversation(uid: string, conversationId: string): Promise<void> {
  const safeUid = sanitizeId(uid);
  const safeConvId = sanitizeId(conversationId);
  const path = `conversations/${safeConvId}`;
  try {
    const msgsQuery = query(
      collection(db, 'conversations', safeConvId, 'messages'),
      where('ownerId', '==', safeUid),
      limit(400)
    );
    const msgsSnap = await getDocs(msgsQuery);
    if (!msgsSnap.empty) {
      const batch = writeBatch(db);
      msgsSnap.docs.forEach((docSnap) => {
        batch.delete(docSnap.ref);
      });
      await batch.commit();
    }
    await deleteDoc(doc(db, 'conversations', safeConvId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
