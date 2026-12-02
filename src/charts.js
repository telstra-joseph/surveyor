export const theme = {
  navy: '#1A2E61', blue: '#0D54FF', ink: '#131A35', muted: '#4B556B',
  grid: '#D4CDC3', paper: '#FFFFFF', cream: '#F5EDE2', coral: '#F96449',
  font: 'Telstra Text', display: 'Telstra Display Medium',
};

export const technologyModeKey = 'Technology_Mode';
export const callAttemptKey = 'Voice_Event_CallAttempt';
export const callDropKey = 'Voice_Event_CallDrop';
export const isDropDetected = value => value === 1;
export const dropLegendEntry = { value: 1, label: 'Drop detected', color: theme.blue };
const attemptLegendEntry = { value: 1, label: 'Call attempt', color: theme.blue };
export const mapEventLegendEntry = key => key === callAttemptKey ? attemptLegendEntry : key === callDropKey ? dropLegendEntry : undefined;
const names = {
  LTE_UE_RSRP: 'LTE RSRP (dBm)', LTE_UE_SINR: 'LTE SINR (dB)',
  NR_UE_RSRP_0: '5G NR RSRP (dBm)', NR_UE_SINR_0: '5G NR SINR (dB)',
  Speech_MOS_POLQA_Score_DL: 'Downlink POLQA MOS',
  App_Throughput_DL: 'Downlink throughput (Mbps)',
  App_Throughput_UL: 'Uplink throughput (Mbps)',
  [callAttemptKey]: 'Call Attempts', Voice_Call_EndResult: 'Call outcomes',
  [callDropKey]: 'Call drops', Voice_Event_CallSetupFail: 'Call setup failures',
  [technologyModeKey]: 'Technology mode', LTE_Uu_RRC_ECI: 'LTE cell identity',
  LTE_UE_PCI: 'LTE PCI', LTE_UE_EARFCN_DL: 'LTE downlink EARFCN',
  NR_UE_PCI_0: '5G NR PCI', NR_UE_NR_ARFCN_DL_0: '5G NR downlink ARFCN',
  NR_RRC_CellAccessRelatedInfo_cellIdentity_0: '5G NR cell identity',
};
const colors = [theme.blue, theme.coral, '#007266', '#933576', theme.navy, '#955000', '#6540A7', '#496421'];
export const datasetColor = index => colors[index % colors.length];
const measurementKey = key => key.split(/_sortedby_/i, 1)[0];
export const scanKpiRat = key => /^(LTE|NR)_Scan_/i.exec(key)?.[1].toUpperCase();
export const pciKpiRat = key => key === 'LTE_UE_PCI' ? 'LTE' : key === 'NR_UE_PCI_0' ? 'NR'
  : /^(LTE|NR)_Scan_PCI(?:_\d+)?$/i.exec(measurementKey(key))?.[1].toUpperCase();
export const channelKpiRat = key => {
  const measurement = measurementKey(key);
  if (/(?:^|[^a-z0-9])EARFCN(?:[^a-z0-9]|$)/i.test(measurement)) return 'LTE';
  if (/(?:^|[^a-z0-9])ARFCN(?:[^a-z0-9]|$)/i.test(measurement)) return 'NR';
};
export const isPciKpi = key => Boolean(pciKpiRat(key));
const isThroughput = key => key === 'App_Throughput_DL' || key === 'App_Throughput_UL';
function metricUnit(key) {
  if (isThroughput(key)) return 'Mbps';
  const measurement = measurementKey(key);
  if (/(?:^|[^a-z0-9])(?:SINR|CINR)(?:[^a-z0-9]|$)/i.test(measurement)) return 'dB';
  if (/(?:^|[^a-z0-9])RSRP(?:[^a-z0-9]|$)/i.test(measurement)) return 'dBm';
  return '';
}
export const isSignalQualityKpi = key => metricUnit(key) === 'dB';
export const isRsrpKpi = key => metricUnit(key) === 'dBm';
export const metricName = key => {
  if (names[key]) return names[key];
  const unit = metricUnit(key);
  return `${key.replaceAll('_', ' ')}${unit ? ` (${unit})` : ''}`;
};
export const modes = { histogram: 'Distribution', series: 'Recorded samples', map: 'Map plot', statistics: 'Source statistics' };
export const format = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 4 }).format;
export const formatMetricValue = (key, value) => {
  const unit = metricUnit(key);
  return `${format(isThroughput(key) ? value / 1000 : value)}${unit ? ` ${unit}` : ''}`;
};
export const deviceName = survey => survey.profile || survey.filename.replace(/\.xlsx$/i, '');
const shorten = (value, limit) => value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
const throughputBound = /[+-]?(?:\d+(?:\.\d+)?|\.\d+)/g;
const throughputRange = /^(?:[<>≤≥]=?\s*)?[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:\s+to\s+[+-]?(?:\d+(?:\.\d+)?|\.\d+))?$/i;
const rateStatistics = /^(?:Mean|Average|Mode|Median|Maximum|Minimum|Standard Deviation)$/i;

