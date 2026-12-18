import './style.css';
import { binsPerPage, callDropKey, chart, datasets, deviceName, dropSeriesLegend, escapeMarkup, format, groupDatasets, hasMappedSamples, legend, legendImage, mapEventLegendEntry, markLimit, metricName, modes, sourceTable, toSvg, workbookName } from './charts.js';
import { mapLegendEntryLabel, mapLegendExportEntry, mapLegendFilter, mapPointLegend, pciLegendEntries } from './map-colors.js';
import { importFiles, orderWorkbookBatch, workerRequest } from './workers.js';
import { cellDescription, createMapView } from './map-view.js';
import { supportsMapThresholds } from './map-thresholds.js';
import { detectedCellOverlay, filterCellOverlay, linkedCells, mapSectors, samplesLinkedToCells, sectorLegendGroups } from './sector-style.js';
import { mapImage, stackImages, svgImage } from './image-export.js';
import { hasWorkspace, loadImports, loadWorkspace, saveImports, saveWorkspace } from './saved-imports.js';
import { parseWorkspace, validateWorkspace, workspaceSnapshot } from './workspace.js';
import { captureReportMaps } from './report-maps.js';
import { reportOptions } from './report-options.js';
import { sortableList } from './sortable-list.js';
import { mapWorkbook, validCoordinates } from './geo.js';
import { affineTransform, georeferencePlan, positionSurvey } from './indoor.js';
import { previewSamples, sampleIdentity, sampleValue } from './map-comparison.js';
import { playbackClock, sampleTimeline } from './map-timeline.js';

const $ = id => document.getElementById(id);
const themeSwitch = $('theme-switch');
const themeHorizon = themeSwitch.querySelector('.theme-horizon');
const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
const themeKey = 'surveyor-theme';
let themePreference;
try {
  const savedTheme = localStorage.getItem(themeKey);
  if (savedTheme === 'light' || savedTheme === 'dark') themePreference = savedTheme;
} catch (error) {
  console.warn('Could not read the Surveyor theme preference.', error);
}

function applyTheme() {
  const dark = themePreference ? themePreference === 'dark' : systemTheme.matches;
  const next = dark ? 'dark' : 'light';
  const previous = document.documentElement.dataset.theme;
  document.documentElement.dataset.theme = next;
  themeSwitch.setAttribute('aria-checked', String(dark));
  if (!previous || previous === next) return;

  for (const animation of themeHorizon.getAnimations()) animation.cancel();
  const duration = Math.max(0, ...themeSwitch.getAnimations({ subtree: true })
    .map(animation => animation.effect.getComputedTiming().endTime));
  if (duration > 0) themeHorizon.animate([
    { opacity: 0 }, { opacity: .7, offset: .18 }, { opacity: .7, offset: .75 }, { opacity: 0 },
  ], duration);
}

applyTheme();
systemTheme.addEventListener('change', applyTheme);
themeSwitch.addEventListener('click', () => {
  themePreference = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme();
  try {
    localStorage.setItem(themeKey, themePreference);
  } catch (error) {
    console.warn('Could not save the Surveyor theme preference.', error);
  }
});

let surveys = [];
let selectedWorkbooks = null;
let keys = [];
let page = 0;
let importing = false;
let restoring = true;
let reporting = false;
let active;
let installEvent;
let snapshots = [];
let plans = [];
let mapView;
let basemapReady = false;
let mapRequest;
const chosenComparisons = new Set();
const customComparisonOffsets = new Map();
let comparisonRequest;
// Chosen map orientation: floor plans keep their own bearing; outdoor maps share this one.
let outdoorBearing = 0;
let mapPlan;
let planSaveTimer;
// The basemap picked by the user; non-georeferenced plans show "no basemap" without forgetting it.
let chosenBasemap = $('basemap').value;
function savePlansSoon() {
  clearTimeout(planSaveTimer);
  planSaveTimer = setTimeout(persistIfKept, 600);
}
function storeBearing(bearing) {
  if (!mapPlan) {
    outdoorBearing = bearing;
    return;
  }
  if ((mapPlan.bearing || 0) === bearing) return;
  mapPlan.bearing = bearing;
  savePlansSoon();
}
const gisRequest = (data, signal) => workerRequest(new Worker(new URL('./gis.worker.js', import.meta.url), { type: 'module' }), data, undefined, signal);
const planRequest = data => workerRequest(new Worker(new URL('./plan.worker.js', import.meta.url), { type: 'module' }), data);
const planFor = survey => survey && plans.find(plan => plan.id === survey.planId);
const positioned = new WeakMap();
// Keep original workbook locations so removing a path restores them.
function viewSurvey(survey, preview = false) {
  const path = planFor(survey) || survey.outdoorPath;
  if (!path) return survey;
  const draft = preview && markerEdits.get(path);
  if (draft) return positionSurvey(survey, { ...path, markers: draft });
  const cached = positioned.get(survey);
  if (cached?.path === path && cached.markers === path.markers) return cached.survey;
  const result = positionSurvey(survey, path);
  positioned.set(survey, { path, markers: path.markers, survey: result });
  return result;
}
const viewSurveys = () => surveys.map(survey => viewSurvey(survey));
const explorerViews = (preview = false) => surveys.flatMap((survey, sourceIndex) =>
  !selectedWorkbooks || selectedWorkbooks.has(survey) ? [{ ...viewSurvey(survey, preview), sourceIndex }] : []);

function persistIfKept() {
  if ($('keep-imports').checked) void persistImports();
}

function storageStatus(message) {
  $('storage-status').hidden = !message;
  $('storage-status').textContent = message;
}

function sourceStatus(id, message, issue = false) {
  const status = $(id);
  status.classList.toggle('visually-hidden', !issue);
  status.textContent = message;
}

async function persistImports() {
  try {
    const keep = $('keep-imports').checked;
    await saveImports(keep ? { surveys, snapshots, plans, workbookOrderSaved: true } : null);
    storageStatus(keep ? 'Imports saved locally in this browser.' : 'Saved imports removed from this browser.');
  } catch (error) {
    storageStatus(`Could not update saved imports: ${error.message}`);
  }
}

const list = (element, items) => {
  const fragment = document.createDocumentFragment();
  for (const value of items) {
    const item = document.createElement('li');
    item.textContent = value;
    fragment.append(item);
  }
  element.replaceChildren(fragment);
};

function setLegendTitle(title) {
  const heading = $('legend-title');
  heading.textContent = title.replace(/ legend$/i, '');
  heading.hidden = title === 'Legend';
}

function renderLegend(title, entries, filter, showCounts = false) {
  const canFilter = Boolean(filter && entries.length > 1);
  active.legend = { title, entries: filter ? entries.map(entry => mapLegendExportEntry(entry, showCounts)) : entries };
  setLegendTitle(title);
  $('legend-filter').hidden = !canFilter;
  $('legend-endpoints').hidden = !canFilter || (active.map?.extent?.[0] === active.map?.extent?.[1]) || !active.map?.valueLegend.length;
  $('legend-filter-status').textContent = '';
  $('pci-legend-tools').hidden = !canFilter || !active.map?.pciRat;
  $('pci-show-all').hidden = true;
  if (!$('pci-legend-tools').hidden) {
    $('pci-search').value = '';
    active.pciOrder = 'frequency';
    renderPciLegend();
  } else renderLegendItems(entries, filter, showCounts);
}

const pciOrders = {
  frequency: { icon: '↕', next: 'ascending', action: 'Sort PCI from lowest to highest' },
  ascending: { icon: '↑', next: 'descending', action: 'Sort PCI from highest to lowest' },
  descending: { icon: '↓', next: 'frequency', action: 'Sort PCI by most frequent first' },
};

function renderPciLegend() {
  const { legendFilter, pciOrder } = active;
  const search = $('pci-search').value;
  const entries = pciLegendEntries(legendFilter.entries, search, pciOrder);
  const { icon, action } = pciOrders[pciOrder];
  const sort = $('pci-sort');
  sort.firstElementChild.textContent = icon;
  sort.title = action;
  sort.setAttribute('aria-label', action);
  $('pci-results').textContent = !entries.length ? 'No matching PCI or cell name.'
    : search.trim() ? `${entries.length} of ${legendFilter.entries.length} entries` : '';
  renderLegendItems(entries, legendFilter);
}

$('pci-search').addEventListener('input', renderPciLegend);
$('pci-sort').addEventListener('click', () => {
  active.pciOrder = pciOrders[active.pciOrder].next;
  renderPciLegend();
});
$('pci-show-all').addEventListener('click', () => {
  applySampleFilter();
  $($('pci-legend-tools').hidden ? 'survey-map' : 'pci-search').focus();
});

