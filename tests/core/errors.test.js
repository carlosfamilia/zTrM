/**
 * tests/core/errors.test.js — Unit tests for the errors module.
 */

import { describe, it, expect } from 'vitest';
import {
  ZTrMError,
  AuthError,
  RegistrationError,
  ApiError,
  ApiChangedError,
  NetworkError,
  ValidationError,
  ConversionError,
  StorageError,
  ConflictError,
  TransactionError,
  CancellationError,
} from '../../src/core/errors.js';

describe('ZTrMError', () => {
  it('should create error with code and message', () => {
    const err = new ZTrMError('TEST_CODE', 'test error');
    expect(err.name).toBe('ZTrMError');
    expect(err.message).toBe('test error');
    expect(err.code).toBe('TEST_CODE');
  });

  it('should set diagnostic to message by default', () => {
    const err = new ZTrMError('TEST_CODE', 'test error');
    expect(err.diagnostic).toBe('test error');
  });

  it('should accept custom diagnostic', () => {
    const err = new ZTrMError('TEST_CODE', 'user message', { diagnostic: 'debug details' });
    expect(err.diagnostic).toBe('debug details');
  });

  it('should include cause', () => {
    const cause = new Error('root cause');
    const err = new ZTrMError('TEST_CODE', 'wrapper error', { cause });
    expect(err.cause).toBe(cause);
  });

  it('should include details', () => {
    const err = new ZTrMError('TEST_CODE', 'test error', { details: { key: 'value' } });
    expect(err.details).toEqual({ key: 'value' });
  });

  it('should preserve stack trace', () => {
    const err = new ZTrMError('TEST_CODE', 'test error');
    expect(err.stack).toBeDefined();
    expect(typeof err.stack).toBe('string');
  });

  it('should set documentId from details', () => {
    const err = new ZTrMError('TEST_CODE', 'test error', { details: { documentId: 'doc-123' } });
    expect(err.documentId).toBe('doc-123');
  });

  it('should not be retryable by default', () => {
    const err = new ZTrMError('TEST_CODE', 'test error');
    expect(err.retryable).toBe(false);
  });

  it('should be retryable when transient is true', () => {
    const err = new ZTrMError('TEST_CODE', 'test error', { details: { transient: true } });
    expect(err.retryable).toBe(true);
  });

  it('should not be retryable when skipRetry is true', () => {
    const err = new ZTrMError('TEST_CODE', 'test error', { details: { skipRetry: true } });
    expect(err.retryable).toBe(false);
  });

  it('should convert to JSON', () => {
    const err = new ZTrMError('TEST_CODE', 'test error', {
      diagnostic: 'diag',
      details: { key: 'value' },
    });
    const json = err.toJSON();

    expect(json).toHaveProperty('name', 'ZTrMError');
    expect(json).toHaveProperty('code', 'TEST_CODE');
    expect(json).toHaveProperty('message', 'test error');
    expect(json).toHaveProperty('diagnostic', 'diag');
    expect(json).toHaveProperty('details', { key: 'value' });
    expect(json).toHaveProperty('retryable');
    expect(json).toHaveProperty('documentId');
  });

  it('should have null documentId when not set', () => {
    const err = new ZTrMError('TEST_CODE', 'test error');
    const json = err.toJSON();
    expect(json.documentId).toBeNull();
  });
});

describe('AuthError', () => {
  it('should create auth error with correct code', () => {
    const err = new AuthError('auth failed');
    expect(err.name).toBe('AuthError');
    expect(err.code).toBe('AUTH_ERROR');
  });

  it('should not be retryable', () => {
    const err = new AuthError('auth failed');
    expect(err.retryable).toBe(false);
  });

  it('should accept options', () => {
    const cause = new Error('root');
    const err = new AuthError('auth failed', { diagnostic: 'diag', cause });
    expect(err.diagnostic).toBe('diag');
    expect(err.cause).toBe(cause);
  });

  it('should convert to JSON', () => {
    const err = new AuthError('auth failed');
    const json = err.toJSON();
    expect(json.code).toBe('AUTH_ERROR');
  });
});

describe('RegistrationError', () => {
  it('should create registration error with correct code', () => {
    const err = new RegistrationError('registration failed');
    expect(err.name).toBe('RegistrationError');
    expect(err.code).toBe('REGISTRATION_ERROR');
  });

  it('should accept options', () => {
    const err = new RegistrationError('failed', { diagnostic: 'device reg failed' });
    expect(err.diagnostic).toBe('device reg failed');
  });
});

describe('ApiError', () => {
  it('should create API error with correct code', () => {
    const err = new ApiError('API call failed');
    expect(err.name).toBe('ApiError');
    expect(err.code).toBe('API_ERROR');
  });

  it('should be retryable on 429', () => {
    const err = new ApiError('rate limited', { details: { status: 429 } });
    expect(err.retryable).toBe(true);
  });

  it('should be retryable on 500', () => {
    const err = new ApiError('server error', { details: { status: 500 } });
    expect(err.retryable).toBe(true);
  });

  it('should be retryable on 503', () => {
    const err = new ApiError('service unavailable', { details: { status: 503 } });
    expect(err.retryable).toBe(true);
  });

  it('should not be retryable on 400', () => {
    const err = new ApiError('bad request', { details: { status: 400 } });
    expect(err.retryable).toBe(false);
  });

  it('should not be retryable on 404', () => {
    const err = new ApiError('not found', { details: { status: 404 } });
    expect(err.retryable).toBe(false);
  });

  it('should not be retryable without status', () => {
    const err = new ApiError('unknown error');
    expect(err.retryable).toBe(false);
  });

  it('should accept options', () => {
    const cause = new Error('root');
    const err = new ApiError('failed', { diagnostic: 'api diag', cause, details: { status: 500 } });
    expect(err.diagnostic).toBe('api diag');
    expect(err.cause).toBe(cause);
    expect(err.details.status).toBe(500);
  });
});

