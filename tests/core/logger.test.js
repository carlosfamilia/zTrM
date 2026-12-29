/**
 * tests/core/logger.test.js — Unit tests for the logger module.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock Zotero.debug before importing the logger
const mockZoteroDebug = vi.fn();
globalThis.Zotero = {
  debug: mockZoteroDebug,
};

// Import the singleton logger instance
import zTrMLogger from '../../src/core/logger.js';

describe('Logger', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    zTrMLogger.setLevel('info');
    zTrMLogger.clearContext();
  });

  afterEach(() => {
    zTrMLogger.clearContext();
  });

  describe('log levels', () => {
    it('should output debug messages when level is debug', () => {
      zTrMLogger.setLevel('debug');
      zTrMLogger.debug('test debug message');
      expect(mockZoteroDebug).toHaveBeenCalledWith(
        expect.stringContaining('[DEBUG]')
      );
    });

    it('should output info messages', () => {
      zTrMLogger.setLevel('info');
      zTrMLogger.info('test info message');
      expect(mockZoteroDebug).toHaveBeenCalledWith(
        expect.stringContaining('[INFO]')
      );
    });

    it('should output warning messages', () => {
      zTrMLogger.setLevel('info');
      zTrMLogger.warn('test warn message');
      expect(mockZoteroDebug).toHaveBeenCalledWith(
        expect.stringContaining('[WARNING]')
      );
    });

    it('should output error messages', () => {
      zTrMLogger.setLevel('info');
      zTrMLogger.error('test error message');
      expect(mockZoteroDebug).toHaveBeenCalledWith(
        expect.stringContaining('[ERROR]')
      );
    });

    it('should not output debug messages when level is info', () => {
      zTrMLogger.setLevel('info');
      zTrMLogger.debug('test debug message');
      expect(mockZoteroDebug).not.toHaveBeenCalled();
    });

    it('should not output info messages when level is warning', () => {
      zTrMLogger.setLevel('warning');
      zTrMLogger.info('test info message');
      expect(mockZoteroDebug).not.toHaveBeenCalled();
    });

    it('should not output warning messages when level is error', () => {
      zTrMLogger.setLevel('error');
      zTrMLogger.warn('test warn message');
      expect(mockZoteroDebug).not.toHaveBeenCalled();
    });
  });

  describe('context', () => {
    it('should include sync run context in messages', async () => {
      zTrMLogger.setLevel('debug');
      await zTrMLogger.withSyncRun('run-123', async () => {
        zTrMLogger.info('test with sync run');
      });
      
      const call = mockZoteroDebug.mock.calls[0][0];
      expect(call).toContain('run=run-123');
    });

    it('should include operation context in messages', async () => {
      zTrMLogger.setLevel('debug');
      await zTrMLogger.withOperation('op-456', async () => {
        zTrMLogger.info('test with operation');
      });
      
      const call = mockZoteroDebug.mock.calls[0][0];
      expect(call).toContain('op=op-456');
    });

    it('should include document context in messages', () => {
      zTrMLogger.setLevel('debug');
      zTrMLogger.setDocumentContext('doc-789');
      zTrMLogger.info('test with document');
      
      const call = mockZoteroDebug.mock.calls[0][0];
      expect(call).toContain('doc=doc-789');
    });

    it('should clear context after withOperation completes', async () => {
      zTrMLogger.setLevel('debug');
      await zTrMLogger.withOperation('op-123', async () => {
        // Context active inside
      });
      
      // Context cleared after
      mockZoteroDebug.mockClear();
      zTrMLogger.info('after operation');
      
      const call = mockZoteroDebug.mock.calls[0][0];
      expect(call).not.toContain('op=');
    });
  });

  describe('redaction', () => {
    it('should redact API keys from messages', () => {
      zTrMLogger.setLevel('debug');
      const apiKey = 'api_key=abc123def456789012345678901234';
      zTrMLogger.info(`Using key ${apiKey} for auth`);
      
      const call = mockZoteroDebug.mock.calls[0][0];
      expect(call).not.toContain(apiKey);
    });

    it('should redact Bearer tokens', () => {
      zTrMLogger.setLevel('debug');
      const token = 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9';
      zTrMLogger.info(`Auth: ${token}`);
      
      const call = mockZoteroDebug.mock.calls[0][0];
      expect(call).toContain('Bearer [REDACTED]');
      expect(call).not.toContain('eyJhbGci');
    });

    it('should redact X-RM-Token headers', () => {
      zTrMLogger.setLevel('debug');
      const header = 'X-RM-Token abc123def456';
      zTrMLogger.info(header);
      
      const call = mockZoteroDebug.mock.calls[0][0];
      expect(call).toContain('X-RM-Token [REDACTED]');
    });

    it('should redact device tokens in JSON', () => {
      zTrMLogger.setLevel('debug');
      const data = { device_token: 'secrettoken123456789' };
      zTrMLogger.info('Data:', data);
      
      const call = mockZoteroDebug.mock.calls[0][0];
      expect(call).not.toContain('secrettoken123456789');
    });

    it('should redact error messages', () => {
      zTrMLogger.setLevel('debug');
      const err = new Error('ApiKey=abc123def456789012345678901234 failed');
      zTrMLogger.error(err);
      
      const call = mockZoteroDebug.mock.calls[0][0];
      expect(call).not.toContain('abc123def456789012345678901234');
    });
  });

  describe('level management', () => {
    it('should get current level', () => {
      zTrMLogger.setLevel('debug');
      // The internal _level property is not directly accessible, but we can test behavior
    });

    it('should throw on invalid level', () => {
      expect(() => zTrMLogger.setLevel('invalid')).toThrow('Invalid log level');
    });

    it('should default to info level', () => {
      const newLogger = { ...zTrMLogger };
      // Default level is info - debug should be filtered
    });

    it('should accept all valid levels', () => {
      expect(() => zTrMLogger.setLevel('debug')).not.toThrow();
      expect(() => zTrMLogger.setLevel('info')).not.toThrow();
      expect(() => zTrMLogger.setLevel('warning')).not.toThrow();
      expect(() => zTrMLogger.setLevel('error')).not.toThrow();
    });
  });

  describe('withDocument', () => {
    it('should temporarily set document context', () => {
      zTrMLogger.setLevel('debug');
      zTrMLogger.setDocumentContext('doc-original');
      
      zTrMLogger.withDocument('doc-temporary', 'info', 'temp doc message');
      
      const call = mockZoteroDebug.mock.calls[0][0];
      expect(call).toContain('doc=doc-temporary');
      
      // Original context should be restored
      mockZoteroDebug.mockClear();
      zTrMLogger.info('after withDocument');
      
      const call2 = mockZoteroDebug.mock.calls[0][0];
      expect(call2).toContain('doc=doc-original');
    });
  });

  describe('context prefix', () => {
    it('should always include [zTrM] prefix', () => {
      zTrMLogger.setLevel('debug');
      zTrMLogger.info('test message');
      
      const call = mockZoteroDebug.mock.calls[0][0];
      expect(call).toContain('[zTrM]');
    });

    it('should combine multiple contexts', () => {
      zTrMLogger.setLevel('debug');
      zTrMLogger.setSyncRunContext('run-1');
      zTrMLogger.setOperationContext('op-2');
      zTrMLogger.setDocumentContext('doc-3');
      
      zTrMLogger.info('combined context');
      
      const call = mockZoteroDebug.mock.calls[0][0];
      expect(call).toContain('run=run-1');
      expect(call).toContain('op=op-2');
      expect(call).toContain('doc=doc-3');
    });
  });

  describe('sensitive patterns', () => {
    const sensitivePatterns = [
      /api[_-]?key["']?\s*[:=]\s*[0-9a-fA-F]{16,}/i,
      /Bearer\s+[0-9a-zA-Z_\-./+]+=*/,
      /X-RM-Token\s+[0-9a-zA-Z_\-./+]=*/,
    ];

    it('should match each supported sensitive-value format', () => {
      const samples = [
        'test api_key=abc123def456789012345678901234 test',
        'Bearer eyJhbGciOiJIUzI1NiJ9',
        'X-RM-Token abc123',
      ];
      sensitivePatterns.forEach((pattern, index) => {
        expect(pattern.test(samples[index])).toBe(true);
      });
    });

    it('should match Bearer token pattern', () => {
      expect(sensitivePatterns[1].test('Bearer eyJhbGciOiJIUzI1NiJ9')).toBe(true);
    });

    it('should match X-RM-Token pattern', () => {
      expect(sensitivePatterns[2].test('X-RM-Token abc123')).toBe(true);
    });
  });

  it('mirrors redacted messages to the Error Console only in debug mode', () => {
    const logStringMessage = vi.fn();
    vi.stubGlobal('Services', { console: { logStringMessage } });
    try {
      zTrMLogger.info('before');
      zTrMLogger.setLevel('debug');
      zTrMLogger.debug('Bearer secret.token');
      zTrMLogger.setLevel('info');
      zTrMLogger.info('after');
      expect(logStringMessage).toHaveBeenCalledTimes(1);
      expect(logStringMessage).toHaveBeenCalledWith('[zTrM] [DEBUG] Bearer [REDACTED]');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  describe('fallback to console', () => {
    it('should use console when Zotero.debug is unavailable', async () => {
      // Save original
      const origDebug = globalThis.Zotero.debug;
      
      // Remove Zotero.debug
      delete globalThis.Zotero.debug;
      
      const mockConsoleError = vi.fn();
      const origConsoleError = console.error;
      console.error = mockConsoleError;
      
      try {
        zTrMLogger.setLevel('debug');
        zTrMLogger.error('test fallback');
        
        // Should have used console.error as fallback
        expect(mockConsoleError).toHaveBeenCalled();
      } finally {
        // Restore
        globalThis.Zotero.debug = origDebug;
        console.error = origConsoleError;
      }
    });
  });
});
