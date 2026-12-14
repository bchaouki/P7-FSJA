// Génère misc/elk/kibana/microcrm-dashboard.ndjson : vue de données, visualisations
// Lens, recherche « Dernières erreurs » et tableau de bord « MicroCRM - Logs applicatifs ».
// Importé automatiquement par le service kibana-setup (docker-compose.elk.yml).
// Usage : node misc/elk/kibana/generate-dashboard.js
// Le fichier produit est toujours écrit à côté du script (aucun chemin reçu en
// argument : pas d'écriture possible ailleurs dans le système de fichiers).
const fs = require('fs');
const path = require('path');
const OUTPUT_FILE = path.join(__dirname, 'microcrm-dashboard.ndjson');
const DV = 'microcrm-logs';
const LEVEL_COLORS = { error: '#BD271E', warn: '#F5A700', info: '#54B399', debug: '#6092C0' };
const levelColorMapping = {
  paletteId: 'eui_amsterdam_color_blind', colorMode: { type: 'categorical' },
  assignments: Object.entries(LEVEL_COLORS).map(([v, c]) => ({ rule: { type: 'matchExactly', values: [v] }, color: { type: 'colorCode', colorCode: c }, touched: true })),
  specialAssignments: [{ rule: { type: 'other' }, color: { type: 'loop' }, touched: false }],
};
const out = [];

const kql = (query) => ({ language: 'kuery', query });
const count = (label = 'Nombre de logs', filter) => ({
  label, customLabel: true, dataType: 'number', operationType: 'count', isBucketed: false,
  scale: 'ratio', sourceField: '___records___', params: { emptyAsNull: false, format: { id: 'number', params: { decimals: 0 } } },
  ...(filter ? { filter: kql(filter) } : {}),
});
const dateHisto = () => ({
  label: '@timestamp', dataType: 'date', operationType: 'date_histogram', sourceField: '@timestamp',
  isBucketed: true, scale: 'interval', params: { interval: 'auto', includeEmptyRows: true, dropPartials: false },
});
const terms = (field, label, size, orderCol) => ({
  label, customLabel: true, dataType: field.includes('status_code') ? 'number' : 'string', operationType: 'terms', sourceField: field,
  isBucketed: true, scale: 'ordinal',
  params: { size, orderBy: { type: 'column', columnId: orderCol }, orderDirection: 'desc', otherBucket: true, missingBucket: false, parentFormat: { id: 'terms' } },
});
const metricOp = (op, field, label, extra = {}) => ({
  label, customLabel: true, dataType: 'number', operationType: op, sourceField: field, isBucketed: false, scale: 'ratio',
  params: { ...extra, format: { id: 'number', params: { decimals: 1, suffix: ' ms' } } },
});

function lens(id, title, visualizationType, columns, columnOrder, visualization, query = '') {
  out.push({
    type: 'lens', id, typeMigrationVersion: '8.9.0',
    attributes: {
      title, description: '', visualizationType,
      state: {
        datasourceStates: { formBased: { layers: { layer1: { columns, columnOrder, incompleteColumns: {} } } } },
        visualization, query: kql(query), filters: [], internalReferences: [], adHocDataViews: {},
      },
    },
    references: [{ type: 'index-pattern', id: DV, name: 'indexpattern-datasource-layer-layer1' }],
  });
}
const metric = (id, title, col, query) =>
  lens(id, title, 'lnsMetric', { m: col }, ['m'], { layerId: 'layer1', layerType: 'data', metricAccessor: 'm' }, query);
const xy = (seriesType, accessors, split, colorMapping) => ({
  legend: { isVisible: true, position: 'right' }, valueLabels: 'hide', preferredSeriesType: seriesType,
  layers: [{ layerId: 'layer1', layerType: 'data', seriesType, xAccessor: 'x', accessors, ...(split ? { splitAccessor: split } : {}), ...(colorMapping ? { colorMapping } : {}) }],
});

// Vue de données
out.push({
  type: 'index-pattern', id: DV, typeMigrationVersion: '8.0.0',
  attributes: { title: 'microcrm-logs-*', name: 'Logs MicroCRM', timeFieldName: '@timestamp' },
  references: [],
});

// Indicateurs
metric('microcrm-m-total', 'Logs reçus', count('Logs reçus'));
metric('microcrm-m-errors', 'Erreurs', count('Erreurs'), 'log.level : "error"');
metric('microcrm-m-requests', 'Requêtes HTTP', count('Requêtes HTTP'), 'event.dataset : "microcrm.front.access"');
metric('microcrm-m-p95', 'Temps de réponse p95', metricOp('percentile', 'http.response.duration_ms', 'Temps de réponse p95', { percentile: 95 }),
  'event.dataset : "microcrm.front.access"');

// Volume de logs par service
lens('microcrm-v-volume', 'Volume de logs par service', 'lnsXY',
  { x: dateHisto(), s: terms('service.name', 'Service', 5, 'y'), y: count() }, ['s', 'x', 'y'], xy('bar_stacked', ['y'], 's'));

// Erreurs et avertissements dans le temps
lens('microcrm-v-errors', 'Erreurs et avertissements dans le temps', 'lnsXY',
  { x: dateHisto(), s: terms('log.level', 'Niveau', 5, 'y'), y: count('Nombre') }, ['s', 'x', 'y'],
  xy('bar_stacked', ['y'], 's', levelColorMapping), 'log.level : ("error" or "warn")');

