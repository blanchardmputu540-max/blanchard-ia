export type AppView = 'chat' | 'video';

export type AppLanguage = 'auto' | 'fr' | 'ln' | 'kg';

export type VoiceName = 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';

export type InputMethod = 'text' | 'voice';

export type VideoInputMode = 'text' | 'image';
export type VideoStudioTab = 'studio' | 'photo' | 'text' | 'editor';
export type VideoAspectRatio = '9:16' | '16:9' | '1:1';
export type VideoResolution = '360p' | '720p' | '1080p' | '4k';
export type VideoStyle = 'realistic' | '3d';
export type AfricanSetting = 'village' | 'marche' | 'ville' | 'ecole' | 'eglise' | 'famille';
export type VideoGenre = 'dramatique' | 'comique' | 'romantique' | 'educative';
export type PhotoMotionPreset = 'zoom-in' | 'zoom-out' | 'pan-right' | 'static';

export interface VideoScene {
  id: string;
  order: number;
  promptOriginal: string;
  promptEnglish: string;
  language: AppLanguage;
  mode: VideoInputMode;
  aspectRatio: VideoAspectRatio;
  durationSec: number;
  resolution: VideoResolution;
  style?: VideoStyle;
  setting?: AfricanSetting;
  genre?: VideoGenre;
  imagePreviewUrl?: string;
  imageMimeType?: string;
  createdAt: number;
}

export interface EditorClip {
  id: string;
  type: 'video' | 'image';
  name: string;
  url: string;
  durationSec: number;
  motionPreset: PhotoMotionPreset;
  muted?: boolean;
}

export interface EditorSubtitle {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
}

export const AFRICAN_SETTINGS: Array<{ id: AfricanSetting; label: string; english: string }> = [
  { id: 'village', label: 'Village', english: 'authentic Central African village with warm red earth and lush greenery' },
  { id: 'marche', label: 'Marché', english: 'vibrant lively African open-air market with colorful wax fabrics and fresh produce' },
  { id: 'ville', label: 'Ville', english: 'dynamic modern African city street with warm sunlight and authentic urban energy' },
  { id: 'ecole', label: 'École', english: 'welcoming African school classroom and courtyard with students in neat uniforms' },
  { id: 'eglise', label: 'Église', english: 'warm joyful African church gathering with harmonious community atmosphere' },
  { id: 'famille', label: 'Famille', english: 'cozy authentic African family home courtyard full of warmth and togetherness' },
];

export const VIDEO_GENRES: Array<{ id: VideoGenre; label: string; english: string }> = [
  { id: 'dramatique', label: 'Dramatique', english: 'emotional dramatic cinema lighting, expressive close-ups' },
  { id: 'comique', label: 'Comique', english: 'lighthearted comedic timing, lively bright expressions' },
  { id: 'romantique', label: 'Romantique', english: 'tender romantic golden-hour glow, soft depth of field' },
  { id: 'educative', label: 'Éducative', english: 'clear well-lit educational storytelling, engaging visual framing' },
];

export const VIDEO_STYLES: Array<{ id: VideoStyle; label: string; hint: string; english: string }> = [
  {
    id: 'realistic',
    label: 'Réaliste',
    hint: 'Rendu cinéma naturel',
    english: 'ultra-realistic cinematic live-action film look, natural skin textures, authentic lighting',
  },
  {
    id: '3d',
    label: 'Animation 3D',
    hint: 'Style 3D moderne',
    english: 'polished modern 3D animated film style, expressive stylized African characters, rich colors',
  },
];

export interface ChatMessage {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  language: AppLanguage;
  inputMethod: InputMethod;
  createdAt: number; // epoch ms for local UI consistency
}

export interface Conversation {
  id: string;
  title: string;
  language: AppLanguage;
  messageCount: number;
  createdAt: number;
  updatedAt: number;
  isLocal?: boolean;
}

export interface UserPreferences {
  preferredLanguage: AppLanguage;
  autoReadAloud: boolean;
  voiceName: VoiceName;
}

export const LANGUAGE_OPTIONS: Array<{
  id: AppLanguage;
  label: string;
  shortLabel: string;
  speechLocale: string;
  hint: string;
}> = [
  {
    id: 'auto',
    label: 'Auto',
    shortLabel: 'Auto',
    speechLocale: 'fr-FR',
    hint: 'Détection automatique (FR / LN / KG)',
  },
  {
    id: 'fr',
    label: 'Français',
    shortLabel: 'FR',
    speechLocale: 'fr-FR',
    hint: 'Comprend et répond en français',
  },
  {
    id: 'ln',
    label: 'Lingala',
    shortLabel: 'LN',
    speechLocale: 'ln-CD',
    hint: 'Ayebi mpe alobaka na lingala',
  },
  {
    id: 'kg',
    label: 'Kikongo',
    shortLabel: 'KG',
    speechLocale: 'kg-CD',
    hint: 'Ke bakisaka mpe ke tubaka na kikongo',
  },
];

export const VOICE_OPTIONS: Array<{
  id: VoiceName;
  label: string;
  description: string;
}> = [
  { id: 'Kore', label: 'Kore', description: 'Claire & posée' },
  { id: 'Charon', label: 'Charon', description: 'Grave & chaleureuse' },
  { id: 'Puck', label: 'Puck', description: 'Vive & dynamique' },
  { id: 'Zephyr', label: 'Zephyr', description: 'Douce & naturelle' },
  { id: 'Fenrir', label: 'Fenrir', description: 'Assurée & directe' },
];

export const SUGGESTED_PROMPTS: Array<{
  language: AppLanguage;
  languageLabel: string;
  title: string;
  prompt: string;
}> = [
  {
    language: 'fr',
    languageLabel: 'Français',
    title: 'Présenter BLANCHARD AI',
    prompt: 'Présente-toi brièvement et explique comment tu peux m’aider au quotidien.',
  },
  {
    language: 'ln',
    languageLabel: 'Lingala',
    title: 'Kosolola na lingala',
    prompt: 'Mbote BLANCHARD AI! Limbola ngai na lingala ndenge nini okoki kosalisa ngai lelo.',
  },
  {
    language: 'kg',
    languageLabel: 'Kikongo',
    title: 'Kutuba na kikongo',
    prompt: 'Mbote BLANCHARD AI! Songisa mono na kikongo mutindu nge lenda sadisa mono.',
  },
  {
    language: 'fr',
    languageLabel: 'Français',
    title: 'Idées de projets',
    prompt: 'Propose-moi 3 idées innovantes de projets technologiques utiles en Afrique centrale.',
  },
];
