import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  Bookmark,
  Briefcase,
  ChefHat,
  Home,
  Images,
  LogOut,
  Menu,
  MessageCircle,
  Plus,
  ShieldCheck,
  User,
  Users,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { Chef, CommunityGroup, NavSection } from '../types';
import { ResilientImage } from './ResilientImage';

interface PublicHeaderProps {
  currentChef: Chef;
  activeSection: NavSection;
  onNavigate: (section: NavSection) => void;
  onViewMyProfile: () => void;
  onLogout: () => void;
  unreadMessagesCount: number;
  communities: CommunityGroup[];
  communityCounts: Record<string, number>;
  totalAllPosts: number;
  selectedCommunityId: string;
  onSelectFeedCategory: (category: 'All' | 'Menu' | 'Saved') => void;
  onSelectCommunity: (communityId: string) => void;
  onToggleJoinCommunity: (groupId: string) => void;
  onOpenCreateCommunity: () => void;
}

const NAV_ITEMS: { id: NavSection; label: string }[] = [
  { id: 'feed', label: 'Feed' },
  { id: 'media', label: 'Photos & Videos' },
  { id: 'recipes', label: 'Recipes' },
  { id: 'books', label: 'Books' },
  { id: 'jobs', label: 'Jobs' },
  { id: 'chefs', label: 'Chefs' },
];

