/**
 * Wallet Routes
 * Endpoints for wallet balances and information
 */

import { Router, type Request, type Response } from 'express';
import { getState } from '../../lib/state-manager.js';
import { getLogger } from '../../lib/logger.js';
import type { ApiResponse } from '../../types/api.js';

const logger = getLogger('api:wallet');

export interface WalletBalanceResponse {
  sol: number;
  usdc: number;
  totalValueUSD: number;
  lastUpdate: number;
}

export interface WalletInfoResponse {
  publicKey: string;
  balances: {
    sol: number;
    usdc: number;
  };
  totalValueUSD: number;
  lastUpdate: number;
}

export function createWalletRouter(): Router {
  const router = Router();

  /**
   * GET /api/wallet/balance
   * Get current wallet balances
   */
  router.get('/balance', (_req: Request, res: Response): void => {
    try {
      const state = getState();

      // Get current price for USD calculation
      const currentPrice = state.market.last_price || 0;
      const solBalance = state.balances.sol || 0;
      const usdcBalance = state.balances.usdc || 0;

      // Calculate total value in USD
      const totalValueUSD = (solBalance * currentPrice) + usdcBalance;

      const data: WalletBalanceResponse = {
        sol: solBalance,
        usdc: usdcBalance,
        totalValueUSD,
        lastUpdate: state.balances.last_updated || Date.now(),
      };

      const response: ApiResponse<WalletBalanceResponse> = {
        success: true,
        data,
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get wallet balance');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve wallet balance',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/wallet/info
   * Get full wallet information including public key
   */
  router.get('/info', (_req: Request, res: Response): void => {
    try {
      const state = getState();

      // Get current price for USD calculation
      const currentPrice = state.market.last_price || 0;
      const solBalance = state.balances.sol || 0;
      const usdcBalance = state.balances.usdc || 0;

      // Calculate total value in USD
      const totalValueUSD = (solBalance * currentPrice) + usdcBalance;

      // Get public key from environment or state (wallet service should set this)
      const publicKey = process.env.WALLET_PUBLIC_KEY || 'N/A';

      const data: WalletInfoResponse = {
        publicKey,
        balances: {
          sol: solBalance,
          usdc: usdcBalance,
        },
        totalValueUSD,
        lastUpdate: state.balances.last_updated || Date.now(),
      };

      const response: ApiResponse<WalletInfoResponse> = {
        success: true,
        data,
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get wallet info');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve wallet information',
        timestamp: Date.now(),
      });
    }
  });

  return router;
}