describe('ApiChangedError', () => {
  it('should create API changed error with correct code', () => {
    const err = new ApiChangedError('API incompatible');
    expect(err.name).toBe('ApiChangedError');
    expect(err.code).toBe('API_CHANGED_ERROR');
  });

  it('should not be retryable', () => {
    const err = new ApiChangedError('API incompatible');
    expect(err.retryable).toBe(false);
  });

  it('should accept options', () => {
    const err = new ApiChangedError('changed', { diagnostic: 'new API detected' });
    expect(err.diagnostic).toBe('new API detected');
  });
});

describe('NetworkError', () => {
  it('should create network error with correct code', () => {
    const err = new NetworkError('connection failed');
    expect(err.name).toBe('NetworkError');
    expect(err.code).toBe('NETWORK_ERROR');
  });

  it('should be retryable', () => {
    const err = new NetworkError('connection failed');
    expect(err.retryable).toBe(true);
  });

  it('should accept options', () => {
    const cause = new Error('socket hang up');
    const err = new NetworkError('timeout', { cause });
    expect(err.cause).toBe(cause);
  });
});

describe('ValidationError', () => {
  it('should create validation error with correct code', () => {
    const err = new ValidationError('invalid input');
    expect(err.name).toBe('ValidationError');
    expect(err.code).toBe('VALIDATION_ERROR');
  });

  it('should not be retryable', () => {
    const err = new ValidationError('invalid input');
    expect(err.retryable).toBe(false);
  });

  it('should accept options', () => {
    const err = new ValidationError('bad email', { details: { field: 'email' } });
    expect(err.details.field).toBe('email');
  });
});

describe('ConversionError', () => {
  it('should create conversion error with correct code', () => {
    const err = new ConversionError('PDF generation failed');
    expect(err.name).toBe('ConversionError');
    expect(err.code).toBe('CONVERSION_ERROR');
  });

  it('should not be retryable', () => {
    const err = new ConversionError('PDF generation failed');
    expect(err.retryable).toBe(false);
  });

  it('should accept options', () => {
    const err = new ConversionError('failed', { details: { format: 'pdf' } });
    expect(err.details.format).toBe('pdf');
  });
});

describe('StorageError', () => {
  it('should create storage error with correct code', () => {
    const err = new StorageError('write failed');
    expect(err.name).toBe('StorageError');
    expect(err.code).toBe('STORAGE_ERROR');
  });

  it('should accept options', () => {
    const err = new StorageError('read failed', { details: { path: '/data/sync.json' } });
    expect(err.details.path).toBe('/data/sync.json');
  });
});

describe('ConflictError', () => {
  it('should create conflict error with correct code', () => {
    const err = new ConflictError('conflict detected');
    expect(err.name).toBe('ConflictError');
    expect(err.code).toBe('CONFLICT_ERROR');
  });

  it('should accept options', () => {
    const err = new ConflictError('conflict', { details: { documentId: 'doc-123' } });
    expect(err.documentId).toBe('doc-123');
  });
});

describe('TransactionError', () => {
  it('should create transaction error with correct code', () => {
    const err = new TransactionError('transaction failed');
    expect(err.name).toBe('TransactionError');
    expect(err.code).toBe('TRANSACTION_ERROR');
  });

  it('should accept options', () => {
    const err = new TransactionError('rollback', { details: { operation: 'sync' } });
    expect(err.details.operation).toBe('sync');
  });
});

describe('CancellationError', () => {
  it('should create cancellation error with correct code', () => {
    const err = new CancellationError('user cancelled');
    expect(err.name).toBe('CancellationError');
    expect(err.code).toBe('CANCELLATION_ERROR');
  });

  it('should not be retryable', () => {
    const err = new CancellationError('user cancelled');
    expect(err.retryable).toBe(false);
  });

  it('should accept options', () => {
    const cause = new Error('timeout');
    const err = new CancellationError('timed out', { cause });
    expect(err.cause).toBe(cause);
  });
});

describe('Error hierarchy', () => {
  it('should extend Error', () => {
    const err = new ZTrMError('CODE', 'msg');
    expect(err).toBeInstanceOf(Error);
  });

  it('should extend ZTrMError', () => {
    const authErr = new AuthError('msg');
    expect(authErr).toBeInstanceOf(ZTrMError);

    const apiErr = new ApiError('msg');
    expect(apiErr).toBeInstanceOf(ZTrMError);

    const netErr = new NetworkError('msg');
    expect(netErr).toBeInstanceOf(ZTrMError);
  });

  it('should have correct prototype chain', () => {
    const err = new AuthError('msg');
    expect(err.constructor.name).toBe('AuthError');
  });
});

describe('JSON serialization safety', () => {
  it('should not include cause in JSON', () => {
    const cause = new Error('secret root');
    const err = new ZTrMError('CODE', 'msg', { cause });
    const json = err.toJSON();

    expect(json).not.toHaveProperty('cause');
  });

  it('should serialize all standard fields', () => {
    const err = new ApiError('msg', {
      diagnostic: 'diag',
      details: { status: 500, transient: true },
    });
    const json = err.toJSON();

    expect(json).toMatchObject({
      name: 'ApiError',
      code: 'API_ERROR',
      message: 'msg',
      diagnostic: 'diag',
      details: { status: 500, transient: true },
    });
  });
});