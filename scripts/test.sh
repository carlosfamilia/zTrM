#!/bin/bash
set -euo pipefail

# Get the project root directory (parent of scripts/)
PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

# Change to project root so all relative paths work
cd "${PROJECT_DIR}"

# Default options
COVERAGE=false
WATCH_MODE=false
FILTER=""
VERBOSE=false

# Parse arguments
while [[ $# -gt 0 ]]; do
  case $1 in
    --coverage|-c)
      COVERAGE=true
      shift
      ;;
    --watch|-w)
      WATCH_MODE=true
      shift
      ;;
    --filter|-f)
      if [[ -z "${2:-}" ]]; then
        echo "ERROR: --filter requires a pattern argument" >&2
        exit 1
      fi
      FILTER="$2"
      shift 2
      ;;
    --verbose|-v)
      VERBOSE=true
      shift
      ;;
    --help|-h)
      echo "Usage: scripts/test.sh [OPTIONS]"
      echo ""
      echo "Options:"
      echo "  -c, --coverage    Run with coverage report"
      echo "  -w, --watch       Run in watch mode (re-run on file changes)"
      echo "  -f, --filter      Run only tests matching this pattern (file or name)"
      echo "  -v, --verbose     Show verbose output"
      echo "  -h, --help        Show this help message"
      echo ""
      echo "Examples:"
      echo "  scripts/test.sh                    # Run all tests"
      echo "  scripts/test.sh --coverage         # Run with coverage report"
      echo "  scripts/test.sh --filter errors    # Run only tests matching 'errors'"
      echo "  scripts/test.sh -w                 # Watch mode"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      echo "Use --help for usage information" >&2
      exit 1
      ;;
  esac
done

# Check that node_modules exist
if [ ! -d "node_modules" ]; then
  echo "ERROR: node_modules not found. Run 'npm install' first." >&2
  exit 1
fi

# Check that vitest is available
if ! command -v npx &> /dev/null; then
  echo "ERROR: npx not found. Is Node.js installed?" >&2
  exit 1
fi

echo "zTrM Test Runner"
echo "================"
echo "Project: ${PROJECT_DIR}"

# Build vitest command
VITEST_CMD="npx vitest run"

if [ "$COVERAGE" = true ]; then
  VITEST_CMD="$VITEST_CMD --coverage"
  echo "Mode:    Full run with coverage"
else
  echo "Mode:    Full run"
fi

if [ "$WATCH_MODE" = true ]; then
  VITEST_CMD="npx vitest"
  echo "Mode:    Watch mode"
fi

if [ -n "$FILTER" ]; then
  VITEST_CMD="$VITEST_CMD --reporter=verbose \"${FILTER}\""
  echo "Filter:  ${FILTER}"
fi

if [ "$VERBOSE" = true ]; then
  VITEST_CMD="$VITEST_CMD --reporter=verbose"
fi

echo ""
echo "Running tests..."
echo "----------------"

# Run vitest with the constructed command
eval $VITEST_CMD