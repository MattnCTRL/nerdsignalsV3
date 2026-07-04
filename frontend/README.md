# NerdSignals V3 Frontend

React + TypeScript + Tailwind CSS dashboard for the NerdSignals V3 trading system.

## Features

- **Real-time Dashboard** - Live market data, positions, and performance metrics
- **Trade History** - Paginated trade log with detailed information
- **System Control** - Pause/resume trading, set position targets
- **Configuration Viewer** - View system configuration
- **System Status** - Monitor service health and system state
- **WebSocket Integration** - Real-time updates via WebSocket connection
- **Responsive Design** - Works on desktop, tablet, and mobile

## Tech Stack

- **React 18** - UI framework
- **TypeScript 5** - Type safety
- **Vite 5** - Fast build tool and dev server
- **Tailwind CSS 3** - Utility-first CSS framework
- **TanStack Query** - Server state management and caching
- **Zustand** - Client state management
- **Recharts** - React charting library
- **Axios** - HTTP client
- **React Router** - Client-side routing
- **date-fns** - Date formatting

## Getting Started

### Prerequisites

- Node.js 20+ LTS
- npm 10+
- Backend API server running on `http://localhost:3000` (started via launcher or individually)

### Installation

```bash
# Install dependencies
npm install
```

### Development

```bash
# Start dev server (with hot reload)
npm run dev

# The frontend will be available at:
# http://localhost:5173
```

The dev server includes:
- Hot module replacement (HMR)
- Proxy to backend API (`/api` → `http://localhost:3000`)
- WebSocket proxy (`/ws` → `ws://localhost:3000`)

### Production Build

```bash
# Build for production
npm run build

# Preview production build
npm run preview
```

The production build will be in the `dist/` directory.

## Project Structure

```
frontend/
├── public/
│   └── vite.svg                 # Favicon
├── src/
│   ├── api/
│   │   ├── client.ts           # Axios instance
│   │   └── endpoints.ts        # API endpoint functions
│   ├── components/
│   │   ├── common/             # Reusable components
│   │   │   ├── Badge.tsx
│   │   │   ├── Button.tsx
│   │   │   ├── Card.tsx
│   │   │   ├── ErrorBoundary.tsx
│   │   │   └── Loading.tsx
│   │   ├── dashboard/          # Dashboard components
│   │   │   ├── ControlPanel.tsx
│   │   │   ├── MarketCard.tsx
│   │   │   ├── PerformanceCard.tsx
│   │   │   └── PositionCard.tsx
│   │   ├── charts/             # Chart components
│   │   │   └── PriceChart.tsx
│   │   └── layout/             # Layout components
│   │       ├── Header.tsx
│   │       ├── Sidebar.tsx
│   │       └── Layout.tsx
│   ├── hooks/
│   │   ├── useMarketData.ts    # Market data hooks
│   │   ├── usePositions.ts     # Position data hooks
│   │   ├── useTrades.ts        # Trade data hooks
│   │   ├── useSystemState.ts   # System state hooks
│   │   └── useWebSocket.ts     # WebSocket hook
│   ├── pages/
│   │   ├── Dashboard.tsx       # Main dashboard page
│   │   ├── Trades.tsx          # Trade history page
│   │   ├── Configuration.tsx   # Config viewer page
│   │   └── System.tsx          # System status page
│   ├── stores/
│   │   ├── uiStore.ts          # UI state (modals, sidebar)
│   │   └── wsStore.ts          # WebSocket state
│   ├── types/
│   │   └── api.ts              # TypeScript type definitions
│   ├── utils/
│   │   ├── colors.ts           # Color utilities
│   │   ├── format.ts           # Formatting utilities
│   │   └── validators.ts       # Form validators
│   ├── App.tsx                 # Main app component
│   ├── main.tsx                # Entry point
│   └── index.css               # Global styles
├── index.html                   # HTML template
├── package.json                 # Dependencies
├── tsconfig.json                # TypeScript config
├── vite.config.ts               # Vite config
├── tailwind.config.js           # Tailwind config
└── postcss.config.js            # PostCSS config
```

## Pages

### Dashboard (`/`)
- **Market Card** - Current price, EMA, delta, spread, volatility, RSI
- **Position Card** - Current position, target, open lots, unrealized P&L
- **Performance Card** - Win rate, profit factor, total P&L
- **Control Panel** - Pause/resume/stop controls, set target
- **Price Chart** - Real-time price and EMA chart (Recharts)
- Real-time updates via WebSocket

### Trades (`/trades`)
- Paginated trade history table
- Filterable by buy/sell
- Shows timestamp, side, quantity, price, notional, fees, slippage
- Export capabilities
- Detailed trade information

### Configuration (`/configuration`)
- **Full configuration editor** with multiple tabs:
  - Trading Controls - Start/stop/pause trading
  - Algorithm - Signal weights, transformations, intensity, cascading
  - Strategy - EMA, volatility, RSI, momentum settings
  - Execution - Loop timing, trade sizes, slippage
  - Risk - Position limits, circuit breakers
  - View Code - Raw JSON configuration
- Save/reset with automatic backups
- Real-time validation
- Confirmation dialogs for critical actions

### System (`/system`)
- Overall health status
- Individual service health indicators
- Current system state
- Last algorithm execution details
- Error monitoring and diagnostics
- Performance metrics

## API Integration

The frontend connects to the backend API at `http://localhost:3000/api` with the following endpoints:

### Market Data
- `GET /api/market/latest` - Latest market data
- `GET /api/market/history` - Historical data
- `GET /api/market/quotes` - Recent quotes
- `GET /api/market/ema` - EMA history
- `GET /api/market/volatility` - Volatility history

