import React from 'react';
import { MessageCircle } from 'lucide-react';
import { Chef } from '../types';
import { ResilientImage } from './ResilientImage';

interface ChefProfileCardProps {
  chef: Chef;
  onViewProfile?: (chef: Chef) => void;
  onPrivateChat?: (chef: Chef) => void;
  compact?: boolean;
}

export const ChefProfileCard: React.FC<ChefProfileCardProps> = ({
  chef,
  onViewProfile,
  onPrivateChat,
  compact = false,
}) => {
  return (
    <article className="border border-slate-200 rounded-xl overflow-hidden bg-white flex flex-col">
      <button
        type="button"
        onClick={() => onViewProfile?.(chef)}
        className={`w-full overflow-hidden bg-slate-100 block text-left ${
          onViewProfile ? 'cursor-pointer group' : ''
        } ${compact ? 'aspect-[4/3]' : 'aspect-[4/3]'}`}
      >
        <ResilientImage
          src={chef.avatar}
          alt={`Chef ${chef.name}`}
          className="w-full h-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.02]"
        />
      </button>

      <div className="p-5 space-y-2 flex-1 flex flex-col justify-between">
        <div className="space-y-1.5">
          <p className="text-xs text-slate-500 tabular-nums">
            {chef.city}, {chef.country} · {chef.experienceYears} yrs exp
          </p>
          <h3 className="font-editorial text-2xl font-semibold text-slate-900 leading-tight">
            {chef.name}
          </h3>
          <p className="text-sm text-slate-700 leading-snug">{chef.title}</p>
          <p className="text-xs text-slate-500 pt-0.5">{chef.cuisines.join(' · ')}</p>
          <p className="text-xs text-slate-600 pt-0.5 font-medium">{chef.currentWorkplace}</p>
        </div>

        {(onViewProfile || onPrivateChat) && (
          <div className="pt-4 mt-2 border-t border-slate-100 flex items-center justify-between gap-2">
            {onViewProfile && (
              <button
                type="button"
                onClick={() => onViewProfile(chef)}
                className="text-xs font-semibold text-slate-900 hover:text-[#C85814] cursor-pointer"
              >
                View Profile
              </button>
            )}
            {onPrivateChat && (
              <button
                type="button"
                onClick={() => onPrivateChat(chef)}
                className="px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                Private Chat
              </button>
            )}
          </div>
        )}
      </div>
    </article>
  );
};
