/**
 * API Endpoints
 * All API calls organized by domain
 */

import { apiClient } from './client';
import type {
  MaskedSettings,
  ProbeResult,
  SettingsMutationResponse,
  SettingsTestSection,
} from '@/types/settings';
import type {
  ApiResponse,
  PaginatedResponse,
  LatestMarketData,
  MarketHistoryParams,
  MarketHistory,
  Quote,
  EMARecord,
  VolatilityRecord,
  PositionResponse,
  TradePerformance,
  Lot,
  LotDetails,
  Fill,
  TradesQueryParams,
  FillWithDetails,
  TradesSummary,
  Realization,
  SystemConfig,
  ConfigUpdateRequest,
  PauseRequest,
  ResumeRequest,
  StopRequest,
  SetTargetRequest,
  ControlStatus,
  SystemState,
  HealthStatus,
  AlgorithmExecution,
  SystemEvent,
  WalletBalance,
  WalletInfo,
  SimulationStatus,
  ResetBalancesRequest,
  ResetBalancesResponse,
} from '@/types/api';

// ============================================================================
// Market Data API
// ============================================================================

export const marketAPI = {
  /**
   * Get latest market data
   */
  getLatest: async (): Promise<LatestMarketData> => {
    const response = await apiClient.get<ApiResponse<LatestMarketData>>('/market/latest');
    return response.data.data!;
  },

  /**
   * Get market history
   */
  getHistory: async (params?: MarketHistoryParams): Promise<MarketHistory> => {
    const response = await apiClient.get<ApiResponse<MarketHistory>>('/market/history', { params });
    return response.data.data!;
  },

  /**
   * Get recent quotes
   */
  getQuotes: async (limit = 100): Promise<Quote[]> => {
    const response = await apiClient.get<ApiResponse<Quote[]>>('/market/quotes', { params: { limit } });
    return response.data.data!;
  },

  /**
   * Get EMA history
   */
  getEMAHistory: async (limit = 100): Promise<EMARecord[]> => {
    const response = await apiClient.get<ApiResponse<EMARecord[]>>('/market/ema', { params: { limit } });
    return response.data.data!;
  },

  /**
   * Get volatility history
   */
  getVolatilityHistory: async (limit = 100): Promise<VolatilityRecord[]> => {
    const response = await apiClient.get<ApiResponse<VolatilityRecord[]>>('/market/volatility', { params: { limit } });
    return response.data.data!;
  },

  /**
   * Get RSI history
   */
  getRSIHistory: async (limit = 100): Promise<any[]> => {
    const response = await apiClient.get<ApiResponse<any[]>>('/market/rsi', { params: { limit } });
    return response.data.data!;
  },
};

// ============================================================================
// Positions API
// ============================================================================

export const positionsAPI = {
  /**
   * Get position summary with performance
   */
  getSummary: async (): Promise<PositionResponse> => {
    const response = await apiClient.get<ApiResponse<PositionResponse>>('/positions/summary');
    return response.data.data!;
  },

  /**
   * Get all open lots
   */
  getLots: async (): Promise<Lot[]> => {
    const response = await apiClient.get<ApiResponse<Lot[]>>('/positions/lots');
    return response.data.data!;
  },

  /**
   * Get specific lot by ID
   */
  getLotById: async (id: number): Promise<LotDetails> => {
    const response = await apiClient.get<ApiResponse<LotDetails>>(`/positions/lots/${id}`);
    return response.data.data!;
  },

  /**
   * Get performance metrics
   */
  getPerformance: async (): Promise<TradePerformance> => {
    const response = await apiClient.get<ApiResponse<TradePerformance>>('/positions/performance');
    return response.data.data!;
  },
};

// ============================================================================
// Trades API
// ============================================================================

