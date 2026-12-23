// Calcule les métriques DORA et les KPI opérationnels du pipeline de MicroCRM à
// partir des API publiques de GitHub Actions et de SonarQube Cloud. Affiche un
// rapport Markdown sur la sortie standard (aucun fichier écrit).
//
// Usage : node misc/metrics/dora-kpi.js
// Variables facultatives : GITHUB_REPOSITORY (par défaut bchaouki/P7-FSJA),
// SONAR_PROJECT_KEY (par défaut <compte>_<dépôt>), GITHUB_TOKEN (quota d'API).
// Définitions et seuils : docs/kpi-dora.md

const REPO = process.env.GITHUB_REPOSITORY || 'bchaouki/P7-FSJA';
const SONAR_KEY = process.env.SONAR_PROJECT_KEY || REPO.replace('/', '_');
const BRANCH = 'main';
const WORKFLOW = 'CI';

const GITHUB_HEADERS = {
  Accept: 'application/vnd.github+json',
  ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
};

async function getJson(url, headers = {}) {
  const response = await fetch(url, { headers });
  if (!response.ok) throw new Error(`${response.status} sur ${url}`);
  return response.json();
}
const github = (path) => getJson(`https://api.github.com/repos/${REPO}${path}`, GITHUB_HEADERS);
const sonar = (path) => getJson(`https://sonarcloud.io/api/${path}`);

// --- Outils de calcul --------------------------------------------------------
const ms = (date) => new Date(date).getTime();
const median = (values) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const duration = (millis) => {
  if (millis === null) return 'n/a';
  const minutes = millis / 60000;
  if (minutes < 1) return `${Math.round(millis / 1000)} s`;
  if (minutes < 120) return `${minutes.toFixed(1)} min`;
  if (minutes < 2880) return `${(minutes / 60).toFixed(1)} h`;
  return `${(minutes / 1440).toFixed(1)} j`;
};
const seconds = (value) => (value === null ? 'n/a' : `${Math.round(value)} s`);
const percent = (part, total) => (total ? `${Math.round((100 * part) / total)} %` : 'n/a');
// Neutralise les caractères de contrôle (retours à la ligne, échappements de
// terminal) avant affichage : protection contre l'injection dans les logs
// eslint-disable-next-line no-control-regex
const sanitize = (text) => String(text).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');

// --- Collecte ----------------------------------------------------------------
async function collect() {
  const { workflow_runs: allRuns } = await github(`/actions/runs?branch=${BRANCH}&per_page=100`);
  const runs = allRuns.filter((r) => r.name === WORKFLOW && r.status === 'completed');

  // Chaque tentative (relance) avec ses horaires et ses jobs
  const attempts = [];
  for (const run of runs) {
    for (let n = 1; n <= run.run_attempt; n++) {
      const attempt = n === run.run_attempt ? run : await github(`/actions/runs/${run.id}/attempts/${n}`);
      const { jobs } = await github(`/actions/runs/${run.id}/attempts/${n}/jobs?per_page=100`);
      attempts.push({ run, n, attempt, jobs });
    }
  }
  const commits = await github(`/commits?sha=${BRANCH}&per_page=100`);
  return { runs, attempts, commits };
}

// --- Métriques DORA ----------------------------------------------------------
function dora({ runs, attempts, commits }) {
  const chronological = [...runs].sort((a, b) => ms(a.created_at) - ms(b.created_at));
  const pushes = chronological.filter((r) => r.event === 'push');
  const greens = pushes.filter((r) => r.conclusion === 'success');
  const start = ms(chronological[0].created_at);
  const end = Date.now();
  const weeks = (end - start) / (7 * 24 * 3600 * 1000);

  // Délai de mise en production : commit -> fin du premier pipeline vert sur
  // main qui le contient (historique linéaire : commit antérieur ou égal)
  const commitDate = Object.fromEntries(commits.map((c) => [c.sha, ms(c.commit.committer.date)]));
  const leadTimes = commits
    .filter((c) => ms(c.commit.committer.date) >= start - 3600 * 1000)
    .map((c) => {
      const date = ms(c.commit.committer.date);
      const green = greens.find((r) => (commitDate[r.head_sha] ?? ms(r.created_at)) >= date);
      return green ? ms(green.updated_at) - date : null;
    })
    .filter((v) => v !== null);

  // Délai de rétablissement : premier échec sur main -> fin du pipeline vert suivant
  const restores = [];
  let failedSince = null;
  for (const attempt of [...attempts].sort((a, b) => ms(a.attempt.run_started_at) - ms(b.attempt.run_started_at))) {
    if (attempt.attempt.conclusion === 'failure' && failedSince === null) failedSince = ms(attempt.attempt.updated_at);
    if (attempt.attempt.conclusion === 'success' && failedSince !== null) {
      restores.push(ms(attempt.attempt.updated_at) - failedSince);
      failedSince = null;
    }
  }

  return {
    period: `${new Date(start).toISOString().slice(0, 10)} au ${new Date(end).toISOString().slice(0, 10)}`,
    deployments: greens.length,
    deploymentsPerWeek: greens.length / weeks,
    leadTime: median(leadTimes),
    leadTimes,
    changeFailures: pushes.filter((r) => r.conclusion !== 'success').length,
    changes: pushes.length,
    restore: median(restores),
    restores,
    stillFailing: failedSince !== null,
  };
}

