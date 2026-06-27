#!/bin/bash

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

echo "Starting Network Meeting Assistant..."

if [ ! -d node_modules ]; then
  echo "Installing dependencies..."
  npm install
fi

echo "Launching application..."
npm run dev
