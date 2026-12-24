# BLANCHARD AI

**Assistant intelligent multilingue & Studio Vidéo**  
**Créé par Ingénieur BLANCHARD MPUTU**

Application web moderne, rapide et adaptée aux téléphones Android (y compris **Tecno Pop 10**), combinant un assistant conversationnel intelligent propulsé par **Google Gemini** et un espace **STUDIO VIDÉO** sans API payante ni carte bancaire.

---

## Fonctionnalités conservées

### Assistant conversationnel intelligent
- **Multilingue natif** : comprend et répond couramment en **français**, **lingala** et **kikongo** (avec détection automatique de la langue).
- **Réponses en streaming temps réel (SSE)** avec gestion des erreurs, délais d’attente et arrêt manuel.
- **Saisie vocale au microphone** : dictez vos questions en français, lingala ou kikongo.
- **Lecture à haute voix (TTS)** : écoutez chaque réponse manuellement ou activez la lecture automatique avec choix de voix.
- **Historique des conversations** : recherche rapide, regroupement par date, suppression, nouvelle conversation.
- **Sauvegarde hybride** : stockage local immédiat (`localStorage`) + synchronisation cloud optionnelle avec **Google Auth & Firebase Firestore**.

### STUDIO VIDÉO (sans API payante)
- Accessible directement depuis le menu principal et la barre supérieure (**`STUDIO VIDÉO`**).
- Bouton **`ANIMER MA PHOTO`** pour importer une image depuis la galerie du téléphone (JPG, PNG, WebP).
- Champ de description multilingue (FR / LN / KG) avec dictée vocale et optimisation automatique en anglais pour les moteurs vidéo IA.
- Bouton principal **`GÉNÉRER LA VIDÉO`** et choix de 3 formats : **9:16** (vertical), **16:9** (horizontal) et **1:1** (carré).
- Espace de prévisualisation dynamique et bouton **`TÉLÉCHARGER MP4`** (activé uniquement après une véritable génération réussie).
- **Transparence totale** : lorsqu’aucun moteur vidéo IA gratuit avec API serveur n’est connecté, l’application affiche clairement **`Service vidéo non connecté`** sans simuler de vidéo ni demander de facturation.
- **Scènes africaines (Texte vers vidéo)** : modèles de scènes (village, marché, ville, école, église, famille ; réaliste ou 3D ; dramatique, comique, romantique, éducative) avec sauvegarde locale.
- **Montage gratuit local** : assemblage de clips/photos, zoom/panoramique, titre, sous-titres horodatés, musique/voix off et export local léger **540p / 720p**.
- **Répertoire de moteurs externes gratuits** (PixVerse, Kling AI, Hailuo AI, Luma, Genspark) ouvrables dans le navigateur.

---

## Architecture du projet

```text
blanchard-ai/
├── .github/
│   └── workflows/
│       └── ci.yml                 # Vérification automatique TypeScript & build (GitHub Actions)
├── netlify/
│   └── functions/
│       └── api.ts                 # API serverless Netlify Functions v2 (SSE + toutes routes /api/*)
├── src/
│   ├── assets/images/             # Logo et fond bleu nuit de BLANCHARD AI
│   ├── components/
│   │   ├── video/
│   │   │   ├── FreeServicesBar.tsx
│   │   │   ├── PhotoToVideoModule.tsx
│   │   │   ├── QuickVideoPanel.tsx
│   │   │   ├── TextToVideoModule.tsx
│   │   │   └── VideoEditorModule.tsx
│   │   ├── BrandMark.tsx
│   │   ├── ChatComposer.tsx
│   │   ├── ChatMessageItem.tsx
│   │   ├── ErrorBoundary.tsx
│   │   ├── Sidebar.tsx
│   │   ├── VideoStudio.tsx
│   │   └── WelcomeScreen.tsx
│   ├── data/
│   │   └── freeVideoServices.ts
│   ├── lib/
│   │   ├── audio.ts
│   │   ├── firebase.ts
│   │   └── storage.ts
│   ├── App.tsx
│   ├── index.css
│   ├── main.tsx
│   └── types.ts
├── .env.example                   # Modèle des variables d’environnement (sans secrets)
├── .gitignore                     # Exclut .env*, node_modules/, dist/, server.js, .netlify/
├── firebase-applet-config.json    # Configuration web publique Firebase
├── firebase-blueprint.json        # Schéma de la base Firestore
├── firestore.rules                # Règles de sécurité Firestore
├── index.html                     # Point d’entrée HTML (méta mobile Android & polices)
├── LICENSE                        # Licence MIT
├── metadata.json                  # Métadonnées de l’application
├── netlify.toml                   # Configuration de déploiement Netlify
├── package.json                   # Scripts et dépendances
├── README.md                      # Ce guide
├── security_spec.md               # Spécifications de sécurité
├── server.ts                      # Serveur Express local / Node.js
├── tsconfig.json                  # Configuration TypeScript
└── vite.config.ts                 # Configuration Vite + copie des assets
```

