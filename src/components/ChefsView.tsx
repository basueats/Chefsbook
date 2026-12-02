import React, { useState } from 'react';
import { ArrowLeft, ImagePlus, MessageCircle, Plus, Search, X } from 'lucide-react';
import { Chef, CommunityPost } from '../types';
import { compressChefImageFile } from '../utils/imageUpload';
import { ResilientImage } from './ResilientImage';
import { ChefProfileCard } from './ChefProfileCard';
import { CHEF_CUISINE_OPTIONS, SpecialtyTabPicker } from './SpecialtyTabPicker';

interface ChefsViewProps {
  chefs: Chef[];
  totalChefsCount: number;
  chefsPage: number;
  chefsHasMore: boolean;
  chefsLoading: boolean;
  chefSearch: string;
  chefCuisineTab: string;
  onChefQueryChange: (next: { page?: number; q?: string; cuisine?: string }) => void;
  posts: CommunityPost[];
  selectedChef: Chef | null;
  onSelectChef: (chef: Chef | null) => void;
  onOpenPrivateChat: (chef: Chef) => void;
  showRegisterModal: boolean;
  onSetShowRegisterModal: (open: boolean) => void;
  onRegisterChef: (payload: {
    fullName: string;
    phone: string;
    email: string;
    workplace: string;
    title: string;
    city: string;
    country: string;
    experienceYears: number;
    cuisines: string[];
    bio: string;
    avatar: string;
  }) => Promise<{ chef?: Chef; error?: string }>;
}

const DIRECTORY_CUISINE_TABS = [
  'All Cuisines',
  'Sustainability',
  'International',
  'Continental',
  ...CHEF_CUISINE_OPTIONS.filter(
    (c) => c !== 'Sustainability' && c !== 'International' && c !== 'Continental'
  ),
  'Other',
];

