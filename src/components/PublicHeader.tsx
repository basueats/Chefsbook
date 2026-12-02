import React, { useState } from 'react';
import { LogOut, Menu, MessageCircle, ShieldCheck, User, X } from 'lucide-react';
import { Chef, NavSection } from '../types';
import { ResilientImage } from './ResilientImage';

interface PublicHeaderProps {
  currentChef: Chef;
  activeSection: NavSection;
  onNavigate: (section: NavSection) => void;
  onViewMyProfile: () => void;
  onLogout: () => void;
  unreadMessagesCount: number;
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
}) => {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);

  const go = (section: NavSection) => {
    onNavigate(section);
    setMobileOpen(false);
    setAccountMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-sm border-b border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-6">
        {/* Zone 1: Brand */}
        <button
          type="button"
          onClick={() => go('feed')}
          className="font-editorial text-xl font-semibold tracking-tight text-slate-900 hover:text-[#E86F24] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          Chefsbook
        </button>

        {/* Zone 2: Primary Facebook-Style Navigation Tabs */}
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

        {/* Zone 3: Messages, Admin, & Logged-in Chef Account */}
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => go('messages')}
            aria-label="Private Messages"
            className={`relative inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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
            className={`hidden sm:inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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
              className="flex items-center gap-2 pl-1.5 pr-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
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
                  className="w-full px-4 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                >
                  <User className="w-3.5 h-3.5 text-slate-500" />
                  My Chef Profile
                </button>
                <button
                  type="button"
                  onClick={() => go('admin')}
                  className="w-full px-4 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer sm:hidden"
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
                  className="w-full px-4 py-2 text-left text-xs font-medium text-rose-700 hover:bg-rose-50 flex items-center gap-2 cursor-pointer border-t border-slate-100 mt-1 pt-2"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Log Out / Switch Chef
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={mobileOpen}
            onClick={() => setMobileOpen((prev) => !prev)}
            className="lg:hidden inline-flex items-center justify-center w-10 h-10 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {mobileOpen && (
        <div className="lg:hidden border-t border-slate-200 bg-white px-4 py-3 space-y-1">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => go(item.id)}
              className={`block w-full text-left px-3 py-2.5 text-sm font-medium rounded-lg ${
                activeSection === item.id ? 'bg-slate-100 text-slate-900' : 'text-slate-700'
              }`}
            >
              {item.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => go('messages')}
            className={`block w-full text-left px-3 py-2.5 text-sm font-medium rounded-lg ${
              activeSection === 'messages' ? 'bg-slate-100 text-slate-900' : 'text-slate-700'
            }`}
          >
            Messages{unreadMessagesCount > 0 ? ` (${unreadMessagesCount})` : ''}
          </button>
          <div className="pt-2 border-t border-slate-100 flex gap-2">
            <button
              type="button"
              onClick={() => go('admin')}
              className="flex-1 py-2.5 px-3 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg"
            >
              Admin Registry
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileOpen(false);
                onLogout();
              }}
              className="py-2.5 px-3 text-xs font-semibold text-rose-700 border border-rose-200 rounded-lg"
            >
              Log Out
            </button>
          </div>
        </div>
      )}
    </header>
  );
};
