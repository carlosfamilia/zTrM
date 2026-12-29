/**
 * tests/sync/packaging-validation.test.js — Phase 13: Packaging validation tests.
 *
 * Validates that the build system correctly includes/excludes files per Phase 13.2 requirements.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, statSync, existsSync, readdirSync } from 'fs';
import { execFileSync } from 'child_process';
import { join } from 'path';

const PROJECT_ROOT = join(__dirname, '../..');

/**
 * Recursively list all files in a directory.
 */
function listFilesRecursive(dir, relativeTo = PROJECT_ROOT) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    const relativePath = join(entry.parentPath.replace(relativeTo + '/', ''), entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(fullPath, relativeTo));
    } else {
      results.push(relativePath);
    }
  }
  return results;
}

describe('Phase 13.2: Packaging Validation', () => {

  describe('Required files exist', () => {
    it('manifest.json exists', () => {
      expect(existsSync(join(PROJECT_ROOT, 'manifest.json'))).toBe(true);
    });

    it('bootstrap.js exists', () => {
      expect(existsSync(join(PROJECT_ROOT, 'bootstrap.js'))).toBe(true);
    });

    it('chrome.manifest exists', () => {
      expect(existsSync(join(PROJECT_ROOT, 'chrome.manifest'))).toBe(true);
    });

    // Context-menu labels use the .properties resource. Fluent files are not
    // packaged because Zotero 9 may auto-discover them asynchronously and
    // trigger "uncaught exception of undefined" errors.
    it('chrome/locale/en-US/ztrm.properties exists (context menu localization)', () => {
      expect(existsSync(join(PROJECT_ROOT, 'chrome/locale/en-US/ztrm.properties'))).toBe(true);
    });

    it('src/zTrM.js exists', () => {
      expect(existsSync(join(PROJECT_ROOT, 'src/zTrM.js'))).toBe(true);
    });

    it('assets/ directory exists with icons', () => {
      const iconPath = join(PROJECT_ROOT, 'assets/icons/icon.svg');
      expect(existsSync(iconPath)).toBe(true);
    });

    it('chrome/content/ directory exists', () => {
      expect(existsSync(join(PROJECT_ROOT, 'chrome/content'))).toBe(true);
    });

    it('chrome/locale/ directory exists', () => {
      expect(existsSync(join(PROJECT_ROOT, 'chrome/locale'))).toBe(true);
    });

    it('prefs.js exists', () => {
      expect(existsSync(join(PROJECT_ROOT, 'prefs.js'))).toBe(true);
    });
  });

  describe('Required src/ modules exist', () => {
    const requiredModules = [
      // application
      'src/application/plugin-controller.js',
      'src/application/preference-service.js',
      'src/application/sync-service.js',
      // core
      'src/core/constants.js',
      'src/core/errors.js',
      'src/core/json-store.js',
      'src/core/logger.js',
      'src/core/result.js',
      'src/core/transaction-log.js',
      // core/models
      'src/core/models/annotation.js',
      'src/core/models/conflict.js',
      'src/core/models/document.js',
      'src/core/models/sync-record.js',
      // remarkable
      'src/remarkable/rm-annotation-parser.js',
      'src/remarkable/rm-auth.js',
      'src/remarkable/rm-client.js',
      'src/remarkable/rm-index-codec.js',
      'src/remarkable/rm-metadata.js',
      'src/remarkable/rm-native-writer.js',
      'src/remarkable/rm-v6-decoder.js',
      'src/remarkable/rm-package-mutator.js',
      'src/remarkable/rm-paths.js',
      'src/remarkable/rm-schema-validator.js',
      // sync
      'src/sync/annotation-fingerprint.js',
      'src/sync/annotation-sync-service.js',
      'src/sync/conflict-detector.js',
      'src/sync/conflict-resolution-service.js',
      'src/sync/conflict-store.js',
      'src/sync/document-snapshot.js',
      'src/sync/document-sync-service.js',
      'src/sync/sync-engine.js',
      'src/sync/sync-executor.js',
      'src/sync/sync-planner.js',
      'src/sync/sync-store.js',
      // ui
      'src/ui/conflict-dialog.js',
      'src/ui/context-menu.js',
      'src/ui/notification-manager.js',
      'src/ui/prefs-panel.js',
      // zotero
      'src/zotero/collection-mapper.js',
      'src/zotero/credential-store.js',
      'src/zotero/document-tracker.js',
      'src/zotero/pdf-export.js',
      'src/zotero/pdf-reader.js',
      'src/zotero/zotero-annotations.js',
      'src/zotero/zotero-attachments.js',
      'src/zotero/zotero-collections.js',
      'src/zotero/zotero-items.js',
    ];

    for (const module of requiredModules) {
      it(`${module} exists`, () => {
        expect(existsSync(join(PROJECT_ROOT, module))).toBe(true);
      });
    }
  });

  describe('Build script exists and is executable', () => {
    it('scripts/build.sh exists', () => {
      expect(existsSync(join(PROJECT_ROOT, 'scripts/build.sh'))).toBe(true);
    });

    it('scripts/test.sh exists', () => {
      expect(existsSync(join(PROJECT_ROOT, 'scripts/test.sh'))).toBe(true);
    });

    it('scripts/build.sh is executable', () => {
      const stats = statSync(join(PROJECT_ROOT, 'scripts/build.sh'));
      expect(stats.mode & 0o111).toBeGreaterThan(0);
    });

    it('scripts/test.sh is executable', () => {
      const stats = statSync(join(PROJECT_ROOT, 'scripts/test.sh'));
      expect(stats.mode & 0o111).toBeGreaterThan(0);
    });
  });

  describe('package.json exists with test scripts', () => {
    it('package.json exists', () => {
      expect(existsSync(join(PROJECT_ROOT, 'package.json'))).toBe(true);
    });

    it('package.json has vitest dependency', () => {
      const pkg = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf-8'));
      expect(pkg.devDependencies?.vitest).toBeDefined();
    });

    it('package.json has test scripts', () => {
      const pkg = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf-8'));
      expect(pkg.scripts?.test).toBeDefined();
    });
  });

  describe('Production update channel', () => {
    const expectedUpdateUrl =
      'https://github.com/carlosfamilia/zTrM/releases/download/release/updates.json';

    it('declares Zotero compatibility from 9.0 through 11.0.*', () => {
      const manifest = JSON.parse(
        readFileSync(join(PROJECT_ROOT, 'manifest.json'), 'utf-8')
      );
      const zotero = manifest.applications?.zotero;
      expect(zotero?.strict_min_version).toBe('9.0');
      expect(zotero?.strict_max_version).toBe('11.0.*');
    });

    it('uses the stable GitHub Release update manifest URL', () => {
      const manifest = JSON.parse(
        readFileSync(join(PROJECT_ROOT, 'manifest.json'), 'utf-8')
      );
      expect(manifest.applications?.zotero?.update_url).toBe(expectedUpdateUrl);
    });

    it('builds a stable updates.json with a versioned GitHub Release XPI URL', () => {
      const build = readFileSync(
        join(PROJECT_ROOT, 'scripts/build.sh'),
        'utf-8'
      );
      expect(build).toContain('UPDATE_MANIFEST_FILE="updates.json"');
      expect(build).toContain('GITHUB_REPOSITORY="carlosfamilia/zTrM"');
      expect(build).toContain(
        'https://github.com/${GITHUB_REPOSITORY}/releases/download/${RELEASE_TAG}/${XPI_FILE}'
      );
      expect(build).not.toContain('zotero-download.s3.amazonaws.com/tmp');
    });

    it('has tag-based GitHub release automation', () => {
      const workflowPath = join(
        PROJECT_ROOT,
        '.github/workflows/release.yml'
      );
      expect(existsSync(workflowPath)).toBe(true);
      const workflow = readFileSync(workflowPath, 'utf-8');
      expect(workflow).toContain('tags:');
      expect(workflow).toContain("- 'v*'");
      expect(workflow).toContain('ZTRM_RELEASE=1 ./scripts/build.sh');
      expect(workflow).toContain('gh release upload release');
    });
  });

  describe('vitest.config.js exists', () => {
    it('vitest.config.js exists', () => {
      expect(existsSync(join(PROJECT_ROOT, 'vitest.config.js'))).toBe(true);
    });

    it('vitest.config.js includes integration tests by default', () => {
      const config = readFileSync(join(PROJECT_ROOT, 'vitest.config.js'), 'utf-8');
      expect(config).not.toContain("'tests/integration/**'");
    });
  });

  describe('Forbidden items are not in src/', () => {
    const srcFiles = listFilesRecursive(join(PROJECT_ROOT, 'src'));

    it('no .DS_Store files in src/', () => {
      const dsStore = srcFiles.filter(f => f.includes('.DS_Store'));
      expect(dsStore).toHaveLength(0);
    });

    it('no node_modules in src/', () => {
      const nodeModules = srcFiles.filter(f => f.includes('node_modules'));
      expect(nodeModules).toHaveLength(0);
    });

    it('no credentials in src/', () => {
      const credFiles = srcFiles.filter(f =>
        f.match(/\.(pem|key|crt|p12|pfx)$/i) ||
        f.match(/credential.*\.(json|txt|dat)/i) ||
        f.match(/secret.*\.(json|txt|dat)/i)
      );
      expect(credFiles).toHaveLength(0);
    });

    it('no API keys in source files', () => {
      const srcJsFiles = srcFiles.filter(f => f.endsWith('.js'));
      let foundApiKeyPatterns = 0;
      for (const file of srcJsFiles) {
        const content = readFileSync(join(PROJECT_ROOT, file), 'utf-8');
        // Check for hardcoded API key patterns (not in comments)
        const apiKeyPatterns = [
          /['"][A-Za-z0-9]{32,}['"]/g,
          /api[_-]?key\s*[:=]\s*['"][^'"]{16,}['"]/gi,
          /token\s*[:=]\s*['"][A-Za-z0-9_\-]{32,}['"]/gi,
        ];
        for (const pattern of apiKeyPatterns) {
          const matches = content.match(pattern);
          if (matches) {
            // Filter out obviously test/mock values
            const suspicious = matches.filter(m =>
              !m.includes('mock') && !m.includes('fake') && !m.includes('test') &&
              !m.includes('placeholder') && !m.includes('TODO')
            );
            foundApiKeyPatterns += suspicious.length;
          }
        }
      }
      expect(foundApiKeyPatterns).toBe(0);
    });
  });

  describe('Build output validation', () => {
    it('XPI output contains no forbidden build artifacts (if build has been run)', () => {
      // `dist/` may contain local Finder metadata or manually extracted files.
      // Validate the distributable archive itself, which is what users install.
      const distDir = join(PROJECT_ROOT, 'dist');
      if (!existsSync(distDir)) return;

      const xpiFiles = readdirSync(distDir)
        .filter(entry => entry.endsWith('.xpi'))
        .map(entry => join(distDir, entry));

      for (const xpiFile of xpiFiles) {
        const entries = execFileSync('unzip', ['-Z1', xpiFile], { encoding: 'utf8' })
          .split('\n')
          .filter(Boolean);

        expect(entries.some(entry => entry.startsWith('old/'))).toBe(false);
        expect(entries.some(entry => entry.startsWith('tests/'))).toBe(false);
        expect(entries.some(entry => entry.includes('node_modules'))).toBe(false);
        expect(entries.some(entry => entry.includes('.DS_Store'))).toBe(false);
      }
    });
  });

  describe('Localization files', () => {
    // The context-menu localization is provided by the .properties resource;
    // no Fluent file is required by the current Zotero 9 integration.
    it('chrome/locale/en-US/ztrm.properties exists (context menu localization)', () => {
      expect(existsSync(join(PROJECT_ROOT, 'chrome/locale/en-US/ztrm.properties'))).toBe(true);
    });
  });

  describe('Chrome content files', () => {
    it('chrome/content/ztrm-prefs.xhtml exists', () => {
      expect(existsSync(join(PROJECT_ROOT, 'chrome/content/ztrm-prefs.xhtml'))).toBe(true);
    });

    it('preferences pane is an embeddable Zotero XML fragment', () => {
      const pane = readFileSync(
        join(PROJECT_ROOT, 'chrome/content/ztrm-prefs.xhtml'),
        'utf8'
      );

      // Zotero wraps plugin pane markup in its own XUL <box> before parsing.
      // XML declarations and doctypes are therefore illegal in pane sources,
      // even though they are valid at the start of standalone XML documents.
      expect(pane).not.toMatch(/<\?xml\s+version\s*=/i);
      expect(pane).not.toMatch(/<!DOCTYPE\b/i);
    });

    it('preferences pane uses Zotero supported script lifecycle registration', () => {
      const pane = readFileSync(
        join(PROJECT_ROOT, 'chrome/content/ztrm-prefs.xhtml'),
        'utf8'
      );
      const compositionRoot = readFileSync(
        join(PROJECT_ROOT, 'src/zTrM.js'),
        'utf8'
      );
      const controller = readFileSync(
        join(PROJECT_ROOT, 'src/ui/prefs-panel.js'),
        'utf8'
      );

      expect(pane).toMatch(
        /onload="Zotero\.zTrM\.preferences\.load\(document,\s*'ztrm'\)"/
      );
      expect(pane).not.toContain('<?xml-stylesheet');
      expect(compositionRoot).toMatch(
        /await\s+Zotero\.PreferencePanes\.register\(\{[\s\S]*scripts:\s*\["src\/ui\/prefs-panel\.js"\][\s\S]*stylesheets:\s*\["chrome\/content\/prefs\.css"\]/
      );
      expect(controller).toContain(
        'Zotero.zTrM.preferences = zTrMPreferences;'
      );
    });

    it('transaction recovery uses the initialized sync-state store at startup', () => {
      const compositionRoot = readFileSync(
        join(PROJECT_ROOT, 'src/zTrM.js'),
        'utf8'
      );

      expect(compositionRoot).toMatch(
        /createTransactionLog\(this\._logger,\s*\{\s*stateStore:\s*this\._syncStore/
      );
      expect(compositionRoot).not.toMatch(
        /filePath:\s*PathUtils\.join\(dataDir,\s*["']transactions\.json["']/
      );
    });

    it('exposes only full synchronization in preferences', () => {
      const pane = readFileSync(
        join(PROJECT_ROOT, 'chrome/content/ztrm-prefs.xhtml'),
        'utf8'
      );
      const controller = readFileSync(
        join(PROJECT_ROOT, 'src/ui/prefs-panel.js'),
        'utf8'
      );

      expect(pane).toContain('id="ztrm-sync-btn"');
      expect(pane).not.toContain('id="ztrm-push-btn"');
      expect(pane).not.toContain('id="ztrm-pull-btn"');
      expect(controller).not.toContain('_handlePush');
      expect(controller).not.toContain('_handlePull');
    });

    it('uses the Tools entry as a synchronization command', () => {
      const compositionRoot = readFileSync(
        join(PROJECT_ROOT, 'src/zTrM.js'),
        'utf8'
      );

      expect(compositionRoot).toMatch(
        /menuitem\.addEventListener\(['"]command['"][\s\S]*zTrM\.synchronize\(\)/
      );
      expect(compositionRoot).not.toMatch(
        /menuitem\.setAttribute\(['"]type['"],\s*['"]checkbox['"]/
      );
      expect(compositionRoot).not.toContain('toggleOption(');
      expect(compositionRoot).not.toContain('ztram-enabled');
    });

    it('chrome/content/prefs.css exists', () => {
      expect(existsSync(join(PROJECT_ROOT, 'chrome/content/prefs.css'))).toBe(true);
    });

    it('chrome/locale/en-US/ exists', () => {
      expect(existsSync(join(PROJECT_ROOT, 'chrome/locale/en-US'))).toBe(true);
    });
  });

  describe('Conflict dialog files', () => {
    it('packaged conflict dialog exists', () => {
      expect(existsSync(join(PROJECT_ROOT, 'chrome/content/ui/conflict-dialog.xhtml'))).toBe(true);
    });

    it('src/ui/conflict-dialog.js exists', () => {
      expect(existsSync(join(PROJECT_ROOT, 'src/ui/conflict-dialog.js'))).toBe(true);
    });
  });

  describe('Network mutation safety contracts', () => {
    const clientSource = readFileSync(
      join(PROJECT_ROOT, 'src/remarkable/rm-client.js'),
      'utf-8'
    );

    it('uses one centralized native-fetch HTTP boundary in rm-client', () => {
      expect(clientSource).not.toContain('@mozilla.org/network/http-channel;1');
      expect(clientSource.match(/async function _httpRequest\(/g) || []).toHaveLength(1);
      expect(clientSource.match(/function _httpRequestOnce\(/g) || []).toHaveLength(1);
    });

    it('rejects non-2xx responses before parsing or returning content', () => {
      expect(clientSource).toContain(
        'if (resp.status < 200 || resp.status >= 300)'
      );
      expect(clientSource).toContain('throw error;');
    });

    it('bounds redirects and strips authorization for storage redirects', () => {
      expect(clientSource).toContain('if (redirectCount > MAX_REDIRECTS)');
      expect(clientSource).toContain('delete headers.Authorization');
      expect(clientSource).toContain('delete headers[rmFilenameHeader]');
    });

    it('routes binary mutation uploads through the central request helper', () => {
      const helperBody = clientSource.match(
        /async function _putSyncBlob[\s\S]*?\n  }\n/
      )?.[0] || '';
      expect(helperBody).toContain('_httpRequest("PUT"');
    });

    it('keeps authentication off direct fetch and on the shared request adapter', () => {
      const authSource = readFileSync(
        join(PROJECT_ROOT, 'src/remarkable/rm-auth.js'),
        'utf-8'
      );
      expect(authSource).not.toContain('await fetch(');
      expect(authSource).toContain('_requestAuth("POST"');
      expect(authSource).toContain('_requestAuth("GET"');
      expect(clientSource).toContain('async function requestAuth(');
    });
  });

});
