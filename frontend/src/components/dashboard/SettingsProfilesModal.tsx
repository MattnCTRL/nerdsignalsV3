/**
 * SettingsProfilesModal Component
 * Modal for managing settings profiles (save/load/delete)
 */

import { useState } from 'react';
import { Button } from '@/components/common/Button';
import { Badge } from '@/components/common/Badge';
import {
  useSettingsProfiles,
  useCreateSettingsProfile,
  useLoadSettingsProfile,
  useDeleteSettingsProfile,
} from '@/hooks/useSettingsProfiles';
import { XMarkIcon, PlusIcon, TrashIcon, ArrowDownTrayIcon } from '@heroicons/react/24/outline';

interface SettingsProfilesModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function SettingsProfilesModal({ isOpen, onClose }: SettingsProfilesModalProps) {
  const { data: profilesData } = useSettingsProfiles();
  const createMutation = useCreateSettingsProfile();
  const loadMutation = useLoadSettingsProfile();
  const deleteMutation = useDeleteSettingsProfile();

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [profileName, setProfileName] = useState('');
  const [profileDescription, setProfileDescription] = useState('');

  const profiles = profilesData?.profiles || [];

  const handleCreate = () => {
    if (!profileName.trim()) {
      alert('Profile name is required');
      return;
    }

    createMutation.mutate(
      {
        profile_name: profileName.trim(),
        description: profileDescription.trim() || undefined,
      },
      {
        onSuccess: () => {
          setProfileName('');
          setProfileDescription('');
          setShowCreateForm(false);
        },
      }
    );
  };

  const handleLoad = (id: number, name: string) => {
    if (window.confirm(`Load settings profile "${name}"? This will apply all settings from this profile.`)) {
      loadMutation.mutate(id, {
        onSuccess: () => {
          alert(`Profile "${name}" loaded successfully!`);
        },
      });
    }
  };

  const handleDelete = (id: number, name: string) => {
    if (window.confirm(`Delete settings profile "${name}"? This action cannot be undone.`)) {
      deleteMutation.mutate(id);
    }
  };

  const formatDate = (timestamp: number) => {
    return new Date(timestamp).toLocaleString();
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50">
      <div className="bg-white dark:bg-gray-900 rounded-lg shadow-xl max-w-2xl w-full mx-4 max-h-[80vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-gray-700">
          <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
            Settings Profiles
          </h3>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-4 overflow-y-auto flex-1">
          <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-3">
            <p className="text-xs text-blue-800 dark:text-blue-300">
              Settings profiles allow you to save and quickly switch between different trading configurations for testing and backtesting.
            </p>
          </div>

          {/* Create New Profile Button */}
          {!showCreateForm && (
            <Button
              variant="primary"
              size="sm"
              fullWidth
              onClick={() => setShowCreateForm(true)}
            >
              <PlusIcon className="w-4 h-4 mr-1 inline-block" />
              Save Current Settings as New Profile
            </Button>
          )}

          {/* Create Form */}
          {showCreateForm && (
            <div className="bg-gray-50 dark:bg-gray-800 rounded-lg p-4 space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  Profile Name *
                </label>
                <input
                  type="text"
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                  placeholder="e.g., Aggressive Strategy, Conservative Mode"
                  className="w-full px-3 py-2 border border-gray-300 dark:border-gray-700 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 dark:bg-gray-900 dark:text-gray-100"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  Description (optional)
                </label>
                <textarea
                  value={profileDescription}
                  onChange={(e) => setProfileDescription(e.target.value)}
                  placeholder="Brief description of this configuration..."
                  rows={2}
                  className="w-full px-3 py-2 border border-gray-300 dark:border-gray-700 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 dark:bg-gray-900 dark:text-gray-100"
                />
              </div>

              {createMutation.isError && (
                <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-md p-2">
                  <p className="text-xs text-red-800 dark:text-red-300">
                    Failed to create profile. Name may already exist.
                  </p>
                </div>
              )}

              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  fullWidth
                  onClick={() => {
                    setShowCreateForm(false);
                    setProfileName('');
                    setProfileDescription('');
                  }}
                >
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  fullWidth
                  onClick={handleCreate}
                  loading={createMutation.isPending}
                >
                  Save Profile
                </Button>
              </div>
            </div>
          )}

          {/* Profiles List */}
          <div className="space-y-2">
            <h4 className="text-sm font-semibold text-gray-700 dark:text-gray-300">
              Saved Profiles ({profiles.length})
            </h4>

            {profiles.length === 0 ? (
              <div className="bg-gray-50 dark:bg-gray-800 rounded-lg p-4 text-center">
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  No saved profiles yet. Create one to get started!
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {profiles.map((profile) => (
                  <div
                    key={profile.id}
                    className="bg-gray-50 dark:bg-gray-800 rounded-lg p-3 space-y-2"
                  >
                    <div className="flex items-start justify-between">
                      <div className="flex-1">
                        <div className="flex items-center gap-2">
                          <h5 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                            {profile.profile_name}
                          </h5>
                          {profile.is_active === 1 && (
                            <Badge variant="success" size="sm">
                              Active
                            </Badge>
                          )}
                        </div>
                        {profile.description && (
                          <p className="text-xs text-gray-600 dark:text-gray-400 mt-1">
                            {profile.description}
                          </p>
                        )}
                        <p className="text-xs text-gray-500 dark:text-gray-500 mt-1">
                          Created: {formatDate(profile.created_at)}
                        </p>
                      </div>
                    </div>

                    <div className="flex gap-2">
                      <Button
                        variant="primary"
                        size="sm"
                        fullWidth
                        onClick={() => handleLoad(profile.id, profile.profile_name)}
                        loading={loadMutation.isPending}
                        disabled={profile.is_active === 1}
                      >
                        <ArrowDownTrayIcon className="w-4 h-4 mr-1 inline-block" />
                        {profile.is_active === 1 ? 'Currently Active' : 'Load'}
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => handleDelete(profile.id, profile.profile_name)}
                        loading={deleteMutation.isPending}
                      >
                        <TrashIcon className="w-4 h-4" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 p-4 border-t border-gray-200 dark:border-gray-700">
          <Button variant="secondary" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </div>
  );
}
