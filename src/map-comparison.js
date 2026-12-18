import { channelKpiRat, format, formatMetricValue, mapEventLegendEntry, metricName } from './charts.js';
import { mapFeatures } from './geo.js';
import { channelValueLabel, mapLegendExportEntry, mapLegendFilter, mapPointLegend } from './map-colors.js';
import { supportsMapThresholds } from './map-thresholds.js';

export const mapPreviewLimit = 6000;
export const sampleRadius = 5;
export const sampleOutlineWeight = 2;

export function previewSamples(features) {
  if (features.length <= mapPreviewLimit) return features;
  return Array.from({ length: mapPreviewLimit }, (_, index) =>
    features[Math.floor(index * (features.length - 1) / (mapPreviewLimit - 1))]);
}

export function comparisonOffsets(layers, { width, height, viewWidth, viewHeight }) {
  const step = 2 * sampleRadius + 2;
  const clearance = Math.ceil(step + sampleOutlineWeight / 2);
  const limit = Math.floor(viewWidth / 3);
  const x = Math.max(clearance, Math.min(Math.ceil(width) + clearance, limit));
  const y = Math.max(sampleRadius, Math.ceil(Math.min(height, viewHeight) / 4));
  let previous;
  return layers.map(({ offset, extent }) => {
    let resolved = offset ?? [x, -y];
    if (!offset && previous && extent) {
      const clearance = Math.ceil(previous.extent.right - extent.left) + step;
      resolved = [previous.offset[0] + Math.max(step, Math.min(clearance, limit)), previous.offset[1]];
    }
    if (extent) previous = { offset: resolved, extent };
    return resolved;
  });
}

export function sampleIdentity({ DEVICE, LOG_ROW }) {
  return `${DEVICE}:${LOG_ROW}`;
}

export function sampleValue({ KPI, CATEGORY, VALUE, CHANNEL_BAND }) {
  if (CATEGORY) return CATEGORY;
  if (VALUE == null) return 'No reading for this KPI';
  return channelKpiRat(KPI) ? channelValueLabel(String(VALUE), CHANNEL_BAND ? [CHANNEL_BAND] : [])
    : formatMetricValue(KPI, VALUE);
}

export function cellTooltipRows({ L_NAME, L_KM, N_NAME, N_KM }) {
  const rows = [];
  for (const [rat, name, km] of [['LTE', L_NAME, L_KM], ['NR', N_NAME, N_KM]]) {
    if (!Number.isFinite(km)) {
      if (name) rows.push([`${rat} cell`, name]);
      continue;
    }
    const distance = km < 1 ? `${Math.round(km * 1000)} m` : `${format(km)} km`;
    rows.push(name ? [`${rat} cell`, `${name} · ${distance}`] : [`${rat} cell distance`, distance]);
  }
  return rows;
}

export function mapComparison({ key, workbooks, items, snapshots }) {
  const map = mapFeatures({ key, workbooks, snapshots, legendMode: supportsMapThresholds(key) ? 'thresholds' : 'auto' });
  const { entries, showCounts } = mapPointLegend(key, map, items);
  return {
    key, name: metricName(key),
    entries: mapEventLegendEntry(key) ? entries : mapLegendFilter(map, entries).entries.map(entry => mapLegendExportEntry(entry, showCounts)),
    count: map.samples.features.length,
    sites: map.sites.features,
    points: previewSamples(map.samples.features).map(({ geometry, properties, siteLinks, time }) => ({
      coords: geometry.coordinates, color: properties.COLOR, sample: sampleIdentity(properties), value: sampleValue(properties), siteLinks,
      time, row: properties.LOG_ROW,
      L_NAME: properties.L_NAME, L_KM: properties.L_KM, N_NAME: properties.N_NAME, N_KM: properties.N_KM,
    })),
  };
}