export const PublicHeader: React.FC<PublicHeaderProps> = ({
  currentChef,
  activeSection,
  onNavigate,
  onViewMyProfile,
  onLogout,
  unreadMessagesCount,
  communities,
  communityCounts,
  totalAllPosts,
  selectedCommunityId,
  onSelectFeedCategory,
  onSelectCommunity,
  onToggleJoinCommunity,
  onOpenCreateCommunity,
}) => {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);

  useEffect(() => {
    if (!drawerOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [drawerOpen]);

  const go = (section: NavSection) => {
    onNavigate(section);
    setDrawerOpen(false);
    setAccountMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const goFeedCategory = (category: 'All' | 'Menu' | 'Saved') => {
    onSelectFeedCategory(category);
    setDrawerOpen(false);
    setAccountMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const goCommunity = (communityId: string) => {
    onSelectCommunity(communityId);
    setDrawerOpen(false);
    setAccountMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <>
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-sm border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 h-14 sm:h-16 flex items-center justify-between gap-3 sm:gap-6">
          {/* Zone 1: Brand */}
          <button
            type="button"
            onClick={() => go('feed')}
            className="font-editorial text-xl font-semibold tracking-tight text-slate-900 hover:text-[#E86F24] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Chefsbook
          </button>

          {/* Zone 2: Desktop Primary Navigation Tabs */}
          <nav aria-label="Primary Navigation" className="hidden lg:flex items-center gap-6">
            {NAV_ITEMS.map((item) => {
              const isActive = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => go(item.id)}
                  className={`relative py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isActive
                      ? 'text-slate-900 after:absolute after:left-0 after:right-0 after:bottom-0 after:h-0.5 after:bg-[#E86F24]'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Messages, Admin, Logged-in Chef Account & Mobile/Tablet Side Hamburger */}
          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => go('messages')}
              aria-label="Private Messages"
              className={`relative inline-flex items-center justify-center gap-1.5 min-h-[40px] px-2.5 sm:px-3 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeSection === 'messages'
                  ? 'bg-emerald-700 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              <MessageCircle className="w-4 h-4" />
              <span className="hidden sm:inline">Messages</span>
              {unreadMessagesCount > 0 && (
                <span
                  className={`font-mono text-[11px] tabular-nums ${
                    activeSection === 'messages' ? 'text-white' : 'text-emerald-700'
                  }`}
                >
                  ({unreadMessagesCount})
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => go('admin')}
              className={`hidden sm:inline-flex items-center gap-1.5 min-h-[40px] px-3 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeSection === 'admin'
                  ? 'bg-slate-900 text-white'
                  : 'text-white bg-[#E86F24] hover:bg-[#C85814]'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              Admin
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => setAccountMenuOpen((prev) => !prev)}
                className="flex items-center gap-2 min-h-[40px] pl-1.5 pr-2 sm:pr-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
                aria-label="Chef Account Menu"
              >
                <ResilientImage
                  src={currentChef.avatar}
                  alt={currentChef.name}
                  className="w-7 h-7 rounded-full object-cover object-top"
                />
                <span className="hidden md:inline text-xs font-semibold text-slate-900 max-w-[110px] truncate">
                  {currentChef.name.split(' ')[0]}
                </span>
              </button>

              {accountMenuOpen && (
                <div className="absolute right-0 mt-2 w-60 bg-white border border-slate-200 rounded-xl shadow-lg py-2 z-50">
                  <div className="px-4 py-2.5 border-b border-slate-100">
                    <p className="text-xs font-semibold text-slate-900 truncate">
                      {currentChef.name}
                    </p>
                    <p className="text-[11px] text-slate-500 truncate">
                      {currentChef.currentWorkplace}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      onViewMyProfile();
                    }}
                    className="w-full px-4 py-2.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                  >
                    <User className="w-3.5 h-3.5 text-slate-500" />
                    My Chef Profile
                  </button>
                  <button
                    type="button"
                    onClick={() => go('admin')}
                    className="w-full px-4 py-2.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer sm:hidden"
                  >
                    <ShieldCheck className="w-3.5 h-3.5 text-slate-500" />
                    Admin Chef Data
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      onLogout();
                    }}
                    className="w-full px-4 py-2.5 text-left text-xs font-medium text-rose-700 hover:bg-rose-50 flex items-center gap-2 cursor-pointer border-t border-slate-100 mt-1 pt-2"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Log Out / Switch Chef
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              aria-label={drawerOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={drawerOpen}
              onClick={() => {
                setAccountMenuOpen(false);
                setDrawerOpen((prev) => !prev);
              }}
              className="lg:hidden inline-flex items-center justify-center w-11 h-11 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer shrink-0"
            >
              {drawerOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>
      </header>

      {/* Mobile & Tablet Slide-Out Side Hamburger Drawer (Navigation Menu + Your Chef Communities) */}
      <div
        className={`fixed inset-0 z-50 lg:hidden transition-opacity duration-200 ${
          drawerOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
        aria-hidden={!drawerOpen}
      >
        <div
          className="absolute inset-0 bg-slate-950/50 backdrop-blur-[2px]"
          onClick={() => setDrawerOpen(false)}
        />

        <aside
          aria-label="Chef Navigation and Communities"
          className={`absolute top-0 left-0 bottom-0 w-[86vw] max-w-[330px] bg-slate-50 border-r border-slate-200 shadow-2xl flex flex-col transform transition-transform duration-200 ease-out ${
            drawerOpen ? 'translate-x-0' : '-translate-x-full'
          }`}
        >
          {/* Drawer Header */}
          <div className="h-14 px-4 bg-white border-b border-slate-200 flex items-center justify-between shrink-0">
            <span className="font-editorial text-lg font-semibold text-slate-900">Chefsbook</span>
            <button
              type="button"
              aria-label="Close side menu"
              onClick={() => setDrawerOpen(false)}
              className="w-10 h-10 inline-flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Drawer Scrollable Content: Chef Navigation + Your Chef Communities */}
          <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
            {/* Section 1: Chef Profile & Full Navigation Shortcuts */}
            <div className="bg-white border border-slate-200 rounded-xl p-2 space-y-0.5">
              <button
                type="button"
                onClick={() => {
                  setDrawerOpen(false);
                  onViewMyProfile();
                }}
                className="w-full flex items-center gap-3 p-2.5 rounded-lg hover:bg-slate-100 text-left transition-colors cursor-pointer"
              >
                <ResilientImage
                  src={currentChef.avatar}
                  alt={currentChef.name}
                  className="w-10 h-10 rounded-full object-cover object-top shrink-0"
                />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900 truncate">{currentChef.name}</p>
                  <p className="text-[11px] text-slate-500 truncate">
                    {currentChef.currentWorkplace}
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => goFeedCategory('All')}
                className={`w-full min-h-[44px] flex items-center gap-3 px-2.5 py-2 rounded-lg text-sm font-medium cursor-pointer ${
                  activeSection === 'feed' ? 'bg-slate-100 text-slate-900' : 'text-slate-800 hover:bg-slate-100'
                }`}
              >
                <Home className="w-4 h-4 text-[#E86F24] shrink-0" />
                <span>Chef Feed Overview</span>
              </button>

              <button
                type="button"
                onClick={() => go('media')}
                className={`w-full min-h-[44px] flex items-center gap-3 px-2.5 py-2 rounded-lg text-sm font-medium cursor-pointer ${
                  activeSection === 'media' ? 'bg-slate-100 text-slate-900' : 'text-slate-800 hover:bg-slate-100'
                }`}
              >
                <Images className="w-4 h-4 text-emerald-700 shrink-0" />
                <span>Photos &amp; Videos</span>
              </button>

              <button
                type="button"
                onClick={() => go('recipes')}
                className={`w-full min-h-[44px] flex items-center gap-3 px-2.5 py-2 rounded-lg text-sm font-medium cursor-pointer ${
                  activeSection === 'recipes' ? 'bg-slate-100 text-slate-900' : 'text-slate-800 hover:bg-slate-100'
                }`}
              >
                <ChefHat className="w-4 h-4 text-[#C85814] shrink-0" />
                <span>Recipes</span>
              </button>

              <button
                type="button"
                onClick={() => go('books')}
                className={`w-full min-h-[44px] flex items-center gap-3 px-2.5 py-2 rounded-lg text-sm font-medium cursor-pointer ${
                  activeSection === 'books' ? 'bg-slate-100 text-slate-900' : 'text-slate-800 hover:bg-slate-100'
                }`}
              >
                <BookOpen className="w-4 h-4 text-amber-700 shrink-0" />
                <span>Culinary Books</span>
              </button>

              <button
                type="button"
                onClick={() => goFeedCategory('Menu')}
                className="w-full min-h-[44px] flex items-center gap-3 px-2.5 py-2 rounded-lg hover:bg-slate-100 text-sm font-medium text-slate-800 cursor-pointer"
              >
                <UtensilsCrossed className="w-4 h-4 text-slate-700 shrink-0" />
                <span>Tasting Menus</span>
              </button>

              <button
                type="button"
                onClick={() => go('jobs')}
                className={`w-full min-h-[44px] flex items-center gap-3 px-2.5 py-2 rounded-lg text-sm font-medium cursor-pointer ${
                  activeSection === 'jobs' ? 'bg-slate-100 text-slate-900' : 'text-slate-800 hover:bg-slate-100'
                }`}
              >
                <Briefcase className="w-4 h-4 text-sky-700 shrink-0" />
                <span>Culinary Jobs</span>
              </button>

              <button
                type="button"
                onClick={() => go('chefs')}
                className={`w-full min-h-[44px] flex items-center gap-3 px-2.5 py-2 rounded-lg text-sm font-medium cursor-pointer ${
                  activeSection === 'chefs' ? 'bg-slate-100 text-slate-900' : 'text-slate-800 hover:bg-slate-100'
                }`}
              >
                <Users className="w-4 h-4 text-slate-700 shrink-0" />
                <span>Chefs Directory</span>
              </button>

              <button
                type="button"
                onClick={() => goFeedCategory('Saved')}
                className="w-full min-h-[44px] flex items-center gap-3 px-2.5 py-2 rounded-lg hover:bg-slate-100 text-sm font-medium text-slate-800 cursor-pointer"
              >
                <Bookmark className="w-4 h-4 text-purple-700 shrink-0" />
                <span>Saved Posts</span>
              </button>

              <button
                type="button"
                onClick={() => go('messages')}
                className={`w-full min-h-[44px] flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-sm font-medium cursor-pointer ${
                  activeSection === 'messages' ? 'bg-slate-100 text-slate-900' : 'text-slate-800 hover:bg-slate-100'
                }`}
              >
                <span className="flex items-center gap-3">
                  <MessageCircle className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span>Private Messages</span>
                </span>
                {unreadMessagesCount > 0 && (
                  <span className="font-mono text-xs font-semibold text-emerald-700 tabular-nums">
                    ({unreadMessagesCount})
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => go('admin')}
                className={`w-full min-h-[44px] flex items-center gap-3 px-2.5 py-2 rounded-lg text-sm font-medium cursor-pointer ${
                  activeSection === 'admin' ? 'bg-slate-100 text-slate-900' : 'text-slate-800 hover:bg-slate-100'
                }`}
              >
                <ShieldCheck className="w-4 h-4 text-slate-600 shrink-0" />
                <span>Admin Chef Data</span>
              </button>
            </div>

            {/* Section 2: Your Chef Communities */}
            <div className="bg-white border border-slate-200 rounded-xl p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-semibold text-slate-500">Your Chef Communities</h2>
                <button
                  type="button"
                  onClick={() => {
                    setDrawerOpen(false);
                    onOpenCreateCommunity();
                  }}
                  className="text-xs font-semibold text-[#C85814] hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer min-h-[32px] px-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Create
                </button>
              </div>

              <div className="space-y-1">
                <button
                  type="button"
                  onClick={() => goCommunity('all')}
                  className={`w-full min-h-[40px] text-left px-3 py-2 rounded-lg text-xs font-medium cursor-pointer tabular-nums ${
                    selectedCommunityId === 'all' && activeSection === 'feed'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  All Communities ({totalAllPosts.toLocaleString()})
                </button>
                {communities.map((g) => {
                  const postTotal = communityCounts[g.id];
                  const isActive = selectedCommunityId === g.id && activeSection === 'feed';
                  return (
                    <div
                      key={g.id}
                      className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg ${
                        isActive ? 'bg-slate-900 text-white' : 'hover:bg-slate-50'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => goCommunity(g.id)}
                        className="text-left min-w-0 flex-1 cursor-pointer py-0.5"
                      >
                        <p className="font-mono text-xs font-semibold truncate">{g.slug}</p>
                        <p
                          className={`text-[11px] truncate tabular-nums ${
                            isActive ? 'text-slate-300' : 'text-slate-500'
                          }`}
                        >
                          {g.memberCount.toLocaleString()} chefs
                          {typeof postTotal === 'number' ? ` · ${postTotal} posts` : ''}
                        </p>
                      </button>
                      <button
                        type="button"
                        onClick={() => onToggleJoinCommunity(g.id)}
                        className={`text-[11px] font-semibold px-2.5 py-1 rounded cursor-pointer shrink-0 ${
                          g.joined
                            ? isActive
                              ? 'bg-slate-700 text-white'
                              : 'bg-slate-100 text-slate-700'
                            : 'bg-[#E86F24] text-white'
                        }`}
                      >
                        {g.joined ? 'Joined' : 'Join'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Drawer Footer */}
          <div className="p-3.5 bg-white border-t border-slate-200 shrink-0">
            <button
              type="button"
              onClick={() => {
                setDrawerOpen(false);
                onLogout();
              }}
              className="w-full min-h-[44px] py-2.5 px-3 text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              Log Out / Switch Chef
            </button>
          </div>
        </aside>
      </div>
    </>
  );
};
