import Papa from 'papaparse';
import { channelKpiRat, mapEventLegendEntry, pciKpiRat, scanKpiRat, technologyModeKey } from './charts.js';
import { colorMapCategories, colorMapValues, isIdentifierKpi, pciKey } from './map-colors.js';
import { applyMapThresholds, supportsMapThresholds } from './map-thresholds.js';
import { carrierBand, carrierCode, sectorKey } from './sector-style.js';

const dayMs = 86_400_000;
const maxCandidateKm = 5;
export const radioFields = {
  LTE: ['LTE_Uu_RRC_ECI', 'LTE_UE_PCI', 'LTE_UE_EARFCN_DL'],
  NR: ['NR_RRC_CellAccessRelatedInfo_cellIdentity_0', 'NR_UE_PCI_0', 'NR_UE_NR_ARFCN_DL_0'],
};

const radioKeys = new Set(Object.values(radioFields).flat());
const isLteNodeKey = key => /^LTE[ _]+Uu[ _]+RRC[ _]+eNodeB[ _]*Id$/i.test(key);

const scanRank = key => /(_SortedBy_.+_\d+|_\d+)$/i.exec(key)?.[1].toLowerCase() ?? '';

function scanRadioFields(key, metrics, rat) {
  const rank = scanRank(key);
  const find = (fieldRat, usesCommonChannel) => {
    const keys = metrics.map(metric => metric.key)
      .filter(field => scanKpiRat(field) === rat && fieldRat(field) === rat);
    if (keys.includes(key)) return key;
    const ranks = rank ? [rank] : ['', '_sortedby_rsrp_0', '_0'];
    if (rank && usesCommonChannel) ranks.push('');
    return ranks.map(candidate => keys.find(field => scanRank(field) === candidate)).find(Boolean);
  };
  const pci = find(pciKpiRat, false);
  const pciRank = pci && scanRank(pci);
  const idFields = rat === 'LTE' ? ['lte_scan_eci'] : ['nr_scan_nci', 'nr_scan_cellidentity'];
  let identity = pci && metrics.find(field => idFields.some(name => field.key.toLowerCase() === name + pciRank))?.key;
  // Some scanner exports decode the primary NCI in RRC rather than a ranked scan column.
  if (!identity && rat === 'NR' && pci && ['', '_0', '_sortedby_rsrp_0'].includes(pciRank)
      && !metrics.some(field => /^NR_UE_/i.test(field.key))) {
    identity = radioFields.NR[0];
  }
  return [identity, pci, find(channelKpiRat, true)];
}

export function mapWorkbook(survey, key, tag, color) {
  const { filename, geography, metrics, network } = survey;
  const rat = scanKpiRat(key);
  const fields = rat ? scanRadioFields(key, metrics, rat) : radioKeys;
  const kept = new Set([key, ...fields]);
  return { tag, color, survey: { filename, geography, network,
    metrics: metrics.filter(metric => kept.has(metric.key) || (!rat && isLteNodeKey(metric.key)))
      .map(({ key, series, geoCategories }) => ({ key, series, geoCategories })),
  } };
}

export function validCoordinates(lon, lat) {
  return Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) <= 90 && (lon !== 0 || lat !== 0);
}

export function isoDay(text) {
  const day = /^(\d{4}-\d{2}-\d{2})(?=$|T|[ _])/.exec(String(text))?.[1];
  const timestamp = Date.parse(day);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === day ? day : '';
}

export function surveyDay(value, date1904) {
  if (typeof value === 'string') return isoDay(value.trim());
  if (value instanceof Date && Number.isFinite(+value)) return isoDay(value.toISOString());
  if (typeof value === 'number' && value >= 1 && value <= 2_958_000) {
    return isoDay(new Date(Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 30) + Math.floor(value) * dayMs).toISOString());
  }
  return '';
}

