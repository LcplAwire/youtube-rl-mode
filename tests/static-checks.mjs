import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, '..');

function run() {
  // 1. Validate manifest.json
  const manifestPath = path.join(extRoot, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.manifest_version, 3, 'manifest_version must be 3');
  assert.ok(manifest.permissions?.includes('storage'), 'storage permission required');
  assert.ok(
    manifest.host_permissions?.includes('https://www.youtube.com/*'),
    'youtube.com host permission required'
  );

  for (const cs of manifest.content_scripts || []) {
    for (const file of [...(cs.js || []), ...(cs.css || [])]) {
      assert.ok(fs.existsSync(path.join(extRoot, file)), `Missing content script file: ${file}`);
    }
  }
  for (const war of manifest.web_accessible_resources || []) {
    for (const file of war.resources || []) {
      assert.ok(fs.existsSync(path.join(extRoot, file)), `Missing web_accessible_resource: ${file}`);
    }
  }

  // 2. Check JS syntax & Trusted Types CSP compliance
  const forbiddenTerms = ['innerHTML', 'outerHTML', 'insertAdjacentHTML'];
  for (const jsFile of ['content.js', 'page-bridge.js']) {
    const fullPath = path.join(extRoot, jsFile);
    execFileSync(process.execPath, ['--check', fullPath], { stdio: 'pipe' });
    const source = fs.readFileSync(fullPath, 'utf8');
    for (const term of forbiddenTerms) {
      assert.equal(
        source.includes(term),
        false,
        `Forbidden Trusted Types sink "${term}" found in ${jsFile}`
      );
    }
  }

  // 3. Validate CSS selector isolation (all custom IDs/classes prefixed with ytrm-)
  const cssText = fs.readFileSync(path.join(extRoot, 'styles.css'), 'utf8');
  const selectorBlocks = [...cssText.matchAll(/([^{}]+)\{/g)].map((m) => m[1]);
  const selectors = [];
  for (const block of selectorBlocks) {
    for (const match of block.matchAll(/([#.][a-zA-Z_-][a-zA-Z0-9_-]*)/g)) {
      selectors.push(match[1]);
    }
  }

  const allowedForeign = new Set(['#movie_player', '.html5-video-player']);
  const violations = selectors.filter(
    (s) => !s.startsWith('#ytrm-') && !s.startsWith('.ytrm-') && !allowedForeign.has(s)
  );
  assert.deepEqual(violations, [], `Unscoped CSS selectors found: ${violations.join(', ')}`);

  console.log(
    `[static-checks] PASS: MV3 manifest valid, 2 JS files clean (Trusted Types compliant), ${selectors.length} CSS selectors verified.`
  );
}

run();