// --- KPI du pipeline ---------------------------------------------------------
function pipeline({ attempts }) {
  const successful = attempts.filter((a) => a.attempt.conclusion === 'success');
  // Jobs réussis, chacun compté une fois : une relance des seuls jobs en échec
  // reprend les jobs déjà réussis de la tentative précédente
  const seen = new Set();
  const okJobs = attempts.flatMap(({ jobs }) => jobs)
    .filter((j) => j.conclusion === 'success' && !seen.has(j.id) && seen.add(j.id));
  const stepDurations = (jobName, stepName) => okJobs
    .filter((j) => j.name.startsWith(jobName))
    .flatMap((j) => j.steps.filter((s) => s.name.startsWith(stepName) && s.conclusion === 'success'))
    .map((s) => (ms(s.completed_at) - ms(s.started_at)) / 1000);
  const jobDurations = (jobName) => okJobs
    .filter((j) => j.name.startsWith(jobName))
    .map((j) => (ms(j.completed_at) - ms(j.started_at)) / 1000);
  const back = median(jobDurations('Back-end'));
  const front = median(jobDurations('Front-end'));
  const images = median(jobDurations('Images Docker'));
  const sonarJob = median(jobDurations('SonarQube'));

  // Causes d'échec : job en échec de chaque tentative ratée
  const causes = {};
  for (const { jobs } of attempts.filter((a) => a.attempt.conclusion === 'failure')) {
    for (const job of jobs.filter((j) => j.conclusion === 'failure')) causes[job.name] = (causes[job.name] || 0) + 1;
  }

  const runs = [...new Set(attempts.map((a) => a.run.id))];
  const rerunThenGreen = attempts.filter((a) => a.n > 1 && a.attempt.conclusion === 'success').length;
  return {
    // Chemin critique : back et front en parallèle, puis images et Sonar en parallèle
    total: Math.max(back, front) + Math.max(images, sonarJob),
    back,
    backBuildTest: median(stepDurations('Back-end', 'Construire et tester')),
    front,
    images,
    sonarJob,
    frontTests: median(stepDurations('Front-end', 'Exécuter les tests')),
    frontBuild: median(stepDurations('Front-end', 'Build de production')),
    imagesBuild: median(stepDurations('Images Docker', 'Construire les images')),
    imagesScan: median(stepDurations('Images Docker', 'Scanner les images')),
    sonar: median(stepDurations('SonarQube', 'Analyser')),
    attempts: attempts.length,
    successRate: percent(successful.length, attempts.length),
    flaky: `${rerunThenGreen} sur ${runs.length} exécutions`,
    causes,
  };
}

