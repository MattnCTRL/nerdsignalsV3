/**
 * UI Store
 * Client-side UI state management with Zustand
 */

import { create } from 'zustand';

interface UIState {
  // Sidebar
  sidebarOpen: boolean;
  toggleSidebar: () => void;
  setSidebarOpen: (open: boolean) => void;

  // Modals
  tradeDetailsModal: { open: boolean; tradeId: number | null };
  openTradeDetailsModal: (tradeId: number) => void;
  closeTradeDetailsModal: () => void;

  configEditorModal: { open: boolean; section: string | null };
  openConfigEditorModal: (section?: string | null) => void;
  closeConfigEditorModal: () => void;

  // Theme
  theme: 'light' | 'dark';
  toggleTheme: () => void;
  setTheme: (theme: 'light' | 'dark') => void;
}

// Get initial theme from localStorage or default to 'light'
const getInitialTheme = (): 'light' | 'dark' => {
  if (typeof window === 'undefined') return 'light';
  const stored = localStorage.getItem('theme');
  return stored === 'dark' ? 'dark' : 'light';
};

export const useUIStore = create<UIState>((set) => ({
  // Sidebar
  sidebarOpen: true,
  toggleSidebar: () => set((state) => ({ sidebarOpen: !state.sidebarOpen })),
  setSidebarOpen: (open) => set({ sidebarOpen: open }),

  // Modals
  tradeDetailsModal: { open: false, tradeId: null },
  openTradeDetailsModal: (tradeId) =>
    set({ tradeDetailsModal: { open: true, tradeId } }),
  closeTradeDetailsModal: () =>
    set({ tradeDetailsModal: { open: false, tradeId: null } }),

  configEditorModal: { open: false, section: null },
  openConfigEditorModal: (section = null) =>
    set({ configEditorModal: { open: true, section } }),
  closeConfigEditorModal: () =>
    set({ configEditorModal: { open: false, section: null } }),

  // Theme
  theme: getInitialTheme(),
  toggleTheme: () =>
    set((state) => {
      const newTheme = state.theme === 'light' ? 'dark' : 'light';
      localStorage.setItem('theme', newTheme);
      return { theme: newTheme };
    }),
  setTheme: (theme) => {
    localStorage.setItem('theme', theme);
    set({ theme });
  },
}));
