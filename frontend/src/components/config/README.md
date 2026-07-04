# Trading Configuration UI

Comprehensive configuration management system for the NerdSignals V3 trading bot. This is a complete, production-ready configuration interface with full CRUD operations, validation, and safety features.

## Overview

This module provides a user-friendly interface for managing all aspects of the trading system configuration:

- **Trading Controls**: Start, stop, pause, and resume trading with confirmation dialogs
- **Algorithm Configuration**: Signal weights, transformations, intensity, and cascading parameters
- **Strategy Configuration**: EMA, volatility, RSI, and momentum settings
- **Execution Configuration**: Loop timing, trade sizes, slippage, priority fees, and confirmation settings
- **Risk Management**: Position limits, circuit breakers, and emergency stop loss
- **Code Viewer**: View and copy raw configuration JSON file

**Status**: ✅ Complete and production-ready (January 12, 2026)

## Components

### TradingConfigEditor
Main component that orchestrates the entire configuration UI with tabbed interface.

**Features:**
- Tabbed navigation between different config sections
- Unsaved changes tracking
- Save/Reset functionality with confirmation
- Automatic backup creation on save
- Error handling and display
- Real-time validation

**Usage:**
```tsx
import { TradingConfigEditor } from '@/components/config/TradingConfigEditor';

function ConfigPage() {
  return <TradingConfigEditor />;
}
```

### TradingControls
Provides safe controls for managing trading system state.

**Features:**
- View current system status and position
- Pause/Resume trading with confirmation
- Emergency stop (exits all positions)
- Set target position with validation
- Reason tracking for all actions
- Auto-refresh status every 5 seconds

**Safeguards:**
- All actions require confirmation
- Reason field for audit trail
- Position validation (must be >= 0)
- Clear warnings for destructive actions

### CodeViewer
Displays the raw configuration JSON file.

**Features:**
- Syntax-highlighted JSON display
- Copy to clipboard functionality
- Line count display
- File path display
- Refresh capability
- Read-only with helpful warnings

### Section Components

#### AlgorithmConfig
Configure mathematical cascading algorithm parameters:
- Signal weights (mean reversion, RSI, momentum, quality)
- Transformation parameters (volatility normalization, RSI sensitivity, spread penalty)
- Intensity parameters (slope, do-nothing zone)
- Cascading parameters (order rates, flow limits, size calculations)

#### StrategyConfig
Configure trading strategy indicators:
- EMA settings (window, alpha override)
- Volatility tracking (window, min samples)
- RSI indicator (enabled, period)
- Momentum indicator (enabled, window)

#### ExecutionConfig
Configure trade execution:
- Trading loop interval
- Trade size limits (min/max)
- Slippage tolerance
- Priority fees
- Transaction confirmation settings (commitment level, timeout, retries)

#### RiskConfig
Configure risk management (most critical section):
- Position limits (max position, max exposure)
- Emergency stop loss percentage
- Maximum open lots
- Circuit breakers (hourly/daily loss limits, minimum balances)
- Risk assessment calculations

## API Endpoints

The configuration system uses the following backend endpoints:

### GET /api/config
Retrieve current configuration
```json
{
  "success": true,
  "data": { /* full config object */ },
  "timestamp": 1234567890
}
```

### GET /api/config/code
Get raw configuration file contents
```json
{
  "success": true,
  "data": {
    "code": "/* JSON string */",
    "path": "/path/to/config.json"
  },
  "timestamp": 1234567890
}
```

### PUT /api/config
Update configuration section
```json
{
  "section": "algorithm",
  "updates": {
    "signal_weights": {
      "w_mr": 2.0,
      "w_rsi": 0.5
    }
  }
}
```

Response:
```json
{
  "success": true,
  "updated": { /* updated section */ },
  "timestamp": 1234567890
}
```

### Control Endpoints

#### POST /api/control/pause
Pause trading system
```json
{
  "reason": "Market volatility"
}
```

#### POST /api/control/resume
Resume trading system
```json
{
  "reason": "Market stabilized"
}
```

#### POST /api/control/stop
Stop trading and exit all positions
```json
{
  "reason": "End of day"
}
```

#### POST /api/control/set-target
Set position target
```json
{
  "x_target": 5.0,
  "reason": "Adjusting position size"
}
```

#### GET /api/control/status
Get current system status
```json
{
  "success": true,
  "data": {
    "status": "running",
    "position": {
      "x": 3.5,
      "x_target": 5.0,
      "exposure_usdc": 750.0,
      "open_lots": 2
    },
    "last_execution": {
      "timestamp": 1234567890,
      "success": true
    }
  }
}
```

## Safety Features

### Automatic Backups
When configuration is saved via the UI, a timestamped backup is automatically created:
```
config/config.backup.1234567890.json
```

### Validation
All configuration changes are validated using Zod schemas before being saved. Invalid configurations are rejected with detailed error messages.

### Confirmation Dialogs
Destructive actions (pause, stop, target changes) require user confirmation and optional reason.

### Error Logging
All actions and errors are logged to:
- Application logs (via logger)
- Database events table (for audit trail)
- Console (for debugging)