---

## Installation et test en local

### Prérequis
- **Node.js 22** (recommandé) ou Node.js 20+
- Une clé API **Google Gemini** gratuite : <https://aistudio.google.com/apikey>

### Étapes
```bash
# 1. Installer les dépendances
npm install

# 2. Copier le modèle de variables d'environnement
cp .env.example .env
```

Ouvrez `.env` et remplacez `YOUR_GEMINI_API_KEY` par votre vraie clé Gemini (ce fichier est ignoré par Git et ne sera jamais envoyé sur GitHub).

```bash
# 3. Lancer l'application complète en développement (frontend + API Express)
npm run dev
```

Ouvrez ensuite : `http://localhost:3000`

### Commandes disponibles
- `npm run dev` : démarre le serveur complet en local (port `3000`).
- `npm run lint` : vérifie les types TypeScript (`tsc --noEmit`).
- `npm run build:web` : compile le frontend dans `dist/` (utilisé par Netlify).
- `npm run build` : compile le frontend (`dist/`) **et** le serveur Node.js (`server.js`).
- `npm start` : lance la version de production Node.js (`node server.js`).

---

## Publication sur GitHub

### Option A — Directement depuis l’interface
Utilisez le bouton **GitHub** dans l’interface pour connecter votre compte et pousser automatiquement le dépôt (sans exposer votre fichier `.env`).

### Option B — En ligne de commande (Git)
1. Créez un nouveau dépôt vide sur <https://github.com/new> (exemple : `blanchard-ai`).
2. Dans le dossier du projet, exécutez :
```bash
git init
git add .
git commit -m "Initial commit: BLANCHARD AI (Assistant & Studio Vidéo)"
git branch -M main
git remote add origin https://github.com/<votre-utilisateur>/blanchard-ai.git
git push -u origin main
```

> Vérifiez que votre fichier `.env` n’apparaît **jamais** dans `git status` (il est déjà bloqué par `.gitignore`).

---

## Déploiement gratuit sur Netlify (sans facturation)

Le projet contient déjà **`netlify.toml`** et la fonction serverless **`netlify/functions/api.ts`** qui gère toutes les routes `/api/*` côté serveur (chat streaming, transcription micro, lecture audio TTS, traduction vidéo et statut honnête du studio vidéo).

### Étapes
1. Connectez-vous sur <https://app.netlify.com> (**plan gratuit Starter**, aucune carte bancaire nécessaire).
2. Cliquez sur **Add new site** → **Import an existing project** → **GitHub**.
3. Sélectionnez votre dépôt **`blanchard-ai`**.
4. Netlify détecte automatiquement la configuration de `netlify.toml` :
   - **Build command** : `npm run build:web`
   - **Publish directory** : `dist`
   - **Functions directory** : `netlify/functions`
5. Avant ou juste après le premier déploiement, allez dans **Site configuration** → **Environment variables** et ajoutez :
   - **Key** : `GEMINI_API_KEY`
   - **Value** : votre clé Gemini gratuite (obtenue sur <https://aistudio.google.com/apikey>)
   - *(Ne préfixez jamais cette variable par `VITE_` !)*
   - *(Optionnel)* `APP_URL` = l’URL publique de votre site Netlify (ex. `https://blanchard-ai.netlify.app`).
6. Cliquez sur **Deploys** → **Trigger deploy** → **Clear cache and deploy site**.

### Activer la connexion Google (Firebase Auth) sur votre domaine Netlify
Pour que le bouton **« Synchroniser avec Google »** fonctionne sur votre adresse Netlify :
1. Ouvrez la [console Firebase](https://console.firebase.google.com/) de votre projet.
2. Allez dans **Authentication** → **Settings** → **Authorized domains**.
3. Cliquez sur **Add domain** et ajoutez votre domaine Netlify (ex. `votre-site.netlify.app`, sans `https://`).

Sans cette étape, le mode local (sans connexion Google) continue tout de même de fonctionner normalement sur Android et ordinateur.

---

## Sécurité et coûts

- **Aucune clé API dans le navigateur** : `GEMINI_API_KEY` est utilisée uniquement côté serveur (`server.ts` en local/Node, `netlify/functions/api.ts` sur Netlify).
- **Validation stricte des entrées** : vérification de la taille des messages, des formats audio, des langues autorisées et limitation de débit par adresse IP sur chaque route API.
- **Protection Firestore** : les données utilisateurs sont isolées et protégées par `firestore.rules`.
- **Zéro facturation forcée** : fonctionne avec le plan gratuit Netlify Starter, le plan gratuit Firebase Spark et l’offre gratuite Google Gemini. Aucune API vidéo payante n’est appelée.

---

**BLANCHARD AI** — *Créé par **Ingénieur BLANCHARD MPUTU***
