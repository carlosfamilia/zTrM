#!/bin/bash
set -euo pipefail

# Get the project root directory (parent of scripts/)
PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

# Change to project root so all relative paths work
cd "${PROJECT_DIR}"

BUILD_DIR="${PROJECT_DIR}/dist"
EXTENSION_ID="zTrM@carlosfamilia.github.com"
EXTENSION_NAME="zTrM"
GITHUB_REPOSITORY="carlosfamilia/zTrM"
VERSION=$(node -p "JSON.parse(require('fs').readFileSync('manifest.json','utf8')).version")
XPI_FILE="${EXTENSION_NAME}-${VERSION}.xpi"
UPDATE_MANIFEST_FILE="updates.json"
RELEASE_TAG="v${VERSION}"

# Clean and create dist directory
rm -rf "${BUILD_DIR}"
mkdir -p "${BUILD_DIR}"

# Create temporary staging directory
STAGING=$(mktemp -d)
trap 'rm -rf "${STAGING}"' EXIT

echo "Running static syntax checks..."
npm run check:syntax

echo "Running static analysis..."
npm run lint

# Copy root config files (manifest.json, bootstrap.js)
cp "manifest.json" "${STAGING}/"
cp "bootstrap.js" "${STAGING}/"

# Copy chrome.manifest (required for XUL overlay registration)
if [ -f "chrome.manifest" ]; then
  cp "chrome.manifest" "${STAGING}/"
fi

# Note: zTrM.ftl at root was removed because Zotero 9's Fluent loader
# auto-discovers and parses it asynchronously after startup(), causing
# "uncaught exception of undefined" errors. All Fluent localization is in
# chrome/locale/en-US/ztrm.ftl (loaded synchronously via insertFTLIfNeeded)
# and locale/en-US/ztrm.ftl (minimal, context menu l10nID resolution only).

# Copy assets (icons, etc.)
if [ -d "assets" ]; then
  cp -r "assets" "${STAGING}/"
fi

# Copy preferences file (if it exists)
if [ -f "prefs.js" ]; then
  cp "prefs.js" "${STAGING}/"
fi

# Copy all of src/ recursively (preserves directory structure: src/zTrM.js, src/core/*.js, etc.)
if [ -d "src" ]; then
  cp -r "src" "${STAGING}/"
fi

# Copy chrome/ directory (XUL overlay, locale, styles) — Phase 3: Zotero integration
if [ -d "chrome" ]; then
  cp -r "chrome" "${STAGING}/"
fi

# Verify required files exist
MISSING=0
REQUIRED_FILES=("bootstrap.js" "manifest.json" "src/zTrM.js")

# Phase 3: chrome.manifest is required for Zotero integration
if [ ! -f "${STAGING}/chrome.manifest" ]; then
  echo "ERROR: chrome.manifest is required for Zotero integration" >&2
  MISSING=1
fi

# Verify chrome/ content files exist if chrome.manifest is present
if [ -f "${STAGING}/chrome.manifest" ]; then
  if [ ! -d "${STAGING}/chrome/content" ]; then
    echo "ERROR: chrome/content/ directory missing (required by chrome.manifest)" >&2
    MISSING=1
  fi
fi

for f in "${REQUIRED_FILES[@]}"; do
  if [ ! -f "${STAGING}/${f}" ]; then
    echo "ERROR: Required file missing: ${f}" >&2
    MISSING=1
  fi
done

if [ "${MISSING}" -eq 1 ]; then
  echo "ERROR: Build failed - required files are missing" >&2
  exit 1
fi

# Verify all _loadModule() paths in src/zTrM.js resolve to actual files
echo "Verifying module imports..."
MODULE_LOAD_ERRORS=0
MODULE_LOAD_TOTAL=0

# Gate 1.3: Runtime validation — check for ESM syntax and parse errors
echo "Running Gate 1.3 runtime validation..."
node "${PROJECT_DIR}/scripts/validate-runtime.cjs" || {
  echo "ERROR: Runtime validation failed — see errors above" >&2
  exit 1
}

echo "Running release preflight..."
if [ "${ZTRM_RELEASE:-0}" = "1" ]; then
  node "${PROJECT_DIR}/scripts/preflight-release.cjs" --release
else
  node "${PROJECT_DIR}/scripts/preflight-release.cjs"
fi

if [ "${ZTRM_SKIP_TESTS:-0}" != "1" ]; then
  echo "Running unit and contract tests..."
  npm test
  if [ "${ZTRM_RELEASE:-0}" = "1" ]; then
    echo "Running release coverage gate..."
    npm run test:coverage
  fi
fi

# Extract all _loadModule() paths from src/zTrM.js
while IFS= read -r line; do
  # Match patterns like: this._loadModule('src/...') or this._loadModule("src/...")
  module_path=$(echo "${line}" | sed -n "s/.*_loadModule(['\"]\\([^'\"]*\\)['\"].*/\\1/p")
  if [ -n "${module_path}" ]; then
    MODULE_LOAD_TOTAL=$((MODULE_LOAD_TOTAL + 1))
    if [ ! -f "${PROJECT_DIR}/${module_path}" ]; then
      echo "ERROR: Module not found: ${module_path}" >&2
      MODULE_LOAD_ERRORS=$((MODULE_LOAD_ERRORS + 1))
    fi
  fi
