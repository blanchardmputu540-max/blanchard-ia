export interface FreeVideoService {
  id: string;
  name: string;
  url: string;
  supportsImage: boolean;
  supportsText: boolean;
  freeAllowance: string;
  notes: string;
  recommendedFor: string;
}

export const FREE_VIDEO_SERVICES: FreeVideoService[] = [
  {
    id: 'pixverse',
    name: 'PixVerse AI',
    url: 'https://pixverse.ai',
    supportsImage: true,
    supportsText: true,
    freeAllowance: 'Crédits gratuits à l’inscription + quotidiens',
    notes: 'Sans carte bancaire · Ouverture directe dans le navigateur (pas d’API gratuite).',
    recommendedFor: 'Photo vers vidéo rapide sur téléphone',
  },
  {
    id: 'kling',
    name: 'Kling AI',
    url: 'https://klingai.com',
    supportsImage: true,
    supportsText: true,
    freeAllowance: 'Quotas gratuits quotidiens',
    notes: 'Sans carte bancaire · Mouvements fluides et scènes réalistes.',
    recommendedFor: 'Personnages africains réalistes',
  },
  {
    id: 'hailuo',
    name: 'Hailuo AI (MiniMax)',
    url: 'https://hailuoai.video',
    supportsImage: true,
    supportsText: true,
    freeAllowance: 'Crédits de bienvenue gratuits',
    notes: 'Sans carte bancaire · Très bonne qualité pour les émotions et dialogues visuels.',
    recommendedFor: 'Scènes dramatiques, comiques et familiales',
  },
  {
    id: 'luma',
    name: 'Luma Dream Machine',
    url: 'https://lumalabs.ai',
    supportsImage: true,
    supportsText: true,
    freeAllowance: 'Offre d’essai gratuite limitée',
    notes: 'Sans carte bancaire · Interface simple texte et image vers vidéo.',
    recommendedFor: 'Plans cinématographiques fluides',
  },
  {
    id: 'genspark',
    name: 'Genspark AI',
    url: 'https://genspark.ai',
    supportsImage: true,
    supportsText: true,
    freeAllowance: 'Crédits quotidiens gratuits (multi-modèles)',
    notes: 'Sans carte bancaire · Permet de tester plusieurs moteurs vidéo au même endroit.',
    recommendedFor: 'Alternative quand les quotas du jour sont atteints',
  },
];
