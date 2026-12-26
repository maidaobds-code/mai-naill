// Shared set-up for the browser tests: the bundled Chromium and the address of
// a running app. `npm test` starts the app itself; to run one test alone, start
// `npm run dev -- --webpack -p 3100` first or set QA_BASE_URL.
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const baseUrl = (process.env.QA_BASE_URL || 'http://127.0.0.1:3100').replace(/\/$/, '');

function launchBrowser() {
  const root = path.resolve(__dirname, '../../vendor/playwright-browsers');
  const revision = fs.existsSync(root) && fs.readdirSync(root).find((name) => /^chromium-\d+$/.test(name));
  return chromium.launch({ headless: true, ...(revision ? { executablePath: path.join(root, revision, 'chrome-win64', 'chrome.exe') } : { channel: 'msedge' }) });
}

// Screenshots are for looking at after a run; the folder is not in git.
function screenshotPath(name) {
  const folder = path.join(__dirname, 'output');
  fs.mkdirSync(folder, { recursive: true });
  return path.join(folder, name);
}

module.exports = { baseUrl, launchBrowser, screenshotPath };