// --- Qualité SonarQube Cloud -------------------------------------------------
async function quality() {
  const metrics = 'alert_status,bugs,vulnerabilities,code_smells,coverage,duplicated_lines_density,'
    + 'reliability_rating,security_rating,sqale_rating,security_review_rating,ncloc';
  const { component } = await sonar(`measures/component?component=${SONAR_KEY}&metricKeys=${metrics}`);
  const values = Object.fromEntries(component.measures.map((m) => [m.metric, m.value]));
  const { analyses: all } = await sonar(`project_analyses/search?project=${SONAR_KEY}&ps=100`);
  const status = await sonar(`qualitygates/project_status?projectKey=${SONAR_KEY}`);
  const rating = (v) => (v ? 'ABCDE'[Math.round(Number(v)) - 1] : 'n/a');
  return {
    gate: status.projectStatus.status,
    analyses: all.length,
    gateEvents: all.flatMap((a) => (a.events || []).filter((e) => e.category === 'QUALITY_GATE')
      .map((e) => `${a.date.slice(0, 16).replace('T', ' ')} ${a.revision ? a.revision.slice(0, 7) : ''} : ${e.name}`)),
    coverage: values.coverage, duplication: values.duplicated_lines_density, ncloc: values.ncloc,
    bugs: values.bugs, vulnerabilities: values.vulnerabilities, smells: values.code_smells,
    reliability: rating(values.reliability_rating), security: rating(values.security_rating),
    maintainability: rating(values.sqale_rating), hotspots: rating(values.security_review_rating),
  };
}

// --- Rapport -----------------------------------------------------------------
(async () => {
  const data = await collect();
  const d = dora(data);
  const p = pipeline(data);
  const q = await quality();

  const lines = [
    `# KPI MicroCRM (${REPO}), période du ${d.period}`,
    '',
    '## Métriques DORA',
    '',
    '| Métrique | Valeur | Détail |',
    '|---|---|---|',
    `| Fréquence de déploiement | ${d.deploymentsPerWeek.toFixed(1)} par semaine | ${d.deployments} pipelines verts sur ${BRANCH} |`,
    `| Délai de mise en production (médiane) | ${duration(d.leadTime)} | ${d.leadTimes.length} commits : ${d.leadTimes.map(duration).join(', ')} |`,
    `| Taux d'échec des changements | ${percent(d.changeFailures, d.changes)} | ${d.changeFailures} pushs en échec sur ${d.changes} |`,
    `| Délai de rétablissement (médiane) | ${duration(d.restore)} | ${d.restores.length} incidents : ${d.restores.map(duration).join(', ')}${d.stillFailing ? ' (échec en cours)' : ''} |`,
    '',
    '## Pipeline CI (médianes des exécutions réussies)',
    '',
    '| KPI | Valeur |',
    '|---|---|',
    `| Durée totale du pipeline (chemin critique) | ${seconds(p.total)} |`,
    `| Job back (compilation et tests) | ${seconds(p.back)}, dont \`gradlew build\` ${seconds(p.backBuildTest)} |`,
    `| Job front | ${seconds(p.front)}, dont tests ${seconds(p.frontTests)} et build ${seconds(p.frontBuild)} |`,
    `| Job images Docker | ${seconds(p.images)}, dont construction ${seconds(p.imagesBuild)} et scan Trivy ${seconds(p.imagesScan)} |`,
    `| Job SonarQube Cloud | ${seconds(p.sonarJob)}, dont analyse ${seconds(p.sonar)} |`,
    `| Taux de réussite des tentatives | ${p.successRate} (${p.attempts} tentatives) |`,
    `| Relances réussies sans changement de code (instabilité) | ${p.flaky} |`,
    `| Causes d'échec (jobs en échec) | ${Object.entries(p.causes).map(([k, v]) => `${k} : ${v}`).join(' ; ')} |`,
    '',
    '## Qualité SonarQube Cloud',
    '',
    '| KPI | Valeur |',
    '|---|---|',
    `| Quality Gate actuelle | ${q.gate} |`,
    `| Notes fiabilité / sécurité / maintenabilité / revue sécurité | ${q.reliability} / ${q.security} / ${q.maintainability} / ${q.hotspots} |`,
    `| Bugs / vulnérabilités / code smells | ${q.bugs} / ${q.vulnerabilities} / ${q.smells} |`,
    `| Couverture des tests | ${q.coverage} % |`,
    `| Duplication | ${q.duplication} % (${q.ncloc} lignes de code) |`,
    `| Historique de la Quality Gate | ${q.gateEvents.join(' ; ') || 'n/a'} |`,
  ];
  // Les valeurs viennent d'API externes : caractères de contrôle (retours à la
  // ligne compris) neutralisés pour qu'aucune donnée ne puisse forger de ligne
  console.log(lines.map(sanitize).join('\n'));
})().catch((error) => {
  console.error(`Échec du calcul : ${sanitize(error.message)}`);
  process.exit(1);
});