// Excel dates describe the recorded wall clock, not the browser's local time zone.
export function surveyTime(value, day) {
  if (value instanceof Date) return Number.isFinite(+value) ? +value : undefined;
  const midnight = day ? Date.parse(day) : 0;
  if (typeof value === 'number' && (day || (value >= 0 && value < 1))) {
    return midnight + Math.round((value % 1) * dayMs);
  }
  if (typeof value !== 'string') return;
  const clock = day ? value.trim().slice(11).trim() : value.trim();
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?Z?$/.exec(clock);
  if (!match) return;
  const [, hours, minutes, seconds = '0', fraction = ''] = match;
  if (+hours > 23 || +minutes > 59 || +seconds > 59) return;
  return midnight + (+hours * 3600 + +minutes * 60 + +seconds) * 1000 + Number(fraction.padEnd(3, '0').slice(0, 3));
}

const identifier = value => {
  const text = String(value ?? '').trim();
  const n = /^(?:\d+(?:\.0+)?|0x[\da-f]+)$/i.test(text) ? Number(text) : NaN;
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};

function sectorAngles(row) {
  const azimuth = row.AZIMUTH?.trim() ? Number(row.AZIMUTH) : NaN;
  const beamwidth = row.BEAMWIDTH?.trim() ? Number(row.BEAMWIDTH) : NaN;
  if (!(beamwidth > 0 && beamwidth <= 360)) return null;
  if (beamwidth === 360) return { azimuth: 0, beamwidth };
  return azimuth >= 0 && azimuth <= 360 ? { azimuth: azimuth % 360, beamwidth } : null;
}

export function parseActix(text, filename) {
  const day = isoDay(filename.match(/\d{4}-\d{2}-\d{2}(?=[ _T.]|$)/)?.[0]);
  if (!day) throw new Error('No valid snapshot date in filename. Include the date as YYYY-MM-DD and select the file again.');
  const { data, errors, meta } = Papa.parse(text, { header: true, skipEmptyLines: 'greedy', transformHeader: field => field.trim().toUpperCase() });
  if (errors.length) throw new Error(`CSV could not be read: ${errors[0].message}`);
  const columns = new Set(meta.fields);
  const nodeColumn = meta.fields.find(field => /^(?:ENODEB|ENB)[ _-]*ID$/.test(field));
  const rat = columns.has('NCI') ? 'NR' : (columns.has('ECI') || nodeColumn) ? 'LTE' : '';
  if (!rat) throw new Error('Expected an Actix cell file with an ECI, eNodeB ID or NCI column.');
  const [id, pci, channel] = rat === 'LTE' ? ['ECI', 'PCI', 'DL_EARFCN'] : ['NCI', 'NR_PCI', 'DL_NR_ARFCN'];
  if (![pci, channel, 'LATITUDE', 'LONGITUDE', 'SITEID'].every(key => columns.has(key))) {
    throw new Error('Required Actix site, coordinate, PCI or downlink channel columns are missing.');
  }
  const cells = data.flatMap(row => {
    const identity = identifier(row[id]);
    const nodeId = rat === 'LTE' && nodeColumn ? identifier(row[nodeColumn]) : null;
    const physical = identifier(row[pci]);
    const frequency = identifier(row[channel]);
    if (!identity && !nodeId && (physical === null || frequency === null)) return [];
    const lon = row.LONGITUDE?.trim() ? Number(row.LONGITUDE) : NaN;
    const lat = row.LATITUDE?.trim() ? Number(row.LATITUDE) : NaN;
    const site = row.SITEID?.trim() || '', sector = row.SECTOR_ID?.trim() || '', name = row.CELL_NAME?.trim() || sector;
    return [{
      id: identity || null, pci: physical, channel: frequency, site, sector, name, carrier: carrierCode(site, name, sector),
      ...(nodeId ? { nodeId } : {}),
      coords: validCoordinates(lon, lat) ? [lon, lat] : null,
      angles: sectorAngles(row),
    }];
  });
  if (!cells.length) throw new Error('No usable Actix cell identifiers.');
  return { rat, day, filename, cells, skipped: data.length - cells.length };
}

export function closestSnapshot(snapshots, rat, day, maxDays) {
  if (!day) return null;
  const date = Date.parse(day);
  let best = null;
  for (const snapshot of snapshots) {
    if (snapshot.rat !== rat) continue;
    const days = (Date.parse(snapshot.day) - date) / dayMs;
    if (Math.abs(days) > maxDays) continue;
    if (!best || Math.abs(days) < Math.abs(best.days) || (Math.abs(days) === Math.abs(best.days) && days < best.days)) {
      best = { snapshot, days };
    }
  }
  return best;
}