function renderLegendItems(entries, filter, showCounts = false) {
  const canFilter = Boolean(filter && filter.entries.length > 1);
  const cellLabels = entry => (entry.cells || []).map(({ name, exact }) => exact ? name : `${name} (candidate)`);
  const legendList = $('legend');
  legendList.classList.toggle('legend-grid', canFilter);
  legendList.classList.toggle('sinr-legend', Boolean(filter && showCounts));
  legendList.classList.toggle('threshold-legend', Boolean(filter && active.map?.thresholdLegend.length));
  const longest = entries.reduce((max, entry) => (entry.cells || []).reduce(
    (width, { name }) => Math.max(width, name.length), Math.max(max, mapLegendEntryLabel(entry, showCounts).length)), 0);
  legendList.style.setProperty('--legend-box-width', `${Math.min(40, Math.max(16, longest + 11))}ch`);
  renderSwatches(legendList, entries);
  if (!filter) return;
  [...legendList.children].forEach((item, index) => {
    const entry = entries[index];
    const label = document.createElement('span');
    const percentage = document.createElement('span');
    percentage.className = 'legend-share';
    percentage.textContent = entry.share;
    label.className = 'legend-label';
    label.textContent = mapLegendEntryLabel(entry, showCounts);
    const names = cellLabels(entry);
    if (names.length) {
      const cells = document.createElement('span');
      cells.className = 'legend-cells';
      cells.textContent = ` — ${names.join(', ')}`;
      label.append(cells);
    }
    const parts = [item.firstElementChild, label, percentage];
    if (!canFilter) {
      item.replaceChildren(...parts);
      return;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.disabled = !entry.count;
    button.setAttribute('aria-controls', 'survey-map');
    button.setAttribute('aria-pressed', String(active.isolated === entry));
    button.append(...parts);
    button.addEventListener('click', () => applySampleFilter(active.isolated === entry ? undefined : entry, button));
    item.replaceChildren(button);
  });
  if (canFilter && active.map?.pciRat && entries.some(entry => entry.cells?.length)) {
    legendList.classList.add('measure-pci-legend');
    const width = [...legendList.querySelectorAll('button')].reduce(
      (max, button) => Math.max(max, button.getBoundingClientRect().width), 0);
    legendList.classList.remove('measure-pci-legend');
    legendList.style.setProperty('--legend-box-width', `max(16ch, ${Math.ceil(width)}px)`);
  }
}

function toggleMapCell(sites) {
  if (!active?.map) return;
  const previous = active.isolated?.cellIds;
  if (previous?.size === sites.length && sites.every(site => previous.has(site.id))) {
    applySampleFilter();
    return;
  }
  const cellIds = new Set(sites.map(site => site.id));
  const label = sites.map(({ properties: { RAT, CELL_ID, SECTOR, SITE_ID } }) =>
    `${RAT} cell ${SECTOR || CELL_ID || SITE_ID}`).join(', ');
  applySampleFilter({ cellIds, label });
}

function applySampleFilter(entry, button) {
  if (!active?.map || active.isolated === entry) return;
  const keepViewport = entry?.cellIds || (!entry && active.isolated?.cellIds);
  active.isolated = entry;
  active.visibleSamples = entry?.cellIds ? samplesLinkedToCells(active.map.samples, entry.cellIds)
    : entry ? active.legendFilter.samples(entry) : active.map.samples;
  $('legend-filter').hidden = !entry && !(active.legendFilter?.entries.length > 1);
  $('pci-show-all').hidden = !entry || (!entry.cellIds && !active.map.pciRat);
  $('legend').querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
  if (entry && button) button.setAttribute('aria-pressed', 'true');
  const count = active.visibleSamples.features.length;
  const plotted = mapView.setSamples(active.visibleSamples);
  page = 0;
  seekTimeline(timelineSlider.valueAsNumber);
  if (playback) startPlayback();
  drawComparisonLayers();
  if (detectedOnly()) refreshSiteOverlay();
  if (active.map.pciRat && !keepViewport && !followingTimeline()) {
    const cells = entry && $('show-sites').checked
      ? linkedCells({ sites: displayedSiteOverlay().sites, pciRat: active.map.pciRat }, active.visibleSamples) : [];
    mapView.fit(cells);
  }
  $('legend-filter-status').textContent = entry
    ? `${format(count)} of ${format(active.map.samples.features.length)} mapped samples match: ${entry.label}.`
      + (plotted < count ? ` Map preview draws ${format(plotted)} points.` : '')
    : 'Sample filter cleared.';
}

const timelineSlider = $('timeline-slider');
const timelinePlay = $('timeline-play');
const timelineSpeed = $('timeline-speed');
const timelineFollow = $('timeline-follow');
const highlightConnected = $('highlight-connected-cell');
let playback;

const followingTimeline = () => timelineFollow.checked && active?.timeline && active.playbackRows.length > 0;
function updatePlaybackLocation() {
  const highlight = highlightConnected.checked && timelineSlider.valueAsNumber < active.timeline.length;
  const latest = highlight || followingTimeline() ? active.timeline.latestFrame(active.playbackRows) : [];
  if (followingTimeline()) mapView.centerSample(latest.at(-1));
  mapView.setPlaybackCells(highlight ? latest : []);
}

function updatePlaybackButton() {
  const label = playback ? 'Pause' : 'Play';
  timelinePlay.title = label;
  timelinePlay.setAttribute('aria-label', label);
  timelinePlay.classList.toggle('playing', Boolean(playback));
}

function pauseTimeline() {
  clearInterval(playback?.timer);
  playback = undefined;
  updatePlaybackButton();
}

function resetTimeline() {
  pauseTimeline();
  mapView?.setPlaybackCells([]);
  $('map-timeline').hidden = true;
  if (active) {
    delete active.timeline;
    delete active.playbackRows;
  }
}

function seekTimeline(index) {
  const { timeline, visibleSamples: { features } } = active;
  const frame = timeline?.frame(index);
  const includes = frame?.includes;
  mapView.setTimeFilter(includes);
  active.playbackRows = includes ? features.filter(({ time, properties }) => includes(time, properties.LOG_ROW)) : features;
  const count = active.playbackRows.length;
  if (frame) {
    timelineSlider.value = index;
    const position = `${frame.label} · ${format(count)} / ${format(features.length)} points`;
    $('timeline-position').textContent = position;
    timelineSlider.setAttribute('aria-valuetext', position);
    updatePlaybackLocation();
    if (index === timeline.length) pauseTimeline();
  }
  const pages = Math.max(1, Math.ceil(count / 100));
  page = Math.min(page, pages - 1);
  active.pages = pages;
  renderPagination();
  renderTable();
}

timelineSlider.addEventListener('input', () => {
  pauseTimeline();
  seekTimeline(timelineSlider.valueAsNumber);
});
$('timeline-end').addEventListener('click', () => seekTimeline(active.timeline.length));
timelineFollow.addEventListener('change', updatePlaybackLocation);
highlightConnected.addEventListener('change', () => {
  if (active?.timeline) updatePlaybackLocation();
});
timelineSpeed.addEventListener('change', () => playback?.tick());
timelinePlay.addEventListener('click', () => {
  if (playback) return pauseTimeline();
  if (timelineSlider.valueAsNumber === active.timeline.length) seekTimeline(0);
  startPlayback();
});

function startPlayback() {
  clearInterval(playback?.timer);
  const counts = active.timeline.pointCounts(previewSamples(active.visibleSamples.features));
  const advance = playbackClock(counts, timelineSlider.valueAsNumber, performance.now(), Number(timelineSpeed.value));
  const tick = () => {
    const next = advance(performance.now(), Number(timelineSpeed.value));
    if (next !== timelineSlider.valueAsNumber) seekTimeline(next);
  };
  playback = { tick, timer: setInterval(tick, 50) };
  updatePlaybackButton();
}

function renderSwatches(element, entries) {
  list(element, entries.map(entry => entry.label));
  [...element.children].forEach((item, index) => {
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    swatch.style.backgroundColor = entries[index].color;
    swatch.setAttribute('aria-hidden', 'true');
    item.prepend(swatch);
  });
}

const detectedOnly = () => $('site-detected-only').checked;

function siteOverlay() {
  const { map, visibleSamples } = active;
  const overlay = { sites: map.sites, sectors: mapSectors(map, $('site-pci-colors').checked) };
  return detectedOnly() ? detectedCellOverlay({ ...overlay, pciRat: map.pciRat }, visibleSamples) : overlay;
}

function updateCellLegendGroups() {
  active.siteOverlay = siteOverlay();
  active.cellLegendGroups = sectorLegendGroups(active.siteOverlay.sectors);
  const available = new Set(active.cellLegendGroups.flatMap(({ entries }) => entries.map(({ key }) => key)));
  for (const key of active.selectedCellKeys) if (!available.has(key)) active.selectedCellKeys.delete(key);
}

function displayedSiteOverlay() {
  return filterCellOverlay(active.siteOverlay, active.selectedCellKeys);
}

function refreshSiteOverlay() {
  if (!active?.map) return;
  updateCellLegendGroups();
  mapView.setSiteOverlay(displayedSiteOverlay());
  renderSectorLegend();
}

function sectorLegend(visibleOnly = false) {
  if (!$('show-sites').checked || active?.mode !== 'map' || !active.map) return [];
  if (!visibleOnly || !active.selectedCellKeys.size) return active.cellLegendGroups;
  return sectorLegendGroups(displayedSiteOverlay().sectors);
}

function updateCellLegendSelection() {
  const { selectedCellKeys } = active;
  for (const button of $('sector-legend').querySelectorAll('button[data-cell-key]')) {
    button.setAttribute('aria-pressed', String(selectedCellKeys.has(button.dataset.cellKey)));
  }
}

function selectCellLegendValue(key) {
  if (!active?.map) return;
  const { selectedCellKeys } = active;
  if (!selectedCellKeys.delete(key)) selectedCellKeys.add(key);
  mapView.setSiteOverlay(displayedSiteOverlay());
  updateCellLegendSelection();
}

function renderSectorLegend() {
  const groups = sectorLegend();
  $('sector-key').hidden = !groups.length;
  $('sector-legend').replaceChildren(...groups.map(({ rat, entries }) => {
    const row = document.createElement('div'), title = document.createElement('h5'), values = document.createElement('ul');
    title.textContent = rat;
    renderSwatches(values, entries);
    [...values.children].forEach((item, index) => {
      const { key, label } = entries[index];
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.cellKey = key;
      button.setAttribute('aria-label', `${rat} ${label}`);
      button.setAttribute('aria-controls', 'survey-map');
      button.append(...item.childNodes);
      button.addEventListener('click', () => selectCellLegendValue(key));
      item.append(button);
    });
    row.append(title, values);
    return row;
  }));
  if (groups.length) updateCellLegendSelection();
}

function controls() {
  $('files').disabled = restoring || importing || reporting;
  $('workspace').disabled = restoring || importing || reporting || $('catalogs').disabled || $('plans').disabled;
  $('report').disabled = importing || reporting || !surveys.length;
  $('clear').disabled = importing || reporting || !surveys.length;
  $('clear').hidden = !surveys.length;
  for (const control of $('source-list').querySelectorAll('button, select, .workbook-name input[type="text"]')) control.disabled = importing || reporting;
  if ((importing || reporting) && editingMarkers) stopMarkerEditing();
  $('edit-markers').disabled = importing || reporting || editingMarkers;
}

function filename(value) {
  return value.trim().replace(/[^a-z0-9-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 100).toLowerCase() || 'survey';
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

const cell = value => escapeMarkup(typeof value === 'number' ? format(value) : value ?? 'Not reported');
const table = (headers, rows) =>
  `<table aria-labelledby="source-table-title"><thead><tr>${headers.map(header => `<th scope="col">${cell(header)}</th>`).join('')}</tr></thead>
   <tbody>${rows.map(([label, ...values]) => `<tr><th scope="row">${cell(label)}</th>${values.map(value => `<td>${cell(value)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

const mapGlyph = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3zM9 3v15M15 6v15"/></svg>';

function renderTable() {
  if (!active || !$('data-details').open) return;
  const { mode, title, items, rows } = active;
  const mapRows = mode === 'map' ? active.playbackRows?.slice(page * 100, (page + 1) * 100) || [] : [];
  const heading = $('source-table-title');
  heading.textContent = mode === 'series' ? `${title}: source samples on this page` : title;
  if (mode === 'map') {
    const suffix = document.createElement('span');
    const description = document.createElement('em');
    description.textContent = 'geolocated samples on this page';
    suffix.append(': ', description);
    heading.append(suffix);
  }
  $('table').innerHTML = mode === 'map'
    ? table(['Workbook', 'Row', 'Longitude', 'Latitude', 'Value', 'Network', 'LTE association', 'NR association', 'Site link'],
      mapRows.map(({ geometry, properties: props }) => [
        props.WORKBOOK, props.LOG_ROW, ...geometry.coordinates.map(String), props.CATEGORY || (props.VALUE == null ? null : sampleValue(props)), props.NETWORK,
        cellDescription(props, 'L') || null, cellDescription(props, 'N') || null, '—',
      ]))
    : mode === 'series'
    ? table(['Device', 'Workbook row position', 'Value'], rows)
    : table([mode === 'histogram' ? 'Range or category' : 'Statistic', ...items.map(({ name }) => name)],
      rows.map(({ label, values }) => [label, ...values]));
  if (mode === 'map') $('table').querySelectorAll('tbody tr').forEach((row, index) => {
    const sample = mapRows[index];
    if (!sample.siteLinks) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'source-map-button';
    button.innerHTML = mapGlyph;
    button.title = 'Show on map';
    button.setAttribute('aria-label', `Show ${sample.properties.WORKBOOK} row ${sample.properties.LOG_ROW} on map`);
    button.addEventListener('click', () => {
      $('show-sites').checked = true;
      updateSiteControls();
      mapView.setCells(true);
      renderSectorLegend();
      mapView.selectSample(sample);
      $('survey-map').focus();
    });
    row.lastElementChild.replaceChildren(button);
  });
}

function renderChart(preserveSelection = false) {
  const key = $('metric').value;
  const mode = $('mode').value;
  const title = metricName(key);
  const views = explorerViews();
  const allItems = datasets(views, key, mode);
  if (!allItems.length) return;
  const groups = groupDatasets(allItems);
  const group = $('workbook-group').selectedIndex;
  const items = groups[group];
  const groupSuffix = groups.length > 1 ? `-group-${group + 1}` : '';
  const isMap = mode === 'map';
  const fullRows = mode === 'series' || isMap ? [] : sourceTable(items);
  const perPage = mode === 'series' ? 100 : binsPerPage;
  const total = isMap ? 1 : mode === 'series' ? items.reduce((count, item) => count + item.data.length, 0) : fullRows.length;
  const pages = Math.max(1, Math.ceil(total / perPage));
  page = Math.min(page, pages - 1);
  const start = page * perPage;
  const rows = mode === 'series' ? [] : fullRows.slice(start, start + perPage);
  if (mode === 'series') {
    let remainingOffset = start;
    for (const item of items) {
      if (remainingOffset >= item.data.length) {
        remainingOffset -= item.data.length;
        continue;
      }
      rows.push(...item.data.slice(remainingOffset, remainingOffset + perPage - rows.length)
        .map(([position, value]) => [item.name, position, value]));
      remainingOffset = 0;
      if (rows.length === perPage) break;
    }
  }
  const plot = mode === 'statistics' || isMap ? null : chart(title, mode, items, mode === 'series' ? 0 : page);
  active = { key, title, mode, items, rows, plot, pages, groupSuffix, views };
  $('chart-title').textContent = `${title} — ${modes[mode]}`;
  const missing = views.length - allItems.length;
  const dropSeries = key === callDropKey && mode === 'series';
  const interpretation = dropSeries
    ? total ? 'Each point marks a detected call drop. Workbook row positions are not time-aligned.' : 'No call drops detected in this workbook group.'
    : mode === 'histogram'
    ? 'Counts and ranges come from the workbooks. An omitted bin is not a reported zero.'
    : mode === 'series'
      ? `Workbook row positions are not time-aligned. For dense traces, the plot keeps up to ${markLimit} points per device; the source table retains every numeric reading.`
      : isMap ? '' : 'Statistics are displayed as reported, not recalculated across devices.';
  const availability = missing ? `${missing} of ${views.length} selected workbooks did not report this view.` : '';
  $('interpretation').textContent = [interpretation, availability].filter(Boolean).join(' ');
  $('interpretation').hidden = !interpretation && !availability;
  $('visual').hidden = !plot;
  $('visual').innerHTML = plot ? toSvg(plot) : '';
  for (const id of ['export-chart', 'copy-plot', 'export-both']) $(id).hidden = !plot && !isMap;
  if (!isMap) setMapImageActions(false);
  updateImageLabels();
  if (isMap) renderLegend('Legend', []);
  else if (dropSeries) renderLegend('Legend', dropSeriesLegend(items));
  else renderLegend('Legend', items.map(({ name, color }) => ({ label: name, color })));
  renderPagination();
  $('map-panel').hidden = !isMap;
  if (isMap) {
    renderComparisonChoices();
    renderMap(preserveSelection);
  }
  else resetMap();
  if (mode === 'statistics') $('data-details').open = true;
  renderTable();
}

function renderPagination() {
  const { mode, pages } = active;
  $('pagination').hidden = pages <= 1 || mode !== 'histogram';
  $('source-pagination').hidden = pages <= 1;
  for (const prefix of ['', 'source-']) {
    $(`${prefix}previous`).setAttribute('aria-disabled', String(page === 0));
    $(`${prefix}next`).setAttribute('aria-disabled', String(page >= pages - 1));
  }
  $('page').textContent = `Page ${page + 1} of ${pages}`;
  const sourcePage = $('source-page');
  const description = `Source values ${page + 1} of ${pages}`;
  sourcePage.setAttribute('aria-live', mode === 'histogram' || playback ? 'off' : 'polite');
  if (sourcePage.textContent !== description) sourcePage.textContent = description;
}

function resetMap() {
  resetTimeline();
  collapseMap();
  mapRequest?.abort();
  mapRequest = undefined;
  clearComparisons();
  stopMarkerEditing();
  basemapReady = false;
  $('site-controls').hidden = true;
  mapView?.setBasemap('local');
  mapView?.clear();
}

function setMapActions(disabled) {
  for (const id of ['fit-map', 'download-kml', 'download-shp']) $(id).disabled = disabled;
  setMapImageActions(disabled);
}

function setMapImageActions(disabled) {
  for (const id of ['export-chart', 'copy-plot', 'export-legend', 'export-both']) $(id).disabled = disabled;
}

async function renderMap(preserveSelection = false, keepViewport = false) {
  resetTimeline();
  const replacing = Boolean(mapRequest);
  mapRequest?.abort();
  const controller = mapRequest = new AbortController();
  if (editingMarkers && markerEdits.size) active.views = explorerViews(true);
  clearComparisons();
  page = 0;
  delete active.map;
  delete active.visibleSamples;
  delete active.legendFilter;
  delete active.isolated;
  updateSiteControls();
  renderLegend('Legend', []);
  renderSectorLegend();
  active.pages = 1;
  renderPagination();
  renderTable();
  setMapActions(true);
  $('map-scale').hidden = true;
  const canChooseLegend = active.views.length > 1 && supportsMapThresholds(active.key);
  $('map-legend-field').hidden = !canChooseLegend;
  const legendMode = canChooseLegend ? ($('map-legend').checked ? 'thresholds' : 'ue') : 'auto';
  const plan = planFor(active.views[active.items[0].index]);
  const planar = Boolean(plan?.planar);
  if (mapView && mapView.planar !== planar) {
    mapView.destroy();
    mapView = undefined;
    basemapReady = false;
  }
  if (!mapView) {
    mapView = createMapView($('survey-map'), $('basemap'), (message, retry) => {
      $('basemap-status').textContent = message;
      $('basemap-status').hidden = !message;
      $('retry-basemap').hidden = !retry;
    }, false,
      { planar, onRotate: storeBearing, onRotating: showPlanBearing, onComparisonLayout: updateComparisonControls,
        onCellDoubleClick: toggleMapCell });
    mapView.setSiteStyle(siteStyle());
    mapView.setHoverLinks($('show-hover-links').checked);
    if ($('basemap').querySelector(`option[value="${chosenBasemap}"]`)?.disabled) chosenBasemap = 'local';
  }
  mapPlan = plan;
  $('basemap').value = planar ? 'local' : chosenBasemap;
  $('basemap').disabled = planar;
  mapView.setFloorPlan(replacement && replacement.original === plan ? replacement.plan : plan || null);
  mapView.setPlanStyle({ transparency: plan?.transparency, hidden: plan?.hidden });
  mapView.setBearing(plan ? plan.bearing || 0 : outdoorBearing);
  updatePlanControls();
  if (!keepViewport) syncMarkerEditor();
  if (!keepViewport && (!preserveSelection || !mapView.selectedDevice())) mapView.clear();
  sourceStatus('map-status', 'Preparing map…');
  try {
    // Coalesce rapid switches before copying the workbooks and Actix snapshots into a new worker.
    if (replacing) {
      await new Promise(resolve => setTimeout(resolve, 100));
      if (controller.signal.aborted) return;
    }
    const { views } = active;
    const { map } = await gisRequest({ type: 'map', key: active.key, snapshots: planar ? [] : snapshots, legendMode,
      workbooks: active.items.map(({ index, tag, color }) => mapWorkbook(views[index], active.key, tag, color)) }, controller.signal);
    if (controller.signal.aborted) return;
    active.map = map;
    updateSiteControls();
    active.visibleSamples = map.samples;
    active.selectedCellKeys ??= new Set();
    updateCellLegendGroups();
    renderSectorLegend();
    const { title, entries, showCounts } = mapPointLegend(active.key, map, active.items);
    if (mapEventLegendEntry(active.key)) renderLegend(title, entries);
    else {
      active.legendFilter = mapLegendFilter(map, entries);
      renderLegend(title, active.legendFilter.entries, active.legendFilter, showCounts);
    }
    active.timeline = sampleTimeline(map.samples.features);
    if (active.timeline) {
      timelineSlider.max = active.timeline.length;
      timelineSlider.setAttribute('aria-label', active.timeline.recorded ? 'Survey time' : 'Survey log row');
      $('map-timeline').hidden = false;
    }
    const visibleOverlay = displayedSiteOverlay();
    const { plotted, sitesPlotted } = mapView.render({ ...map, ...visibleOverlay },
      $('show-sites').checked, preserveSelection, keepViewport);
    const count = map.samples.features.length, siteCount = map.sites.features.length;
    basemapReady ||= Boolean(count || plan);
    mapView.setBasemap(basemapReady ? chosenBasemap : 'local');
    updatePlanControls();
    $('map-scale').hidden = !map.ueColors;
    $('map-scale').textContent = map.ueColors ? 'Point colours identify the UE, not the KPI value.' : '';
    sourceStatus('map-status', `${format(count)} ${plan ? `samples on floor plan ${plan.name}` : `geolocated ${count === 1 ? 'sample' : 'samples'}`}`
      + (planar ? ' (not georeferenced: blank basemap, no Actix matching or KML/SHP export).' : ` · ${format(siteCount)} associated Actix ${siteCount === 1 ? 'cell' : 'cells'}.`)
      + (plotted < count || sitesPlotted < visibleOverlay.sites.features.length ? ` Map preview shows ${format(plotted)} samples and ${format(sitesPlotted)} cells; GIS downloads include all points.` : ''));
    setMapActions(!count);
    if (planar) for (const id of ['download-kml', 'download-shp', 'basemap']) $(id).disabled = true;
    seekTimeline(active.timeline?.length);
    void renderComparisons();
  } catch (error) {
    if (!controller.signal.aborted) sourceStatus('map-status', `Map could not be prepared: ${error.message}`, true);
  } finally {
    if (mapRequest === controller) mapRequest = undefined;
  }
}

function comparisonJobs() {
  return keys.filter(key => key !== active.key).flatMap(key => {
    const items = active.items.filter(({ index }) => {
      const view = active.views[index];
      const metric = view.metrics.find(metric => metric.key === key);
      return metric && hasMappedSamples(view, metric);
    }).map(({ index, tag, color, name }) => ({ index, tag, color, name }));
    return items.length ? [{ key, items }] : [];
  });
}

function renderComparisonChoices() {
  const jobs = comparisonJobs();
  $('kpi-comparison').hidden = !jobs.length;
  $('kpi-comparison-options').replaceChildren(...jobs.map(({ key }) => {
    const choice = document.createElement('tr');
    const kpi = document.createElement('th');
    const offsets = document.createElement('td');
    kpi.scope = 'row';
    const label = document.createElement('label');
    const box = document.createElement('input');
    const text = document.createElement('span');
    const name = metricName(key);
    label.className = 'checkbox-label';
    label.title = name;
    box.type = 'checkbox';
    box.value = key;
    box.checked = chosenComparisons.has(key);
    text.textContent = name;
    label.append(box, text);
    const controls = document.createElement('div');
    controls.className = 'kpi-comparison-offsets';
    controls.setAttribute('role', 'group');
    controls.setAttribute('aria-label', `${name} offsets`);
    for (const [axis, direction] of ['X', 'Y'].entries()) {
      const field = document.createElement('label');
      const input = document.createElement('input');
      field.textContent = direction;
      input.setAttribute('aria-label', `${name} ${direction} offset (px)`);
      input.type = 'number';
      input.required = true;
      input.addEventListener('input', () => {
        if (!input.validity.valid) return;
        const index = [...$('kpi-comparison-options').querySelectorAll('input:checked')].indexOf(box);
        const offset = [...offsetForComparison(key, index)];
        offset[axis] = input.valueAsNumber;
        customComparisonOffsets.set(key, offset);
        drawComparisonLayers();
      });
      input.addEventListener('change', () => input.reportValidity());
      field.append(input);
      controls.append(field);
    }
    kpi.append(label);
    offsets.append(controls);
    choice.append(kpi, offsets);
    return choice;
  }));
  updateComparisonControls();
}

function offsetForComparison(key, index) {
  return customComparisonOffsets.get(key) ?? mapView?.comparisonOffsetAt(index);
}

function updateComparisonControls() {
  let count = 0;
  for (const choice of $('kpi-comparison-options').children) {
    const box = choice.querySelector('input[type="checkbox"]');
    const offset = box.checked ? offsetForComparison(box.value, count) : undefined;
    if (box.checked) count++;
    const [xInput, yInput] = choice.querySelectorAll('input[type="number"]');
    xInput.disabled = yInput.disabled = !offset;
    xInput.value = offset?.[0] ?? '';
    yInput.value = offset?.[1] ?? '';
  }
  $('kpi-comparison-count').textContent = count ? `(${count})` : '';
}

function clearComparisons() {
  comparisonRequest?.abort();
  comparisonRequest = undefined;
  if (active?.comparisons) {
    delete active.comparisons;
    setLegendTitle(active.legend.title);
  }
  mapView?.setComparisons([]);
  updateComparisonControls();
  $('kpi-comparison-legends').replaceChildren();
  $('kpi-comparison-legends').hidden = true;
  $('kpi-comparison-status').hidden = true;
  $('kpi-comparison-status').textContent = '';
}

function drawComparisonLayers(fitIfHidden = false) {
  if (!active?.comparisons?.length) return;
  const filter = active.isolated
    ? new Set(active.visibleSamples.features.map(({ properties }) => sampleIdentity(properties))) : undefined;
  mapView.setComparisons(active.comparisons.map(({ key, name, points, sites }) => ({
    key, name, points, sites, offset: customComparisonOffsets.get(key),
  })), filter, fitIfHidden && !followingTimeline());
}

async function renderComparisons() {
  clearComparisons();
  if (!active?.map) return;
  const jobs = comparisonJobs().filter(({ key }) => chosenComparisons.has(key));
  if (!jobs.length) {
    setMapImageActions(!active.map.samples.features.length);
    return;
  }
  const controller = comparisonRequest = new AbortController();
  const status = $('kpi-comparison-status');
  status.hidden = false;
  status.textContent = 'Preparing KPI comparisons…';
  setMapImageActions(true);
  try {
    const { comparisons } = await gisRequest({
      type: 'comparisons', snapshots: mapPlan?.planar ? [] : snapshots,
      jobs: jobs.map(({ key, items }) => ({
        key, items, workbooks: items.map(({ index, tag, color }) => mapWorkbook(active.views[index], key, tag, color)),
      })),
    }, controller.signal);
    if (comparisonRequest !== controller) return;
    active.comparisons = comparisons;
    drawComparisonLayers(true);
    $('legend-title').textContent = `Primary · ${active.title}`;
    $('legend-title').hidden = false;
    const container = $('kpi-comparison-legends');
    container.hidden = false;
    container.replaceChildren(...comparisons.map(({ name, entries, count, points }, index) => {
      const section = document.createElement('section');
      const heading = document.createElement('h4');
      heading.textContent = `${index + 1} · ${name}`;
      section.append(heading);
      if (entries.length) {
        const ul = document.createElement('ul');
        renderSwatches(ul, entries);
        section.append(ul);
      }
      if (!count || count > points.length) {
        const note = document.createElement('p');
        note.textContent = count ? `Showing up to ${format(points.length)} of ${format(count)} samples.` : 'No mapped points.';
        section.append(note);
      }
      return section;
    }));
    status.textContent = `${comparisons.length} additional ${comparisons.length === 1 ? 'KPI' : 'KPIs'} shown.`;
  } catch (error) {
    if (comparisonRequest !== controller) return;
    clearComparisons();
    status.hidden = false;
    status.textContent = `KPI comparison failed: ${error.message}`;
    setMapImageActions(!active.map.samples.features.length);
  } finally {
    if (comparisonRequest === controller) {
      comparisonRequest = undefined;
      setMapImageActions(!active.map.samples.features.length);
    }
  }
}

$('kpi-comparison-options').addEventListener('change', ({ target }) => {
  if (!target.matches('input[type="checkbox"]')) return;
  if (target.checked) chosenComparisons.add(target.value);
  else chosenComparisons.delete(target.value);
  updateComparisonControls();
  void renderComparisons();
});

let editingMarkers = false;
let markerPaths = [];
const markerEdits = new Map();
let replacement, replacementRequest;
function stopMarkerEditing() {
  const wasEditing = editingMarkers;
  editingMarkers = false;
  if (replacement && mapPlan === replacement.original) mapView?.setFloorPlan(mapPlan);
  replacement = replacementRequest = undefined;
  if (markerEdits.size) {
    markerEdits.clear();
    if (active) active.views = explorerViews();
  }
  $('replacement-image').disabled = $('save-marker-edits').disabled = false;
  $('replacement-alignment').hidden = true;
  $('edit-markers').disabled = false;
  $('edit-markers').setAttribute('aria-pressed', 'false');
  $('marker-editor').hidden = true;
  $('marker-status').textContent = '';
  if (wasEditing) mapView?.editMarkers();
}

function syncMarkerEditor() {
  const selected = markerPaths[$('marker-path').selectedIndex]?.path;
  markerPaths = mapPlan ? [{ path: mapPlan, name: mapPlan.name }] : active.items.flatMap(({ index }) => {
    const { sourceIndex } = active.views[index];
    const survey = surveys[sourceIndex];
    return survey.outdoorPath ? [{ path: survey.outdoorPath, name: `${sourceIndex + 1} · ${workbookName(survey)}` }] : [];
  });
  markerPaths = markerPaths.filter(({ path }) => path.markers.length);
  $('edit-markers').hidden = !markerPaths.length;
  $('replace-plan').hidden = !mapPlan;
  if (replacement && replacement.original !== mapPlan) stopMarkerEditing();
  if (!markerPaths.length) stopMarkerEditing();
  $('marker-path').replaceChildren(...markerPaths.map(({ name }) => new Option(name)));
  if (selected) $('marker-path').selectedIndex = Math.max(0, markerPaths.findIndex(({ path }) => path === selected));
  if (editingMarkers) {
    if (replacement?.aligning) showReplacementHandles();
    else showMarkerPath();
  }
}

function showMarkerPath() {
  const { path } = markerPaths[$('marker-path').selectedIndex];
  const markers = markerEdits.get(path) ?? path.markers;
  mapView.editMarkers(markers, (index, point) => {
    if (!editingMarkers || importing || reporting) return false;
    if (!point.every(Number.isFinite) || (!path.planar && !validCoordinates(...point))) {
      $('marker-status').textContent = 'Marker not moved: drop it within the map’s coordinate range.';
      return false;
    }
    const updated = (markerEdits.get(path) ?? path.markers).map((marker, i) => i === index ? point : marker);
    markerEdits.set(path, updated);
    active.views = explorerViews(true);
    void renderMap(false, true);
    $('marker-status').textContent = `Marker ${index + 1} moved; survey points repositioned.`;
    return true;
  });
}

$('edit-markers').addEventListener('click', () => {
  editingMarkers = true;
  $('edit-markers').setAttribute('aria-pressed', 'true');
  $('edit-markers').disabled = true;
  $('marker-editor').hidden = false;
  showMarkerPath();
  $('marker-path').focus();
  mapView.fit();
});
$('marker-path').addEventListener('change', () => {
  if (replacement?.aligning) showReplacementHandles();
  else showMarkerPath();
  mapView.fit();
});

function showReplacementHandles() {
  const { corners } = replacement.plan;
  const centre = corners[1].map((value, axis) => (value + corners[2][axis]) / 2);
  const names = ['Top left corner', 'Top right corner', 'Bottom left corner', 'Move floor plan'];
  mapView.editMarkers([...corners, centre], (index, point) => {
    const moved = corners.map((corner, i) => index === 3
      ? corner.map((value, axis) => value + point[axis] - centre[axis])
      : i === index ? point : corner);
    if (!previewReplacement(moved)) return false;
    queueMicrotask(() => {
      if (!replacement) return;
      const focused = document.activeElement?.getAttribute('aria-label') === names[index];
      showReplacementHandles();
      if (focused) $('survey-map').querySelector(`.path-marker[aria-label="${names[index]}"]`)?.focus();
    });
    return true;
  }, { names, help: 'replacement-help' });
}

function previewReplacement(corners) {
  try {
    if (!corners.every(point => point.every(Number.isFinite) && (mapPlan.planar || validCoordinates(...point)))) {
      throw new Error('Keep all corners within the map’s coordinate range.');
    }
    affineTransform([[0, 0], [1, 0], [0, 1]].map((pixel, index) => ({ pixel, world: corners[index] })));
    replacement.plan = { ...replacement.plan, corners, orientationConfirmed: false };
    mapView.setFloorPlan(replacement.plan);
    $('marker-status').textContent = 'Previewing floor-plan alignment. Select Save edits to apply it.';
    return true;
  } catch (error) {
    $('marker-status').textContent = `Alignment not applied: ${error.message}`;
    return false;
  }
}

$('replacement-image').addEventListener('change', async ({ target }) => {
  const [image] = target.files;
  target.value = '';
  if (!image || !editingMarkers || !mapPlan) return;
  const original = mapPlan;
  const request = replacementRequest = planRequest({ image, replacement: true });
  target.disabled = $('save-marker-edits').disabled = true;
  $('marker-status').textContent = 'Preparing BMP preview…';
  try {
    const encoded = await request;
    if (replacementRequest !== request || !editingMarkers || mapPlan !== original) return;
    const previous = replacement?.plan ?? original;
    const [origin, right, down] = previous.corners;
    const ratio = (encoded.width / encoded.height) / (previous.width / previous.height);
    const resize = (corner, factor) => corner.map((value, axis) => origin[axis] + (value - origin[axis]) * factor);
    const corners = [origin, resize(right, Math.min(1, ratio)), resize(down, Math.min(1, 1 / ratio))];
    const name = image.name.replace(/\.[^.]+$/, '');
    replacement = { original, aligning: true, plan: { ...original, ...encoded, corners, imageName: `${name}.bmp`, name,
      orientationConfirmed: false } };
    $('replacement-alignment').hidden = false;
    $('toggle-plan-handles').textContent = 'Edit path markers';
    $('replacement-georeference').hidden = !original.planar;
    for (const field of $('replacement-georeference').querySelectorAll('input')) field.value = '';
    $('replacement-scale').value = '100';
    $('replacement-turn').value = '0';
    previewReplacement(corners);
    showReplacementHandles();
    mapView.fit();
  } catch (error) {
    if (replacementRequest === request) $('marker-status').textContent = `Floor plan not replaced: ${error.message}`;
  } finally {
    if (replacementRequest === request) {
      replacementRequest = undefined;
      target.disabled = $('save-marker-edits').disabled = false;
    }
  }
});

$('toggle-plan-handles').addEventListener('click', event => {
  replacement.aligning = !replacement.aligning;
  event.target.textContent = replacement.aligning ? 'Edit path markers' : 'Align replacement';
  if (replacement.aligning) showReplacementHandles();
  else showMarkerPath();
});

$('apply-plan-alignment').addEventListener('click', () => {
  const scale = $('replacement-scale'), turn = $('replacement-turn');
  if (!replacement || !scale.reportValidity() || !turn.reportValidity()) return;
  if (previewReplacement(mapView.adjustPlanCorners(replacement.plan.corners, scale.valueAsNumber / 100, turn.valueAsNumber))) {
    scale.value = '100';
    turn.value = '0';
    if (replacement.aligning) showReplacementHandles();
  }
});

$('cancel-marker-edits').addEventListener('click', () => {
  const moved = markerEdits.size > 0;
  stopMarkerEditing();
  if (moved) void renderMap(false, true);
  $('edit-markers').focus();
  $('marker-status').textContent = 'Edits discarded.';
});

$('save-marker-edits').addEventListener('click', () => {
  if (!editingMarkers || replacementRequest) return;
  let plan;
  if (replacement) {
    const { original } = replacement;
    plan = { ...replacement.plan, markers: markerEdits.get(original) ?? original.markers };
    if (plan.planar) {
      const fields = [...$('replacement-georeference').querySelectorAll('input')].map(field => field.value.trim());
      if (fields.some(Boolean)) {
        const corners = fields.map(field => field.split(',').map(value => value.trim()).map(value => value ? Number(value) : NaN));
        if (!corners.every(point => point.length === 2 && validCoordinates(...point))) {
          $('marker-status').textContent = 'Floor plan not saved: enter valid longitude, latitude pairs for all three corners.';
          return;
        }
        try {
          plan = georeferencePlan(plan, corners);
        } catch (error) {
          $('marker-status').textContent = `Floor plan not saved: ${error.message}`;
          return;
        }
      }
    }
    plans = plans.map(candidate => candidate === original ? plan : candidate);
  }
  const changed = markerEdits.size > 0 || plan;
  for (const [path, markers] of markerEdits) path.markers = markers;
  stopMarkerEditing();
  if (changed) {
    active.views = explorerViews();
    if (plan) {
      renderPlans();
      renderWorkbookList();
    }
    void renderMap(false, !plan);
    persistIfKept();
  }
  $('edit-markers').focus();
  $('marker-status').textContent = changed ? 'Edits saved.' : 'No edits to save.';
});

function renderGroups(preserveSelection = false, preferredGroup = 0) {
  const views = explorerViews();
  const groups = groupDatasets(datasets(views, $('metric').value, $('mode').value));
  const select = $('workbook-group');
  select.replaceChildren();
  for (const items of groups) {
    const first = views[items[0].index].sourceIndex + 1;
    const last = views[items.at(-1).index].sourceIndex + 1;
    const plan = items[0].plan && plans.find(item => item.id === items[0].plan);
    select.add(new Option(`${first === last ? `Workbook ${first}` : `Workbooks ${first}–${last}`}${plan ? ` · ${plan.name}` : ''}`));
  }
  $('workbook-groups').hidden = groups.length <= 1;
  if (preferredGroup < groups.length) select.selectedIndex = preferredGroup;
  if (preserveSelection) {
    const device = mapView?.selectedDevice();
    const index = groups.findIndex(items => items.some(item => item.tag === device));
    if (index >= 0) select.selectedIndex = index;
  }
  page = 0;
  renderChart(preserveSelection);
}

function renderModes(preferred, preserveSelection = false, preferredGroup = 0) {
  const key = $('metric').value, views = explorerViews();
  const available = Object.keys(modes).filter(mode => datasets(views, key, mode).length);
  $('mode').replaceChildren(...available.map(mode => new Option(modes[mode], mode)));
  if (available.includes(preferred)) $('mode').value = preferred;
  else if (key === callDropKey && available.includes('series')) $('mode').value = 'series';
  renderGroups(preserveSelection && $('mode').value === 'map', preferredGroup);
}

function removeWorkbook(index) {
  const [removed] = surveys.splice(index, 1);
  selectedWorkbooks?.delete(removed);
  if (!surveys.length) selectedWorkbooks = null;
  renderSurvey(false);
  sourceStatus('status', `Removed ${workbookName(removed)}. ${surveys.length
    ? `${surveys.length} ${surveys.length === 1 ? 'workbook' : 'workbooks'} remaining.`
    : 'No workbooks imported.'}`);
  const buttons = $('source-list').querySelectorAll('button[data-remove]');
  (buttons[Math.min(index, buttons.length - 1)] || $('files')).focus();
  if ($('keep-imports').checked) void persistImports();
}

const rowSurvey = new WeakMap();
const workbookDescription = survey => survey.displayName || `${deviceName(survey)} · ${survey.filename}`;

function updateWorkbookRow(row, index) {
  const survey = rowSurvey.get(row);
  const position = index + 1;
  const name = workbookName(survey);
  row.querySelector('.workbook-position').textContent = position;
  row.querySelector('[data-sort-handle]')?.setAttribute('aria-label', `Reorder workbook ${position}: ${name}`);
  row.querySelector('[data-remove]').setAttribute('aria-label', `Remove workbook ${position}: ${name}`);
  const planLabel = row.querySelector('.plan-select > .visually-hidden');
  if (planLabel) planLabel.textContent = `Floor plan for workbook ${position}: ${name}`;
  row.querySelector('[data-sort-select]')?.setAttribute('aria-label', `Select workbook to move: ${name}`);
}

const workbookSort = sortableList($('source-list'), (row, rows, group) => {
  surveys = rows.map(item => rowSurvey.get(item));
  rows.forEach(updateWorkbookRow);
  renderSurvey(false, false);
  const first = rows.indexOf(group[0]) + 1;
  sourceStatus('status', group.length > 1
    ? `Moved ${group.length} workbooks to positions ${first}–${first + group.length - 1}.`
    : `${workbookName(rowSurvey.get(row))} moved to position ${first}.`);
  persistIfKept();
}, {
  scroll: document.scrollingElement,
  blocked: () => importing || reporting,
});

function addWorkbookNameEditor(container, description, row, survey) {
  const input = document.createElement('input');
  input.type = 'text';
  input.required = true;
  input.setAttribute('aria-label', `Workbook name for ${survey.filename}`);
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'workbook-rename';
  edit.innerHTML = `<svg width="18" height="18" aria-hidden="true"><use href="#pencil-glyph"/></svg>`;
  const icon = edit.querySelector('use');
  const nameLabel = description.closest('label') || description;

  function showEditor(editing) {
    container.classList.toggle('is-renaming', editing);
    input.hidden = !editing;
    description.hidden = editing;
    description.textContent = workbookDescription(survey);
    description.title = survey.displayName ? `${description.textContent}\n${survey.filename}` : description.textContent;
    icon.setAttribute('href', editing ? '#save-glyph' : '#pencil-glyph');
    edit.setAttribute('aria-label', `${editing ? 'Save name for' : 'Rename'} ${workbookName(survey)}`);
    edit.title = editing ? 'Save workbook name' : 'Rename workbook';
  }

  function saveName() {
    const name = input.value.trim();
    input.setCustomValidity(name ? '' : 'Enter a workbook name.');
    if (!input.reportValidity()) return;
    if (name !== workbookName(survey)) {
      survey.displayName = name;
      positioned.delete(survey);
      const index = surveys.indexOf(survey);
      updateWorkbookRow(row, index);
      const choice = $('explorer-workbook-list').children[index];
      choice.title = choice.lastElementChild.textContent = workbookDescription(survey);
      renderChart(true);
      persistIfKept();
      sourceStatus('status', `Workbook renamed to ${name}.`);
    }
    showEditor(false);
    edit.focus();
  }

  edit.addEventListener('click', () => {
    if (!input.hidden) {
      saveName();
      return;
    }
    input.value = workbookName(survey);
    input.setCustomValidity('');
    showEditor(true);
    input.focus();
    input.select();
  });
  input.addEventListener('input', () => input.setCustomValidity(''));
  input.addEventListener('keydown', event => {
    if (event.isComposing || !['Enter', 'Escape'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Enter') saveName();
    else {
      showEditor(false);
      edit.focus();
    }
  });
  nameLabel.after(input, edit);
  showEditor(false);
}

function renderWorkbookList() {
  workbookSort.cancel();
  $('source-list').replaceChildren(...surveys.map((survey, index) => {
    const item = document.createElement('li');
    const position = document.createElement('strong');
    const label = document.createElement('span');
    const description = document.createElement('span');
    const button = document.createElement('button');
    rowSurvey.set(item, survey);
    description.className = 'workbook-name-text';
    position.className = 'workbook-position';
    item.append(position);
    label.className = 'workbook-name';
    if (surveys.length > 1) {
      const handle = document.createElement('button');
      handle.type = 'button';
      handle.dataset.sortHandle = '';
      handle.setAttribute('aria-describedby', 'workbook-order-hint');
      const glyph = document.createElement('span');
      glyph.setAttribute('aria-hidden', 'true');
      glyph.textContent = '\u22ee\u22ee';
      handle.append(glyph);
      item.append(handle);
      const selection = document.createElement('label');
      const checkbox = document.createElement('input');
      selection.className = 'checkbox-label';
      checkbox.type = 'checkbox';
      checkbox.dataset.sortSelect = '';
      selection.append(checkbox, description);
      label.append(selection);
    } else label.append(description);
    addWorkbookNameEditor(label, description, item, survey);
    button.type = 'button';
    button.className = 'danger-action';
    button.dataset.remove = '';
    button.textContent = '×';
    button.addEventListener('click', () => removeWorkbook(surveys.indexOf(survey)));
    item.append(label);
    if (plans.length) {
      const field = document.createElement('label');
      const select = document.createElement('select');
      field.className = 'plan-select';
      field.append(Object.assign(document.createElement('span'), { className: 'visually-hidden' }), select);
      if (CSS.supports('appearance: base-select') && 'HTMLSelectedContentElement' in window) {
        const selected = document.createElement('button');
        selected.type = 'button';
        selected.append(document.createElement('selectedcontent'));
        select.append(selected);
      }
      select.add(new Option('No floor plan', ''));
      for (const plan of plans) {
        const option = new Option('', plan.id);
        option.setAttribute('aria-label', `Floor plan: ${plan.name}`);
        const name = document.createElement('strong');
        name.textContent = plan.name;
        option.append('Floor plan: ', name);
        select.add(option);
      }
      select.value = planFor(survey) ? survey.planId : '';
      select.addEventListener('change', () => {
        if (select.value) survey.planId = select.value;
        else delete survey.planId;
        const plan = planFor(survey);
        sourceStatus('plan-status', `Workbook ${surveys.indexOf(survey) + 1} ${plan ? `placed on floor plan ${plan.name}` : 'uses its workbook positions'}.`);
        renderSurvey();
        persistIfKept();
      });
      item.append(field);
    }
    item.append(button);
    updateWorkbookRow(item, index);
    return item;
  }));
}

function renderSurvey(preferMap = true, rebuildSources = true, view) {
  $('results').hidden = !surveys.length;
  $('sources').hidden = !surveys.length;
  if (rebuildSources) renderWorkbookList();
  renderExplorerWorkbooks();
  renderExplorer(preferMap, view);
}

const workbookChoices = $('explorer-workbook-list');
const allWorkbooksChoice = $('explorer-workbooks-all');
let isolatedWorkbook = null;
let workbookViewUpdate;
function updateExplorerWorkbooks() {
  const count = selectedWorkbooks?.size ?? surveys.length;
  $('explorer-workbook-count').textContent = `(${count} of ${surveys.length})`;
  $('explorer-empty').hidden = !surveys.length || count > 0;
  allWorkbooksChoice.checked = count === surveys.length;
  allWorkbooksChoice.indeterminate = count > 0 && count < surveys.length;
}

function renderExplorerWorkbooks() {
  clearTimeout(workbookViewUpdate);
  isolatedWorkbook = null;
  $('explorer-workbooks').hidden = surveys.length < 2 && selectedWorkbooks?.size !== 0;
  workbookChoices.replaceChildren(...surveys.map((survey, index) => {
    const label = document.createElement('label');
    label.className = 'checkbox-label';
    const choice = document.createElement('input');
    let beforeClick;
    let pointerToggle = false;
    choice.type = 'checkbox';
    choice.checked = !selectedWorkbooks || selectedWorkbooks.has(survey);
    choice.addEventListener('change', () => {
      isolatedWorkbook = null;
      selectedWorkbooks ??= new Set(surveys);
      if (choice.checked) selectedWorkbooks.add(survey);
      else selectedWorkbooks.delete(survey);
      if (selectedWorkbooks.size === surveys.length) selectedWorkbooks = null;
      clearTimeout(workbookViewUpdate);
      if (pointerToggle) {
        // Keep the row stationary until the browser has a chance to deliver a double-click.
        mapRequest?.abort();
        workbookViewUpdate = setTimeout(syncExplorerWorkbookChoices, 500);
      } else syncExplorerWorkbookChoices();
      pointerToggle = false;
    });
    label.addEventListener('click', event => {
      // Capture the selection before the first native checkbox toggle in a double-click.
      if (event.detail === 1) {
        pointerToggle = true;
        beforeClick = { selectedWorkbooks: selectedWorkbooks && new Set(selectedWorkbooks), isolatedWorkbook };
      }
      if (event.detail === 2) event.preventDefault();
    });
    label.addEventListener('dblclick', event => {
      if (!beforeClick) return;
      event.preventDefault();
      const { selectedWorkbooks: previous, isolatedWorkbook: isolated } = beforeClick;
      beforeClick = undefined;
      if (isolated?.survey === survey) {
        selectedWorkbooks = isolated.previous;
        isolatedWorkbook = null;
      } else if ((previous?.size ?? surveys.length) > 1) {
        isolatedWorkbook = { survey, previous };
        selectedWorkbooks = new Set([survey]);
      } else {
        selectedWorkbooks = previous;
        isolatedWorkbook = isolated;
      }
      syncExplorerWorkbookChoices();
    });
    const text = document.createElement('span');
    const position = document.createElement('strong');
    position.textContent = index + 1;
    text.textContent = workbookDescription(survey);
    label.title = text.textContent;
    label.append(position, choice, text);
    return label;
  }));
  updateExplorerWorkbooks();
}

function syncExplorerWorkbookChoices() {
  clearTimeout(workbookViewUpdate);
  workbookChoices.querySelectorAll('input').forEach((choice, index) => {
    choice.checked = !selectedWorkbooks || selectedWorkbooks.has(surveys[index]);
  });
  updateExplorerWorkbooks();
  renderExplorer(false);
}

allWorkbooksChoice.addEventListener('change', () => {
  isolatedWorkbook = null;
  selectedWorkbooks = allWorkbooksChoice.checked ? null : new Set();
  syncExplorerWorkbookChoices();
});

function renderExplorer(preferMap, view) {
  const previous = view?.metric ?? $('metric').value;
  const views = explorerViews();
  keys = [...new Set(views.flatMap(survey => survey.metrics.map(metric => metric.key)))];
  $('explorer').hidden = !keys.length;
  $('metric').replaceChildren(...keys.map(key => new Option(metricName(key), key)));
  if (keys.includes(previous)) $('metric').value = previous;
  else if (keys.includes('LTE_UE_RSRP')) $('metric').value = 'LTE_UE_RSRP';
  if (keys.length && preferMap) {
    const mappable = new Set(views.flatMap(survey =>
      survey.metrics.filter(metric => hasMappedSamples(survey, metric)).map(metric => metric.key)));
    if (mappable.size && !mappable.has($('metric').value)) $('metric').value = mappable.values().next().value;
    renderModes(mappable.size ? 'map' : $('mode').value);
  } else if (keys.length) {
    renderModes(view?.mode ?? $('mode').value, false, view?.group);
  } else {
    resetMap();
    active = undefined;
    $('table').replaceChildren();
    $('visual').replaceChildren();
    $('legend').replaceChildren();
    $('legend-filter').hidden = true;
  }
  controls();
}

$('files').addEventListener('change', async event => {
  const files = [...event.target.files];
  event.target.value = '';
  if (!files.length) return;
  importing = true;
  controls();
  $('issues').hidden = true;
  sourceStatus('status', `Reading ${files.length} workbooks…`);
  try {
    const results = await importFiles(files, done => {
      sourceStatus('status', `Read ${done} of ${files.length} workbooks.`);
    });
    const imported = results.flatMap(result => result.survey ? [result.survey] : []);
    const issues = results.flatMap(({ survey, filename, error }) => survey
      ? survey.warnings.map(warning => `${survey.filename}: ${warning}`)
      : [`${filename}: ${error}`]);
    list($('issues'), issues);
    $('issues').hidden = !issues.length;
    if (imported.length) {
      const placed = assignPlans(imported, plans);
      const firstImport = !surveys.length;
      surveys = [...surveys, ...orderWorkbookBatch(imported)];
      if (firstImport) selectedWorkbooks = new Set([surveys[0]]);
      renderSurvey();
      if (placed) sourceStatus('plan-status', `${placed} ${placed === 1 ? 'workbook' : 'workbooks'} placed on imported floor plans.`);
      if ($('keep-imports').checked) await persistImports();
    }
    sourceStatus('status', imported.length
      ? `Imported ${imported.length} of ${files.length} selected workbooks. ${surveys.length} ${surveys.length === 1 ? 'workbook' : 'workbooks'} in this survey. ${keys.length} KPIs available.`
      : 'No workbooks could be imported. The current survey has not changed.', !imported.length);
  } catch (error) {
    sourceStatus('status', `Import failed: ${error.message}`, true);
  } finally {
    importing = false;
    controls();
  }
});

$('clear').addEventListener('click', () => {
  surveys = [];
  selectedWorkbooks = null;
  $('location').value = '';
  $('issues').replaceChildren();
  $('issues').hidden = true;
  sourceStatus('status', 'Survey cleared.');
  renderSurvey();
  if ($('keep-imports').checked) void persistImports();
  $('files').focus();
});
$('metric').addEventListener('change', () => renderModes($('mode').value, $('mode').value === 'map'));
$('mode').addEventListener('change', () => renderGroups());
$('workbook-group').addEventListener('change', () => { page = 0; renderChart(); });
function turnPage(offset) {
  const next = page + offset;
  if (!active || next < 0 || next >= active.pages) return;
  page = next;
  if (active.mode === 'map') { renderPagination(); renderTable(); }
  else renderChart();
}
for (const prefix of ['', 'source-']) {
  $(`${prefix}previous`).addEventListener('click', () => turnPage(-1));
  $(`${prefix}next`).addEventListener('click', () => turnPage(1));
}
$('data-details').addEventListener('toggle', renderTable);
function exportStatus(text) {
  $('export-status').hidden = false;
  $('export-status').textContent = text;
}
function updateImageLabels() {
  const name = $('image-format').value.toUpperCase();
  for (const [id, label] of [['export-chart', active?.mode === 'map' ? 'Map image' : 'Plot'],
    ['export-legend', 'Legend'], ['export-both', 'Both']]) {
    $(id).querySelector('span').textContent = `${label} (${name})`;
    $(id).setAttribute('aria-label', `Download ${label.toLowerCase()} (${name})`);
  }
}
$('image-format').addEventListener('change', updateImageLabels);

const asImage = model => ({ width: model.width, height: model.height, svg: toSvg(model) });
function currentPlotImage() {
  if (active.mode !== 'map') return asImage(active.plot);
  const comparisonBounds = mapView.drawComparisons();
  return mapImage($('survey-map'), `${active.title} — Map plot`, false, { comparisonBounds });
}

async function exportImage(kind) {
  const ext = $('image-format').value;
  const pageSuffix = kind !== 'legend' && active.mode === 'histogram' && active.pages > 1 ? `-${page + 1}` : '';
  const suffix = { plot: '', legend: '-legend', both: '-with-legend' }[kind];
  const name = `${filename(active.key)}-${active.mode}${active.groupSuffix}${pageSuffix}${suffix}.${ext}`;
  try {
    let svg;
    if (kind === 'plot') svg = currentPlotImage().svg;
    else {
      const usePointLegend = active.mode === 'map' || (active.key === callDropKey && active.mode === 'series');
      const comparisons = active.comparisons ?? [];
      const key = asImage(usePointLegend
        ? legendImage(comparisons.length ? `Primary · ${active.title}` : active.legend.title, active.legend.entries, Boolean(comparisons.length))
        : legend(active.title, active.items));
      const legends = [key,
        ...comparisons.map(({ name, entries }, index) => asImage(legendImage(`${index + 1} · ${name}`, entries, true))),
        ...sectorLegend(true).map(({ rat, entries }) => asImage(legendImage(`Cell legend — ${rat}`, entries)))];
      svg = kind === 'both' ? stackImages(`${active.title} — plot and legend`, currentPlotImage(), ...legends)
        : legends.length > 1 ? stackImages(`${active.title} — legends`, ...legends) : key.svg;
    }
    download(await svgImage(svg, ext), name);
    exportStatus(`${{ plot: 'Plot', legend: 'Legend', both: 'Plot and legend' }[kind]} download started.`);
  } catch (error) {
    exportStatus(`Image export failed: ${error.message}`);
  }
}
$('copy-plot').addEventListener('click', async () => {
  try {
    if (!navigator.clipboard?.write || typeof ClipboardItem !== 'function') {
      throw new Error('Image copying is not available in this browser. Download the image instead.');
    }
    const image = svgImage(currentPlotImage().svg, 'png');
    await Promise.all([image, navigator.clipboard.write([new ClipboardItem({ 'image/png': image })])]);
    exportStatus('Plot copied to clipboard as a PNG image.');
  } catch (error) {
    exportStatus(`Could not copy the plot: ${error.message}`);
  }
});
$('export-chart').addEventListener('click', () => exportImage('plot'));
$('export-legend').addEventListener('click', () => exportImage('legend'));
$('export-both').addEventListener('click', () => exportImage('both'));

$('basemap').addEventListener('change', event => {
  chosenBasemap = event.target.value;
  if (basemapReady) mapView.setBasemap(chosenBasemap);
  updatePlanControls();
});
$('retry-basemap').addEventListener('click', () => {
  if (!basemapReady) return;
  $('basemap').focus();
  mapView.setBasemap(chosenBasemap, true);
});
const normalDegrees = value => Math.round((((value % 360) + 360) % 360) * 10) / 10 % 360;
function showPlanBearing(bearing) {
  const value = normalDegrees(bearing);
  if (document.activeElement !== $('plan-bearing')) $('plan-bearing').value = value;
  $('plan-bearing-range').value = value;
  $('plan-bearing-range').setAttribute('aria-valuetext', `${value}°`);
}
function showPlanTransparency(value) {
  $('plan-transparency').value = value;
  $('plan-transparency-value').textContent = `${value}%`;
  $('plan-transparency').setAttribute('aria-valuetext', `${value}%`);
}
// Floor plan options: transparency always, and an orientation prompt while the plan is the basemap.
function updatePlanControls() {
  $('basemap').querySelector('option[value="local"]').textContent = mapPlan && !mapPlan.hidden ? 'No basemap (floor plan only)' : 'No basemap';
  $('plan-controls').hidden = !mapPlan;
  if (!mapPlan) return;
  $('plan-controls-name').textContent = mapPlan.name;
  $('plan-hide').checked = Boolean(mapPlan.hidden);
  showPlanTransparency(mapPlan.transparency || 0);
  const asBasemap = Boolean(mapView?.planIsBasemap());
  $('plan-orientation').hidden = !asBasemap || Boolean(mapPlan.hidden);
  const confirmed = Boolean(mapPlan.orientationConfirmed);
  $('plan-orientation').classList.toggle('needs-confirmation', !confirmed);
  const prompt = confirmed
    ? 'Saved with this floor plan and used for its PowerPoint slides. Fine-tune it here or drag the compass on the map.'
    : 'Is the floor plan the right way up? Rotate it until it reads correctly, then confirm. The orientation is saved with the floor plan and used for its PowerPoint slides.';
  if ($('plan-orientation-prompt').textContent !== prompt) $('plan-orientation-prompt').textContent = prompt;
  $('plan-confirm').hidden = confirmed;
  $('plan-align').hidden = Boolean(mapPlan.planar);
  showPlanBearing(mapView?.getBearing() || 0);
}
$('plan-transparency').addEventListener('input', event => {
  const value = event.target.valueAsNumber;
  showPlanTransparency(value);
  if (!mapPlan) return;
  mapPlan.transparency = value;
  mapView?.setPlanStyle(mapPlan);
  savePlansSoon();
});
$('plan-hide').addEventListener('change', event => {
  if (!mapPlan) return;
  mapPlan.hidden = event.target.checked;
  mapView.setPlanStyle(mapPlan);
  updatePlanControls();
  persistIfKept();
});
$('plan-bearing').addEventListener('change', event => {
  const value = event.target.valueAsNumber;
  if (Number.isFinite(value)) mapView?.setBearing(value);
  showPlanBearing(mapView?.getBearing() || 0);
  event.target.value = normalDegrees(mapView?.getBearing() || 0);
});
$('plan-bearing-range').addEventListener('input', event => mapView?.setBearing(event.target.valueAsNumber));
for (const button of document.querySelectorAll('#plan-orientation [data-turn]')) {
  button.addEventListener('click', () => mapView?.setBearing(mapView.getBearing() + Number(button.dataset.turn)));
}
$('plan-align').addEventListener('click', () => mapView?.alignToFloorPlan());
$('plan-confirm').addEventListener('click', () => {
  if (!mapPlan || !mapView) return;
  mapPlan.bearing = mapView.getBearing();
  mapPlan.orientationConfirmed = true;
  persistIfKept();
  updatePlanControls();
  $('plan-bearing').focus();
});
$('map-legend').addEventListener('change', () => renderMap(true));
const siteSliders = ['site-size', 'site-transparency'];
const siteStyle = () => ({ size: $('site-size').valueAsNumber, transparency: $('site-transparency').valueAsNumber });
function updateSiteControls() {
  const days = active?.map?.snapshotDays;
  $('site-controls').hidden = !days?.length;
  if (days?.length) $('site-controls-dates').textContent = days.join(', ');
  $('site-pci-colors-field').hidden = !active?.map?.pciRat;
  for (const id of ['show-hover-links', 'highlight-connected-cell', 'site-pci-colors', 'site-detected-only', ...siteSliders]) $(id).disabled = !$('show-sites').checked;
}
for (const id of siteSliders) {
  $(id).addEventListener('input', event => {
    const value = `${event.target.value}%`;
    $(`${id}-value`).textContent = value;
    event.target.setAttribute('aria-valuetext', value);
    mapView?.setSiteStyle(siteStyle());
  });
}
$('show-sites').addEventListener('change', event => {
  updateSiteControls();
  mapView?.setCells(event.target.checked);
  renderSectorLegend();
});
$('show-hover-links').addEventListener('change', event => mapView?.setHoverLinks(event.target.checked));
for (const id of ['site-pci-colors', 'site-detected-only']) $(id).addEventListener('change', refreshSiteOverlay);
$('fit-map').addEventListener('click', () => mapView?.fit());
const expandedMap = $('expanded-map');
const expandMap = $('expand-map');

function updateMapSize() {
  const label = expandedMap.open ? 'Exit expanded map' : 'Expand map';
  expandMap.title = label;
  expandMap.setAttribute('aria-label', label);
  expandMap.setAttribute('aria-expanded', String(expandedMap.open));
  mapView?.resize();
  expandMap.focus({ preventScroll: true });
}

function collapseMap() {
  if (!expandedMap.open) return;
  expandedMap.close();
  $('map-frame').append($('survey-map'), $('map-timeline'));
  updateMapSize();
}

expandMap.addEventListener('click', () => {
  if (expandedMap.open) return collapseMap();
  expandedMap.append($('survey-map'), $('map-timeline'));
  expandedMap.showModal();
  updateMapSize();
});
expandedMap.addEventListener('cancel', event => {
  event.preventDefault();
  collapseMap();
});
expandedMap.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  event.preventDefault();
  collapseMap();
});

async function exportMap(type) {
  const { map, key, title, groupSuffix } = active;
  const name = `${filename(key)}-map${groupSuffix}`;
  try {
    const { kml, buffer } = await gisRequest({ type, map, title });
    download(new Blob([kml || buffer], { type: kml ? 'application/vnd.google-earth.kml+xml' : 'application/zip' }),
      `${name}.${kml ? 'kml' : 'zip'}`);
    exportStatus('Map download started.');
  } catch (error) {
    exportStatus(`Map export failed: ${error.message}`);
  }
}
$('download-kml').addEventListener('click', () => exportMap('kml'));
$('download-shp').addEventListener('click', () => exportMap('shapefile'));

function renderCatalogs(messages = []) {
  $('catalog-list').replaceChildren(...snapshots.map(({ rat, day, filename, skipped }) => {
    const item = document.createElement('li');
    const technology = document.createElement('strong');
    const date = document.createElement('strong');
    technology.textContent = rat;
    date.textContent = day;
    item.append(technology, ' · ', date, ` · ${filename}${skipped ? ` (${format(skipped)} rows skipped)` : ''}`);
    return item;
  }));
  $('catalog-list').hidden = !snapshots.length;
  list($('catalog-issues'), messages);
  $('catalog-issues').hidden = !messages.length;
  $('clear-catalogs').disabled = !snapshots.length;
  $('clear-catalogs').hidden = !snapshots.length;
  if (active?.mode === 'map') renderMap();
}
$('catalogs').addEventListener('change', async event => {
  const input = event.target;
  const files = [...input.files];
  if (!files.length) return;
  input.value = '';
  input.disabled = true;
  $('clear-catalogs').disabled = true;
  controls();
  const messages = [];
  let added = 0;
  for (const file of files) {
    $('catalog-status').textContent = `Reading ${file.name}…`;
    try {
      if (!/\.csv$/i.test(file.name)) throw new Error('Select an Actix .csv file.');
      const { snapshot } = await gisRequest({ type: 'catalog', file });
      snapshots = snapshots.filter(item => item.rat !== snapshot.rat || item.day !== snapshot.day);
      snapshots.push(snapshot);
      added++;
    } catch (error) {
      messages.push(`${file.name}: ${error.message}`);
    }
  }
  input.disabled = false;
  $('catalog-status').textContent = `Read ${added} of ${files.length} files. ${snapshots.length} Actix cell ${snapshots.length === 1 ? 'file' : 'files'} available.`;
  renderCatalogs(messages);
  if (added && $('keep-imports').checked) await persistImports();
  controls();
});
$('clear-catalogs').addEventListener('click', () => {
  snapshots = [];
  $('catalog-status').textContent = 'Actix cell files cleared.';
  renderCatalogs();
  if ($('keep-imports').checked) void persistImports();
  $('catalogs').focus();
});

const baseName = name => name.split(/[\\/]/).pop().replace(/\.[^.]+$/, '').toLowerCase();

function planFits(survey, plan) {
  const located = Object.values(survey.geography).filter(entry => entry.coords).map(entry => entry.coords);
  if (plan.planar) return !located.length;
  if (!located.length) return true;
  const [origin, right, down] = plan.corners;
  const corners = [origin, right, down, [right[0] + down[0] - origin[0], right[1] + down[1] - origin[1]]];
  const [west, east] = [Math.min(...corners.map(point => point[0])), Math.max(...corners.map(point => point[0]))];
  const [south, north] = [Math.min(...corners.map(point => point[1])), Math.max(...corners.map(point => point[1]))];
  const inside = located.filter(([lon, lat]) => lon >= west && lon <= east && lat >= south && lat <= north).length;
  return inside >= located.length / 2;
}

// Places workbooks without a floor plan on a matching plan: same log name as the MRK first, then by location.
function assignPlans(targets, candidates) {
  const automatic = candidates.filter(plan => !plan.markerVariant);
  let placed = 0;
  for (const survey of targets) {
    if (planFor(survey) || !automatic.length) continue;
    const named = automatic.find(plan => plan.markerFile && baseName(plan.markerFile) === baseName(survey.filename) && planFits(survey, plan));
    const plan = named || automatic.find(item => planFits(survey, item));
    if (!plan) continue;
    survey.planId = plan.id;
    placed++;
  }
  return placed;
}

function renderPlans() {
  $('plan-list').replaceChildren(...plans.map(plan => {
    const item = document.createElement('li');
    const label = document.createElement('span');
    const button = document.createElement('button');
    label.textContent = `${plan.name} · ${plan.planar ? `not georeferenced (${plan.units})` : 'georeferenced'}`;
    button.type = 'button';
    button.className = 'danger-action';
    button.textContent = '×';
    button.setAttribute('aria-label', `Remove floor plan ${plan.name}`);
    button.addEventListener('click', () => {
      plans = plans.filter(item => item !== plan);
      for (const survey of surveys) if (survey.planId === plan.id) delete survey.planId;
      sourceStatus('plan-status', `Removed floor plan ${plan.name}.`);
      renderPlans();
      renderSurvey(false);
      persistIfKept();
      $('plans').focus();
    });
    item.append(label, button);
    return item;
  }));
  $('plan-list').hidden = !plans.length;
  $('clear-plans').disabled = !plans.length;
  $('clear-plans').hidden = !plans.length;
}

$('plans').addEventListener('change', async event => {
  const input = event.target;
  const files = [...input.files];
  if (!files.length) return;
  input.value = '';
  input.disabled = true;
  $('clear-plans').disabled = true;
  controls();
  const tabs = files.filter(file => /\.tab$/i.test(file.name));
  const images = files.filter(file => /\.(bmp|png|jpe?g)$/i.test(file.name));
  const markers = files.filter(file => /\.mrk$/i.test(file.name));
  const messages = [];
  const added = [];
  const matchedMarkers = new Set();
  if (!tabs.length) messages.push('Select a .tab file together with its floor-plan image.');
  for (const tab of tabs) {
    const markerFiles = tabs.length === 1 ? markers : markers.filter(file => baseName(file.name) === baseName(tab.name));
    for (const file of markerFiles) matchedMarkers.add(file);
    sourceStatus('plan-status', `Reading ${tab.name}…`);
    try {
      const imageName = /^\s*File\s+"([^"]+)"/im.exec(await tab.text())?.[1] || '';
      const image = images.find(file => file.name.toLowerCase() === imageName.split(/[\\/]/).pop().toLowerCase())
        || images.find(file => baseName(file.name) === baseName(tab.name)) || (tabs.length === 1 && images.length === 1 ? images[0] : null);
      if (!image) throw new Error(`Also select the floor-plan image ${imageName || 'named in the TAB file'}.`);
      sourceStatus('plan-status', `Preparing floor plan ${image.name}…`);
      const { plans: imported, issues } = await planRequest({ tab, image, markerFiles });
      added.push(...imported);
      messages.push(...issues.map(issue => `${tab.name}: ${issue}`));
    } catch (error) {
      messages.push(`${tab.name}: ${error.message}`);
    }
  }
  const unmatched = markers.filter(file => !matchedMarkers.has(file));
  if (tabs.length > 1 && unmatched.length) {
    messages.push(`Unmatched marker files: ${unmatched.map(file => file.name).join(', ')}. Import them with one TAB and its image.`);
  }
  plans.push(...added);
  const placed = assignPlans(surveys, added);
  const variants = added.some(plan => plan.markerVariant);
  input.disabled = false;
  sourceStatus('plan-status', [
    `Imported ${added.length} ${added.length === 1 ? 'floor plan' : 'floor plans'}.`,
    placed ? `${placed} ${placed === 1 ? 'workbook' : 'workbooks'} placed on the new plans.` : '',
    variants ? 'Assign marker paths under Imported workbooks.' : '',
    ...messages,
  ].filter(Boolean).join(' '), Boolean(messages.length));
  renderPlans();
  if (added.length) {
    renderSurvey();
    persistIfKept();
  }
  controls();
});
$('clear-plans').addEventListener('click', () => {
  plans = [];
  for (const survey of surveys) delete survey.planId;
  sourceStatus('plan-status', 'Floor plans cleared.');
  renderPlans();
  renderSurvey(false);
  persistIfKept();
  $('plans').focus();
});

const reportSurveys = () => viewSurveys().map(survey => ({ ...survey, planName: planFor(survey)?.name }));
let reportController, reportStatusTimer;
const reportStop = $('report-stop');
reportStop.addEventListener('click', () => {
  reportStop.disabled = true;
  reportController?.abort();
});
reportOptions($('report'), reportSurveys, async ({ surveys: selectedSurveys, keys, sections, thresholdOverrides, smartCombined }) => {
  const location = $('location').value.trim() || 'Network survey';
  const reportStatus = $('report-status');
  const reportProgress = $('report-progress');
  const progressRow = $('report-progress-row');
  const { signal } = reportController = new AbortController();
  clearTimeout(reportStatusTimer);
  reporting = true;
  controls();
  reportStatus.textContent = 'Generating PowerPoint…';
  reportProgress.value = 0;
  reportStop.disabled = false;
  progressRow.hidden = false;
  try {
    let captureShare = 0;
    const maps = await captureReportMaps({
      surveys: selectedSurveys, plans, bearing: outdoorBearing, keys, snapshots, basemap: chosenBasemap,
      sections, thresholdOverrides, signal,
      showSites: $('show-sites').checked, siteStyle: siteStyle(), matchPci: $('site-pci-colors').checked,
      thresholds: $('map-legend').checked, request: gisRequest,
      progress: (current, total, title) => {
        captureShare = 70;
        reportProgress.value = captureShare * (current - 1) / total;
        reportStatus.textContent = `Capturing map ${current} of ${total}: ${title}…`;
      },
    });
    signal.throwIfAborted();
    reportStatus.textContent = 'Assembling PowerPoint…';
    reportProgress.value = captureShare;
    const { buffer } = await workerRequest(new Worker(new URL('./report.worker.js', import.meta.url), { type: 'module' }),
      { location, maps, sections, smartCombined, surveys: selectedSurveys.map(({ filename, profile, days, metrics }) => ({
        filename, profile, days, metrics: metrics.filter(metric => keys.includes(metric.key))
          .map(({ key, series, histogram, statistics }) => ({ key, series, histogram, statistics })),
      })), keys }, ({ completed, total }) => {
        reportProgress.value = captureShare + (95 - captureShare) * completed / total;
        if (completed === total) reportStatus.textContent = 'Packaging PowerPoint…';
      }, signal);
    signal.throwIfAborted();
    download(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }),
      `${filename(location)}-report.pptx`);
    const missing = maps.filter(map => map.missingBasemap).length;
    reportStatus.textContent = 'PowerPoint download started.' + (missing
      ? ` Basemap unavailable for ${missing} ${missing === 1 ? 'map' : 'maps'}; the survey points are included.` : '');
    reportStatusTimer = setTimeout(() => { reportStatus.textContent = ''; }, 10000);
  } catch (error) {
    reportStatus.textContent = signal.aborted ? 'PowerPoint export stopped.' : `PowerPoint export failed: ${error.message}`;
  } finally {
    const restoreFocus = signal.aborted || document.activeElement === reportStop;
    progressRow.hidden = true;
    reportController = undefined;
    reporting = false;
    controls();
    if (restoreFocus) $('report').focus();
  }
});

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installEvent = event;
  $('install').hidden = false;
});
$('install').addEventListener('click', async () => {
  const event = installEvent;
  if (!event) return;
  installEvent = undefined;
  $('install').hidden = true;
  try {
    await event.prompt();
  } catch (error) {
    sourceStatus('status', `Install prompt failed: ${error.message}`, true);
  }
});
window.addEventListener('appinstalled', () => { $('install').hidden = true; });

const workspaceDialog = $('workspace-dialog');
const workspaceValues = ['image-format', ...siteSliders];
const workspaceChecks = ['map-legend', 'show-sites', 'show-hover-links', 'highlight-connected-cell', 'site-pci-colors', 'site-detected-only'];
const readControls = (ids, property) => Object.fromEntries(ids.map(id => [id, $(id)[property]]));
function currentWorkspace() {
  return workspaceSnapshot({ surveys, snapshots, plans }, {
    location: $('location').value, metric: $('metric').value, mode: $('mode').value,
    group: Math.max(0, $('workbook-group').selectedIndex), basemap: chosenBasemap, outdoorBearing,
    theme: document.documentElement.dataset.theme,
    ...(selectedWorkbooks && { workbookSelection: surveys.flatMap((survey, index) => selectedWorkbooks.has(survey) ? [index] : []) }),
    values: readControls(workspaceValues, 'value'), checks: readControls(workspaceChecks, 'checked'),
  });
}

async function restoreWorkspace({ imports, view }) {
  clearTimeout(planSaveTimer);
  resetMap();
  active = undefined;
  mapPlan = undefined;
  ({ surveys, snapshots, plans } = imports);
  selectedWorkbooks = view.workbookSelection
    ? new Set(view.workbookSelection.map(index => surveys[index])) : null;
  $('location').value = view.location;
  chosenBasemap = [...$('basemap').options].some(option => option.value === view.basemap && !option.disabled)
    ? view.basemap : 'local';
  outdoorBearing = normalDegrees(view.outdoorBearing);
  themePreference = view.theme;
  applyTheme();
  for (const id of workspaceValues) $(id).value = view.values[id] ?? $(id).defaultValue;
  for (const id of workspaceChecks) $(id).checked = view.checks[id] ?? $(id).defaultChecked;
  for (const id of siteSliders) $(id).dispatchEvent(new Event('input'));
  mapView?.setHoverLinks($('show-hover-links').checked);
  list($('issues'), []);
  $('issues').hidden = true;
  renderCatalogs();
  renderPlans();
  renderSurvey(false, true, view);
  sourceStatus('status', `Restored ${surveys.length} workbooks. ${keys.length} KPIs available.`);
  $('catalog-status').textContent = `Restored ${snapshots.length} dated snapshots.`;
  sourceStatus('plan-status', `Restored ${plans.length} floor ${plans.length === 1 ? 'plan' : 'plans'}.`);
  if ($('keep-imports').checked) await persistImports();
}

const workspaceActions = ['workspace-save', 'workspace-download', 'workspace-restore', 'workspace-open'];
let workspaceBusy = false;
function workspaceAction(id, action) {
  const status = $(`${id}-status`);
  $(id).addEventListener('click', async () => {
    workspaceBusy = true;
    for (const control of [...workspaceActions, 'workspace-file', 'workspace-close']) $(control).disabled = true;
    status.textContent = 'Working…';
    try {
      status.textContent = await action();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      workspaceBusy = false;
      for (const control of [...workspaceActions, 'workspace-file', 'workspace-close']) $(control).disabled = false;
      $('workspace-open').disabled = !$('workspace-file').files.length;
    }
  });
}
$('workspace').addEventListener('click', async () => {
  $('workspace-file').value = '';
  $('workspace-open').disabled = true;
  for (const id of workspaceActions) $(`${id}-status`).textContent = '';
  $('workspace-restore').hidden = true;
  workspaceDialog.showModal();
  try {
    if (await hasWorkspace()) $('workspace-restore').hidden = false;
  } catch (error) {
    $('workspace-restore-status').textContent = `Could not check for a browser save: ${error.message}`;
  }
});
workspaceDialog.addEventListener('cancel', event => { if (workspaceBusy) event.preventDefault(); });
$('workspace-file').addEventListener('change', () => {
  const file = $('workspace-file').files[0];
  $('workspace-open').disabled = !file;
  $('workspace-open-status').textContent = file ? `Selected workspace: ${file.name}` : '';
});
workspaceAction('workspace-save', async () => {
  await saveWorkspace(currentWorkspace());
  $('workspace-restore').hidden = false;
  return 'Workspace saved in this browser.';
});
workspaceAction('workspace-download', () => {
  const workspace = currentWorkspace();
  download(new Blob([JSON.stringify(workspace)], { type: 'application/json' }),
    `${filename(workspace.view.location || 'surveyor')}.surveyor.json`);
  return 'Workspace download started.';
});
workspaceAction('workspace-restore', async () => {
  const saved = await loadWorkspace();
  if (!saved) {
    $('workspace-restore').hidden = true;
    throw new Error('No workspace has been saved in this browser yet.');
  }
  await restoreWorkspace(validateWorkspace(saved));
  return 'Workspace restored from this browser.';
});
workspaceAction('workspace-open', async () => {
  const file = $('workspace-file').files[0];
  await restoreWorkspace(parseWorkspace(await file.text()));
  $('workspace-file').value = '';
  return 'Workspace restored from file.';
});

$('keep-imports').addEventListener('change', persistImports);
async function restoreImports() {
  controls();
  $('catalogs').disabled = true;
  $('plans').disabled = true;
  try {
    const saved = await loadImports();
    $('keep-imports').checked = Boolean(saved);
    if (saved) {
      ({ surveys, snapshots, plans = [] } = saved);
      if (!saved.workbookOrderSaved) surveys = orderWorkbookBatch(surveys);
      renderCatalogs();
      renderPlans();
      renderSurvey();
      if (surveys.length) sourceStatus('status', `Restored ${surveys.length} workbooks. ${keys.length} KPIs available.`);
      if (snapshots.length) $('catalog-status').textContent = `Restored ${snapshots.length} dated snapshots.`;
      if (plans.length) sourceStatus('plan-status', `Restored ${plans.length} floor ${plans.length === 1 ? 'plan' : 'plans'}.`);
      storageStatus('Imports saved locally in this browser.');
      if (!saved.workbookOrderSaved) await persistImports();
    }
    $('keep-imports').disabled = false;
  } catch (error) {
    storageStatus(`Could not restore saved imports: ${error.message}`);
  } finally {
    restoring = false;
    $('catalogs').disabled = false;
    $('plans').disabled = false;
    controls();
  }
}
void restoreImports();

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(error => {
    sourceStatus('status', `Offline setup failed: ${error.message}`, true);
  });
}
