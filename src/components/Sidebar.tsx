import { useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  LogIn,
  LogOut,
  MessageSquare,
  Moon,
  Plus,
  Search,
  SlidersHorizontal,
  Sun,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { BrandMark } from './BrandMark';
import {
  VOICE_OPTIONS,
  type Conversation,
  type UserPreferences,
  type VoiceName,
} from '../types';

interface SidebarProps {
  isOpen: boolean;
  onClose: () => void;
  conversations: Conversation[];
  activeConversationId: string | null;
  onSelectConversation: (id: string) => void;
  onNewConversation: () => void;
  onDeleteConversation: (id: string) => void;
  user: User | null;
  authBusy: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  preferences: UserPreferences;
  onUpdatePreferences: (patch: Partial<UserPreferences>) => void;
}

function groupConversations(convs: Conversation[]) {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const todayMs = startOfToday.getTime();
  const yesterdayMs = todayMs - 86_400_000;

  const today: Conversation[] = [];
  const yesterday: Conversation[] = [];
  const earlier: Conversation[] = [];

  for (const conv of convs) {
    if (conv.updatedAt >= todayMs) {
      today.push(conv);
    } else if (conv.updatedAt >= yesterdayMs) {
      yesterday.push(conv);
    } else {
      earlier.push(conv);
    }
  }

  return [
    { label: 'Aujourd’hui', items: today },
    { label: 'Hier', items: yesterday },
    { label: 'Plus tôt', items: earlier },
  ].filter((g) => g.items.length > 0);
}

export function Sidebar({
  isOpen,
  onClose,
  conversations,
  activeConversationId,
  onSelectConversation,
  onNewConversation,
  onDeleteConversation,
  user,
  authBusy,
  onSignIn,
  onSignOut,
  preferences,
  onUpdatePreferences,
}: SidebarProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [showVoiceSettings, setShowVoiceSettings] = useState(false);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((c) => c.title.toLowerCase().includes(q));
  }, [conversations, searchQuery]);

  const groups = useMemo(() => groupConversations(filtered), [filtered]);
  const isLight = preferences.theme === 'light';

  return (
    <>
      {/* Mobile backdrop */}
      {isOpen && (
        <div
          className="fixed inset-0 z-40 backdrop-blur-sm md:hidden"
          style={{ backgroundColor: 'var(--bg-backdrop)' }}
          onClick={onClose}
          aria-hidden="true"
        />
      )}

      <aside
        className={`fixed md:static inset-y-0 left-0 z-50 w-[290px] max-w-[86vw] md:w-[276px] shrink-0 flex flex-col bg-[var(--bg-sidebar)] border-r border-[var(--border-subtle)] transition-transform duration-200 ease-out md:translate-x-0 ${
          isOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
        aria-label="Historique des conversations"
      >
        {/* Brand header */}
        <div className="flex items-center justify-between px-4 pt-safe min-h-[62px] border-b border-[var(--border-subtle)]">
          <button
            type="button"
            onClick={() => {
              onNewConversation();
              onClose();
            }}
            className="flex items-center gap-3 text-left min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] rounded-xl"
          >
            <BrandMark size="sm" />
            <span className="font-display font-bold text-[15px] tracking-tight text-[var(--text-strong)] whitespace-nowrap truncate">
              BLANCH IA
            </span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="md:hidden min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-strong)] hover:bg-[var(--hover-ghost)] transition-colors"
            aria-label="Fermer le menu"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* New conversation CTA + Search */}
        <div className="px-4 pt-3.5 pb-3 space-y-3">
          <button
            type="button"
            onClick={() => {
              onNewConversation();
              onClose();
            }}
            className="w-full min-h-[46px] px-4 py-2.5 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] active:scale-[0.99] text-white font-semibold text-sm flex items-center justify-center gap-2 glow-blue-subtle transition-all whitespace-nowrap"
          >
            <Plus className="w-4 h-4 shrink-0" />
            <span>Nouvelle conversation</span>
          </button>

          <div className="relative">
            <Search
              className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Rechercher..."
              className="w-full min-h-[42px] pl-9 pr-3 rounded-xl bg-[var(--bg-surface-elevated)] border border-[var(--border-subtle)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--border-accent-strong)] transition-colors"
              aria-label="Rechercher dans l’historique"
            />
          </div>
        </div>

        {/* Conversation list */}
        <div className="flex-1 overflow-y-auto scrollbar-midnight px-3 py-1 space-y-5">
          {groups.length === 0 ? (
            <div className="px-3 py-8 text-center">
              <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                {searchQuery.trim()
                  ? 'Aucune conversation trouvée.'
                  : 'Vos conversations récentes apparaîtront ici.'}
              </p>
            </div>
          ) : (
            groups.map((group) => (
              <div key={group.label}>
                <p className="px-2.5 pb-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                  {group.label}
                </p>
                <ul className="space-y-1">
                  {group.items.map((conv) => {
                    const isActive = conv.id === activeConversationId;
                    return (
                      <li key={conv.id} className="group relative flex items-center">
                        <button
                          type="button"
                          onClick={() => {
                            onSelectConversation(conv.id);
                            onClose();
                          }}
                          className={`w-full min-h-[44px] pl-2.5 pr-11 py-2 rounded-xl flex items-center gap-2.5 text-left text-sm transition-colors ${
                            isActive
                              ? 'bg-[var(--bg-surface-hover)] text-[var(--text-strong)] border border-[var(--border-accent)]'
                              : 'text-[var(--text-secondary)] hover:text-[var(--text-strong)] hover:bg-[var(--hover-ghost)] border border-transparent'
                          }`}
                        >
                          <MessageSquare
                            className={`w-4 h-4 shrink-0 ${
                              isActive ? 'text-[var(--text-accent)]' : 'text-[var(--text-muted)]'
                            }`}
                          />
                          <span className="truncate font-medium">{conv.title}</span>
                        </button>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteConversation(conv.id);
                          }}
                          className="absolute right-1 min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-rose-400 hover:bg-rose-500/15 transition-colors opacity-85 md:opacity-0 md:group-hover:opacity-100 focus:opacity-100"
                          aria-label={`Supprimer ${conv.title}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))
          )}
        </div>

        {/* Theme switch (Light / Dark) */}
        <div className="border-t border-[var(--border-subtle)] px-3 pt-2.5 pb-1">
          <div
            role="group"
            aria-label="Apparence"
            className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[var(--bg-surface-elevated)] border border-[var(--border-subtle)]"
          >
            <button
              type="button"
              onClick={() => onUpdatePreferences({ theme: 'dark' })}
              className={`min-h-[34px] px-2.5 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition-colors ${
                !isLight
                  ? 'bg-[#2563EB] text-white'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-strong)]'
              }`}
            >
              <Moon className="w-3.5 h-3.5" />
              <span>Sombre</span>
            </button>
            <button
              type="button"
              onClick={() => onUpdatePreferences({ theme: 'light' })}
              className={`min-h-[34px] px-2.5 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition-colors ${
                isLight
                  ? 'bg-[#2563EB] text-white'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-strong)]'
              }`}
            >
              <Sun className="w-3.5 h-3.5" />
              <span>Clair</span>
            </button>
          </div>
        </div>

        {/* Voice preferences collapsible drawer */}
        <div className="px-3 pt-1 pb-1">
          <button
            type="button"
            onClick={() => setShowVoiceSettings((v) => !v)}
            className="w-full min-h-[40px] px-2.5 rounded-xl flex items-center justify-between text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-strong)] hover:bg-[var(--hover-ghost)] transition-colors"
          >
            <span className="flex items-center gap-2">
              <Volume2 className="w-4 h-4 text-[var(--text-accent)]" />
              <span>Options vocales</span>
            </span>
            <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--text-muted)]" />
          </button>

          {showVoiceSettings && (
            <div className="mt-1.5 mb-2 px-2.5 py-3 rounded-xl bg-[var(--bg-surface-elevated)] border border-[var(--border-accent)] space-y-3">
              <label className="flex items-center justify-between gap-2 text-xs text-[var(--text-primary)] cursor-pointer min-h-[36px]">
                <span>Lecture automatique</span>
                <input
                  type="checkbox"
                  checked={preferences.autoReadAloud}
                  onChange={(e) =>
                    onUpdatePreferences({ autoReadAloud: e.target.checked })
                  }
                  className="w-4 h-4 accent-[#2563EB] rounded cursor-pointer"
                />
              </label>

              <div className="space-y-1.5">
                <label
                  htmlFor="blanchard-voice-select"
                  className="block text-[11px] text-[var(--text-muted)]"
                >
                  Voix de lecture
                </label>
                <select
                  id="blanchard-voice-select"
                  value={preferences.voiceName}
                  onChange={(e) =>
                    onUpdatePreferences({ voiceName: e.target.value as VoiceName })
                  }
                  className="w-full min-h-[40px] px-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--border-accent-strong)]"
                >
                  {VOICE_OPTIONS.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label} — {v.description}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
        </div>

        {/* Account & sync control */}
        <div className="px-3 pb-2">
          {user ? (
            <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl bg-[var(--bg-surface-elevated)] border border-[var(--border-subtle)]">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[var(--text-strong)] truncate">
                  {user.displayName || 'Compte connecté'}
                </p>
                <p className="text-[11px] text-[var(--text-muted)] truncate">
                  Historique synchronisé
                </p>
              </div>
              <button
                type="button"
                onClick={onSignOut}
                disabled={authBusy}
                className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-strong)] hover:bg-[var(--hover-ghost)] transition-colors shrink-0"
                aria-label="Se déconnecter"
                title="Se déconnecter"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
              disabled={authBusy}
              className="w-full min-h-[44px] px-3 rounded-xl bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-accent)] text-xs font-medium text-[var(--text-primary)] flex items-center justify-center gap-2 transition-colors whitespace-nowrap disabled:opacity-60"
            >
              <LogIn className="w-4 h-4 text-[var(--text-accent)] shrink-0" />
              <span>{authBusy ? 'Connexion...' : 'Synchroniser avec Google'}</span>
            </button>
          )}
        </div>

        {/* Official creator signature */}
        <div className="px-4 pt-2 pb-safe border-t border-[var(--border-subtle)] text-center">
          <p className="text-[11px] text-[var(--text-muted)] leading-snug">
            Créé par{' '}
            <span className="text-[var(--text-strong)] font-semibold">
              Ingénieur BLANCHARD MPUTU
            </span>
          </p>
        </div>
      </aside>
    </>
  );
}