export const tradesAPI = {
  /**
   * Get paginated trade history
   */
  getTrades: async (params?: TradesQueryParams): Promise<PaginatedResponse<Fill>> => {
    const response = await apiClient.get<PaginatedResponse<Fill>>('/trades', { params });
    return response.data;
  },

  /**
   * Get trade summary statistics
   */
  getSummary: async (): Promise<TradesSummary> => {
    const response = await apiClient.get<ApiResponse<TradesSummary>>('/trades/summary');
    return response.data.data!;
  },

  /**
   * Get specific trade by ID
   */
  getTradeById: async (id: number): Promise<FillWithDetails> => {
    const response = await apiClient.get<ApiResponse<FillWithDetails>>(`/trades/${id}`);
    return response.data.data!;
  },

  /**
   * Get all realizations
   */
  getRealizations: async (): Promise<Realization[]> => {
    const response = await apiClient.get<ApiResponse<Realization[]>>('/trades/realizations/all');
    return response.data.data!;
  },

  /**
   * Get recent trades
   */
  getRecent: async (limit = 10): Promise<Fill[]> => {
    const response = await apiClient.get<ApiResponse<Fill[]>>('/trades/recent/latest', { params: { limit } });
    return response.data.data!;
  },

  /**
   * Get historical wallet transactions (SOL/USDC swaps from blockchain)
   * These are all past transactions, not just those made by the bot
   */
  getWalletHistory: async (params?: { limit?: number; type?: 'buy' | 'sell' }): Promise<any[]> => {
    const response = await apiClient.get<ApiResponse<any[]>>('/trades/history/wallet', { params });
    return response.data.data!;
  },
};

// ============================================================================
// Configuration API
// ============================================================================

export const configAPI = {
  /**
   * Get full configuration
   */
  getConfig: async (): Promise<SystemConfig> => {
    const response = await apiClient.get<ApiResponse<SystemConfig>>('/config');
    return response.data.data!;
  },

  /**
   * Get specific config section
   */
  getSection: async <K extends keyof SystemConfig>(section: K): Promise<SystemConfig[K]> => {
    const response = await apiClient.get<ApiResponse<SystemConfig[K]>>(`/config/${section}`);
    return response.data.data!;
  },

  /**
   * Update configuration
   */
  updateConfig: async (request: ConfigUpdateRequest): Promise<SystemConfig> => {
    const response = await apiClient.put<ApiResponse<SystemConfig>>('/config', request);
    return response.data.data!;
  },

  /**
   * Update specific config section
   */
  updateSection: async <K extends keyof SystemConfig>(
    section: K,
    data: Partial<SystemConfig[K]>,
    reason?: string
  ): Promise<SystemConfig[K]> => {
    const response = await apiClient.put<ApiResponse<SystemConfig[K]>>(`/config/${section}`, {
      config: data,
      reason,
    });
    return response.data.data!;
  },

  /**
   * Reload configuration from disk
   */
  reload: async (): Promise<SystemConfig> => {
    const response = await apiClient.post<ApiResponse<SystemConfig>>('/config/reload');
    return response.data.data!;
  },
};

// ============================================================================
// Control API
// ============================================================================

export const controlAPI = {
  /**
   * Start trading (main action to begin trading).
   * acknowledge_halt clears a latched safety halt (the API answers 409 with
   * halt_reason until the operator explicitly acknowledges it).
   */
  startTrading: async (request?: {
    reason?: string;
    acknowledge_halt?: boolean;
  }): Promise<ControlStatus> => {
    const response = await apiClient.post<ApiResponse<ControlStatus>>('/control/start-trading', request);
    return response.data.data!;
  },

  /**
   * Pause trading
   */
  pause: async (request: PauseRequest): Promise<ControlStatus> => {
    const response = await apiClient.post<ApiResponse<ControlStatus>>('/control/pause', request);
    return response.data.data!;
  },

  /**
   * Resume trading
   */
  resume: async (request: ResumeRequest): Promise<ControlStatus> => {
    const response = await apiClient.post<ApiResponse<ControlStatus>>('/control/resume', request);
    return response.data.data!;
  },

  /**
   * Stop and exit all positions
   */
  stop: async (request: StopRequest): Promise<ControlStatus> => {
    const response = await apiClient.post<ApiResponse<ControlStatus>>('/control/stop', request);
    return response.data.data!;
  },

  /**
   * Set position target
   */
  setTarget: async (request: SetTargetRequest): Promise<ControlStatus> => {
    const response = await apiClient.post<ApiResponse<ControlStatus>>('/control/set-target', request);
    return response.data.data!;
  },

  /**
   * Get control status
   */
  getStatus: async (): Promise<ControlStatus> => {
    const response = await apiClient.get<ApiResponse<ControlStatus>>('/control/status');
    return response.data.data!;
  },
};

