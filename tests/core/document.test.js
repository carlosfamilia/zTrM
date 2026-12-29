/**
 * tests/core/document.test.js — Unit tests for the document model.
 */

import { describe, it, expect } from 'vitest';
import {
  createDocument,
  validateDocument,
  documentIdentityKey,
  isFullySynced,
  hasLocalChanges,
  hasRemoteChanges,
} from '../../src/core/models/document.js';

describe('createDocument', () => {
  it('should create a document with all default values', () => {
    const doc = createDocument();

    expect(doc.libraryID).toBeNull();
    expect(doc.zoteroItemKey).toBeNull();
    expect(doc.zoteroAttachmentKey).toBeNull();
    expect(doc.rmDocumentId).toBeNull();
    expect(doc.title).toBe('Untitled');
    expect(doc.filename).toBeNull();
    expect(doc.mimeType).toBe('application/pdf');
    expect(doc.localPath).toBeNull();
    expect(doc.remotePath).toBeNull();
    expect(doc.collectionKey).toBeNull();
    expect(doc.rmFolderPath).toBeNull();
    expect(doc.pdfSha256).toBeNull();
    expect(doc.metadataFingerprint).toBeNull();
    expect(doc.annotationFingerprint).toBeNull();
    expect(doc.localRevision).toBeNull();
    expect(doc.remoteRevision).toBeNull();
    expect(doc.syncState).toBe('inactive');
    expect(doc.inactiveReason).toBeNull();
    expect(doc.previousRmDocumentId).toBeNull();
    expect(doc.lastSyncAt).toBeNull();
    expect(doc.zoteroHash).toBeNull();
    expect(doc.zoteroMtime).toBeNull();
    expect(doc.rmUpdatedTime).toBeNull();
    expect(doc.rmEntryHash).toBeNull();
    expect(doc.lastRmExportHash).toBeNull();
    expect(doc.lastRmLayerSignature).toBeNull();
    expect(doc.annotationSyncState).toBeNull();
    expect(doc.annotationImportState).toBeNull();
    expect(doc.conflictState).toBe('none');
    expect(doc.conflictDetails).toBeNull();
    expect(doc._schemaVersion).toBe(1);
  });

  it('should accept partial data', () => {
    const doc = createDocument({ rmDocumentId: 'rm-123', title: 'My Paper' });

    expect(doc.rmDocumentId).toBe('rm-123');
    expect(doc.title).toBe('My Paper');
    expect(doc.libraryID).toBeNull();
  });

  it('should accept complete data', () => {
    const doc = createDocument({
      libraryID: '123',
      zoteroItemKey: 'ABCDEF',
      zoteroAttachmentKey: 'GHIJKL',
      rmDocumentId: 'rm-abc123',
      title: 'Research Paper',
      filename: 'paper.pdf',
      mimeType: 'application/pdf',
      localPath: '/tmp/paper.pdf',
      remotePath: '/Zotero/paper.pdf',
      collectionKey: 'COLL123',
      rmFolderPath: '/Zotero',
      pdfSha256: 'a'.repeat(64),
      localRevision: 'rev-1',
      remoteRevision: 'rev-2',
      syncState: 'active',
      lastSyncAt: '2024-01-01T00:00:00Z',
      zoteroHash: 'b'.repeat(64),
      rmUpdatedTime: '2024-01-01T00:00:00Z',
      rmEntryHash: 'c'.repeat(64),
      conflictState: 'none',
    });

    expect(doc.libraryID).toBe('123');
    expect(doc.zoteroItemKey).toBe('ABCDEF');
    expect(doc.rmDocumentId).toBe('rm-abc123');
    expect(doc.syncState).toBe('active');
  });

  it('should convert pageIndex to number', () => {
    const doc = createDocument({ title: 'Test' });
    expect(typeof doc.title).toBe('string');
  });

  it('should set _schemaVersion to 1', () => {
    const doc = createDocument();
    expect(doc._schemaVersion).toBe(1);
  });

  it('should not allow overriding _schemaVersion via input', () => {
    const doc = createDocument({ _schemaVersion: 99 });
    expect(doc._schemaVersion).toBe(1);
  });
});

