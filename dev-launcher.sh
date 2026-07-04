#!/bin/bash
# Development Launcher for NerdSignals V3
# Starts backend and frontend with auto-reload

set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

echo -e "${BLUE}╔═══════════════════════════════════════════════════════════╗${NC}"
echo -e "${BLUE}║          NerdSignals V3 - Development Launcher          ║${NC}"
echo -e "${BLUE}║              Backend + Frontend Auto-Reload              ║${NC}"
echo -e "${BLUE}╚═══════════════════════════════════════════════════════════╝${NC}"
echo ""

# Create logs directory if it doesn't exist
mkdir -p logs

# Function to cleanup background processes
cleanup() {
    echo ""
    echo -e "${YELLOW}Shutting down all services...${NC}"

    # Kill all background jobs
    jobs -p | xargs -r kill 2>/dev/null || true

    echo -e "${GREEN}All services stopped.${NC}"
    exit 0
}

# Set trap to catch SIGINT (Ctrl+C) and SIGTERM
trap cleanup SIGINT SIGTERM

# Start backend with auto-reload
echo -e "${GREEN}[1/2]${NC} Starting Backend Services (with auto-reload)..."
echo -e "${BLUE}      → API Server will be available at http://localhost:3000${NC}"
echo -e "${BLUE}      → WebSocket at ws://localhost:3000${NC}"
echo -e "${BLUE}      → Logs: logs/backend.log${NC}"
echo ""

npm run launch:dev > logs/backend.log 2>&1 &
BACKEND_PID=$!

# Give backend time to start
echo -e "${YELLOW}      Waiting 5 seconds for backend to initialize...${NC}"
sleep 5

# Check if backend is still running
if ! kill -0 $BACKEND_PID 2>/dev/null; then
    echo -e "${RED}      ✗ Backend failed to start! Check logs/backend.log${NC}"
    tail -20 logs/backend.log
    exit 1
fi

echo -e "${GREEN}      ✓ Backend started (PID: $BACKEND_PID)${NC}"
echo ""

# Start frontend with Vite dev server
echo -e "${GREEN}[2/2]${NC} Starting Frontend Dev Server (with hot reload)..."
echo -e "${BLUE}      → Frontend will be available at http://localhost:5173${NC}"
echo -e "${BLUE}      → Logs: logs/frontend.log${NC}"
echo ""

cd frontend && npm run dev > ../logs/frontend.log 2>&1 &
FRONTEND_PID=$!
cd ..

# Give frontend time to start
echo -e "${YELLOW}      Waiting 3 seconds for frontend to initialize...${NC}"
sleep 3

# Check if frontend is still running
if ! kill -0 $FRONTEND_PID 2>/dev/null; then
    echo -e "${RED}      ✗ Frontend failed to start! Check logs/frontend.log${NC}"
    tail -20 logs/frontend.log
    kill $BACKEND_PID 2>/dev/null || true
    exit 1
fi

echo -e "${GREEN}      ✓ Frontend started (PID: $FRONTEND_PID)${NC}"
echo ""

# Success summary
echo -e "${GREEN}╔═══════════════════════════════════════════════════════════╗${NC}"
echo -e "${GREEN}║                  🚀 ALL SYSTEMS ONLINE 🚀                ║${NC}"
echo -e "${GREEN}╚═══════════════════════════════════════════════════════════╝${NC}"
echo ""
echo -e "${BLUE}Services:${NC}"
echo -e "  ${GREEN}✓${NC} Backend API:     http://localhost:3000"
echo -e "  ${GREEN}✓${NC} Frontend UI:     http://localhost:5173"
echo -e "  ${GREEN}✓${NC} Auto-Reload:     Enabled on both"
echo ""
echo -e "${BLUE}Features:${NC}"
echo -e "  ${GREEN}✓${NC} Error Monitoring: Every 10 seconds"
echo -e "  ${GREEN}✓${NC} Neural Network:   All files visualized"
echo -e "  ${GREEN}✓${NC} Live Updates:     WebSocket connected"
echo ""
echo -e "${BLUE}Logs:${NC}"
echo -e "  Backend:  ${YELLOW}tail -f logs/backend.log${NC}"
echo -e "  Frontend: ${YELLOW}tail -f logs/frontend.log${NC}"
echo ""
echo -e "${BLUE}Monitoring:${NC}"
echo -e "  View live errors at: ${YELLOW}http://localhost:5173/system${NC}"
echo -e "  Error API endpoint:  ${YELLOW}http://localhost:3000/api/errors/summary${NC}"
echo ""
echo -e "${RED}Press Ctrl+C to stop all services${NC}"
echo ""

# Keep script running and show live log output
echo -e "${YELLOW}═══════════════════ LIVE LOGS ═══════════════════${NC}"
echo ""

# Tail both logs with prefixes
tail -f logs/backend.log logs/frontend.log 2>/dev/null | while read line; do
    if [[ $line == ==>* ]]; then
        # Log file header
        if [[ $line == *"backend"* ]]; then
            echo -e "${GREEN}[BACKEND]${NC} ─────────────────────────────────"
        else
            echo -e "${BLUE}[FRONTEND]${NC} ────────────────────────────────"
        fi
    else
        # Log content
        if [[ $line == *"ERROR"* ]] || [[ $line == *"error"* ]]; then
            echo -e "${RED}${line}${NC}"
        elif [[ $line == *"WARN"* ]] || [[ $line == *"warn"* ]]; then
            echo -e "${YELLOW}${line}${NC}"
        else
            echo "$line"
        fi
    fi
done

# Wait for background processes
wait