done < "${PROJECT_DIR}/src/zTrM.js"

if [ "${MODULE_LOAD_ERRORS}" -gt 0 ]; then
  echo "ERROR: Build failed - ${MODULE_LOAD_ERRORS} of ${MODULE_LOAD_TOTAL} module(s) not found" >&2
  exit 1
fi

echo "  ${MODULE_LOAD_TOTAL} module paths verified."

# Verify no old/ directory is included (should be excluded)
# Verify no forbidden directories/files are included in staging
FORBIDDEN_ITEMS=("tests" "node_modules" ".git" "coverage" "dist")
FORBIDDEN_FOUND=0

for item in "${FORBIDDEN_ITEMS[@]}"; do
  if [ -d "${STAGING}/${item}" ] || [ -f "${STAGING}/${item}" ]; then
    echo "ERROR: Forbidden item found in build staging: ${item}" >&2
    FORBIDDEN_FOUND=$((FORBIDDEN_FOUND + 1))
  fi
done

if [ "${FORBIDDEN_FOUND}" -gt 0 ]; then
  echo "ERROR: Build failed - ${FORBIDDEN_FOUND} forbidden item(s) found in staging" >&2
  exit 1
fi

# Phase 13.2: Extended Packaging Validation
echo "Running Phase 13 packaging validation..."
PACKAGING_ERRORS=0

# Check for .DS_Store files (should not be packaged)
DS_STORE_FILES=$(find "${STAGING}" -name '.DS_Store' 2>/dev/null || true)
if [ -n "${DS_STORE_FILES}" ]; then
  echo "ERROR: .DS_Store files found in staging (should be excluded):" >&2
  echo "${DS_STORE_FILES}" >&2
  PACKAGING_ERRORS=$((PACKAGING_ERRORS + 1))
fi

# Check for temporary files (should not be packaged)
TEMP_PATTERNS=("*~" "*.tmp" "*.swp" "*.*~")
for pattern in "${TEMP_PATTERNS[@]}"; do
  TEMP_FILES=$(find "${STAGING}" -name "${pattern}" 2>/dev/null || true)
  if [ -n "${TEMP_FILES}" ]; then
    echo "WARNING: Temporary files found in staging matching: ${pattern}" >&2
    PACKAGING_ERRORS=$((PACKAGING_ERRORS + 1))
  fi
done

# Check for development credentials (should not be packaged)
CRED_PATTERNS=("*.pem" "*.key" "*.p12" "*.pfx" "*credentials*" "*secrets*")
for pattern in "${CRED_PATTERNS[@]}"; do
  CRED_FILES=$(find "${STAGING}" -name "${pattern}" -type f 2>/dev/null || true)
  if [ -n "${CRED_FILES}" ]; then
    echo "ERROR: Potential credential files found in staging: ${pattern}" >&2
    echo "${CRED_FILES}" >&2
    PACKAGING_ERRORS=$((PACKAGING_ERRORS + 1))
  fi
done

# Check for development configuration files
DEV_CONFIG_FILES=(".env" ".env.local" "dev-config.json" "local-config.json")
for f in "${DEV_CONFIG_FILES[@]}"; do
  if [ -f "${STAGING}/${f}" ]; then
    echo "ERROR: Development configuration file found in staging: ${f}" >&2
    PACKAGING_ERRORS=$((PACKAGING_ERRORS + 1))
  fi
done

# Verify chrome.manifest references valid paths
if [ -f "${STAGING}/chrome.manifest" ]; then
  while IFS= read -r line; do
    # Extract file paths from chrome manifest entries (content, locale, skin references)
    if echo "${line}" | grep -qE "^\s*(content|locale|skin)\s+"; then
      # Extract the file path after the package name
      file_ref=$(echo "${line}" | sed -n 's/.*\(\/[^ ]*\).*/\1/p')
      if [ -n "${file_ref}" ]; then
        # Check if it's a directory reference or file reference
        if echo "${file_ref}" | grep -qE "\.js$|\.xul$|\.xhtml$|\.css$|\.flt$"; then
          if [ ! -f "${STAGING}${file_ref}" ]; then
            echo "ERROR: chrome.manifest references missing file: ${file_ref}" >&2
            PACKAGING_ERRORS=$((PACKAGING_ERRORS + 1))
          fi
        fi
      fi
    fi
  done < "${STAGING}/chrome.manifest"
fi

# Verify manifest.json icon paths are valid
if [ -f "${STAGING}/manifest.json" ]; then
  # Extract icon paths from manifest and verify they exist
  ICON_PATHS=$(grep -oE '"[^\"]*\.(svg|png)"' "${STAGING}/manifest.json" | tr -d '"' || true)
  for icon in ${ICON_PATHS}; do
    if [ ! -f "${STAGING}/${icon}" ]; then
      echo "ERROR: manifest.json references missing icon: ${icon}" >&2
      PACKAGING_ERRORS=$((PACKAGING_ERRORS + 1))
    fi
  done
