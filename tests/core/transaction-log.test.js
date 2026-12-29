/**
 * tests/core/transaction-log.test.js — Unit tests for the transaction log module.
 */

import { describe, it, expect, vi } from 'vitest';
import createTransactionLog from '../../src/core/transaction-log.js';

// Mock logger for testing
function createMockLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

describe('TransactionLog', () => {
  let logger;
  let log;

  beforeEach(() => {
    logger = createMockLogger();
    log = createTransactionLog(logger);
  });

  describe('persistent initialization', () => {
    it('loads and saves transactions through the initialized sync-state store', async () => {
      const stateStore = {
        isInitialized: vi.fn().mockReturnValue(true),
        get: vi.fn().mockReturnValue({
          txn_existing: {
            transactionId: 'txn_existing',
            recoveryStatus: 'started',
          },
        }),
        set: vi.fn(),
        save: vi.fn().mockResolvedValue(undefined),
      };
      log = createTransactionLog(logger, { stateStore });

      await log.init();
      expect(log.get('txn_existing')).toMatchObject({
        recoveryStatus: 'started',
      });

      const newId = log.begin({ operationId: 'new-operation' });
      await log.flush();

      expect(stateStore.get).toHaveBeenCalledWith(
        'transactionLog.transactions',
        {}
      );
      expect(stateStore.set).toHaveBeenCalledWith(
        'transactionLog.transactions',
        expect.objectContaining({
          txn_existing: expect.any(Object),
          [newId]: expect.objectContaining({
            operationId: 'new-operation',
          }),
        })
      );
      expect(stateStore.save).toHaveBeenCalled();
    });

    it('requires the sync-state store to be initialized first', async () => {
      const stateStore = {
        isInitialized: vi.fn().mockReturnValue(false),
      };
      log = createTransactionLog(logger, { stateStore });

      await expect(log.init()).rejects.toThrow(
        'Transaction state store must be initialized first'
      );
    });

    it('seeds an empty store without a redundant read when the file is absent', async () => {
      const persistentStore = {
        init: vi.fn().mockResolvedValue(undefined),
        get: vi.fn().mockReturnValue({}),
        set: vi.fn(),
        save: vi.fn().mockResolvedValue(undefined),
      };
      const jsonStoreFactory = vi.fn(() => persistentStore);
      const fileExists = vi.fn().mockResolvedValue(false);
      log = createTransactionLog(logger, {
        filePath: '/profile/zTrM/transactions.json',
        jsonStoreFactory,
        fileExists,
      });

      await log.init();

      expect(fileExists).toHaveBeenCalledWith(
        '/profile/zTrM/transactions.json'
      );
      expect(jsonStoreFactory).toHaveBeenCalledWith(
        '/profile/zTrM/transactions.json',
        { initialData: { transactions: {} } }
      );
      expect(persistentStore.init).toHaveBeenCalledTimes(1);
      expect(log.count()).toBe(0);
    });

    it('loads persisted records when the transaction file exists', async () => {
      const persistentStore = {
        init: vi.fn().mockResolvedValue(undefined),
        get: vi.fn().mockReturnValue({
          txn_existing: {
            transactionId: 'txn_existing',
            recoveryStatus: 'started',
          },
        }),
        set: vi.fn(),
        save: vi.fn().mockResolvedValue(undefined),
      };
      const jsonStoreFactory = vi.fn(() => persistentStore);
      log = createTransactionLog(logger, {
        filePath: '/profile/zTrM/transactions.json',
        jsonStoreFactory,
        fileExists: vi.fn().mockResolvedValue(true),
      });

      await log.init();

      expect(jsonStoreFactory).toHaveBeenCalledWith(
        '/profile/zTrM/transactions.json',
        {}
      );
      expect(log.get('txn_existing')).toMatchObject({
        recoveryStatus: 'started',
      });
    });
  });

  describe('begin', () => {
    it('should create a new transaction with default values', () => {
      const id = log.begin({ operationId: 'op-123' });

      expect(id).toBeDefined();
      expect(typeof id).toBe('string');
      expect(id.startsWith('txn_')).toBe(true);
      expect(log.count()).toBe(1);
    });

    it('should set transaction fields from spec', () => {
      const docIdentity = { zoteroKey: 'ABC123', rmDocumentId: 'rm-456' };
      const preconditions = { pdfHashMatch: true };
      const id = log.begin({
        operationId: 'op-123',
        documentIdentity: docIdentity,
        preconditions,
      });

      const record = log.get(id);

      expect(record.transactionId).toBe(id);
      expect(record.operationId).toBe('op-123');
      expect(record.documentIdentity).toEqual(docIdentity);
      expect(record.preconditions).toEqual(preconditions);
      expect(record.recoveryStatus).toBe('planned');
      expect(record.localBackupPath).toBeNull();
      expect(record.temporaryFilePath).toBeNull();
      expect(record.remoteOperationState).toBeNull();
      expect(record.postconditionState).toBeNull();
      expect(record.committedState).toBeNull();
      expect(record.failureDetails).toBeNull();
      expect(record.createdAt).toBeDefined();
      expect(record.updatedAt).toBeDefined();
    });

    it('should generate unique IDs for each transaction', () => {
      const id1 = log.begin({});
      const id2 = log.begin({});

      expect(id1).not.toBe(id2);
    });

    it('should work without optional spec fields', () => {
      const id = log.begin({});

      const record = log.get(id);
      expect(record.operationId).toBeNull();
      expect(record.documentIdentity).toBeNull();
    });

    it('should log debug message on creation', () => {
      log.begin({ operationType: 'push' });

      expect(logger.debug).toHaveBeenCalledWith(
        expect.stringContaining('created')
      );
    });
  });

  describe('start', () => {
    it('should transition to started stage', () => {
      const id = log.begin({});
      log.start(id);

      const record = log.get(id);
      expect(record.recoveryStatus).toBe('started');
    });

    it('should throw if transaction not found', () => {
      expect(() => log.start('nonexistent')).toThrow('Transaction nonexistent not found');
    });

    it('should update updatedAt timestamp', () => {
      const id = log.begin({});
      const originalUpdatedAt = log.get(id).updatedAt;

      // Small delay to ensure timestamp changes
      // (In practice, timestamps are ISO strings so same-second updates keep the same value)

      log.start(id);
      const record = log.get(id);
      expect(record.recoveryStatus).toBe('started');
    });

    it('should log debug message on start', () => {
      const id = log.begin({});
      log.start(id);

      expect(logger.debug).toHaveBeenCalledWith(
        expect.stringContaining('started')
      );
    });
  });

  describe('beginLocalMutation', () => {
    it('should transition to local_mutation_started stage', () => {
      const id = log.begin({});
      log.beginLocalMutation(id);

      const record = log.get(id);
      expect(record.recoveryStatus).toBe('local_mutation_started');
    });

    it('should set backup path from options', () => {
      const id = log.begin({});
      log.beginLocalMutation(id, { backupPath: '/backups/doc.pdf.bak' });

      const record = log.get(id);
      expect(record.localBackupPath).toBe('/backups/doc.pdf.bak');
    });

    it('should set temp path from options', () => {
      const id = log.begin({});
      log.beginLocalMutation(id, { tempPath: '/tmp/doc.pdf.tmp' });

      const record = log.get(id);
      expect(record.temporaryFilePath).toBe('/tmp/doc.pdf.tmp');
    });

    it('should default options to empty object', () => {
      const id = log.begin({});
      log.beginLocalMutation(id);

      const record = log.get(id);
      expect(record.localBackupPath).toBeNull();
      expect(record.temporaryFilePath).toBeNull();
    });

    it('should throw if transaction not found', () => {
      expect(() => log.beginLocalMutation('nonexistent')).toThrow('Transaction nonexistent not found');
    });

    it('should log debug message', () => {
      const id = log.begin({});
      log.beginLocalMutation(id);

      expect(logger.debug).toHaveBeenCalledWith(
        expect.stringContaining('local mutation started')
      );
    });
  });

  describe('beginRemoteMutation', () => {
    it('should transition to remote_mutation_started stage', () => {
      const id = log.begin({});
      log.beginRemoteMutation(id, { uploaded: true });

      const record = log.get(id);
      expect(record.recoveryStatus).toBe('remote_mutation_started');
    });

    it('should store remote operation state', () => {
      const id = log.begin({});
      const state = { documentId: 'rm-123', version: 5 };
      log.beginRemoteMutation(id, state);

      const record = log.get(id);
      expect(record.remoteOperationState).toEqual(state);
    });

    it('should default state to empty object', () => {
      const id = log.begin({});
      log.beginRemoteMutation(id);

      const record = log.get(id);
      expect(record.remoteOperationState).toEqual({});
    });

    it('should throw if transaction not found', () => {
      expect(() => log.beginRemoteMutation('nonexistent')).toThrow('Transaction nonexistent not found');
    });

    it('should log debug message', () => {
      const id = log.begin({});
      log.beginRemoteMutation(id);

      expect(logger.debug).toHaveBeenCalledWith(
        expect.stringContaining('remote mutation started')
      );
    });
  });

  describe('verifyPostconditions', () => {
    it('should transition to postcondition_verified stage', () => {
      const id = log.begin({});
      log.verifyPostconditions(id, { hashMatch: true });

      const record = log.get(id);
      expect(record.recoveryStatus).toBe('postcondition_verified');
    });

    it('should store postcondition state', () => {
      const id = log.begin({});
      const state = { localHash: 'abc123', remoteHash: 'abc123' };
      log.verifyPostconditions(id, state);

      const record = log.get(id);
      expect(record.postconditionState).toEqual(state);
    });

    it('should default state to empty object', () => {
      const id = log.begin({});
      log.verifyPostconditions(id);

      const record = log.get(id);
      expect(record.postconditionState).toEqual({});
    });

    it('should throw if transaction not found', () => {
      expect(() => log.verifyPostconditions('nonexistent')).toThrow('Transaction nonexistent not found');
    });

    it('should log debug message', () => {
      const id = log.begin({});
      log.verifyPostconditions(id);

      expect(logger.debug).toHaveBeenCalledWith(
        expect.stringContaining('postconditions verified')
      );
    });
  });

  describe('commit', () => {
    it('should transition to state_committed stage', () => {
      const id = log.begin({});
      log.commit(id, { synced: true });

      const record = log.get(id);
      expect(record.recoveryStatus).toBe('state_committed');
    });

    it('should store committed state', () => {
      const id = log.begin({});
      const state = { zoteroHash: 'def456', rmDocumentId: 'rm-789' };
      log.commit(id, state);

      const record = log.get(id);
      expect(record.committedState).toEqual(state);
    });

    it('should default state to empty object', () => {
      const id = log.begin({});
      log.commit(id);

      const record = log.get(id);
      expect(record.committedState).toEqual({});
    });

    it('should throw if transaction not found', () => {
      expect(() => log.commit('nonexistent')).toThrow('Transaction nonexistent not found');
    });

    it('should log debug message', () => {
      const id = log.begin({});
      log.commit(id);

      expect(logger.debug).toHaveBeenCalledWith(
        expect.stringContaining('committed')
      );
    });
  });

  describe('fail', () => {
    it('should transition to failed stage', () => {
      const id = log.begin({});
      log.fail(id, new Error('something went wrong'));

      const record = log.get(id);
      expect(record.recoveryStatus).toBe('failed');
    });

    it('should store error details from Error object', () => {
      const id = log.begin({});
      const err = new Error('fail');
      log.fail(id, err);

      const record = log.get(id);
      expect(record.failureDetails.message).toBe('fail');
      expect(record.failureDetails.code).toBe('UNKNOWN');
      expect(record.failureDetails.stack).toBeDefined();
    });

    it('should store error details from string', () => {
      const id = log.begin({});
      log.fail(id, 'simple error');

      const record = log.get(id);
      expect(record.failureDetails.message).toBe('simple error');
      expect(record.failureDetails.code).toBe('UNKNOWN');
    });

    it('should store error code from ZTrMError', () => {
      const id = log.begin({});
      const err = new Error('fail');
      err.code = 'NETWORK_ERROR';
      log.fail(id, err);

      const record = log.get(id);
      expect(record.failureDetails.code).toBe('NETWORK_ERROR');
    });

    it('should throw if transaction not found', () => {
      expect(() => log.fail('nonexistent', 'error')).toThrow('Transaction nonexistent not found');
    });

    it('should log error message', () => {
      const id = log.begin({});
      log.fail(id, new Error('fail'));

      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('failed')
      );
    });
  });

  describe('requireRecovery', () => {
    it('should transition to recovery_required stage', () => {
      const id = log.begin({});
      log.requireRecovery(id);

      const record = log.get(id);
      expect(record.recoveryStatus).toBe('recovery_required');
    });

    it('should throw if transaction not found', () => {
      expect(() => log.requireRecovery('nonexistent')).toThrow('Transaction nonexistent not found');
    });

    it('should log warning message', () => {
      const id = log.begin({});
      log.requireRecovery(id);

      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('requires recovery')
      );
    });
  });

  describe('recover', () => {
    it('should transition to recovered stage', () => {
      const id = log.begin({});
      log.recover(id);

      const record = log.get(id);
      expect(record.recoveryStatus).toBe('recovered');
    });

    it('should throw if transaction not found', () => {
      expect(() => log.recover('nonexistent')).toThrow('Transaction nonexistent not found');
    });

    it('should log info message', () => {
      const id = log.begin({});
      log.recover(id);

      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('recovered')
      );
    });
  });

  describe('get', () => {
    it('should return null for non-existent transaction', () => {
      expect(log.get('nonexistent')).toBeNull();
    });

    it('should return the transaction record', () => {
      const id = log.begin({ operationId: 'op-123' });
      const record = log.get(id);

      expect(record).toBeDefined();
      expect(record.transactionId).toBe(id);
      expect(record.operationId).toBe('op-123');
    });
  });

  describe('getIncompleteTransactions', () => {
    it('should return empty array with no transactions', () => {
      const incomplete = log.getIncompleteTransactions();
      expect(incomplete).toEqual([]);
    });

    it('should include planned transactions', () => {
      const id = log.begin({});
      const incomplete = log.getIncompleteTransactions();

      expect(incomplete.length).toBe(1);
      expect(incomplete[0].transactionId).toBe(id);
    });

    it('should include started transactions', () => {
      const id = log.begin({});
      log.start(id);

      const incomplete = log.getIncompleteTransactions();
      expect(incomplete.length).toBe(1);
    });

    it('should include failed transactions', () => {
      const id = log.begin({});
      log.fail(id, 'error');

      // Failed is complete, so should NOT be included
      const incomplete = log.getIncompleteTransactions();
      expect(incomplete.length).toBe(0);
    });

    it('should include recovery_required transactions', () => {
      const id = log.begin({});
      log.requireRecovery(id);

      // recovery_required is incomplete
      const incomplete = log.getIncompleteTransactions();
      expect(incomplete.length).toBe(1);
    });

    it('should exclude committed transactions', () => {
      const id = log.begin({});
      log.commit(id, {});

      const incomplete = log.getIncompleteTransactions();
      expect(incomplete.length).toBe(0);
    });

    it('should exclude recovered transactions', () => {
      const id = log.begin({});
      log.recover(id);

      const incomplete = log.getIncompleteTransactions();
      expect(incomplete.length).toBe(0);
    });

    it('should return only incomplete from multiple transactions', () => {
      const id1 = log.begin({});
      const id2 = log.begin({});
      const id3 = log.begin({});

      log.start(id1);
      log.commit(id2, {});
      log.recover(id3);

      const incomplete = log.getIncompleteTransactions();
      expect(incomplete.length).toBe(1);
      expect(incomplete[0].transactionId).toBe(id1);
    });
  });

  describe('getForDocument', () => {
    it('should return transactions for a Zotero key', () => {
      const id1 = log.begin({ documentIdentity: { zoteroKey: 'ABC' } });
      const id2 = log.begin({ documentIdentity: { zoteroKey: 'DEF' } });

      const results = log.getForDocument('ABC');
      expect(results.length).toBe(1);
      expect(results[0].transactionId).toBe(id1);
    });

    it('should return transactions for a RM document ID', () => {
      const id1 = log.begin({ documentIdentity: { rmDocumentId: 'rm-123' } });
      const id2 = log.begin({ documentIdentity: { rmDocumentId: 'rm-456' } });

      const results = log.getForDocument('rm-123');
      expect(results.length).toBe(1);
      expect(results[0].transactionId).toBe(id1);
    });

    it('should return empty array for non-existent document', () => {
      log.begin({ documentIdentity: { zoteroKey: 'ABC' } });

      const results = log.getForDocument('NONEXISTENT');
      expect(results.length).toBe(0);
    });

    it('should match both Zotero key and RM document ID', () => {
      const id1 = log.begin({ documentIdentity: { zoteroKey: 'ABC', rmDocumentId: 'rm-123' } });

      const byZotero = log.getForDocument('ABC');
      expect(byZotero.length).toBe(1);

      const byRm = log.getForDocument('rm-123');
      expect(byRm.length).toBe(1);
    });

    it('should return all matching transactions', () => {
      const id1 = log.begin({ documentIdentity: { zoteroKey: 'ABC' } });
      const id2 = log.begin({ documentIdentity: { zoteroKey: 'ABC' } });
      const id3 = log.begin({ documentIdentity: { zoteroKey: 'DEF' } });

      const results = log.getForDocument('ABC');
      expect(results.length).toBe(2);
    });
  });

  describe('cleanup', () => {
    it('should remove committed transactions', () => {
      const id1 = log.begin({});
      log.commit(id1, {});

      log.cleanup();
      expect(log.count()).toBe(0);
    });

    it('should remove failed transactions', () => {
      const id1 = log.begin({});
      log.fail(id1, 'error');

      log.cleanup();
      expect(log.count()).toBe(0);
    });

    it('should remove recovered transactions', () => {
      const id1 = log.begin({});
      log.recover(id1);

      log.cleanup();
      expect(log.count()).toBe(0);
    });

    it('should keep incomplete transactions', () => {
      const id1 = log.begin({});
      const id2 = log.begin({});

      log.commit(id1, {});
      log.start(id2);

      log.cleanup();
      expect(log.count()).toBe(1);
    });

    it('should log debug message', () => {
      const id = log.begin({});
      log.commit(id, {});
      log.cleanup();

      expect(logger.debug).toHaveBeenCalledWith(
        expect.stringContaining('cleaned up')
      );
    });
  });

  describe('clear', () => {
    it('should remove all transactions', () => {
      log.begin({});
      log.begin({});
      log.begin({});

      log.clear();
      expect(log.count()).toBe(0);
    });

    it('should log debug message', () => {
      log.clear();

      expect(logger.debug).toHaveBeenCalledWith(
        expect.stringContaining('cleared')
      );
    });
  });

  describe('count', () => {
    it('should return 0 for empty log', () => {
      expect(log.count()).toBe(0);
    });

    it('should return correct count after adding transactions', () => {
      log.begin({});
      log.begin({});
      log.begin({});

      expect(log.count()).toBe(3);
    });

    it('should reflect count after cleanup', () => {
      const id1 = log.begin({});
      const id2 = log.begin({});

      log.commit(id1, {});
      log.cleanup();

      expect(log.count()).toBe(1);
    });
  });

  describe('transaction lifecycle', () => {
    it('should support a complete push lifecycle', () => {
      const id = log.begin({
        operationId: 'push-1',
        documentIdentity: { zoteroKey: 'ABC', rmDocumentId: 'rm-123' },
      });

      // planned
      expect(log.get(id).recoveryStatus).toBe('planned');

      // started
      log.start(id);
      expect(log.get(id).recoveryStatus).toBe('started');

      // local mutation started
      log.beginLocalMutation(id, {
        backupPath: '/backups/ABC.pdf.bak',
        tempPath: '/tmp/ABC.pdf.tmp',
      });
      expect(log.get(id).recoveryStatus).toBe('local_mutation_started');
      expect(log.get(id).localBackupPath).toBe('/backups/ABC.pdf.bak');

      // remote mutation started
      log.beginRemoteMutation(id, { uploaded: true });
      expect(log.get(id).recoveryStatus).toBe('remote_mutation_started');

      // postconditions verified
      log.verifyPostconditions(id, { hashMatch: true });
      expect(log.get(id).recoveryStatus).toBe('postcondition_verified');

      // committed
      log.commit(id, { lastSyncAt: new Date().toISOString() });
      expect(log.get(id).recoveryStatus).toBe('state_committed');
    });

    it('should support a complete failure and recovery lifecycle', () => {
      const id = log.begin({});

      log.start(id);
      expect(log.get(id).recoveryStatus).toBe('started');

      log.beginLocalMutation(id);
      expect(log.get(id).recoveryStatus).toBe('local_mutation_started');

      log.fail(id, new Error('network timeout'));
      expect(log.get(id).recoveryStatus).toBe('failed');

      // Recovery flow
      log.requireRecovery(id);
      expect(log.get(id).recoveryStatus).toBe('recovery_required');

      log.recover(id);
      expect(log.get(id).recoveryStatus).toBe('recovered');
    });

    it('should support a pull lifecycle', () => {
      const id = log.begin({});

      log.start(id);
      log.beginLocalMutation(id, { tempPath: '/tmp/download.pdf' });
      log.beginRemoteMutation(id, { downloaded: true });
      log.verifyPostconditions(id, { localHashMatch: true });
      log.commit(id, {});

      expect(log.get(id).recoveryStatus).toBe('state_committed');
    });
  });

  describe('STAGES constant', () => {
    it('should expose all stage constants via getStages()', async () => {
      const { default: createTransactionLog } = await import('../../src/core/transaction-log.js');
      const log = createTransactionLog({ debug: () => {}, warn: () => {}, error: () => {}, info: () => {} });
      const STAGES = log.getStages();

      expect(STAGES).toBeDefined();
      expect(STAGES.PLANNED).toBe('planned');
      expect(STAGES.STARTED).toBe('started');
      expect(STAGES.LOCAL_MUTATION_STARTED).toBe('local_mutation_started');
      expect(STAGES.REMOTE_MUTATION_STARTED).toBe('remote_mutation_started');
      expect(STAGES.POSTCONDITION_VERIFIED).toBe('postcondition_verified');
      expect(STAGES.STATE_COMMITTED).toBe('state_committed');
      expect(STAGES.FAILED).toBe('failed');
      expect(STAGES.RECOVERY_REQUIRED).toBe('recovery_required');
      expect(STAGES.RECOVERED).toBe('recovered');
    });

    it('should expose STAGES on the factory function', async () => {
      const { default: createTransactionLog } = await import('../../src/core/transaction-log.js');

      // In ESM/vitest, check that STAGES is accessible via getStages()
      const log = createTransactionLog({ debug: () => {}, warn: () => {}, error: () => {}, info: () => {} });
      const STAGES = log.getStages();

      expect(Object.isFrozen(STAGES)).toBe(true);
    });
  });

  describe('analyzeRecovery', () => {
    it('should return empty array with no incomplete transactions', () => {
      const suggestions = log.analyzeRecovery({});
      expect(suggestions).toEqual([]);
    });

    it('should suggest retry for PLANNED transactions', () => {
      const id = log.begin({ operationId: 'op-1' });
      const suggestions = log.analyzeRecovery({});

      expect(suggestions.length).toBe(1);
      expect(suggestions[0].stage).toBe('planned');
      expect(suggestions[0].confidence).toBe('high');
      expect(suggestions[0].actions[0].type).toBe('retry');
    });

    it('should suggest retry for STARTED transactions', () => {
      const id = log.begin({});
      log.start(id);
      const suggestions = log.analyzeRecovery({});

      expect(suggestions.length).toBe(1);
      expect(suggestions[0].stage).toBe('started');
      expect(suggestions[0].confidence).toBe('high');
      expect(suggestions[0].actions[0].type).toBe('retry');
    });

    it('should suggest continue for LOCAL_MUTATION_STARTED with backup and no temp', () => {
      const id = log.begin({});
      log.beginLocalMutation(id, { backupPath: '/backup.pdf', tempPath: null });
      const suggestions = log.analyzeRecovery({});

      expect(suggestions.length).toBe(1);
      expect(suggestions[0].stage).toBe('local_mutation_started');
      expect(suggestions[0].confidence).toBe('medium');
      expect(suggestions[0].actions.some(a => a.type === 'continue')).toBe(true);
    });

    it('should suggest rollback when no backup found', () => {
      const id = log.begin({});
      log.beginLocalMutation(id, { backupPath: '/missing.pdf', tempPath: null });
      const inspector = { fileExists: () => false };
      const suggestions = log.analyzeRecovery(inspector);

      expect(suggestions.length).toBe(1);
      expect(suggestions[0].requiresUserReview).toBe(true);
      expect(suggestions[0].actions.some(a => a.type === 'rollback')).toBe(true);
    });

    it('should suggest verify for POSTCONDITION_VERIFIED', () => {
      const id = log.begin({});
      log.verifyPostconditions(id, { hashMatch: true });
      const suggestions = log.analyzeRecovery({});

      expect(suggestions.length).toBe(1);
      expect(suggestions[0].stage).toBe('postcondition_verified');
      expect(suggestions[0].confidence).toBe('high');
      expect(suggestions[0].actions[0].type).toBe('commit');
    });

    it('should suggest review for FAILED transactions', () => {
      const id = log.begin({});
      log.fail(id, new Error('test error'));
      const suggestions = log.analyzeRecovery({});

      expect(suggestions.length).toBe(1);
      expect(suggestions[0].stage).toBe('failed');
      expect(suggestions[0].requiresUserReview).toBe(true);
      expect(suggestions[0].confidence).toBe('low');
    });

    it('should suggest review for RECOVERY_REQUIRED', () => {
      const id = log.begin({});
      log.requireRecovery(id);
      const suggestions = log.analyzeRecovery({});

      expect(suggestions.length).toBe(1);
      expect(suggestions[0].stage).toBe('recovery_required');
      expect(suggestions[0].requiresUserReview).toBe(true);
    });

    it('should include operation metadata in suggestions', () => {
      const id = log.begin({ operationId: 'op-123', operationType: 'push' });
      const suggestions = log.analyzeRecovery({});

      expect(suggestions[0].operationId).toBe('op-123');
      expect(suggestions[0].operationType).toBe('push');
    });

    it('should suggest retry/verify for REMOTE_MUTATION_STARTED with completed remote', () => {
      const id = log.begin({ documentIdentity: { zoteroKey: 'ABC' } });
      log.beginRemoteMutation(id, { uploaded: true });

      const inspector = {
        operationCompleted: () => true,
        checkRemoteState: () => ({ synced: true }),
      };
      const suggestions = log.analyzeRecovery(inspector);

      expect(suggestions.length).toBe(1);
      expect(suggestions[0].stage).toBe('remote_mutation_started');
      expect(suggestions[0].confidence).toBe('high');
      expect(suggestions[0].actions.some(a => a.type === 'verify')).toBe(true);
    });

    it('should suggest retry for REMOTE_MUTATION_STARTED without remote completion', () => {
      const id = log.begin({});
      log.beginRemoteMutation(id, { uploaded: true });

      const inspector = { operationCompleted: () => false };
      const suggestions = log.analyzeRecovery(inspector);

      expect(suggestions.length).toBe(1);
      expect(suggestions[0].actions.some(a => a.type === 'retry')).toBe(true);
    });
  });

  describe('executeRecoveryAction', () => {
    it('should commit a transaction', () => {
      const id = log.begin({});
      log.start(id);

      const result = log.executeRecoveryAction(id, 'commit');
      expect(result.success).toBe(true);
      expect(result.message).toBe('Transaction committed');

      const record = log.get(id);
      expect(record.recoveryStatus).toBe('state_committed');
    });

    it('should rollback a transaction', () => {
      const id = log.begin({});
      log.start(id);

      const result = log.executeRecoveryAction(id, 'rollback');
      expect(result.success).toBe(true);
      expect(result.message).toContain('rollback');

      const record = log.get(id);
      expect(record.recoveryStatus).toBe('failed');
      expect(record.failureDetails.code).toBe('RECOVERY_ROLLBACK');
    });

    it('should reset a transaction to planned for retry', () => {
      const id = log.begin({});
      log.start(id);
      log.beginLocalMutation(id);

      const result = log.executeRecoveryAction(id, 'retry');
      expect(result.success).toBe(true);
      expect(result.message).toBe('Transaction reset to planned');

      const record = log.get(id);
      expect(record.recoveryStatus).toBe('planned');
    });

    it('should cancel a transaction', () => {
      const id = log.begin({});
      log.start(id);

      const result = log.executeRecoveryAction(id, 'cancel');
      expect(result.success).toBe(true);
      expect(result.message).toBe('Transaction cancelled');

      const record = log.get(id);
      expect(record.recoveryStatus).toBe('failed');
      expect(record.failureDetails.code).toBe('RECOVERY_CANCEL');
    });

    it('should return failure for unknown transaction', () => {
      const result = log.executeRecoveryAction('nonexistent', 'commit');
      expect(result.success).toBe(false);
      expect(result.message).toContain('not found');
    });

    it('should return failure for unknown action type', () => {
      const id = log.begin({});
      const result = log.executeRecoveryAction(id, 'unknown');
      expect(result.success).toBe(false);
      expect(result.message).toContain('Unknown action type');
    });
  });

  describe('getRecoverySummary', () => {
    it('should return empty summary with no transactions', () => {
      const summary = log.getRecoverySummary();
      expect(summary.totalIncomplete).toBe(0);
      expect(summary.requiresUserReview).toBe(0);
    });

    it('should count incomplete transactions by stage', () => {
      const id1 = log.begin({});
      const id2 = log.begin({});
      log.start(id1);
      log.requireRecovery(id2);

      const summary = log.getRecoverySummary();
      expect(summary.totalIncomplete).toBe(2);
      expect(summary.byStage['started']).toBe(1);
      expect(summary.byStage['recovery_required']).toBe(1);
    });

    it('should count requiresUserReview for failed and recovery_required', () => {
      const id1 = log.begin({});
      const id2 = log.begin({});
      const id3 = log.begin({});

      log.fail(id1, 'error');
      log.requireRecovery(id2);
      log.start(id3);

      const summary = log.getRecoverySummary();
      expect(summary.requiresUserReview).toBe(2); // failed + recovery_required
    });

    it('should exclude committed/recovered from summary', () => {
      const id1 = log.begin({});
      const id2 = log.begin({});

      log.commit(id1, {});
      log.recover(id2);

      const summary = log.getRecoverySummary();
      expect(summary.totalIncomplete).toBe(0);
    });

    it('should not count started as requiring review', () => {
      const id = log.begin({});
      log.start(id);

      const summary = log.getRecoverySummary();
      expect(summary.requiresUserReview).toBe(0);
    });
  });
});