function throughputDisplayData(mode, data) {
  if (mode === 'series') return data.map(([row, value]) => [row, value / 1000]);
  if (mode === 'histogram') return data.map(([label, count]) => [
    throughputRange.test(label.trim()) ? label.replace(throughputBound, value => String(Number(value) / 1000)) : label, count,
  ]);
  if (mode === 'statistics') return data.map(([label, value]) => {
    if (typeof value !== 'number') return [label, value];
    if (rateStatistics.test(label.trim())) return [label, value / 1000];
    if (/^variance$/i.test(label.trim())) return [`${label} (Mbps²)`, value / 1_000_000];
    return [/^count$/i.test(label.trim()) ? label : `${label} (as reported)`, value];
  });
  return data;
}

export function hasMappedSamples(survey, metric) {
  const event = mapEventLegendEntry(metric.key);
  return event
    ? metric.series?.some(([row, value]) => value === event.value && survey.geography[row]?.coords)
    : metric.geoCount > 0;
}

export function datasets(surveys, key, mode) {
  return surveys.flatMap((survey, index) => {
    const metric = survey.metrics.find(metric => metric.key === key);
    const data = metric?.[mode];
    const dropSeries = key === callDropKey && mode === 'series';
    return (mode === 'map' ? metric && hasMappedSamples(survey, metric) : data?.length) ? [{
      tag: `S${(survey.sourceIndex ?? index) + 1}`, name: deviceName(survey),
      color: dropSeries ? dropLegendEntry.color : datasetColor(index),
      group: Math.floor(index / colors.length), index, data: dropSeries ? data.filter(([, value]) => isDropDetected(value))
        : data && isThroughput(key) ? throughputDisplayData(mode, data) : data,
      // Each floor plan has its own coordinate frame, so map groups never mix plans.
      ...(mode === 'map' && survey.planId ? { plan: survey.planId } : {}),
    }] : [];
  });
}