// ============================================================================
// State API
// ============================================================================

export const stateAPI = {
  /**
   * Get full system state
   */
  getState: async (): Promise<SystemState> => {
    const response = await apiClient.get<ApiResponse<SystemState>>('/state');
    return response.data.data!;
  },

  /**
   * Get health status
   */
  getHealth: async (): Promise<HealthStatus> => {
    const response = await apiClient.get<ApiResponse<HealthStatus>>('/state/health');
    return response.data.data!;
  },

  /**
   * Get algorithm execution history
   */
  getAlgorithmHistory: async (limit = 100): Promise<AlgorithmExecution[]> => {
    const response = await apiClient.get<ApiResponse<AlgorithmExecution[]>>('/state/algorithm', { params: { limit } });
    return response.data.data!;
  },

  /**
   * Get latest algorithm execution
   */
  getLatestAlgorithmExecution: async (): Promise<AlgorithmExecution | null> => {
    const response = await apiClient.get<ApiResponse<AlgorithmExecution | null>>('/state/algorithm/latest');
    return response.data.data!;
  },

  /**
   * Get system events
   */
  getEvents: async (limit = 100): Promise<SystemEvent[]> => {
    const response = await apiClient.get<ApiResponse<SystemEvent[]>>('/state/events', { params: { limit } });
    return response.data.data!;
  },
};

// ============================================================================
// Wallet API
// ============================================================================

export const walletAPI = {
  /**
   * Get current wallet balances
   */
  getBalance: async (): Promise<WalletBalance> => {
    const response = await apiClient.get<ApiResponse<WalletBalance>>('/wallet/balance');
    return response.data.data!;
  },

  /**
   * Get full wallet information
   */
  getInfo: async (): Promise<WalletInfo> => {
    const response = await apiClient.get<ApiResponse<WalletInfo>>('/wallet/info');
    return response.data.data!;
  },
};

// ============================================================================
// Simulation API
// ============================================================================

export const simulationAPI = {
  /**
   * Get simulation status and balances
   */
  getStatus: async (): Promise<SimulationStatus> => {
    const response = await apiClient.get<SimulationStatus>('/control/simulation/status');
    // Backend returns unwrapped response
    return response.data as SimulationStatus;
  },

  /**
   * Reset simulated wallet balances
   */
  resetBalances: async (request?: ResetBalancesRequest): Promise<ResetBalancesResponse> => {
    const response = await apiClient.post<ResetBalancesResponse>('/control/simulation/reset-balances', request);
    return response.data;
  },

  /**
   * Toggle simulation mode on/off
   */
  toggleMode: async (enabled: boolean): Promise<{ success: boolean; enabled: boolean; message: string; timestamp: number }> => {
    const response = await apiClient.post<{ success: boolean; enabled: boolean; message: string; timestamp: number }>(
      '/control/simulation/toggle',
      { enabled }
    );
    return response.data;
  },

  /**
   * Configure simulation settings
   */
  configure: async (config: {
    initial_sol_balance?: number;
    initial_usdc_balance?: number;
    trade_delay_ms?: number;
    simulate_transaction_failures?: boolean;
    failure_rate_pct?: number;
  }): Promise<{ success: boolean; config: any; timestamp: number }> => {
    const response = await apiClient.post<{ success: boolean; config: any; timestamp: number }>(
      '/control/simulation/configure',
      config
    );
    return response.data;
  },
};

// ============================================================================
// Settings Profiles API
// ============================================================================

export interface SettingsProfile {
  id: number;
  profile_name: string;
  description?: string;
  config_snapshot: string;
  is_active: number;
  created_at: number;
  updated_at: number;
}