// Répartition par niveau
lens('microcrm-v-levels', 'Répartition des logs par niveau', 'lnsPie',
  { s: terms('log.level', 'Niveau', 5, 'y'), y: count() }, ['s', 'y'],
  { shape: 'donut', layers: [{ layerId: 'layer1', layerType: 'data', primaryGroups: ['s'], metrics: ['y'], numberDisplay: 'percent', categoryDisplay: 'default', legendDisplay: 'default', nestedLegend: false, colorMapping: levelColorMapping }] });

// Codes de statut HTTP
lens('microcrm-v-status', 'Codes de statut HTTP', 'lnsPie',
  { s: terms('http.response.status_code', 'Statut HTTP', 10, 'y'), y: count('Requêtes') }, ['s', 'y'],
  { shape: 'donut', layers: [{ layerId: 'layer1', layerType: 'data', primaryGroups: ['s'], metrics: ['y'], numberDisplay: 'value', categoryDisplay: 'default', legendDisplay: 'default', nestedLegend: false }] },
  'event.dataset : "microcrm.front.access"');

// Temps de réponse dans le temps
lens('microcrm-v-latency', 'Temps de réponse (moyenne et p95)', 'lnsXY',
  { x: dateHisto(), a: metricOp('average', 'http.response.duration_ms', 'Moyenne'), p: metricOp('percentile', 'http.response.duration_ms', 'p95', { percentile: 95 }) },
  ['x', 'a', 'p'], xy('line', ['a', 'p']), 'event.dataset : "microcrm.front.access"');

// URL les plus lentes
lens('microcrm-v-slow-urls', 'URL les plus lentes', 'lnsDatatable',
  { u: terms('url.path', 'URL', 10, 'p'), n: count('Requêtes'), a: metricOp('average', 'http.response.duration_ms', 'Moyenne'), p: metricOp('percentile', 'http.response.duration_ms', 'p95', { percentile: 95 }) },
  ['u', 'n', 'a', 'p'],
  { layerId: 'layer1', layerType: 'data', columns: [{ columnId: 'u' }, { columnId: 'n' }, { columnId: 'a' }, { columnId: 'p' }] },
  'event.dataset : "microcrm.front.access"');

// Recherche : dernières erreurs
out.push({
  type: 'search', id: 'microcrm-s-errors', typeMigrationVersion: '8.0.0',
  attributes: {
    title: 'Dernières erreurs', description: '',
    columns: ['service.name', 'message', 'error.type', 'http.response.status_code'],
    sort: [['@timestamp', 'desc']],
    kibanaSavedObjectMeta: { searchSourceJSON: JSON.stringify({ query: kql('log.level : "error"'), filter: [], indexRefName: 'kibanaSavedObjectMeta.searchSourceJSON.index' }) },
  },
  references: [{ name: 'kibanaSavedObjectMeta.searchSourceJSON.index', type: 'index-pattern', id: DV }],
});

// Tableau de bord
const layout = [
  ['microcrm-m-total', 'lens', 0, 0, 12, 7], ['microcrm-m-errors', 'lens', 12, 0, 12, 7],
  ['microcrm-m-requests', 'lens', 24, 0, 12, 7], ['microcrm-m-p95', 'lens', 36, 0, 12, 7],
  ['microcrm-v-volume', 'lens', 0, 7, 24, 14], ['microcrm-v-errors', 'lens', 24, 7, 24, 14],
  ['microcrm-v-levels', 'lens', 0, 21, 12, 14], ['microcrm-v-status', 'lens', 12, 21, 12, 14],
  ['microcrm-v-latency', 'lens', 24, 21, 24, 14],
  ['microcrm-v-slow-urls', 'lens', 0, 35, 24, 15], ['microcrm-s-errors', 'search', 24, 35, 24, 15],
];
out.push({
  type: 'dashboard', id: 'microcrm-logs-dashboard', typeMigrationVersion: '8.9.0',
  attributes: {
    title: 'MicroCRM - Logs applicatifs',
    description: 'Erreurs, volume de logs, fréquence des événements et performances du back (Spring Boot) et du front (Caddy)',
    panelsJSON: JSON.stringify(layout.map(([id, type, x, y, w, h], i) => ({
      type, gridData: { x, y, w, h, i: `p${i}` }, panelIndex: `p${i}`, embeddableConfig: id.startsWith('microcrm-m-') ? { hidePanelTitles: true } : {}, panelRefName: `panel_p${i}`,
    }))),
    optionsJSON: JSON.stringify({ useMargins: true, syncColors: true, syncCursor: true, syncTooltips: false, hidePanelTitles: false }),
    timeRestore: true, timeFrom: 'now-1h', timeTo: 'now',
    refreshInterval: { pause: false, value: 30000 },
    kibanaSavedObjectMeta: { searchSourceJSON: JSON.stringify({ query: kql(''), filter: [] }) },
  },
  references: layout.map(([id, type], i) => ({ name: `panel_p${i}`, type, id })),
});

fs.writeFileSync(OUTPUT_FILE, out.map((o) => JSON.stringify(o)).join('\n') + '\n');
console.log(`${out.length} objets écrits dans ${OUTPUT_FILE}`);
