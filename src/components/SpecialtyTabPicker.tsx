import React, { useState } from 'react';
import { Check, Plus, X } from 'lucide-react';

export const CHEF_CUISINE_OPTIONS = [
  'Sustainability',
  'International',
  'Continental',
  'Mediterranean',
  'French',
  'Italian',
  'Pastry & Patisserie',
  'Levantine & Middle Eastern',
  'Pan-Asian',
  'Indian',
  'Seafood & Grill',
  'Plant-Based',
] as const;

interface SpecialtyTabPickerProps {
  selected: string[];
  onChange: (next: string[]) => void;
}

export const SpecialtyTabPicker: React.FC<SpecialtyTabPickerProps> = ({
  selected,
  onChange,
}) => {
  const [showOtherInput, setShowOtherInput] = useState(false);
  const [customInput, setCustomInput] = useState('');

  const customSelected = selected.filter(
    (item) => !(CHEF_CUISINE_OPTIONS as readonly string[]).includes(item)
  );

  const toggleOption = (option: string) => {
    if (selected.includes(option)) {
      onChange(selected.filter((item) => item !== option));
    } else {
      onChange([...selected, option]);
    }
  };

  const handleAddCustom = () => {
    const parts = customInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;

    const merged = [...selected];
    for (const part of parts) {
      if (!merged.some((m) => m.toLowerCase() === part.toLowerCase())) {
        merged.push(part);
      }
    }
    onChange(merged);
    setCustomInput('');
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-slate-700">
          Specialties &amp; Cuisines *
        </span>
        <span className="text-[11px] text-slate-500 tabular-nums">
          {selected.length} selected
        </span>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {CHEF_CUISINE_OPTIONS.map((option) => {
          const isActive = selected.includes(option);
          return (
            <button
              key={option}
              type="button"
              onClick={() => toggleOption(option)}
              className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors inline-flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                isActive
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              {isActive && <Check className="w-3 h-3 text-[#E86F24]" />}
              <span>{option}</span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => setShowOtherInput((prev) => !prev)}
          className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors inline-flex items-center gap-1 cursor-pointer whitespace-nowrap ${
            showOtherInput || customSelected.length > 0
              ? 'bg-[#FFF5EE] text-[#C85814] border-[#E86F24]'
              : 'bg-white text-slate-700 border-dashed border-slate-300 hover:bg-slate-50'
          }`}
        >
          <Plus className="w-3 h-3" />
          <span>Other</span>
        </button>
      </div>

      {customSelected.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {customSelected.map((custom) => (
            <span
              key={custom}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg bg-[#E86F24] text-white"
            >
              <span>{custom}</span>
              <button
                type="button"
                aria-label={`Remove ${custom}`}
                onClick={() => toggleOption(custom)}
                className="hover:opacity-80 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      {showOtherInput && (
        <div className="flex gap-2 pt-1">
          <input
            type="text"
            value={customInput}
            onChange={(e) => setCustomInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddCustom();
              }
            }}
            placeholder="Type other cuisine (e.g. Nordic, Japanese Kaiseki, Bakery)..."
            className="flex-1 px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
          />
          <button
            type="button"
            onClick={handleAddCustom}
            className="px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer shrink-0"
          >
            Add
          </button>
        </div>
      )}
    </div>
  );
};