export function groupDatasets(items) {
  const groups = new Map();
  for (const item of items) {
    const key = `${item.group}|${item.plan ?? ''}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups.values()];
}

// Use a stable label + occurrence key: distinct repeated bins must not overwrite one another.
export function sourceTable(items) {
  const rows = new Map();
  items.forEach(({ data }, column) => {
    const occurrences = new Map();
    for (const [label, value] of data) {
      const occurrence = (occurrences.get(label) || 0) + 1;
      occurrences.set(label, occurrence);
      const key = JSON.stringify([label, occurrence]);
      if (!rows.has(key)) rows.set(key, { label, values: Array(items.length).fill(null) });
      rows.get(key).values[column] = value;
    }
  });
  return [...rows.values()];
}

export const binsPerPage = 7;
export const markLimit = 240;
export function samplePoints(data) {
  if (data.length <= markLimit) return data;
  // Keep the low and high readings in each consecutive bucket, plus both endpoints.
  const result = [data[0]];
  const buckets = (markLimit - 2) / 2;
  for (let i = 0; i < buckets; i++) {
    const start = 1 + Math.floor(i * (data.length - 2) / buckets);
    const end = 1 + Math.floor((i + 1) * (data.length - 2) / buckets);
    let low = start;
    let high = start;
    for (let j = start + 1; j < end; j++) {
      if (data[j][1] < data[low][1]) low = j;
      if (data[j][1] > data[high][1]) high = j;
    }
    for (const j of [...new Set([low, high])].sort((a, b) => a - b)) result.push(data[j]);
  }
  return [...result, data.at(-1)];
}

export function chart(title, mode, items, page = 0) {
  const width = 900, height = 385;
  const left = 95, right = 878, top = 31, bottom = 300;
  const marks = [];
  const text = (value, x, y, size = 14, align = 'left', color = theme.muted) =>
    marks.push({ kind: 'text', value, x, y, size, align, color });
  const rect = (x, y, w, h, color) => marks.push({ kind: 'rect', x, y, w, h, color });
  let min = Infinity, max = -Infinity, last = 1;
  const rows = mode === 'histogram' ? sourceTable(items) : [];
  const visible = rows.slice(page * binsPerPage, (page + 1) * binsPerPage);
  if (mode === 'histogram') {
    min = 0;
    max = 1;
    for (const { values } of rows) for (const count of values) max = Math.max(max, count ?? 0);
    const step = 10 ** Math.floor(Math.log10(max));
    max = Math.ceil(max / step) * step;
  } else {
    for (const { data } of items) {
      if (!data.length) continue;
      last = Math.max(last, data.at(-1)[0]);
      for (const [, value] of data) {
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
    }
    if (!Number.isFinite(min)) { min = 0; max = 1; }
    else if (min === max) { min -= 1; max += 1; }
  }
  const yAt = value => bottom - (value - min) / (max - min) * (bottom - top);
  for (let i = 0; i <= 4; i++) {
    const value = min + i * (max - min) / 4;
    rect(left, yAt(value), right - left, 1, theme.grid);
    text(shorten(format(value), 11), left - 11, yAt(value), 13, 'right');
  }
  if (mode === 'histogram') {
    const group = (right - left) / visible.length;
    const bar = Math.min(42, group * .82 / items.length);
    visible.forEach(({ label, values }, i) => {
      const mid = left + group * (i + .5);
      text(shorten(label, 17), mid, bottom + 32, 13, 'center');
      values.forEach((value, j) => {
        const x = mid + bar * (j - (items.length - 1) / 2);
        if (value !== null) {
          const h = Math.max(2, bottom - yAt(value));
          rect(x - bar * .43, bottom - h, bar * .86, h, items[j].color);
        }
        if (bar >= 14 && items[j].tag) text(items[j].tag, x, bottom + 12, 9, 'center');
      });
    });
    text('Workbook ranges or categories', (left + right) / 2, 365, 15, 'center', theme.ink);
    text(shorten(`${title} — workbook counts`, 95), left, 13, 14, 'left', theme.ink);
  } else {
    const xAt = row => left + (row - 1) / Math.max(1, last - 1) * (right - left);
    for (const { data, color } of items) {
      for (const [row, value] of samplePoints(data)) {
        marks.push({ kind: 'dot', x: xAt(row) - 2, y: yAt(value) - 2, w: 4, h: 4, color });
      }
    }
    for (let i = 0; i <= Math.min(4, last - 1); i++) {
      const row = 1 + Math.round((last - 1) * i / Math.min(4, Math.max(1, last - 1)));
      text(format(row), xAt(row), bottom + 21, 13, 'center');
    }
    text('Row position within each workbook (not time-aligned)', (left + right) / 2, 365, 15, 'center', theme.ink);
    text(shorten(title, 95), left, 13, 14, 'left', theme.ink);
  }
  return { title: `${title} — ${modes[mode]}`, width, height, marks };
}

export function legend(title, items) {
  return legendImage(title, items.map(({ color, tag, name }) => ({
    color, label: `${tag}  ${shorten(name, items.length > 4 ? 43 : 93)}`,
  })));
}

export const dropSeriesLegend = items => items.some(({ data }) => data.length) ? [dropLegendEntry] : [];

export function legendImage(title, items, showTitle = false) {
  const columns = items.length > 4 ? 2 : 1;
  const offset = showTitle ? 30 : 0;
  const marks = showTitle ? [{ kind: 'text', value: title, x: 14, y: 16, size: 16, align: 'left', color: theme.ink }] : [];
  items.forEach(({ color, label, shape }, index) => {
    const x = 14 + (index % columns) * (900 / columns);
    const y = offset + 16 + Math.floor(index / columns) * 29;
    marks.push({ kind: shape === 'circle' ? 'dot' : 'rect', x, y: y - 6, w: 12, h: 12, color });
    marks.push({ kind: 'text', value: shorten(label, columns === 1 ? 100 : 48), x: x + 23, y, size: 15, align: 'left', color: theme.ink });
  });
  return { title: `${title} — legend`, width: 900, height: offset + Math.ceil(items.length / columns) * 29 + 4, marks };
}

export const escapeMarkup = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
})[char]);

export function toSvg({ title, width, height, marks }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeMarkup(title)}">
  <title>${escapeMarkup(title)}</title><rect class="plot-paper" width="100%" height="100%" fill="${theme.paper}"/>
  ${marks.map(({ kind, value, x, y, w, h, size, align, color }) => {
    if (kind === 'text') {
      const anchor = { left: 'start', right: 'end', center: 'middle' }[align];
      return `<text x="${x}" y="${y}" fill="${color}" font-family="${theme.font}, Arial, sans-serif" font-size="${size}" text-anchor="${anchor}" dominant-baseline="central">${escapeMarkup(value)}</text>`;
    }
    if (kind === 'dot') return `<circle cx="${x + w / 2}" cy="${y + h / 2}" r="${w / 2}" fill="${color}"/>`;
    return `<rect${color === theme.grid ? ' class="plot-grid"' : ''} x="${x}" y="${y}" width="${w}" height="${h}" fill="${color}"/>`;
  }).join('')}</svg>`;
}
