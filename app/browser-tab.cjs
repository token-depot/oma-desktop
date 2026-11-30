'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { appURL, APPS_URL, LOGIN_URL, isBrowserLogoutURL } = require('./app-navigation.cjs');

const browsers = [
  { id: 'com.apple.Safari', name: 'Safari', script: 'safari-tab.scpt' },
  { id: 'com.google.Chrome', name: 'Google Chrome', script: 'chrome-tab.scpt' },
];
const destinations = new Set([appURL({ app: 'offers' }), APPS_URL, LOGIN_URL]);
const run = promisify(execFile);

async function runScript(executable, [script, ...args], options) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'oma-browser-tab-'));
  const workingScript = path.join(directory, path.basename(script));
  try {
    // macOS may update a compiled script while running it. Keep the sealed resource untouched.
    await fs.copyFile(script, workingScript);
    return await run(executable, [workingScript, ...args], options);
  } finally {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

async function reuseTokenDepotTab(destination, preferredBrowser, run = runScript) {
  if (!destinations.has(destination) && !isBrowserLogoutURL(destination)) throw Error('Unsupported Token Depot destination.');
  if (process.platform !== 'darwin') return false;

  const preferred = browsers.find(browser => browser.id === preferredBrowser || browser.name === preferredBrowser);
  const ordered = preferred ? [preferred, ...browsers.filter(browser => browser !== preferred)] : browsers;
  for (const browser of ordered) {
    let outcome;
    try {
      const { stdout } = await run('/usr/bin/osascript', [path.join(__dirname, browser.script), destination], {
        timeout: 30000,
        maxBuffer: 1024,
      });
      outcome = stdout.trim();
    } catch (error) {
      if (error.killed || error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        throw Error('Check your browser before opening Token Depot again.');
      }
      continue;
    }
    if (outcome === 'reused') return true;
    if (outcome !== 'not-found') throw Error('Check your browser before opening Token Depot again.');
  }
  return false;
}

module.exports = { reuseTokenDepotTab };
