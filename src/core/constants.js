// src/core/constants.js — Shared constants for zTrM plugin.
// This file must be loaded BEFORE any other module that uses these constants.

/** reMarkable API base URL (sync operations) */
const RM_API_BASE = "https://api.remarkable.com";

/** reMarkable Cloud Sync base URL (sync v3/v4 operations) */
const RM_SYNC_BASE_URL = "https://internal.cloud.remarkable.com";

/** reMarkable registration URL (for OTP code) */
const RM_REGISTRATION_URL = "https://remarkable.com/configure";


/** reMarkable device/desktop connect URL (for pairing code) */
const RM_DEVICE_CONNECT_URL = "https://my.remarkable.com/device/desktop/connect";

/** Default retry settings for API requests */
const DEFAULT_RETRY = { maxRetries: 3, baseDelay: 1000 };

// ===== reMarkable Cloud Authentication Endpoints =====
// These are the actual working endpoints for device/user token exchange.
// Based on old/src/rm-client.js TOKEN_URLS configuration.

/** reMarkable device token endpoints (try in order, first succeeds) */
const RM_DEVICE_TOKEN_URLS = [
  "https://webapp-prod.cloud.remarkable.engineering/token/json/2/device/new",
  "https://webapp-production-dot-remarkable-production.appspot.com/token/json/2/device/new",
  "https://my.remarkable.com/token/json/2/device/new",
];

/** reMarkable user token endpoints (try in order, first succeeds) */
const RM_USER_TOKEN_URLS = [
  "https://webapp-prod.cloud.remarkable.engineering/token/json/2/user/new",
  "https://webapp-production-dot-remarkable-production.appspot.com/token/json/2/user/new",
];

/** reMarkable sync v4 root endpoint */
const RM_SYNC_V4_ROOT = "/sync/v4/root";

/** reMarkable sync v3 files endpoint */
const RM_SYNC_V3_FILES = "/sync/v3/files";

/** reMarkable sync v3 root PUT endpoint */
const RM_SYNC_V3_ROOT_PUT = "/sync/v3/root";

/** reMarkable device registration endpoint */
const RM_DEVICE_REGISTER_URL = "https://my.remarkable.com/device/desktop/connect";

// ===== Gate 2.4: Trusted redirect hosts =====
// Explicit list of HTTPS hosts allowed to receive authorization headers on redirect.
const RM_TRUSTED_API_HOSTS = Object.freeze([
  "webapp-prod.cloud.remarkable.engineering",
  "webapp-production-dot-remarkable-production.appspot.com",
  "my.remarkable.com",
  "remarkable.com",
  "api.remarkable.com",
  "internal.cloud.remarkable.com",
]);

// Object-storage hosts that should NOT receive authorization headers on redirect.
const RM_OBJECT_STORAGE_HOSTS = Object.freeze([
  "storage.cloud.remarkable.com",
  "storage.googleapis.com",
  "d2j974gkg62yop.cloudfront.net",
]);