export const ChefsView: React.FC<ChefsViewProps> = ({
  chefs,
  totalChefsCount,
  chefsPage,
  chefsHasMore,
  chefsLoading,
  chefSearch,
  chefCuisineTab,
  onChefQueryChange,
  posts,
  selectedChef,
  onSelectChef,
  onOpenPrivateChat,
  showRegisterModal,
  onSetShowRegisterModal,
  onRegisterChef,
}) => {
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [photoProcessing, setPhotoProcessing] = useState(false);

  // Chef Registration Form State
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [workplace, setWorkplace] = useState('');
  const [title, setTitle] = useState('Executive Chef');
  const [city, setCity] = useState('Dubai');
  const [country, setCountry] = useState('United Arab Emirates');
  const [expYears, setExpYears] = useState(6);
  const [selectedCuisines, setSelectedCuisines] = useState<string[]>([
    'International',
    'Sustainability',
  ]);
  const [bio, setBio] = useState('');
  const [avatarData, setAvatarData] = useState('');

  const handlePhotoUpload = async (file: File | undefined) => {
    if (!file) return;
    setPhotoProcessing(true);
    setFormError('');
    try {
      const compressed = await compressChefImageFile(file, 640, 0.84);
      setAvatarData(compressed);
    } catch {
      setFormError('Could not process selected photo. Please try a JPG, PNG, or WebP image.');
    } finally {
      setPhotoProcessing(false);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !phone.trim() || !email.trim() || !workplace.trim()) {
      setFormError('Please fill in Full Name, Phone Number, Email, and Current Workplace.');
      return;
    }
    if (selectedCuisines.length === 0) {
      setFormError('Please select at least one cuisine or add one under Other.');
      return;
    }
    if (!avatarData) {
      setFormError('Chef portrait photo is mandatory. Please upload a photo.');
      return;
    }

    setSubmitting(true);
    setFormError('');
    const result = await onRegisterChef({
      fullName: name.trim(),
      phone: phone.trim(),
      email: email.trim(),
      workplace: workplace.trim(),
      title: title.trim() || 'Culinary Professional',
      city: city.trim() || 'International',
      country: country.trim() || 'Global',
      experienceYears: expYears,
      cuisines: selectedCuisines,
      bio: bio.trim(),
      avatar: avatarData,
    });
    setSubmitting(false);

    if (result.error || !result.chef) {
      setFormError(result.error || 'Could not save chef profile.');
      return;
    }

    setName('');
    setPhone('');
    setEmail('');
    setWorkplace('');
    setBio('');
    setAvatarData('');
    onSetShowRegisterModal(false);
    onSelectChef(result.chef);
  };

  if (selectedChef) {
    const chefPosts = posts.filter((p) => p.authorId === selectedChef.id);
    return (
      <main className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
        <button
          type="button"
          onClick={() => onSelectChef(null)}
          className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to All Chefs
        </button>

        {/* Screenshot-7-matched Hero Profile Layout */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden grid grid-cols-1 md:grid-cols-12">
          <div className="md:col-span-5 aspect-[4/3] md:aspect-auto md:min-h-[340px] bg-slate-100">
            <ResilientImage
              src={selectedChef.avatar}
              alt={selectedChef.name}
              className="w-full h-full object-cover object-top"
            />
          </div>
          <div className="md:col-span-7 p-6 sm:p-8 flex flex-col justify-between space-y-6">
            <div className="space-y-2.5">
              <p className="text-xs text-slate-500 tabular-nums">
                {selectedChef.city}, {selectedChef.country} · {selectedChef.experienceYears} yrs exp
              </p>
              <h1 className="font-editorial text-3xl sm:text-4xl font-semibold text-slate-900">
                {selectedChef.name}
              </h1>
              <p className="text-base font-medium text-slate-700">{selectedChef.title}</p>
              <p className="text-sm text-[#C85814] font-medium">{selectedChef.currentWorkplace}</p>
              <p className="text-xs text-slate-500">{selectedChef.cuisines.join(' · ')}</p>
              <p className="text-sm text-slate-600 leading-relaxed pt-2">{selectedChef.bio}</p>
              <p className="text-xs text-slate-500 pt-1">
                Languages: {selectedChef.languages.join(' · ')}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-4 border-t border-slate-100">
              <button
                type="button"
                onClick={() => onOpenPrivateChat(selectedChef)}
                className="px-5 py-2.5 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg inline-flex items-center gap-2 cursor-pointer"
              >
                <MessageCircle className="w-4 h-4" />
                Private Chat (WhatsApp)
              </button>
            </div>
          </div>
        </div>

        <section className="space-y-4">
          <h2 className="font-editorial text-2xl text-slate-900">
            Shared Recipes, Books, Menus &amp; Media ({chefPosts.length})
          </h2>
          {chefPosts.length === 0 ? (
            <p className="text-sm text-slate-500">No posts shared by this chef yet.</p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {chefPosts.map((post) => (
                <article
                  key={post.id}
                  className="bg-white border border-slate-200 rounded-xl p-5 space-y-2.5"
                >
                  <div className="flex items-center justify-between text-xs text-slate-500">
                    <span className="font-semibold text-[#C85814]">{post.category}</span>
                    <span>{post.timestamp}</span>
                  </div>
                  <h3 className="font-editorial text-lg font-semibold text-slate-900">
                    {post.title}
                  </h3>
                  <p className="text-sm text-slate-600 line-clamp-3">{post.body}</p>
                </article>
              ))}
            </div>
          )}
        </section>
      </main>
    );
  }

  const filteredChefs = chefs;

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-slate-200">
        <div>
          <p className="text-sm font-medium text-[#C85814]">Global Chef Network</p>
          <h1 className="font-editorial text-4xl text-slate-900 mt-1 tabular-nums">
            Chefs Worldwide ({totalChefsCount.toLocaleString()})
          </h1>
          <p className="text-sm text-slate-600 mt-1.5">
            Connect, follow kitchen work, and start direct private conversations with chefs across
            every culinary capital.
          </p>
        </div>

        <button
          type="button"
          onClick={() => onSetShowRegisterModal(true)}
          className="px-4 py-2.5 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer shrink-0"
        >
          <Plus className="w-4 h-4" />
          Join / Register Chef Profile
        </button>
      </div>

      <div className="space-y-4">
        <div className="relative max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={chefSearch}
            onChange={(e) => onChefQueryChange({ q: e.target.value, page: 1 })}
            placeholder="Search chef name, city, country, workplace, or cuisine..."
            className="w-full pl-10 pr-4 py-2.5 text-sm border border-slate-300 rounded-lg bg-white"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {DIRECTORY_CUISINE_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => onChefQueryChange({ cuisine: tab, page: 1 })}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
                chefCuisineTab === tab
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {filteredChefs.length === 0 && !chefsLoading ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
          No chefs matched &quot;{chefCuisineTab}&quot;. Select All Cuisines or clear search.
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {filteredChefs.map((chef) => (
              <ChefProfileCard
                key={chef.id}
                chef={chef}
                onViewProfile={(c) => onSelectChef(c)}
                onPrivateChat={onOpenPrivateChat}
              />
            ))}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl px-5 py-4 flex flex-col sm:flex-row items-center justify-between gap-3">
            <p className="text-xs text-slate-600 tabular-nums">
              Page {chefsPage.toLocaleString()} · Showing {filteredChefs.length} chefs of{' '}
              {totalChefsCount.toLocaleString()} indexed globally
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={chefsPage <= 1 || chefsLoading}
                onClick={() => onChefQueryChange({ page: Math.max(1, chefsPage - 1) })}
                className="px-3.5 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={!chefsHasMore || chefsLoading}
                onClick={() => onChefQueryChange({ page: chefsPage + 1 })}
                className="px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer disabled:opacity-40"
              >
                {chefsLoading ? 'Loading...' : 'Next Page'}
              </button>
            </div>
          </div>
        </>
      )}

      {/* Register Chef Profile Modal */}
      {showRegisterModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
          <form
            onSubmit={handleRegisterSubmit}
            className="w-full max-w-xl bg-white rounded-xl border border-slate-200 p-6 space-y-4 my-8"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-editorial text-2xl text-slate-900">Register Chef Profile</h2>
              <button
                type="button"
                onClick={() => onSetShowRegisterModal(false)}
                className="p-1.5 text-slate-500 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Full Name *</span>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Nadia Al-Sabah"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Phone Number *</span>
                <input
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+971 50 123 4567"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Email Address *</span>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="chef@kitchen.com"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Where You Work *</span>
                <input
                  type="text"
                  required
                  value={workplace}
                  onChange={(e) => setWorkplace(e.target.value)}
                  placeholder="Hotel, Restaurant, or Kitchen"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <label className="block space-y-1 sm:col-span-2">
                <span className="text-xs font-medium text-slate-700">Title / Role *</span>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">City *</span>
                <input
                  type="text"
                  required
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Years Exp *</span>
                <input
                  type="number"
                  required
                  min={1}
                  max={60}
                  value={expYears}
                  onChange={(e) => setExpYears(Number(e.target.value) || 0)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Country *</span>
              <input
                type="text"
                required
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>

            <SpecialtyTabPicker
              selected={selectedCuisines}
              onChange={setSelectedCuisines}
            />

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Bio</span>
              <textarea
                rows={2}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                placeholder="Share your culinary background and craft..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>

            {formError && (
              <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-900">
                {formError}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-3">
                <label
                  className={`inline-flex items-center gap-2 px-3 py-2 text-xs font-semibold border rounded-lg cursor-pointer ${
                    avatarData
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                      : 'bg-slate-50 text-slate-800 border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  <ImagePlus className="w-4 h-4 text-[#E86F24]" />
                  <span>
                    {photoProcessing
                      ? 'Preparing photo...'
                      : avatarData
                      ? 'Chef photo ready *'
                      : 'Upload Mandatory Chef Photo *'}
                  </span>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => handlePhotoUpload(e.target.files?.[0])}
                    className="hidden"
                  />
                </label>
                {avatarData && (
                  <img
                    src={avatarData}
                    alt="Chef portrait preview"
                    className="w-10 h-10 rounded-full object-cover object-top border border-slate-300"
                  />
                )}
              </div>

              <div className="flex gap-2.5">
                <button
                  type="button"
                  onClick={() => onSetShowRegisterModal(false)}
                  className="px-4 py-2 text-sm text-slate-700 border border-slate-300 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || photoProcessing}
                  className="px-5 py-2 text-sm font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer disabled:opacity-60"
                >
                  {submitting ? 'Saving...' : 'Create Chef Profile'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </main>
  );
};