fi

# Note: zTrM.ftl at root was removed because Zotero 9's Fluent loader
# auto-discovers and parses it asynchronously after startup(), causing errors.

if [ "${PACKAGING_ERRORS}" -gt 0 ]; then
  echo "ERROR: Packaging validation failed - ${PACKAGING_ERRORS} error(s)" >&2
  exit 1
fi

echo "  Packaging validation passed."

# Zip the extension into dist folder
cd "${STAGING}"
find . -name '.DS_Store' -delete 2>/dev/null || true
# Normalize metadata and archive ordering so identical source produces an
# identical XPI across clean builds.
find . -type d -exec chmod 755 {} +
find . -type f -exec chmod 644 {} +
find . -exec touch -t 200001010000 {} +
LC_ALL=C find . -type f -print | LC_ALL=C sort | zip -X -q "${BUILD_DIR}/${XPI_FILE}" -@

# Compute SHA-256 hash
HASH=$(shasum -a 256 "${BUILD_DIR}/${XPI_FILE}" | cut -d' ' -f1)

# Create the stable-channel update manifest. The manifest itself is published
# under the fixed "release" tag; each XPI remains immutable under its version tag.
cat > "${BUILD_DIR}/${UPDATE_MANIFEST_FILE}" <<EOF
{
  "addons": {
    "${EXTENSION_ID}": {
      "updates": [
        {
          "version": "${VERSION}",
          "update_link": "https://github.com/${GITHUB_REPOSITORY}/releases/download/${RELEASE_TAG}/${XPI_FILE}",
          "update_hash": {
            "hash": "sha256:${HASH}",
            "hash_type": "sha256"
          }
        }
      ]
    }
  }
}
EOF

# Verify that the published update manifest names this exact immutable XPI and
# carries its actual SHA-256 digest before any release upload can occur.
node "${PROJECT_DIR}/scripts/verify-release-artifacts.cjs" \
  --xpi "${BUILD_DIR}/${XPI_FILE}" \
  --updates "${BUILD_DIR}/${UPDATE_MANIFEST_FILE}"

# Verify XPI contents after creation
echo "Verifying XPI contents..."
XPI_VERIFICATION_ERRORS=0

# Capture XPI listing once for all checks
XPI_LIST=$(unzip -l "${BUILD_DIR}/${XPI_FILE}" 2>/dev/null | tail -n +4 | grep -v "^---------$" || true)

# Check that required files are present in the XPI
XPI_REQUIRED_FILES=("bootstrap.js" "manifest.json" "src/zTrM.js" "chrome.manifest")

# Phase 3: Verify chrome/ content files in XPI
XPI_REQUIRED_DIRS=("chrome/content/" "chrome/locale/")
for d in "${XPI_REQUIRED_DIRS[@]}"; do
  if ! echo "${XPI_LIST}" | grep -q "${d}"; then
    echo "ERROR: Required directory missing from XPI: ${d}" >&2
    XPI_VERIFICATION_ERRORS=$((XPI_VERIFICATION_ERRORS + 1))
  fi
done

# Phase 7: Verify preferences pane XHTML fragment in XPI
if ! echo "${XPI_LIST}" | grep -q "ztrm-prefs.xhtml"; then
  echo "ERROR: Required preferences pane file missing from XPI: chrome/content/ztrm-prefs.xhtml" >&2
  XPI_VERIFICATION_ERRORS=$((XPI_VERIFICATION_ERRORS + 1))
fi

for f in "${XPI_REQUIRED_FILES[@]}"; do
  if ! echo "${XPI_LIST}" | grep -q "${f}"; then
    echo "ERROR: Required file missing from XPI: ${f}" >&2
    XPI_VERIFICATION_ERRORS=$((XPI_VERIFICATION_ERRORS + 1))
  fi
done

# Check that forbidden files are NOT present in the XPI
XPI_FORBIDDEN_PATTERNS=("tests/" "node_modules/" ".git/")
for pattern in "${XPI_FORBIDDEN_PATTERNS[@]}"; do
  if echo "${XPI_LIST}" | grep -q "${pattern}"; then
    echo "ERROR: Forbidden content found in XPI matching: ${pattern}" >&2
    XPI_VERIFICATION_ERRORS=$((XPI_VERIFICATION_ERRORS + 1))
  fi
done

if [ "${XPI_VERIFICATION_ERRORS}" -gt 0 ]; then
  echo "ERROR: XPI verification failed - ${XPI_VERIFICATION_ERRORS} error(s)" >&2
  exit 1
fi

echo "  XPI verification passed."

echo "Build complete!"
echo "  XPI:     ${BUILD_DIR}/${XPI_FILE}"
echo "  Hash:    sha256:${HASH}"
echo "  Updates: ${BUILD_DIR}/${UPDATE_MANIFEST_FILE}"