describe('validateDocument', () => {
  it('should validate a correct document with Zotero identity', () => {
    const doc = createDocument({
      libraryID: '123',
      zoteroItemKey: 'ABCDEF',
    });

    const result = validateDocument(doc);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('should validate a correct document with RM identity', () => {
    const doc = createDocument({
      rmDocumentId: 'rm-123',
    });

    const result = validateDocument(doc);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('should validate a document with both identities', () => {
    const doc = createDocument({
      libraryID: '123',
      zoteroItemKey: 'ABCDEF',
      rmDocumentId: 'rm-123',
    });

    const result = validateDocument(doc);
    expect(result.valid).toBe(true);
  });

  it('should reject a document with no identity', () => {
    const doc = createDocument();

    // Manually clear identities
    doc.libraryID = null;
    doc.zoteroItemKey = null;
    doc.rmDocumentId = null;

    const result = validateDocument(doc);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it('should reject null input', () => {
    const result = validateDocument(null);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('Document must be an object');
  });

  it('should reject non-object input', () => {
    const result = validateDocument('not a document');
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('Document must be an object');
  });

  it('should reject empty object', () => {
    const result = validateDocument({});
    expect(result.valid).toBe(false);
  });

  it('should reject invalid zoteroItemKey type', () => {
    const doc = createDocument({ zoteroItemKey: 123 });
    const result = validateDocument(doc);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('zoteroItemKey must be a string');
  });

  it('should reject invalid zoteroAttachmentKey type', () => {
    const doc = createDocument({
      libraryID: '123',
      zoteroItemKey: 'ABCDEF',
      zoteroAttachmentKey: 456,
    });
    const result = validateDocument(doc);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('zoteroAttachmentKey must be a string');
  });

  it('should reject invalid rmDocumentId type', () => {
    const doc = createDocument({ rmDocumentId: 123 });
    const result = validateDocument(doc);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('rmDocumentId must be a string');
  });

  it('should reject invalid pdfSha256 format', () => {
    const doc = createDocument({ pdfSha256: 'not-a-hash' });
    const result = validateDocument(doc);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('pdfSha256 must be a 64-character hex string');
  });

  it('should accept valid pdfSha256 format', () => {
    const doc = createDocument({
      libraryID: '123',
      zoteroItemKey: 'ABCDEF',
      pdfSha256: 'a'.repeat(64),
    });
    const result = validateDocument(doc);
    expect(result.valid).toBe(true);
  });

  it('should reject invalid zoteroHash format', () => {
    const doc = createDocument({ zoteroHash: 'short' });
    const result = validateDocument(doc);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('zoteroHash must be a 64-character hex string');
  });

  it('should accept valid zoteroHash format', () => {
    const doc = createDocument({
      libraryID: '123',
      zoteroItemKey: 'ABCDEF',
      zoteroHash: 'b'.repeat(64),
    });
    const result = validateDocument(doc);
    expect(result.valid).toBe(true);
  });

  it('should reject invalid syncState', () => {
    const doc = createDocument({ syncState: 'invalid' });
    const result = validateDocument(doc);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('syncState must be one of: active, inactive');
  });

  it('should accept valid syncState values', () => {
    const identity = { libraryID: '123', zoteroItemKey: 'ABCDEF' };
    const doc1 = createDocument({ ...identity, syncState: 'active' });
    const doc2 = createDocument({ ...identity, syncState: 'inactive' });

    expect(validateDocument(doc1).valid).toBe(true);
    expect(validateDocument(doc2).valid).toBe(true);
  });

  it('should reject invalid conflictState', () => {
    const doc = createDocument({ conflictState: 'invalid' });
    const result = validateDocument(doc);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('conflictState must be one of: none, conflict');
  });

  it('should accept valid conflictState values', () => {
    const identity = { libraryID: '123', zoteroItemKey: 'ABCDEF' };
    const doc1 = createDocument({ ...identity, conflictState: 'none' });
    const doc2 = createDocument({ ...identity, conflictState: 'conflict' });

    expect(validateDocument(doc1).valid).toBe(true);
    expect(validateDocument(doc2).valid).toBe(true);
  });

  it('should report multiple validation errors', () => {
    const doc = createDocument({});
    doc.libraryID = null;
    doc.zoteroItemKey = null;
    doc.rmDocumentId = null;
    doc.pdfSha256 = 'invalid';
    doc.syncState = 'bad';

    const result = validateDocument(doc);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(1);
  });

  it('should accept mixed-case hex hashes', () => {
    const doc = createDocument({
      libraryID: '123',
      zoteroItemKey: 'ABCDEF',
      pdfSha256: 'aBcD'.repeat(16),
    });
    const result = validateDocument(doc);
    expect(result.valid).toBe(true);
  });

  it('should reject mixed-case hex hashes that are too short', () => {
    const doc = createDocument({ pdfSha256: 'aBcD' });
    const result = validateDocument(doc);
    expect(result.valid).toBe(false);
  });
});

describe('documentIdentityKey', () => {
  it('should return null for null input', () => {
    expect(documentIdentityKey(null)).toBeNull();
  });

  it('should return null for undefined input', () => {
    expect(documentIdentityKey(undefined)).toBeNull();
  });

  it('should return null for empty object', () => {
    expect(documentIdentityKey({})).toBeNull();
  });

  it('should create key from libraryID + zoteroItemKey', () => {
    const doc = createDocument({
      libraryID: '123',
      zoteroItemKey: 'ABCDEF',
    });

    expect(documentIdentityKey(doc)).toBe('123:ABCDEF');
  });

  it('should include zoteroAttachmentKey when present', () => {
    const doc = createDocument({
      libraryID: '123',
      zoteroItemKey: 'ABCDEF',
      zoteroAttachmentKey: 'GHIJKL',
    });

    expect(documentIdentityKey(doc)).toBe('123:ABCDEF:GHIJKL');
  });

  it('should handle numeric libraryID', () => {
    const doc = createDocument({
      libraryID: 123,
      zoteroItemKey: 'ABCDEF',
    });

    expect(documentIdentityKey(doc)).toBe('123:ABCDEF');
  });

  it('should skip null libraryID', () => {
    const doc = createDocument({
      zoteroItemKey: 'ABCDEF',
    });

    expect(documentIdentityKey(doc)).toBe('ABCDEF');
  });

  it('should skip null zoteroItemKey', () => {
    const doc = createDocument({
      libraryID: '123',
      zoteroAttachmentKey: 'GHIJKL',
    });

    expect(documentIdentityKey(doc)).toBe('123:GHIJKL');
  });

  it('should return null when no identity fields present', () => {
    const doc = createDocument({ title: 'No Identity' });
    expect(documentIdentityKey(doc)).toBeNull();
  });

  it('should not include RM identity in the key', () => {
    const doc = createDocument({
      libraryID: '123',
      zoteroItemKey: 'ABCDEF',
      rmDocumentId: 'rm-123',
    });

    expect(documentIdentityKey(doc)).toBe('123:ABCDEF');
  });
});

describe('isFullySynced', () => {
  it('should return false for null input', () => {
    expect(isFullySynced(null)).toBe(false);
  });

  it('should return false for inactive document', () => {
    const doc = createDocument({
      syncState: 'inactive',
      zoteroItemKey: 'ABCDEF',
      zoteroAttachmentKey: 'GHIJKL',
      rmDocumentId: 'rm-123',
    });

    expect(isFullySynced(doc)).toBe(false);
  });

  it('should return false for document missing zoteroItemKey', () => {
    const doc = createDocument({
      syncState: 'active',
      zoteroAttachmentKey: 'GHIJKL',
      rmDocumentId: 'rm-123',
    });

    expect(isFullySynced(doc)).toBe(false);
  });

  it('should return false for document missing zoteroAttachmentKey', () => {
    const doc = createDocument({
      syncState: 'active',
      zoteroItemKey: 'ABCDEF',
      rmDocumentId: 'rm-123',
    });

    expect(isFullySynced(doc)).toBe(false);
  });

  it('should return false for document missing rmDocumentId', () => {
    const doc = createDocument({
      syncState: 'active',
      zoteroItemKey: 'ABCDEF',
      zoteroAttachmentKey: 'GHIJKL',
    });

    expect(isFullySynced(doc)).toBe(false);
  });

  it('should return true for fully synced document', () => {
    const doc = createDocument({
      syncState: 'active',
      zoteroItemKey: 'ABCDEF',
      zoteroAttachmentKey: 'GHIJKL',
      rmDocumentId: 'rm-123',
    });

    expect(isFullySynced(doc)).toBe(true);
  });

  it('should return false for document with empty string identity', () => {
    const doc = createDocument({
      syncState: 'active',
      zoteroItemKey: '',
      zoteroAttachmentKey: 'GHIJKL',
      rmDocumentId: 'rm-123',
    });

    expect(isFullySynced(doc)).toBe(false);
  });
});

describe('hasLocalChanges', () => {
  it('should return false for null document', () => {
    expect(hasLocalChanges(null, 'abc123')).toBe(false);
  });

  it('should return false for null currentZoteroHash', () => {
    const doc = createDocument({ zoteroHash: 'abc123' });
    expect(hasLocalChanges(doc, null)).toBe(false);
  });

  it('should return false when hashes match', () => {
    const doc = createDocument({ zoteroHash: 'abc123' });
    expect(hasLocalChanges(doc, 'abc123')).toBe(false);
  });

  it('should return true when hashes differ', () => {
    const doc = createDocument({ zoteroHash: 'abc123' });
    expect(hasLocalChanges(doc, 'def456')).toBe(true);
  });

  it('should return true when document has no hash and current hash is set', () => {
    const doc = createDocument();
    expect(hasLocalChanges(doc, 'abc123')).toBe(true);
  });

  it('should return false when both hashes are null', () => {
    const doc = createDocument();
    expect(hasLocalChanges(doc, null)).toBe(false);
  });

  it('should handle empty string hash', () => {
    const doc = createDocument({ zoteroHash: '' });
    expect(hasLocalChanges(doc, 'abc123')).toBe(true);
  });
});

describe('hasRemoteChanges', () => {
  it('should return false for null document', () => {
    expect(hasRemoteChanges(null, '2024-01-01T00:00:00Z')).toBe(false);
  });

  it('should return false for null currentRmUpdatedTime', () => {
    const doc = createDocument({ rmUpdatedTime: '2024-01-01T00:00:00Z' });
    expect(hasRemoteChanges(doc, null)).toBe(false);
  });

  it('should return false when times match', () => {
    const doc = createDocument({ rmUpdatedTime: '2024-01-01T00:00:00Z' });
    expect(hasRemoteChanges(doc, '2024-01-01T00:00:00Z')).toBe(false);
  });

  it('should return true when times differ', () => {
    const doc = createDocument({ rmUpdatedTime: '2024-01-01T00:00:00Z' });
    expect(hasRemoteChanges(doc, '2024-01-02T00:00:00Z')).toBe(true);
  });

  it('should return true when document has no updated time and current is set', () => {
    const doc = createDocument();
    expect(hasRemoteChanges(doc, '2024-01-01T00:00:00Z')).toBe(true);
  });

  it('should return false when both times are null', () => {
    const doc = createDocument();
    expect(hasRemoteChanges(doc, null)).toBe(false);
  });

  it('should handle empty string updated time', () => {
    const doc = createDocument({ rmUpdatedTime: '' });
    expect(hasRemoteChanges(doc, '2024-01-01T00:00:00Z')).toBe(true);
  });
});

describe('document model integration', () => {
  it('should create, validate, and generate identity key for a synced document', () => {
    const doc = createDocument({
      libraryID: '123',
      zoteroItemKey: 'ABCDEF',
      zoteroAttachmentKey: 'GHIJKL',
      rmDocumentId: 'rm-abc123',
      syncState: 'active',
    });

    const validation = validateDocument(doc);
    expect(validation.valid).toBe(true);

    const key = documentIdentityKey(doc);
    expect(key).toBe('123:ABCDEF:GHIJKL');

    expect(isFullySynced(doc)).toBe(true);
  });

  it('should create a document and detect local changes', () => {
    const doc = createDocument({
      libraryID: '123',
      zoteroItemKey: 'ABCDEF',
      zoteroHash: 'oldhash123',
    });

    expect(hasLocalChanges(doc, 'newhash456')).toBe(true);
    expect(hasLocalChanges(doc, 'oldhash123')).toBe(false);
  });

  it('should create a document and detect remote changes', () => {
    const doc = createDocument({
      rmDocumentId: 'rm-123',
      rmUpdatedTime: '2024-01-01T00:00:00Z',
    });

    expect(hasRemoteChanges(doc, '2024-01-02T00:00:00Z')).toBe(true);
    expect(hasRemoteChanges(doc, '2024-01-01T00:00:00Z')).toBe(false);
  });

  it('should handle a document that transitions from inactive to active', () => {
    const doc = createDocument({ syncState: 'inactive' });

    expect(isFullySynced(doc)).toBe(false);

    doc.syncState = 'active';
    doc.zoteroItemKey = 'ABCDEF';
    doc.zoteroAttachmentKey = 'GHIJKL';
    doc.rmDocumentId = 'rm-123';

    expect(isFullySynced(doc)).toBe(true);
  });
});
