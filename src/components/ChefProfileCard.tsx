import React from 'react';
import { CheckCircle2, MessageCircle, UserCheck, UserPlus } from 'lucide-react';
import { Chef } from '../types';
import { isChefOnlineOnWebsite } from '../utils/presence';
import { ResilientImage } from './ResilientImage';

interface ChefProfileCardProps {
  chef: Chef;
  isOwnProfile?: boolean;
  isFollowing?: boolean;
  onToggleFollow?: (chef: Chef) => void;
  onViewProfile?: (chef: Chef) => void;
  onPrivateChat?: (chef: Chef) => void;
  compact?: boolean;
}

export const ChefProfileCard: React.FC<ChefProfileCardProps> = ({
  chef,
  isOwnProfile = false,
  isFollowing = false,
  onToggleFollow,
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
          <div className="flex items-center justify-between gap-2 text-xs text-slate-500 tabular-nums">
            <span className="truncate">
              {chef.city}, {chef.country} · {chef.experienceYears} yrs exp
            </span>
            <span className="font-semibold text-slate-700 shrink-0">
              {(chef.followersCount ?? 0).toLocaleString()} followers
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <h3 className="font-editorial text-2xl font-semibold text-slate-900 leading-tight truncate">
              {chef.name}
            </h3>
            {chef.verified && (
              <CheckCircle2 className="w-4 h-4 text-[#0095F6] shrink-0" aria-label="Verified chef" />
            )}
            {isChefOnlineOnWebsite(chef) && (
              <span
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 ml-auto shrink-0"
                title="Active on Chefsbook now"
              >
                <span className="w-2 h-2 rounded-full bg-emerald-500" aria-hidden="true" />
                Online
              </span>
            )}
          </div>
          <p className="text-sm text-slate-700 leading-snug">{chef.title}</p>
          {chef.headline && (
            <p className="text-xs text-slate-600 line-clamp-2">{chef.headline}</p>
          )}
          <p className="text-xs text-slate-500 pt-0.5">{chef.cuisines.join(' · ')}</p>
          <p className="text-xs text-slate-600 pt-0.5 font-medium">{chef.currentWorkplace}</p>
          {(chef.certifications?.length || chef.learning?.length || chef.introVideoUrl) && (
            <p className="text-[11px] text-[#C85814] font-medium pt-0.5">
              {[
                chef.certifications?.length ? `${chef.certifications.length} Certs` : null,
                chef.learning?.length ? `${chef.learning.length} Learning` : null,
                chef.introVideoUrl ? 'Intro Video' : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          )}
        </div>

        {(onViewProfile || onPrivateChat || onToggleFollow) && (
          <div className="pt-4 mt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
            {onViewProfile && (
              <button
                type="button"
                onClick={() => onViewProfile(chef)}
                className="text-xs font-semibold text-slate-900 hover:text-[#C85814] cursor-pointer"
              >
                View Profile
              </button>
            )}
            <div className="flex items-center gap-2 ml-auto">
              {!isOwnProfile && onToggleFollow && (
                <button
                  type="button"
                  onClick={() => onToggleFollow(chef)}
                  className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                    isFollowing
                      ? 'bg-slate-100 hover:bg-slate-200 text-slate-900 border border-slate-200'
                      : 'bg-[#0095F6] hover:bg-[#1877F2] text-white'
                  }`}
                >
                  {isFollowing ? (
                    <>
                      <UserCheck className="w-3.5 h-3.5" />
                      Following
                    </>
                  ) : (
                    <>
                      <UserPlus className="w-3.5 h-3.5" />
                      Follow
                    </>
                  )}
                </button>
              )}
              {onPrivateChat && (
                <button
                  type="button"
                  onClick={() => onPrivateChat(chef)}
                  className="px-3 py-1.5 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <MessageCircle className="w-3.5 h-3.5 text-emerald-700" />
                  Message
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </article>
  );
};