### Circuit Breakers
Risk limits are enforced at multiple levels:
- Position size limits
- Exposure limits
- Loss limits (hourly/daily)
- Balance minimums

## Usage Examples

### Editing Algorithm Parameters
1. Navigate to Configuration page
2. Click "Algorithm" tab
3. Adjust signal weights or other parameters
4. Click "Save Changes" (backup created automatically)
5. Configuration reloaded and applied

### Starting Trading
1. Navigate to Configuration page
2. Click "Trading Controls" tab
3. Review current system status
4. Click "Resume Trading" (if paused)
5. Confirm action with optional reason
6. System begins trading

### Emergency Stop
1. Navigate to Configuration page
2. Click "Trading Controls" tab
3. Click "Stop & Exit All"
4. Confirm action (reads warning carefully)
5. System sets target to 0 and safely exits positions

### Viewing Raw Config
1. Navigate to Configuration page
2. Click "View Code" tab
3. View formatted JSON
4. Copy to clipboard if needed

## Best Practices

### Risk Management
- Always start with conservative limits
- Test changes in development environment first
- Monitor positions actively when testing new settings
- Keep emergency stop loss between 3-10%
- Maintain sufficient SOL balance for fees (min 0.1 SOL)

### Configuration Changes
- Make one change at a time when testing
- Document reasons for changes
- Review backups before making significant changes
- Use version control for config file
- Test in development before production

### Trading Controls
- Always provide reasons for control actions (helps with audit trail)
- Use pause for temporary stops (e.g., during volatile events)
- Use stop for ending trading sessions (safely exits positions)
- Monitor system status regularly
- Understand the difference between pause and stop

### Monitoring
- Check system status regularly
- Review logs for errors
- Monitor position size and exposure
- Watch for circuit breaker triggers
- Keep an eye on balance levels

## Troubleshooting

### Configuration Not Saving
- Check browser console for errors
- Verify API server is running
- Check file permissions on config file
- Review validation errors in UI

### Controls Not Responding
- Check network connectivity
- Verify API server is running
- Check system logs for errors
- Verify system status endpoint is accessible

### Validation Errors
- Review error messages carefully
- Check that values are within acceptable ranges
- Ensure required fields are provided
- Verify data types (numbers vs strings)

## Development

### Adding New Configuration Sections
1. Create new section component in `sections/`
2. Add to `TradingConfigEditor` tabs
3. Update backend config schema if needed
4. Add validation rules
5. Update documentation

### Modifying Form Fields
1. Update section component
2. Test validation
3. Ensure backward compatibility
3. Update documentation

## Security Considerations

- Configuration changes are validated server-side
- Backups prevent accidental data loss
- Audit trail tracks all changes
- No sensitive data (API keys) exposed in UI
- Rate limiting on API endpoints

## Implementation Status

### ✅ Completed Features
- Full configuration editor with tabbed interface
- Trading control panel with confirmation dialogs
- All configuration sections (Algorithm, Strategy, Execution, Risk)
- Code viewer with syntax highlighting
- Automatic backup creation on save
- Real-time validation with Zod schemas
- Unsaved changes tracking
- Error handling and user feedback
- Responsive design for all screen sizes
- Integration with backend API

### 🔄 Future Enhancements

Potential improvements for future versions:
- Configuration diff viewer (show changes before save)
- One-click rollback to previous backup
- Configuration templates/presets for common strategies
- Real-time validation feedback as you type
- Advanced search/filter for configuration history
- Configuration history timeline with visual diff
- Multi-user support with role-based permissions
- Configuration versioning and tags
- Import/export configuration profiles

## Architecture

### Component Hierarchy
```
TradingConfigEditor (Main Container)
├── TradingControls
│   ├── Status Display
│   ├── Position Information
│   └── Control Buttons (Pause/Resume/Stop/Target)
├── AlgorithmConfig
│   ├── Signal Weights Section
│   ├── Transformation Parameters
│   ├── Intensity Settings
│   └── Cascading Configuration
├── StrategyConfig
│   ├── EMA Settings
│   ├── Volatility Settings
│   ├── RSI Configuration
│   └── Momentum Configuration
├── ExecutionConfig
│   ├── Trading Loop Settings
│   ├── Trade Size Limits
│   ├── Slippage Configuration
│   └── Transaction Settings
├── RiskConfig
│   ├── Position Limits
│   ├── Emergency Stop Loss
│   ├── Circuit Breakers
│   └── Balance Requirements
└── CodeViewer
    ├── JSON Display
    └── Copy Functionality
```

### State Management
- **TanStack Query**: Server state and API calls
- **Local State**: Form values and unsaved changes
- **Optimistic Updates**: Immediate UI feedback
- **Invalidation**: Refresh data after mutations

### API Integration
All configuration operations go through the backend API:
- `GET /api/config` - Fetch configuration
- `PUT /api/config` - Update configuration section
- `POST /api/config/reload` - Reload from disk
- `GET /api/config/code` - Get raw JSON
- Control endpoints for trading operations

## Last Updated

**Date**: January 12, 2026
**Version**: 3.0.0
**Status**: Production Ready
