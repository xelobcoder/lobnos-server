const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { PassThrough } = require('node:stream');
const { askIncludeNodeModules } = require('./create-distribution');

test('requires an affirmative choice before including node_modules', async () => {
  const yesInput = new PassThrough();
  const yesOutput = new PassThrough();
  yesOutput.resume();
  const yesChoice = askIncludeNodeModules([], { input: yesInput, output: yesOutput, interactive: true });
  yesInput.write('yes\n');
  assert.equal(await yesChoice, true);

  const noInput = new PassThrough();
  const noOutput = new PassThrough();
  noOutput.resume();
  const noChoice = askIncludeNodeModules([], { input: noInput, output: noOutput, interactive: true });
  noInput.write('no\n');
  assert.equal(await noChoice, false);
});

test('supports explicit node_modules choices for non-interactive builds', async () => {
  assert.equal(await askIncludeNodeModules(['--include-node-modules'], { interactive: false }), true);
  assert.equal(await askIncludeNodeModules(['--no-node-modules'], { interactive: false }), false);
  await assert.rejects(askIncludeNodeModules([], { interactive: false }), /Choose whether to bundle/);
  await assert.rejects(askIncludeNodeModules(['--include-node-modules', '--no-node-modules']), /Choose only one/);
});

test('distribution verification accepts omitted dependencies but rejects a partial bundle', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pls-optional-dependencies-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const files = [
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    '.env',
    'knexfile.ts',
    'dist/src/start.js',
    'dist/src/app.js',
    'db-exports/primelabmaster/tables-structure',
    'db-exports/primelabmaster/seeds',
    'public',
    'scripts/verify-distribution-exports.js',
  ];
  const directories = [
    'db-exports/primelabmaster/tables-structure',
    'db-exports/primelabmaster/seeds',
    'public',
  ];
  for (const relative of files) {
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (directories.includes(relative)) fs.mkdirSync(target, { recursive: true });
    else {
      const contents = relative === 'scripts/verify-distribution-exports.js'
        ? 'exports.verifyExports = () => {};'
        : relative === 'package.json' ? '{}' : '';
      fs.writeFileSync(target, contents);
    }
  }

  const verifier = path.join(__dirname, 'verify-distribution.js');
  const withoutDependencies = spawnSync(process.execPath, [verifier, root], { encoding: 'utf8' });
  assert.equal(withoutDependencies.status, 0, withoutDependencies.stderr);
  assert.match(withoutDependencies.stdout, /Production dependencies are not bundled/);

  const packagePath = path.join(root, 'node_modules', 'mysql2', 'package.json');
  fs.mkdirSync(path.dirname(packagePath), { recursive: true });
  fs.writeFileSync(packagePath, '{}');
  const partialBundle = spawnSync(process.execPath, [verifier, root], { encoding: 'utf8' });
  assert.equal(partialBundle.status, 1);
  assert.match(partialBundle.stderr, /Bundled production dependencies are incomplete/);
});