export const settingsProfilesAPI = {
  /**
   * Get all settings profiles
   */
  getAll: async (): Promise<{ success: boolean; profiles: SettingsProfile[]; timestamp: number }> => {
    const response = await apiClient.get<{ success: boolean; profiles: SettingsProfile[]; timestamp: number }>('/control/settings/profiles');
    return response.data;
  },

  /**
   * Get a specific profile by ID
   */
  getById: async (id: number): Promise<{ success: boolean; profile: SettingsProfile; timestamp: number }> => {
    const response = await apiClient.get<{ success: boolean; profile: SettingsProfile; timestamp: number }>(`/control/settings/profiles/${id}`);
    return response.data;
  },

  /**
   * Save current settings as a new profile
   */
  create: async (profile: { profile_name: string; description?: string }): Promise<{ success: boolean; profile_id: number; profile_name: string; timestamp: number }> => {
    const response = await apiClient.post<{ success: boolean; profile_id: number; profile_name: string; timestamp: number }>(
      '/control/settings/profiles',
      profile
    );
    return response.data;
  },

  /**
   * Load a settings profile
   */
  load: async (id: number): Promise<{ success: boolean; profile_id: number; profile_name: string; message: string; timestamp: number }> => {
    const response = await apiClient.post<{ success: boolean; profile_id: number; profile_name: string; message: string; timestamp: number }>(
      `/control/settings/profiles/${id}/load`
    );
    return response.data;
  },

  /**
   * Delete a settings profile
   */
  delete: async (id: number): Promise<{ success: boolean; message: string; timestamp: number }> => {
    const response = await apiClient.delete<{ success: boolean; message: string; timestamp: number }>(`/control/settings/profiles/${id}`);
    return response.data;
  },
};

// ============================================================================
// Infrastructure Settings API (credentials: RPC/Helius, Jupiter, wallet, Discord)
//
// Mutations use validateStatus:true-through so a 400 body (a rejected probe)
// arrives as data instead of a thrown error — callers branch on `success`.
// ============================================================================

const passThrough = { validateStatus: () => true } as const;

export interface RpcSettingsUpdate {
  primaryEndpoint?: string;
  heliusApiKey?: string;
  fallbackEndpoints?: string[];
  commitment?: 'processed' | 'confirmed' | 'finalized';
  force?: boolean;
}
export interface JupiterSettingsUpdate {
  apiUrl?: string;
  apiKey?: string;
  force?: boolean;
}
export interface WalletSettingsUpdate {
  keypairPath?: string;
  keypairJson?: string;
}
export interface NotificationSettingsUpdate {
  discordEnabled?: boolean;
  discordWebhookUrl?: string;
}

export const infraSettingsAPI = {
  /** Masked snapshot of all infrastructure settings. */
  get: async (): Promise<MaskedSettings> => {
    const response = await apiClient.get<{ success: boolean; data: MaskedSettings }>('/settings');
    return response.data.data;
  },

  /** Dry-run a credential without saving it. */
  test: async (
    section: SettingsTestSection,
    candidate: Record<string, unknown>
  ): Promise<ProbeResult> => {
    const response = await apiClient.post<{ result: ProbeResult }>(
      '/settings/test',
      { section, ...candidate },
      passThrough
    );
    return response.data?.result ?? { ok: false, message: 'No response from server' };
  },

  updateRpc: async (update: RpcSettingsUpdate): Promise<SettingsMutationResponse> => {
    const response = await apiClient.put<SettingsMutationResponse>('/settings/rpc', update, passThrough);
    return response.data;
  },

  updateJupiter: async (update: JupiterSettingsUpdate): Promise<SettingsMutationResponse> => {
    const response = await apiClient.put<SettingsMutationResponse>('/settings/jupiter', update, passThrough);
    return response.data;
  },

  updateWallet: async (update: WalletSettingsUpdate): Promise<SettingsMutationResponse> => {
    const response = await apiClient.put<SettingsMutationResponse>('/settings/wallet', update, passThrough);
    return response.data;
  },

  updateNotifications: async (
    update: NotificationSettingsUpdate
  ): Promise<SettingsMutationResponse> => {
    const response = await apiClient.put<SettingsMutationResponse>(
      '/settings/notifications',
      update,
      passThrough
    );
    return response.data;
  },
};