### Positions
- `GET /api/positions/summary` - Position summary
- `GET /api/positions/lots` - Open lots
- `GET /api/positions/performance` - Performance metrics

### Trades
- `GET /api/trades` - Paginated trade history
- `GET /api/trades/summary` - Trade statistics
- `GET /api/trades/:id` - Specific trade
- `GET /api/trades/realizations/all` - P&L realizations
- `GET /api/trades/recent/latest` - Recent trades

### Control
- `POST /api/control/pause` - Pause trading
- `POST /api/control/resume` - Resume trading
- `POST /api/control/stop` - Stop and exit positions
- `POST /api/control/set-target` - Set position target
- `GET /api/control/status` - Control status

### State
- `GET /api/state` - Full system state
- `GET /api/state/health` - Health check
- `GET /api/state/algorithm` - Algorithm execution history
- `GET /api/state/events` - System events

### Configuration
- `GET /api/config` - Full configuration
- `GET /api/config/:section` - Specific section
- `PUT /api/config` - Update configuration
- `PUT /api/config/:section` - Update section
- `POST /api/config/reload` - Reload from disk

### WebSocket
- `WS /ws` - WebSocket connection for real-time updates

## WebSocket Events

The frontend subscribes to the following WebSocket events:

- `quote_update` - New price quote
- `trade_executed` - Trade filled
- `position_update` - Position changed
- `algorithm_execution` - Algorithm executed
- `state_change` - System state changed
- `health_update` - Service health changed
- `error` - Error occurred

## State Management

### TanStack Query
- Server state caching and synchronization
- Auto-refresh intervals:
  - Market data: 5 seconds
  - Positions: 10 seconds
  - Trades: 30 seconds
  - System state: 5 seconds
- Automatic retries on failure

### Zustand
- Client-side UI state:
  - Sidebar open/closed
  - Modal states
  - Theme preference
- WebSocket state:
  - Connection status
  - Latest data
  - Event counters

## Styling

- **Tailwind CSS** for utility-first styling
- **Responsive breakpoints** for mobile/tablet/desktop
- **Color scheme**:
  - Primary: Blue (#3b82f6)
  - Success: Green (#10b981)
  - Danger: Red (#ef4444)
  - Warning: Yellow (#f59e0b)
  - Info: Blue (#06b6d4)

## Development Tips

### Hot Reload
Vite provides instant hot module replacement. Changes to components will be reflected immediately without full page reload.

### Path Aliases
Use `@/` to import from `src/`:
```typescript
import { Card } from '@/components/common/Card';
import { formatUSD } from '@/utils/format';
import { marketAPI } from '@/api/endpoints';
```

### Type Safety
All components are fully typed with TypeScript. The `@/types/api.ts` file contains all shared types.

### Linting
```bash
npm run lint
```

## Deployment

### Static Hosting
After building, serve the `dist/` directory with any static file server:

```bash
npm run build
# Serve dist/ with nginx, Apache, or any static host
```

### Backend Integration
Configure your backend to serve the frontend:

1. Serve `dist/index.html` for all unmatched routes (SPA routing)
2. Proxy `/api/*` to the API server
3. Proxy `/ws` to the WebSocket server

Example nginx config:
```nginx
server {
    listen 80;
    root /path/to/dist;
    index index.html;

    location / {
        try_files $uri $uri/ /index.html;
    }

    location /api {
        proxy_pass http://localhost:3000;
    }

    location /ws {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}
```

## Troubleshooting

### Port Already in Use
If port 5173 is in use, Vite will automatically try 5174, 5175, etc.

### API Connection Issues
- Ensure the backend API is running on `http://localhost:3000`
- Check the browser console for CORS errors
- Verify the proxy configuration in `vite.config.ts`

### WebSocket Not Connecting
- Check that the WebSocket server is running
- Verify the WebSocket URL in the console
- Check for firewall or proxy issues

### Build Errors
- Run `npm install` to ensure all dependencies are installed
- Check for TypeScript errors: `npm run build`
- Clear cache: `rm -rf node_modules dist` then `npm install`

## Browser Support

- Chrome/Edge 90+
- Firefox 88+
- Safari 14+

## Key Features Implemented

### Real-Time Updates
- WebSocket connection for live market data
- Auto-reconnection on disconnect
- Connection status indicator
- Event-driven architecture

### Configuration Management
- Full CRUD operations on configuration
- Automatic backup creation
- Validation before save
- Rollback capability
- Audit trail for changes

### Safety Features
- Confirmation dialogs for critical actions
- Read-only mode for sensitive sections
- Rate limiting awareness
- Error boundary protection
- Graceful error handling

### Performance
- Efficient re-rendering with React Query
- Optimistic updates
- Stale-while-revalidate caching
- Debounced inputs
- Lazy loading of heavy components

## Development Notes

### State Management Strategy
- **Server State**: TanStack Query handles all API data with intelligent caching
- **Client State**: Zustand for UI state (sidebar, modals, preferences)
- **WebSocket State**: Separate Zustand store for real-time data
- Clear separation of concerns between server and client state

### Component Architecture
- Feature-based organization
- Reusable common components
- Composition over inheritance
- Props drilling avoided with context where needed

### Type Safety
- Full TypeScript coverage
- Shared types with backend via `types/api.ts`
- Zod validation for runtime type checking
- Strict mode enabled

## License

MIT

---

**Built with React 18, TypeScript 5, Vite 5, and Tailwind CSS 3**
**Last Updated**: 2026-01-12
