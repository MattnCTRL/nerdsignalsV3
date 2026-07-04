# Database Monitor Page

## Overview

The Database Monitor page provides a stunning real-time visualization of all database tables and operations in the NerdSignals V3 trading system. It displays live data writes, updates, and deletes with beautiful animations and detailed statistics.

## Features

### 🎨 Visual Design
- **Animated Table Containers**: Each database table is represented by a card with:
  - Table-specific emoji icons for quick identification
  - Row count statistics
  - Real-time operation indicators (INSERT/UPDATE/DELETE)
  - Recent entries preview
  - Activity status indicator

- **Color-Coded Operations**:
  - 🟢 INSERT: Green pulsing animation
  - 🔵 UPDATE: Blue pulsing animation
  - 🔴 DELETE: Red pulsing animation

- **Operation History Timeline**: Shows the last 5 operations for each table with animated transitions

### 📊 Statistics Dashboard
- **Total Tables**: Count of all monitored database tables
- **Total Rows**: Aggregate count across all tables
- **Operations Counter**: Real-time count of database operations in the current session

### 🔍 Category Filtering
Filter tables by category:
- **All Tables**: View all 12 database tables
- **Market Data**: quotes, ema_history, volatility_history, rsi_history, px_stats
- **Trading**: fills, lots, realizations
- **Algorithm**: algorithm_executions
- **System**: events, config_history, metrics

### ⚡ Real-Time Updates
- WebSocket connection for instant notification of database changes
- Connection status indicator (Connected/Disconnected)
- Smooth animations when new data arrives
- Automatic refresh of table statistics every 5 seconds

## Monitored Tables

### Market Data Tables
- **quotes** 💱: Real-time price data from Jupiter
- **ema_history** 📊: Exponential Moving Average calculations
- **volatility_history** 📈: Volatility (σ) measurements
- **rsi_history** 📉: Relative Strength Index values
- **px_stats** 📊: Price statistics from DNS pricing

### Trading Tables
- **fills** ✅: Executed trades and transactions
- **lots** 📦: Position tracking by lot
- **realizations** 💰: Closed positions and P&L

### Algorithm Tables
- **algorithm_executions** 🤖: Algorithm execution history and decisions

### System Tables
- **events** 📝: System event log
- **config_history** ⚙️: Configuration change tracking
- **metrics** 📊: System performance metrics

## Technical Architecture

### Backend Components

#### 1. Database Monitor Service (`src/api/database-monitor.ts`)
- Polls database every 500ms for changes
- Tracks row counts for each table
- Detects INSERT, UPDATE, and DELETE operations
- Broadcasts changes via WebSocket

#### 2. Database API Routes (`src/api/routes/database.ts`)
- `GET /api/database/tables` - Get row count statistics for all tables
- `GET /api/database/schema/:table` - Get schema information for a specific table
- `GET /api/database/tables/:table/recent` - Get recent rows from a table

#### 3. WebSocket Integration (`src/api/websocket.ts`)
- New `broadcastDatabaseOperation()` function
- Event type: `database_operation`
- Payload includes table name, operation type, and row data

### Frontend Components

#### 1. Database Page (`frontend/src/pages/Database.tsx`)
- Main page component with state management
- WebSocket connection for real-time updates
- Category filtering logic
- Statistics aggregation

#### 2. TableContainer Component (`frontend/src/components/database/TableContainer.tsx`)
- Individual table visualization
- Pulse animations on data changes
- Recent entries preview
- Operation history timeline
- Activity indicator

## Setup & Installation

### 1. Install Dependencies
```bash
cd frontend
npm install
```

This will install the required `framer-motion` package for animations.

### 2. Start the Backend
```bash
npm run dev
```

The database monitor will automatically start when the API server starts.

### 3. Start the Frontend
```bash
cd frontend
npm run dev
```

### 4. Access the Page
Navigate to `http://localhost:5173/database` in your browser.

## Usage

### Viewing Real-Time Operations
1. Navigate to the Database page from the sidebar
2. Watch as database operations appear in real-time
3. Look for the pulsing effect when new data is written
4. Check the operation history timeline below each table

### Filtering Tables
- Click on category buttons to filter by Market Data, Trading, Algorithm, or System
- Click "All Tables" to show all tables

### Inspecting Data
- Each table shows up to 5 most recent entries
- Entries display the first 6 columns of data
- Scroll within each table container to see more entries

### Monitoring Activity
- Green dot = Active (recent operations)
- Gray dot = Idle (no recent operations)
- Connection status indicator in the top-right corner

## Performance Considerations

- Database monitoring polls every 500ms (configurable)
- Table statistics refresh every 5 seconds on the frontend
- WebSocket messages are broadcasted only when changes occur
- Each table container displays maximum 5 recent entries
- Operation history limited to last 5 operations per table

## Customization

### Adjusting Monitor Frequency
In `src/api/server.ts`:
```typescript
startDatabaseMonitor(500); // Change from 500ms to desired interval
```

### Adding More Tables
In `src/api/database-monitor.ts`:
```typescript
const TABLES_TO_MONITOR = [
  'quotes',
  'your_new_table', // Add here
  // ...
];
```

In `frontend/src/pages/Database.tsx`:
```typescript
const TABLES_TO_DISPLAY = [
  'quotes',
  'your_new_table', // Add here
  // ...
];
```

### Custom Table Icons
In `frontend/src/components/database/TableContainer.tsx`:
```typescript
const getTableIcon = (name: string) => {
  if (name.includes('your_table')) return '🎯'; // Add custom icon
  // ...
};
```

## Troubleshooting

### WebSocket Not Connecting
- Check that the API server is running on port 3001
- Verify WebSocket endpoint at `ws://localhost:3001/ws`
- Check browser console for connection errors

### Tables Not Updating
- Verify database monitor is running (check server logs)
- Ensure tables exist in the database
- Check that operations are actually occurring

### Missing Data
- Table shows "No data yet" if no rows exist
- Recent entries may be empty if table is brand new
- Check API endpoint: `GET /api/database/tables/{table}/recent`

## Future Enhancements

Potential improvements for the Database page:
- Query builder interface
- Table schema visualization
- Database statistics and performance metrics
- Export data to CSV/JSON
- Filter and search within tables
- Detailed row inspection modal
- Write operation simulation/testing
- Database backup and restore UI
