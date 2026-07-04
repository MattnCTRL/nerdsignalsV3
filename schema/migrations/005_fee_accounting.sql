-- Migration 005: Lamport-level fee accounting for reconciliation
-- Created: 2026-07-03 (live execution rebuild)
-- Purpose: Track exact on-chain fee burn so wallet reconciliation can be
--          fee-aware. fills gains fee_lamports (meta.fee) and tip_lamports
--          (Jito tip); fills.fee stays USD. pending_transactions gains
--          fee_lamports so landed-but-failed transactions (resolution
--          'failed') keep their fee burn countable — they never produce a
--          fills row.

ALTER TABLE fills ADD COLUMN fee_lamports INTEGER;
ALTER TABLE fills ADD COLUMN tip_lamports INTEGER;
ALTER TABLE pending_transactions ADD COLUMN fee_lamports INTEGER;
