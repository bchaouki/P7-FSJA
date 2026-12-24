// Captures d'écran du bilan (docs/bilan-amelioration-continue.md) avec Chrome
// headless, piloté par le protocole DevTools (aucune dépendance npm) :
// - Kibana (connexion avec le compte elastic, mot de passe lu dans .env, jamais affiché)
// - SonarQube Cloud et GitHub Actions (pages publiques du projet)
//
// Usage (stack ELK démarrée) :
//   node --experimental-websocket misc/metrics/capture-ecrans.js
// Variables : CHROME (chemin de Chrome), GITHUB_RUN (exécution détaillée)
// Les images sont écrites dans docs/images/bilan/ (chemin fixe).
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'docs', 'images', 'bilan');
const KIBANA = 'http://localhost:5601';
const REPO = 'bchaouki/P7-FSJA';
const SONAR_KEY = 'bchaouki_P7-FSJA';
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const RUN = /^\d+$/.test(process.env.GITHUB_RUN || '') ? process.env.GITHUB_RUN : '';
const DAY = '_g=(time:(from:now-1h,to:now))';

// [fichier, URL, hauteur de fenêtre, attente en ms]
const SHOTS = [
  ['kibana-dashboard.png', `${KIBANA}/app/dashboards#/view/microcrm-logs-dashboard?${DAY}`, 1680, 25000],
  ['kibana-erreurs.png', `${KIBANA}/app/discover#/view/microcrm-s-errors?${DAY}`, 1100, 20000],
  ['sonar-synthese.png', `https://sonarcloud.io/summary/overall?id=${SONAR_KEY}`, 1500, 15000],
  ['sonar-problemes.png', `https://sonarcloud.io/project/issues?id=${SONAR_KEY}&issueStatuses=OPEN%2CCONFIRMED`, 1500, 15000],
  ['github-pipelines.png', `https://github.com/${REPO}/actions`, 1300, 8000],
];
if (RUN) SHOTS.push(['github-pipeline-detail.png', `https://github.com/${REPO}/actions/runs/${RUN}`, 1100, 8000]);

// Masque à l'affichage les bandeaux qui couvrent le contenu (consentement aux
// cookies, annonce de télémétrie de Kibana) : aucun choix n'est fait à leur place
const HIDE_BANNERS = `(() => {
  document.querySelectorAll('#onetrust-consent-sdk, #onetrust-banner-sdk').forEach((e) => e.remove());
  for (const el of document.querySelectorAll('h2, h3, p, span')) {
    if (/^Aidez-nous à améliorer|^Help us improve/.test(el.textContent.trim())) {
      let box = el;
      while (box.parentElement && !box.querySelector('button')) box = box.parentElement;
      box.style.display = 'none';
    }
  }
})()`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readEnv() {
  const text = fs.readFileSync(path.join(ROOT, '.env'), 'utf8');
  return Object.fromEntries(text.split(/\r?\n/).filter((l) => l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
}

async function kibanaSession() {
  const res = await fetch(`${KIBANA}/internal/security/login`, {
    method: 'POST',
    headers: { 'kbn-xsrf': 'true', 'Content-Type': 'application/json', 'x-elastic-internal-origin': 'Kibana' },
    body: JSON.stringify({ providerType: 'basic', providerName: 'basic', currentURL: `${KIBANA}/login`,
      params: { username: 'elastic', password: readEnv().ELASTIC_PASSWORD } }),
  });
  const sid = (res.headers.get('set-cookie') || '').match(/sid=([^;]+)/)?.[1];
  if (!sid) throw new Error(`connexion à Kibana refusée (HTTP ${res.status})`);
  return sid;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const sid = await kibanaSession();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'capture-'));
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=9333',
    `--user-data-dir=${profile}`, '--hide-scrollbars', '--lang=fr-FR', 'about:blank']);
  try {
    let targets;
    for (let i = 0; i < 40 && !targets; i++) {
      try { targets = await (await fetch('http://127.0.0.1:9333/json')).json(); } catch { await sleep(250); }
    }
    const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r));
    let id = 0;
    const pending = new Map();
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    });
    const send = (method, params = {}) => new Promise((r) => {
      pending.set(++id, r);
      ws.send(JSON.stringify({ id, method, params }));
    });

    await send('Network.enable');
    await send('Network.setCookie', { name: 'sid', value: sid, url: KIBANA, httpOnly: true });
    for (const [file, url, height, wait] of SHOTS) {
      await send('Emulation.setDeviceMetricsOverride', { width: 1600, height, deviceScaleFactor: 1, mobile: false });
      await send('Page.navigate', { url });
      await sleep(wait);
      await send('Runtime.evaluate', { expression: HIDE_BANNERS });
      await sleep(1500);
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(OUT_DIR, file), Buffer.from(shot.result.data, 'base64'));
      console.log(`Capture enregistrée : docs/images/bilan/${file}`);
    }
    ws.close();
  } finally {
    chrome.kill();
    await sleep(500);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().catch((error) => {
  console.error(`Échec des captures : ${String(error.message).replace(/[\u0000-\u001f]/g, ' ')}`);
  process.exit(1);
});