function indexCells({ cells, rat }, includeChannelBands) {
  const ids = new Map(), nodes = new Map(), pairs = new Map(), bySite = new Map();
  const bandsByChannel = new Map();
  function add(map, key, cell) {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(cell);
  }
  for (const cell of cells) {
    if (rat === 'LTE') {
      // A macro LTE ECI encodes the eNodeB above the low eight sector bits.
      const nodeId = cell.nodeId ?? Math.floor(cell.id / 256);
      if (nodeId > 0) add(nodes, nodeId, cell);
    } else if (cell.id) add(ids, cell.id, cell);
    if (cell.pci !== null && cell.channel !== null) add(pairs, `${cell.pci}/${cell.channel}`, cell);
    if (cell.site && cell.coords && cell.angles) add(bySite, cell.site, cell);
    if (includeChannelBands && Number.isSafeInteger(cell.channel)) {
      const band = carrierBand(rat, cell.carrier);
      if (band) {
        if (!bandsByChannel.has(cell.channel)) bandsByChannel.set(cell.channel, new Set());
        bandsByChannel.get(cell.channel).add(band);
      }
    }
  }
  return { ids, nodes, pairs, bySite, bandsByChannel };
}

const distance = ([a, b], [c, d]) => {
  const rad = Math.PI / 180;
  const h = Math.sin((b - d) * rad / 2) ** 2 + Math.cos(b * rad) * Math.cos(d * rad) * Math.sin((a - c) * rad / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
};

function facesSample({ coords: [lon, lat], angles }, [x, y]) {
  if (!angles || angles.beamwidth === 360 || (lon === x && lat === y)) return true;
  const rad = Math.PI / 180;
  const delta = (x - lon) * rad;
  const east = Math.sin(delta) * Math.cos(y * rad);
  const north = Math.cos(lat * rad) * Math.sin(y * rad) - Math.sin(lat * rad) * Math.cos(y * rad) * Math.cos(delta);
  const bearing = Math.atan2(east, north) / rad;
  return Math.abs((bearing - angles.azimuth + 540) % 360 - 180) <= angles.beamwidth / 2;
}

function servingIdentities(survey, identity, physical, frequency, includeExplicit = false) {
  const carried = new Map();
  if (!identity?.length) return carried;
  if (!physical?.length) {
    if (includeExplicit) for (const [row, value] of identity) {
      if (Number.isSafeInteger(value) && value > 0) carried.set(row, value);
    }
    return carried;
  }
  // Replay the raw radio readings, including handovers and changes on rows without GPS.
  const readings = new Map();
  for (const [column, series] of [identity, physical, frequency].entries()) {
    for (const [row, value] of series || []) {
      if (!Number.isSafeInteger(value) || value < 0 || (column === 0 && value === 0)) continue;
      if (!readings.has(row)) readings.set(row, []);
      readings.get(row)[column] = value;
    }
  }
  let serving;
  for (const row of [...readings.keys()].sort((a, b) => a - b)) {
    const [id, pci, channel] = readings.get(row);
    if (id !== undefined) {
      serving = { id, pci, channel };
      if (includeExplicit && survey.geography[row]) carried.set(row, id);
    } else if (serving) {
      if ((pci !== undefined && serving.pci !== undefined && pci !== serving.pci) ||
          (channel !== undefined && serving.channel !== undefined && channel !== serving.channel)) {
        serving = undefined;
        continue;
      }
      serving.pci ??= pci;
      serving.channel ??= channel;
      if (pci !== undefined && survey.geography[row]) carried.set(row, serving.id);
    }
  }
  return carried;
}

function matchCell({ ids, nodes, pairs }, [id, pci, channel], coords, servingNr, nodeId) {
  let usingId = servingNr && Number.isSafeInteger(id) && id > 0;
  let candidates;
  if (usingId) {
    const identified = ids.get(id);
    if (!identified) return { match: 'Unmatched' };
    // At handover the reported NCI can still describe the previous PCI or channel.
    candidates = identified.filter(cell => (pci == null || cell.pci == null || cell.pci === pci) &&
      (channel == null || cell.channel == null || cell.channel === channel));
    usingId = candidates.length > 0;
  } else if (nodeId > 0) {
    candidates = nodes.get(nodeId)?.filter(cell =>
      (pci == null || cell.pci === pci) && (channel == null || cell.channel === channel));
  }
  const usingNode = !usingId && Boolean(candidates?.length);
  if (!usingId && !usingNode && Number.isSafeInteger(pci) && Number.isSafeInteger(channel)) {
    candidates = pairs.get(`${pci}/${channel}`);
  }
  if (!candidates?.length) return { match: 'Unmatched' };
  const inferred = candidates.length > 1 || (!usingId && !usingNode);
  // Duplicate inventory records with the same identity and radio pair cannot confirm a sector.
  const confirmations = id > 0 ? candidates.filter(cell => cell.id === id && (usingNode ||
    (pci != null && channel != null && cell.pci === pci && cell.channel === channel))) : [];
  const confirmed = confirmations.length === 1 ? confirmations[0] : undefined;
  let cell, km = Infinity, count = 0;
  let tied = false;
  let confirmedKm;
  for (const candidate of candidates) {
    const gap = candidate.coords ? distance(coords, candidate.coords) : Infinity;
    if (inferred && (gap > maxCandidateKm || (candidate !== confirmed && !facesSample(candidate, coords)))) continue;
    count++;
    if (candidate === confirmed) confirmedKm = gap;
    if (!cell || gap < km) { cell = candidate; km = gap; tied = false; }
    else if (gap === km) tied = true;
  }
  if (!cell) return { match: 'Unmatched' };
  let match = usingId ? (inferred ? 'Duplicate ID' : 'Exact ID') : 'PCI/channel candidate';
  if (!usingId) {
    // A reported identity can confirm a sector, but never override a closer PCI/channel fallback.
    if (confirmedKm !== undefined && (usingNode || confirmedKm === km)) {
      cell = confirmed;
      km = confirmedKm;
      match = 'Exact ID';
    } else if (usingNode && candidates.length === 1) {
      match = 'Exact ID';
    } else if (tied) {
      return { match: 'Unmatched', count };
    } else if (usingNode) {
      match = 'eNodeB candidate';
    }
  } else if (inferred && tied) return { match: 'Unmatched', count };
  return { match, ...cell, count,
    unambiguous: match === 'Exact ID' || count === 1 || (!usingId && !tied),
    km: Number.isFinite(km) ? Math.round(km * 1000) / 1000 : null };
}

export function mapFeatures({ workbooks, snapshots, key, maxDays = 7, legendMode = 'auto', thresholdOverride }) {
  const indexes = new Map(), dates = new Map(), sites = new Map();
  const sectors = new Map(), sectorGroups = new Map();
  const features = [];
  const pciRat = pciKpiRat(key);
  const channelRat = channelKpiRat(key);
  const scanRat = scanKpiRat(key);
  const channelBands = new Map();
  const pciGroups = new Map(), pciChannels = new Map();
  const isTechnologyMode = key === technologyModeKey;
  const event = mapEventLegendEntry(key);
  let min = Infinity, max = -Infinity;
  for (const { survey, tag, color } of workbooks) {
    const metric = survey.metrics.find(item => item.key === key);
    const categories = metric.geoCategories || [];
    const scanReadings = scanRat ? scanRadioFields(key, survey.metrics, scanRat)
      .map(field => new Map(survey.metrics.find(item => item.key === field)?.series)) : null;
    const seriesFor = key => survey.metrics.find(metric => metric.key === key)?.series;
    const nodeSeries = !scanRat && survey.metrics.find(metric => isLteNodeKey(metric.key))?.series;
    const nodeIds = nodeSeries ? servingIdentities(survey, nodeSeries, seriesFor(radioFields.LTE[1]), seriesFor(radioFields.LTE[2]), true) : null;
    const nrIdentities = !scanRat && survey.network !== 'other' && snapshots.some(snapshot => snapshot.rat === 'NR')
      ? servingIdentities(survey, seriesFor(radioFields.NR[0]), seriesFor(radioFields.NR[1]), seriesFor(radioFields.NR[2])) : null;
    for (const points of isTechnologyMode ? [categories] : [metric.series, categories]) for (const [row, value] of points) {
      if (event && value !== event.value) continue;
      const location = survey.geography[row];
      if (!location?.coords) continue;
      const { coords, day, radio } = location;
      if (typeof value === 'number') { min = Math.min(min, value); max = Math.max(max, value); }
      const props = { KIND: 'KPI sample', KPI: key, VALUE: typeof value === 'number' ? value : null,
        CATEGORY: typeof value === 'string' ? value : '', WORKBOOK: survey.filename, DEVICE: tag, LOG_ROW: row, SURVEYDAY: day,
        COLOR: event?.color ?? color,
        NETWORK: survey.network === 'telstra' ? 'Telstra' : survey.network === 'other' ? 'Non-Telstra evidence' : 'Telstra (assumed)' };
      const sample = { type: 'Feature', geometry: { type: 'Point', coordinates: coords }, properties: props, time: location.time };
      for (const [rat, prefix] of [['LTE', 'L'], ['NR', 'N']]) {
        if (scanRat && rat !== scanRat) continue;
        const useServing = !scanRat && (rat !== channelRat || key === radioFields[rat][2]);
        const values = scanReadings ? scanReadings.map(readings => readings.get(row))
          : useServing ? radio[rat] || [] : [];
        let pciGroup;
        if (rat === pciRat) {
          const channel = Number.isSafeInteger(values[2]) && values[2] >= 0 ? values[2] : null;
          props.PCI_CHAN = channel;
          const groupKey = pciKey(value, channel);
          if (!pciGroups.has(groupKey)) {
            pciGroups.set(groupKey, { value, channel, count: 0, names: new Map() });
            pciChannels.set(value, (pciChannels.get(value) || 0) + 1);
          }
          pciGroup = pciGroups.get(groupKey);
          pciGroup.count++;
        }
        const nodeId = useServing && rat === 'LTE' ? nodeIds?.get(row) : undefined;
        const hasRadio = values.some(value => value != null) || (Number.isSafeInteger(nodeId) && nodeId > 0);
        if (!hasRadio && rat !== channelRat) continue;
        if (survey.network === 'other') {
          if (hasRadio) props[`${prefix}_MATCH`] = 'Skipped: non-Telstra evidence';
          continue;
        }
        const lookup = `${rat}/${day}`;
        if (!dates.has(lookup)) dates.set(lookup, closestSnapshot(snapshots, rat, day, maxDays));
        const chosen = dates.get(lookup);
        if (!chosen) {
          if (hasRadio) props[`${prefix}_MATCH`] = day ? 'No nearby snapshot' : 'Survey date unknown';
          continue;
        }
        const { snapshot, days } = chosen;
        if (!indexes.has(snapshot)) indexes.set(snapshot, indexCells(snapshot, rat === channelRat));
        const index = indexes.get(snapshot);
        const carriedId = hasRadio && rat === 'NR' ? nrIdentities?.get(row) : undefined;
        const match = matchCell(index, carriedId === undefined ? values : [carriedId, values[1], values[2]], coords,
          useServing && rat === 'NR', nodeId);
        if (rat === channelRat) {
          const candidates = index.bandsByChannel.get(value);
          const matchedBand = match.unambiguous && match.channel === value && carrierBand(rat, match.carrier);
          const band = matchedBand || (candidates?.size === 1 ? candidates.values().next().value : undefined);
          if (band) {
            props.CHANNEL_BAND = band;
            if (!channelBands.has(value)) channelBands.set(value, new Set());
            channelBands.get(value).add(band);
          }
        }
        if (!hasRadio) continue;
        if (rat === pciRat && typeof value === 'number' && match.name && match.unambiguous &&
            (match.pci === null || match.pci === value)) {
          const { names } = pciGroup;
          names.set(match.name, names.get(match.name) || match.match === 'Exact ID');
        }
        Object.assign(props, {
          [`${prefix}_MATCH`]: match.match, [`${prefix}_DATE`]: snapshot.day, [`${prefix}_DAYS`]: days,
          [`${prefix}_CELL`]: match.id == null ? '' : String(match.id), [`${prefix}_SITE`]: match.site || '',
          [`${prefix}_NAME`]: match.name || '',
          [`${prefix}_SECT`]: match.sector || '', [`${prefix}_COUNT`]: match.count ?? null, [`${prefix}_KM`]: match.km ?? null,
        });
        if (match.coords) {
          const siteKey = JSON.stringify([rat, snapshot.day, match.id, match.site, match.sector, match.coords, match.angles,
            match.carrier, rat === pciRat ? match.pci : undefined, rat === pciRat ? match.channel : undefined]);
          const previous = sites.get(siteKey);
          const siteId = previous?.id ?? sites.size;
          if (!previous || match.match === 'Exact ID') sites.set(siteKey, {
            type: 'Feature', id: siteId, geometry: { type: 'Point', coordinates: match.coords }, angles: match.angles, carrier: match.carrier,
            ...(rat === pciRat ? { pci: match.pci, channel: match.channel } : {}),
            properties: { KIND: 'Actix cell', RAT: rat, SNAPSHOT: snapshot.day, CELL_ID: String(match.id ?? ''),
              SITE_ID: match.site, SECTOR: match.sector, MATCH: match.match },
          });
          (sample.siteLinks ||= []).push({ siteId, exact: match.match === 'Exact ID' });
          if (!previous) {
            if (!sectorGroups.has(snapshot)) sectorGroups.set(snapshot, new Set());
            const groups = sectorGroups.get(snapshot);
            if (!match.site || !groups.has(match.site)) {
              if (match.site) groups.add(match.site);
              for (const { coords, angles, carrier, pci, channel } of index.bySite.get(match.site) || [match]) {
                if (!angles) continue;
                const sector = { rat, coords, ...angles, carrier, ...(rat === pciRat ? { pci, channel } : {}) };
                sectors.set(sectorKey(sector), sector);
              }
            }
          }
        }
      }
      features.push(sample);
    }
  }
  const extent = Number.isFinite(min) ? [min, max] : null;
  const categorical = isTechnologyMode || event || isIdentifierKpi(key) || !extent;
  const categoryLegend = event ? (features.length ? [{ ...event }] : [])
    : categorical ? colorMapCategories(features, pciGroups) : [];
  if (pciRat) categoryLegend.sort((a, b) => pciGroups.get(b.value).count - pciGroups.get(a.value).count);
  for (const entry of categoryLegend) {
    const bands = channelBands.get(entry.value);
    if (bands) entry.channelBands = [...bands].sort((a, b) => parseInt(a, 10) - parseInt(b, 10) || a.localeCompare(b));
    const group = pciGroups.get(entry.value);
    if (!group) continue;
    const { value, channel, names } = group;
    entry.value = value;
    entry.channel = channel;
    entry.label = String(value);
    if (pciChannels.get(value) > 1) {
      entry.label += ` · ${pciRat === 'LTE' ? 'EARFCN' : 'NR-ARFCN'} ${channel ?? 'unknown'}`;
    }
    if (names.size) entry.cells = [...names].sort(([a], [b]) => a.localeCompare(b))
      .map(([name, exact]) => ({ name, exact }));
  }
  const thresholdLegend = categorical || (legendMode === 'ue' && !thresholdOverride) ? []
    : applyMapThresholds(key, features, { multipleDevices: legendMode === 'thresholds' || Boolean(thresholdOverride), override: thresholdOverride });
  const ueColors = !categorical && (legendMode === 'ue' || (supportsMapThresholds(key) && !thresholdLegend.length));
  const valueLegend = !categorical && !ueColors && !thresholdLegend.length ? colorMapValues(key, features, extent) : [];
  const snapshotDays = [...new Set([...indexes.keys()].map(({ day }) => day))].sort();
  return { samples: { type: 'FeatureCollection', features }, sites: { type: 'FeatureCollection', features: [...sites.values()] },
    extent, categoryLegend, thresholdLegend, valueLegend, ueColors, sectors: [...sectors.values()], snapshotDays, pciRat };
}
