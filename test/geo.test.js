import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { closestSnapshot, mapFeatures, mapWorkbook, parseActix, radioFields } from '../src/geo.js';
import { makeKml, makeShapefile } from '../src/gis-export.js';
import { callAttemptKey, callDropKey, datasets, legendImage, metricName, toSvg } from '../src/charts.js';
import { cellTooltipRows, comparisonOffsets, mapComparison, sampleRadius } from '../src/map-comparison.js';
import { playbackClock, sampleTimeline } from '../src/map-timeline.js';
import { mapLegendExportEntry, mapLegendFilter, mapPointLegend, pciLegendEntries } from '../src/map-colors.js';
import { reportMapLegend, reportPointLegend } from '../src/report-labels.js';
import { applyMapThresholds } from '../src/map-thresholds.js';
import { detectedCellOverlay, filterCellOverlay, layoutSectors, mapSectors, samplesLinkedToCells, sectorContains, sectorLegendGroups } from '../src/sector-style.js';
import { parseWorkbook } from '../src/survey.js';

const lte = `SiteID,Latitude,Longitude,Sector_ID,DL_EARFCN,PCI,ECI,Cell_Name
far,-35,153,B,1725,8,987,Far LTE
near,-32.8,151.6,A,1725,8,123,`;

test('1x playback reveals 60 points per second regardless of survey length', () => {
  const short = playbackClock(Array(120).fill(1), 0, 0, 1);
  const long = playbackClock(Array(4827).fill(1), 0, 0, 1);
  assert.equal(short(1000, 1), 60);
  assert.equal(long(1000, 1), 60);
  assert.equal(long(40_000, 1), 2400);
  assert.equal(long(80_450, 1), 4827);
});

test('playback charges each simultaneous point and skips filtered rows', () => {
  const rows = [1, 2, 2, 2, 3, 4].map(LOG_ROW => ({ properties: { LOG_ROW } }));
  const timeline = sampleTimeline(rows);
  const counts = timeline.pointCounts(rows.filter(row => row.properties.LOG_ROW !== 3));
  const advance = playbackClock(counts, 0, 0, 1);
  assert.equal(advance(50, 1), 1);
  assert.equal(advance(70, 1), 3);
  assert.equal(advance(85, 1), 4);
});

test('changing playback speed preserves elapsed steps and partial progress without overshooting', () => {
  const advance = playbackClock(Array(200).fill(1), 10, 1000, 0.25);
  assert.equal(advance(1040, 2), 10);
  assert.equal(advance(1045, 8), 11);
  assert.equal(advance(1145, 0.5), 59);
  assert.equal(advance(1245, 8), 62);
  assert.equal(advance(2000, 8), 200);
});

test('playback highlights simultaneous readings and follows the last one across unsorted devices and filtered rows', () => {
  const sample = (time, LOG_ROW) => ({ time, properties: { LOG_ROW } });
  const rows = [sample(300, 2), sample(100, 1), sample(200, 4), sample(300, 1)];
  const timeline = sampleTimeline(rows);
  assert.deepEqual(timeline.latestFrame(rows), [rows[0], rows[3]]);
  const { includes } = timeline.frame(2);
  assert.deepEqual(timeline.latestFrame(rows.filter(row => includes(row.time))), [rows[2]]);
  assert.deepEqual(timeline.latestFrame([]), []);
  const legacy = [...rows, sample(undefined, 3)];
  assert.deepEqual(sampleTimeline(legacy).latestFrame(legacy), [rows[2]]);
});

test('playback reveals simultaneous readings together in recorded order across workbooks', async () => {
  const key = 'LTE_UE_RSRP';
  const book = async (tag, times) => {
    const workbook = new ExcelJS.Workbook();
    workbook.properties.date1904 = true;
    workbook.addWorksheet('Series Formatted Data').addRows([
      ['Time', 'Longitude', 'Latitude', key], ...times.map(time => [time, 151, -32, -90]),
    ]);
    return mapWorkbook(await parseWorkbook(await workbook.xlsx.writeBuffer(), `${tag}.xlsx`), key, tag, '#000000');
  };
  const workbooks = [
    await book('S1', ['1904-01-03 12:00:00.250', new Date('1904-01-03T12:00:00Z')]),
    await book('S2', [2.5, '1904-01-04T00:00:01']),
  ];
  const { samples } = mapFeatures({ key, workbooks, snapshots: [] });
  const timeline = sampleTimeline(samples.features);
  assert.equal(timeline.length, 3);
  const visible = index => {
    const { includes } = timeline.frame(index);
    return samples.features.filter(({ time, properties }) => !includes || includes(time, properties.LOG_ROW))
      .map(({ properties: p }) => `${p.DEVICE}:${p.LOG_ROW}`);
  };
  assert.deepEqual(visible(0), []);
  assert.deepEqual(visible(1), ['S1:2', 'S2:1']);
  assert.equal(timeline.frame(2).label, '1904-01-03 12:00:00.250');
  assert.deepEqual(visible(2), ['S1:1', 'S1:2', 'S2:1']);
  assert.equal(visible(3).length, 4);
  const { points } = mapComparison({ key, workbooks, snapshots: [], items: workbooks });
  assert.deepEqual(points.filter(p => timeline.frame(1).includes(p.time, p.row)).map(p => p.sample), visible(1));
});

test('time-only logs cross midnight and older or incomplete logs use explicit row playback', async () => {
  const key = 'LTE_UE_RSRP';
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('Series Formatted Data').addRows([
    ['Time', 'Longitude', 'Latitude', key],
    ['23:59:59', 151, -32, -85], [0, 151, -32, -92], ['invalid', 151, -32, -88],
  ]);
  const survey = await parseWorkbook(await workbook.xlsx.writeBuffer(), 'overnight.xlsx');
  const { samples: { features } } = mapFeatures({ key, workbooks: [mapWorkbook(survey, key, 'S1', '#000000')], snapshots: [] });
  const timed = sampleTimeline(features.slice(0, 2));
  assert.equal(timed.frame(1).label, 'Day 1 23:59:59');
  assert.equal(timed.frame(2).label, 'Day 2 00:00:00');
  const fallback = sampleTimeline(features);
  assert.equal(fallback.frame(2).label, 'Row 2');
  assert.equal(fallback.frame(2).includes(undefined, 3), false);
  assert.equal(fallback.frame(2).includes(undefined, 1), true);
  assert.equal(sampleTimeline(features.slice(0, 1)), undefined);
});

test('default comparison offsets grow with the survey footprint and keep successive layers to the right', () => {
  const view = { viewWidth: 450, viewHeight: 300 };
  const compact = { ...view, width: 40, height: 24 };
  const larger = { ...view, width: 80, height: 64 };
  const layer = { extent: { left: 0, right: larger.width } };
  const slots = comparisonOffsets([layer, layer, layer], larger);
  const [firstX, firstY] = slots[0];
  const [[compactX, compactY]] = comparisonOffsets([layer], compact);
  assert.ok(firstX > compactX && firstY < compactY);
  assert.ok(firstX - larger.width >= 2 * sampleRadius);
  for (const [index, [x, y]] of slots.slice(1).entries()) {
    assert.equal(y, firstY);
    assert.ok((x - sampleRadius) - (slots[index][0] + layer.extent.right + sampleRadius) >= 2);
  }
});

test('default comparison offsets are bounded on narrow views and separate single-point datasets', () => {
  const view = { viewWidth: 90, viewHeight: 80 };
  const [[x, y]] = comparisonOffsets([{}], { ...view, width: 900, height: 800 });
  assert.ok(x <= view.viewWidth / 3 && -y <= view.viewHeight / 4);
  const [single] = comparisonOffsets([{}], { ...view, width: 0, height: 0 });
  assert.ok(Math.hypot(...single) > 2 * sampleRadius);
});

test('automatic comparison positions follow the last plotted layer even after a manual move', () => {
  const view = { width: 90, height: 30, viewWidth: 450, viewHeight: 300 };
  const manual = { offset: [30, -40], extent: { left: 0, right: 90 } };
  const next = { extent: { left: 20, right: 45 } };
  const last = { extent: { left: 5, right: 25 } };
  const [, , second, third] = comparisonOffsets([manual, { offset: [0, 0] }, next, last], view);
  assert.equal(second[1], manual.offset[1]);
  assert.equal(third[1], second[1]);
  assert.ok(second[0] + next.extent.left - (manual.offset[0] + manual.extent.right) >= 2 * sampleRadius);
  assert.ok(third[0] + last.extent.left - (second[0] + next.extent.right) >= 2 * sampleRadius);
});

test('hover rows pair each cell name with its distance and omit unavailable matches', () => {
  assert.deepEqual(cellTooltipRows({ L_NAME: 'LTE A', L_KM: 0.999, N_NAME: 'NR B', N_KM: 1 }),
    [['LTE cell', 'LTE A · 999 m'], ['NR cell', 'NR B · 1 km']]);
  assert.deepEqual(cellTooltipRows({ L_KM: 1.234, N_KM: 0 }), [['LTE cell distance', '1.234 km'], ['NR cell distance', '0 m']]);
  assert.deepEqual(cellTooltipRows({ L_NAME: 'LTE A', L_KM: null }), [['LTE cell', 'LTE A']]);
  assert.deepEqual(cellTooltipRows({ L_NAME: '', L_KM: null }), []);
});

test('comparison layers retain workbook row identities, coordinates and displayed values', () => {
  const key = 'LTE_UE_RSRP';
  const coords = [151.61, -32.81];
  const book = (tag, value) => ({ tag, color: '#000000', survey: {
    filename: `${tag}.xlsx`, geography: { 3: { coords, radio: {} } }, metrics: [{ key, series: [[3, value], [4, value]] }],
  } });
  const workbooks = [book('S2', -85), book('S5', -125)];
  const items = workbooks.map(({ tag, color }) => ({ tag, name: tag, color }));
  const { count, points, entries } = mapComparison({ key, workbooks, items, snapshots: [] });
  assert.equal(count, 2);
  assert.deepEqual(points.map(point => [point.sample, point.coords, point.value]), [['S2:3', coords, '-85 dBm'], ['S5:3', coords, '-125 dBm']]);
  assert.notEqual(points[0].color, points[1].color);
  assert.ok(points.every(point => entries.some(entry => entry.color === point.color)));
});

test('maps only geolocated call events with one named legend entry', () => {
  for (const [key, expectedTitle, expectedLabel] of [
    [callDropKey, 'Call drops', 'Drop detected'], [callAttemptKey, 'Call Attempts', 'Call attempt'],
  ]) {
    const metric = { key, geoCount: 4, series: [[1, 0], [2, 1], [3, 2], [4, 1]], geoCategories: [[5, 'unknown']] };
    const location = { coords: [151.61, -32.81], radio: {} };
    const survey = { filename: 'UE1.xlsx', metrics: [metric], geography: { 1: location, 2: location, 3: location, 5: location } };
    const noMappedEvent = { ...survey, geography: { 1: location, 3: location, 5: location } };
    const items = datasets([survey, noMappedEvent], key, 'map');
    assert.deepEqual(items.map(({ tag }) => tag), ['S1']);
    const makeMap = input => mapFeatures({ key, workbooks: [mapWorkbook(input, key, 'S1', '#000000')],
      snapshots: [], maxDays: 7, legendMode: 'ue' });
    const map = makeMap(survey);
    const { title, entries } = mapPointLegend(key, map, items);
    assert.equal(title, expectedTitle);
    assert.deepEqual(entries.map(({ label }) => label), [expectedLabel]);
    assert.deepEqual(map.samples.features.map(({ properties }) => [properties.LOG_ROW, properties.VALUE, properties.COLOR]),
      [[2, 1, entries[0].color]]);
    assert.deepEqual(mapPointLegend(key, makeMap(noMappedEvent), []).entries, []);
  }
});

test('scanner colours use the measured KPI, not the sort field', () => {
  for (const [key, values, bands] of [
    ['NR_Scan_SS_RSRP_SortedBy_RSRP_0', [-100, -90], ['Moderate: -105 to < -95 dBm', 'Good: ≥ -95 dBm']],
    ['LTE_Scan_RSRP_SortedBy_RSRP_0', [-115, -116], ['Basic: -115 to < -105 dBm', 'No coverage: < -115 dBm']],
    ['NR_Scan_Beam_CINR_SortedBy_RSRP_0', [-6, 10], ['Below -5.00 dB', '≥ 10.00 dB']],
    ['LTE_Scan_RS_CINR_SortedBy_RSRP_0', [0, 5], ['≥ 0.00 to < 5.00 dB', '≥ 5.00 to < 10.00 dB']],
    ['NR_Scan_PCI_SortedBy_RSRP_0', [1, 2], []],
  ]) {
    const survey = { filename: 'scanner.xlsx', metrics: [{ key, series: values.map((value, row) => [row, value]) }],
      geography: values.map(() => ({ coords: [151, -32], radio: {} })) };
    const map = mapFeatures({ key, workbooks: [mapWorkbook(survey, key, 'S1', '#000000')], snapshots: [] });
    if (bands.length) {
      assert.equal(mapPointLegend(key, map, []).title, metricName(key));
      assert.deepEqual(map.samples.features.map(({ properties }) => properties.KPI_BAND), bands);
    } else {
      assert.deepEqual(map.thresholdLegend, []);
      assert.deepEqual(map.categoryLegend.map(({ label }) => label), ['1', '2']);
    }
  }
});

test('scan maps match same-row PCI and channel without using UE serving-cell data', () => {
  for (const [rat, prefix, channelKey, headings, channel, carrier, band] of [
    ['LTE', 'L', 'LTE_Scan_EARFCN', 'DL_EARFCN,PCI,ECI', 1725, 'F', '700'],
    ['NR', 'N', 'NR_Scan_NR_ARFCN', 'DL_NR_ARFCN,NR_PCI,NCI', 650000, 'C', '3600'],
  ]) {
    const pciKey = `${rat}_Scan_PCI_SortedBy_RSRP_0`;
    const scanKey = `${rat}_Scan_RSRP_SortedBy_RSRP_0`;
    const day = '2026-10-13';
    const snapshot = parseActix(`SiteID,Latitude,Longitude,Azimuth,Beamwidth,${headings},CELL_NAME
SCAN,-32,151,0,60,${channel},8,123,SCAN${carrier}M1
UE,-32,151,0,60,${channel},9,124,UE${carrier}M1`, `${rat} ${day}.csv`);
    const survey = {
      filename: 'scanner.xlsx',
      metrics: [
        { key: pciKey, series: [[0, 8]] },
        { key: channelKey, series: [[0, channel], [1, channel]] },
        { key: scanKey, series: [[0, -90], [1, -100]] },
        { key: 'LTE_Uu_RRC_eNodeB_Id', series: [[0, 3], [1, 3]] },
      ],
      geography: [0, 1].map(() => ({ coords: [151, -32], day, radio: { [rat]: [124, 9, channel] } })),
    };
    const makeMap = key => mapFeatures({ key, snapshots: [snapshot], workbooks: [mapWorkbook(survey, key, 'S1', '#000000')] });
    const pci = makeMap(pciKey);
    assert.equal(pci.pciRat, rat);
    assert.deepEqual(pci.categoryLegend[0].cells, [{ name: `SCAN${carrier}M1`, exact: false }]);
    assert.equal(pci.samples.features[0].properties[`${prefix}_MATCH`], 'PCI/channel candidate');
    const channels = makeMap(channelKey);
    assert.deepEqual(channels.categoryLegend[0].channelBands, [band]);
    const scan = makeMap(scanKey);
    const readings = scan.samples.features;
    assert.equal(readings[0].properties[`${prefix}_NAME`], `SCAN${carrier}M1`);
    assert.equal(readings[1].properties[`${prefix}_MATCH`], 'Unmatched');
    const detected = detectedCellOverlay(scan, scan.samples);
    assert.deepEqual(detected.sites.features.map(site => site.properties.CELL_ID), ['123']);
    assert.deepEqual(detected.sectors.map(sector => sector.rat), [rat]);

    survey.metrics[0].series.push([1, 8]);
    survey.metrics[1].series.pop();
    const missing = makeMap(pciKey);
    const filter = mapLegendFilter(missing, missing.categoryLegend);
    const unknown = filter.entries.find(entry => entry.channel === null);
    assert.match(unknown.label, /unknown$/);
    assert.equal(unknown.cells, undefined);
    assert.deepEqual(filter.samples(unknown).features.map(f => f.properties.LOG_ROW), [1]);
  }
});

test('LTE scanner and UE ECI confirm back-facing sectors only with matching PCI and EARFCN within 5 km', () => {
  const snapshot = parseActix(`SiteID,Latitude,Longitude,Azimuth,Beamwidth,DL_EARFCN,PCI,ECI
Back,-32.001,151,180,60,1725,8,123
Remote,-32.06,151,180,60,1725,9,124`, 'LTE 2026-10-13.csv');
  const rows = [
    [123, 8, 1725], [null, 8, 1725], [124, 8, 1725], [123, 9, 1725],
    [123, 8, 1800], [124, 9, 1725], [123, 8, null], [123, null, 1725],
  ];
  const series = column => rows.flatMap((row, i) => row[column] == null ? [] : [[i, row[column]]]);
  const scan = 'LTE_Scan_RSRP_SortedBy_RSRP_0';
  const survey = {
    filename: 'lte.xlsx',
    geography: rows.map(LTE => ({ coords: [151, -32], day: snapshot.day, radio: { LTE } })),
    metrics: [
      { key: 'LTE_Scan_ECI_SortedBy_RSRP_1', series: [[1, 123]] },
      { key: 'LTE_Scan_ECI_SortedBy_RSRP_0', series: series(0) },
      { key: 'LTE_Scan_PCI_SortedBy_RSRP_0', series: series(1) },
      { key: 'LTE_Scan_EARFCN', series: series(2) },
      ...[scan, 'LTE_UE_RSRP'].map(key => ({ key, series: rows.map((_, i) => [i, -95]) })),
    ],
  };
  for (const key of [scan, 'LTE_Scan_EARFCN', 'LTE_UE_RSRP']) {
    const { samples } = mapFeatures({ key, snapshots: [snapshot], workbooks: [mapWorkbook(survey, key, 'S1', '#000000')] });
    const [first, ...others] = samples.features;
    assert.equal(first.properties.L_CELL, '123', key);
    assert.deepEqual(first.siteLinks, [{ siteId: 0, exact: true }], key);
    assert.ok(others.every(sample => sample.properties.L_MATCH === 'Unmatched' && !sample.siteLinks), key);
  }
});

test('NR scanner NCI confirms only the same PCI and NR-ARFCN without borrowing a handset identity', () => {
  const snapshot = parseActix(`SiteID,Latitude,Longitude,Azimuth,Beamwidth,DL_NR_ARFCN,NR_PCI,NCI
Back,-32.001,151,180,60,527070,424,12345678901
Remote,-32.06,151,180,60,527070,425,12345678902`, 'NR 2026-10-13.csv');
  const key = 'NR_Scan_SS_RSRP_SortedBy_RSRP_0';
  const readings = [
    [12345678901, 424, 527070], [null, 424, 527070], [12345678902, 424, 527070],
    [12345678901, 424, 176890], [12345678902, 425, 527070],
  ];
  const series = column => readings.flatMap((row, i) => row[column] == null ? [] : [[i, row[column]]]);
  const makeMap = extra => {
    const survey = {
      filename: 'scan.xlsx',
      geography: readings.map(NR => ({ coords: [151, -32], day: snapshot.day, radio: { NR } })),
      metrics: [
        { key, series: readings.map((_, i) => [i, -95]) },
        { key: 'NR_Scan_PCI_SortedBy_RSRP_0', series: series(1) },
        { key: 'NR_Scan_NR_ARFCN', series: series(2) },
        ...extra,
      ],
    };
    return mapFeatures({ key, snapshots: [snapshot], workbooks: [mapWorkbook(survey, key, 'S1', '#000000')] });
  };
  const rrc = { key: radioFields.NR[0], series: series(0) };
  for (const identity of [rrc, { key: 'NR_Scan_NCI_SortedBy_RSRP_0', series: series(0) }]) {
    const [first, ...others] = makeMap([identity]).samples.features;
    assert.equal(first.properties.N_CELL, '12345678901');
    assert.deepEqual(first.siteLinks, [{ siteId: 0, exact: true }]);
    assert.ok(others.every(sample => !sample.siteLinks));
  }
  const mixed = makeMap([rrc, { key: radioFields.NR[1], series: series(1) }]);
  assert.ok(mixed.samples.features.every(sample => !sample.siteLinks));
});

test('groups and deduplicates sector bands without guessing unmapped frequencies', () => {
  const sectors = [
    { rat: 'NR', carrier: 'DA' }, { rat: 'LTE', carrier: 'H' }, { rat: 'NR', carrier: 'V' },
    { rat: 'LTE', carrier: 'H' }, { rat: 'LTE', carrier: 'W' }, { rat: 'NR', carrier: 'W' }, { rat: 'NR', carrier: 'X' },
  ];
  assert.deepEqual(sectorLegendGroups(sectors).map(({ rat, entries }) => [rat, entries.map(({ label }) => label)]), [
    ['LTE', ['H 850e MHz', 'W']],
    ['NR', ['V 850 MHz', 'W 850e MHz', 'X 2600 MHz', 'D 26000 MHz']],
  ]);
});

test('cell legend selections isolate matching sectors and site markers without mixing LTE and NR', () => {
  const sectors = [
    { rat: 'NR', carrier: 'DA', coords: [151, -32], azimuth: 0, beamwidth: 90 },
    { rat: 'NR', carrier: 'X', coords: [152, -32], azimuth: 0, beamwidth: 90 },
    { rat: 'LTE', carrier: 'X', coords: [153, -32], azimuth: 0, beamwidth: 90 },
    { rat: 'NR', carrier: 'X', coords: [154, -32], azimuth: 0, beamwidth: 90, pci: 42, pciColor: '#123456' },
  ];
  const features = sectors.map(({ rat, carrier, coords, azimuth, beamwidth, pci }, id) => ({
    id, properties: { RAT: rat }, carrier, pci,
    geometry: { type: 'Point', coordinates: coords }, angles: { azimuth, beamwidth },
  }));
  const overlay = { sites: { type: 'FeatureCollection', features }, sectors };
  const nr = sectorLegendGroups(sectors).find(group => group.rat === 'NR');
  const selected = new Set([nr.entries.find(entry => entry.label === 'X 2600 MHz').key]);
  const filtered = filterCellOverlay(overlay, selected);
  assert.deepEqual(filtered.sectors, [sectors[1]]);
  assert.deepEqual(filtered.sites.features, [features[1]]);
  assert.equal(filtered.includesSite(features[2]), false);
  selected.add(nr.entries.find(entry => entry.label === 'D 26000 MHz').key);
  assert.deepEqual(filterCellOverlay(overlay, selected).sites.features, features.slice(0, 2));
  assert.equal(filterCellOverlay(overlay, new Set()), overlay);
});

test('channel legend bands use matching Actix carriers without guessing between ambiguous bands', () => {
  const nr = parseActix(`SiteID,Latitude,Longitude,DL_NR_ARFCN,NR_PCI,NCI,CELL_NAME
TEST,-32,151,173000,1,100,TESTWM1
TEST,-32,151,173000,2,200,TESTVM2
TEST,-32,151,174000,3,300,TESTVM3
TEST,-32,151,172000,4,400,TESTVM4
TEST,-32,151,172000,5,500,TESTWM5`, 'nr 2026-10-13.csv');
  const lte = parseActix(`SiteID,Latitude,Longitude,DL_EARFCN,PCI,ECI,CELL_NAME
TEST,-32,151,2425,1,101,TESTHM1`, 'lte 2026-10-13.csv');
  const bands = (snapshot, rows) => {
    const rat = snapshot.rat;
    const key = radioFields[rat][2];
    const series = rows.map(([channel], row) => [row, channel]);
    const geography = rows.map(([channel, id]) => ({
      coords: [151, -32], day: '2026-10-13', radio: id === undefined ? {} : { [rat]: [id, null, channel] },
    }));
    const survey = { filename: 'UE1.xlsx', geography, metrics: [{ key, series }] };
    const map = mapFeatures({ key, snapshots: [snapshot], maxDays: 0, workbooks: [mapWorkbook(survey, key, 'S1', '#000000')] });
    const { entries } = mapPointLegend(key, map, []);
    const filter = mapLegendFilter(map, entries);
    for (const entry of filter.entries) {
      assert.equal(entry.label, entry.channelBands?.length ? `${entry.value} — ${entry.channelBands.join(', ')} MHz` : String(entry.value));
      assert.equal(filter.samples(entry).features.length, entry.count);
    }
    return Object.fromEntries(map.categoryLegend.map(({ value, channelBands }) => [value, channelBands]));
  };
  assert.deepEqual(bands(nr, [[173000, 100], [174000], [172000], [650000]]),
    { 173000: ['850e'], 174000: ['850'], 172000: undefined, 650000: undefined });
  assert.deepEqual(bands(lte, [[2425, 101]]), { 2425: ['850e'] });
});

test('colours the technology map by same-row series values, not workbook names or histogram bins', async () => {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('Histogram Formatted Data').addRows([
    ['Range', 'Technology_Mode'], ['Histogram only', 50],
  ]);
  workbook.addWorksheet('Series Formatted Data').addRows([
    ['Longitude', 'Latitude', 'technology_mode'],
    [151.61, -32.81, 'LTE'],
    [151.62, -32.82, 'LTE-5GNR'],
    [151.63, -32.83, 'LTE'],
    [151.64, -32.84, 5],
    [151.65, -32.85, null],
    [null, -32.86, 'No GPS'],
  ]);
  const survey = await parseWorkbook(await workbook.xlsx.writeBuffer(), 'UE1.xlsx');
  const map = mapFeatures({
    workbooks: [{ survey, tag: 'S1', color: '#000000' }, { survey, tag: 'S2', color: '#ffffff' }],
    key: 'Technology_Mode', snapshots: [], maxDays: 7,
  });
  assert.equal(map.extent, null);
  assert.deepEqual(map.thresholdLegend, []);
  assert.deepEqual(map.categoryLegend.map(({ label }) => label), ['5', 'LTE', 'LTE-5GNR']);
  const colors = new Map(map.categoryLegend.map(({ label, color }) => [label, color]));
  assert.equal(new Set(colors.values()).size, 3);
  for (const tag of ['S1', 'S2']) {
    const points = map.samples.features.filter(({ properties }) => properties.DEVICE === tag);
    assert.deepEqual(points.map(({ properties }) => [properties.LOG_ROW, properties.CATEGORY, properties.COLOR]),
      ['LTE', 'LTE-5GNR', 'LTE', '5'].map((mode, index) => [index + 1, mode, colors.get(mode)]));
  }
});

test('builds PCI and channel legends from same-row GPS values and prioritises contrast between neighbours', async () => {
  const keys = ['LTE_UE_PCI', 'NR_UE_PCI_0', 'LTE_UE_EARFCN_DL', 'NR_UE_NR_ARFCN_DL_0'];
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('Series Formatted Data').addRows([
    ['Longitude', 'Latitude', ...keys],
    [151.62, -32.82, 0, 0, 1850, 632628],
    [151.6201, -32.82, 20, 20, 1950, 632629],
    [151.62, -32.82, 0, 0, 1850, 632628],
    [152.62, -32.82, 1, 1, 1900, 632627],
    [null, -32.82, 3, 3, 2000, 632630],
    [151.62, -32.82, null, null, null, null],
  ]);
  const survey = await parseWorkbook(await workbook.xlsx.writeBuffer(), 'UE1.xlsx');
  const workbooks = ['S1', 'S2'].map(tag => ({ survey, tag, color: '#000000' }));
  for (const [index, key] of keys.entries()) {
    const expected = [[0, 1, 20], [0, 1, 20], [1850, 1900, 1950], [632627, 632628, 632629]][index];
    const map = mapFeatures({ workbooks, key, snapshots: [], maxDays: 7 });
    assert.deepEqual(map.categoryLegend.map(({ label }) => label), expected.map(String));
    const colors = new Map(map.categoryLegend.map(({ label, color }) => [Number(label), color]));
    assert.equal(new Set(colors.values()).size, 3);
    assert.equal(map.samples.features.length, 8);
    for (const { properties } of map.samples.features) assert.equal(properties.COLOR, colors.get(properties.VALUE));
    const distance = (a, b) => {
      const channels = color => [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16));
      const second = channels(b);
      return Math.hypot(...channels(a).map((value, i) => value - second[i]));
    };
    const nearby = index === 3 ? 1 : 0, distant = 1 - nearby;
    const shared = colors.get(expected[nearby]);
    assert.ok(distance(shared, colors.get(expected[2])) > 220);
    assert.ok(distance(shared, colors.get(expected[2])) > distance(shared, colors.get(expected[distant])));
  }
});

test('keeps continuous measurements on a value scale and maps text-only KPIs as categories', () => {
  const geography = [{ coords: [151, -32], radio: {} }, { coords: [151.001, -32], radio: {} }];
  const makeMap = metric => mapFeatures({ key: metric.key, snapshots: [], maxDays: 7,
    workbooks: [{ survey: { metrics: [metric], geography }, tag: 'S1', color: '#000000' }] });
  const continuous = makeMap({ key: 'Custom_Measurement', series: [[0, 4.5], [1, 6.1]] });
  assert.deepEqual(continuous.categoryLegend, []);
  assert.deepEqual(continuous.valueLegend.map(({ label }) => label), ['4.5', '6.1']);
  assert.deepEqual(continuous.samples.features.map(({ properties }) => properties.COLOR), continuous.valueLegend.map(({ color }) => color));
  const categorical = makeMap({ key: 'Custom_Status', series: [], geoCategories: [[0, 'Active'], [1, 'Idle']] });
  assert.deepEqual(categorical.categoryLegend.map(({ label }) => label), ['Active', 'Idle']);
  assert.notEqual(categorical.categoryLegend[0].color, categorical.categoryLegend[1].color);
});

test('isolates a legend value without changing shares or confusing identical colours and rounded labels', () => {
  const samples = { type: 'FeatureCollection', features: [
    { properties: { VALUE: 0, COLOR: '#0D54FF' } },
    { properties: { VALUE: 0, COLOR: '#0D54FF' } },
    { properties: { VALUE: 21, COLOR: '#0D54FF' } },
  ] };
  const categoryMap = { samples, categoryLegend: [0, 21].map(value => ({ label: String(value), value, color: '#0D54FF' })),
    thresholdLegend: [], valueLegend: [] };
  const filter = mapLegendFilter(categoryMap, mapPointLegend('LTE_UE_PCI', categoryMap, []).entries);
  const [zero, twentyOne] = filter.entries;
  assert.deepEqual(filter.samples(zero).features, samples.features.slice(0, 2));
  assert.deepEqual(filter.samples(twentyOne).features, samples.features.slice(2));
  assert.deepEqual(filter.entries.map(({ share }) => share), ['66.7%', '33.3%']);
  assert.equal(filter.samples(), samples);

  const valueMap = { categoryLegend: [], thresholdLegend: [], samples: { type: 'FeatureCollection',
    features: [1, 1.00001, 1.00002].map(VALUE => ({ properties: { VALUE } })) },
    valueLegend: [1, 1.00002].map(value => ({ value, label: '1' })) };
  const endpoints = mapLegendFilter(valueMap, mapPointLegend('measurement', valueMap, []).entries);
  assert.deepEqual(endpoints.entries.map(({ share }) => share), ['33.3%', '33.3%']);
  assert.deepEqual(endpoints.samples(endpoints.entries[1]).features, valueMap.samples.features.slice(2));
});

test('uses the same RSRP coverage bands for single-UE LTE and NR maps, including exact boundaries', () => {
  const device = (key, tag, values, geography) => ({
    survey: { filename: `${tag}.xlsx`, metrics: [{ key, series: values.map((value, row) => [row, value]) }], geography },
    tag, color: '#663399',
  });
  const values = [-115.01, -115, -105.01, -105, -95.01, -95];
  const geography = values.map((_, row) => ({ coords: [151 + row / 100, -32], radio: {} }));
  const good = ['Good: ≥ -95 dBm', '#0000FF'];
  const moderate = ['Moderate: -105 to < -95 dBm', '#00FF00'];
  const basic = ['Basic: -115 to < -105 dBm', '#FFFF00'];
  const none = ['No coverage: < -115 dBm', '#FF0000'];
  for (const key of ['LTE_UE_RSRP', 'NR_UE_RSRP_0']) {
    const first = device(key, 'S1', values, geography);
    const buildMap = workbooks => mapFeatures({ workbooks, snapshots: [], key, maxDays: 7 });
    const single = buildMap([first, device(key, 'S2', [-75], [])]);
    assert.deepEqual(single.thresholdLegend.map(({ label, color }) => [label, color]), [good, moderate, basic, none]);
    assert.deepEqual(single.samples.features.map(({ properties }) => [properties.KPI_BAND, properties.COLOR]),
      [none, basic, basic, moderate, moderate, good]);
    const multi = buildMap([first, device(key, 'S2', [-75], geography)]);
    assert.deepEqual(multi.thresholdLegend, []);
    assert.ok(multi.samples.features.every(({ properties }) => !properties.KPI_BAND && properties.COLOR === '#663399'));
    const workbooks = [first, device(key, 'S2', [-95], geography), { ...device(key, 'S3', [-120], geography), color: '#007266' }];
    const compare = legendMode => mapFeatures({ workbooks, snapshots: [], key, maxDays: 7, legendMode });
    const byThreshold = compare('thresholds');
    assert.deepEqual(byThreshold.thresholdLegend.map(({ label, color }) => [label, color]), [good, moderate, basic, none]);
    assert.equal(byThreshold.samples.features.at(-1).properties.COLOR, '#FF0000');
    const byUe = compare('ue');
    assert.equal(byUe.ueColors, true);
    assert.deepEqual(byUe.thresholdLegend, []);
    assert.equal(byUe.samples.features.at(-1).properties.COLOR, '#007266');
  }
});

test('uses the reference SINR bands, counts and colours at every boundary', () => {
  const values = [-5.01, -5, -.01, 0, 4.99, 5, 9.99, 10, 10.01];
  const bands = [
    { label: 'Below -5.00 dB', color: '#FF0000' },
    { label: '≥ -5.00 to < 0.00 dB', color: '#FFA600' },
    { label: '≥ 0.00 to < 5.00 dB', color: '#FFFF00' },
    { label: '≥ 5.00 to < 10.00 dB', color: '#00FF00' },
    { label: '≥ 10.00 dB', color: '#008000' },
  ];
  for (const key of ['LTE_UE_SINR', 'NR_UE_SINR_0', 'NR_UE_SINR_1', 'NR SS-SINR']) {
    const workbook = {
      survey: {
        filename: 'sinr.xlsx',
        metrics: [{ key, series: values.map((value, row) => [row, value]) }],
        geography: values.map((_, row) => ({ coords: [151 + row / 100, -32], radio: {} })),
      },
      tag: 'S1', color: '#663399',
    };
    const map = mapFeatures({ workbooks: [workbook], snapshots: [], key, maxDays: 7 });
    assert.deepEqual(map.thresholdLegend, bands, key);
    assert.deepEqual(map.samples.features.map(({ properties }) => [properties.KPI_BAND, properties.COLOR]),
      [0, 1, 1, 2, 2, 3, 3, 4, 4].map(index => [bands[index].label, bands[index].color]), key);
    const legend = mapPointLegend(key, map, [workbook]);
    assert.equal(legend.title, metricName(key));
    assert.equal(legend.showCounts, true);
    const filter = mapLegendFilter(map, legend.entries);
    assert.deepEqual(filter.entries.map(({ count, share }) => [count, share]),
      [[1, '11.1%'], [2, '22.2%'], [2, '22.2%'], [2, '22.2%'], [2, '22.2%']]);
    assert.deepEqual(filter.samples(filter.entries[4]).features.map(({ properties }) => properties.VALUE), [10, 10.01]);
    const exported = filter.entries.map(entry => mapLegendExportEntry(entry, legend.showCounts));
    assert.equal(exported[0].label, 'Below -5.00 dB (1) 11.1%');
    assert.equal(exported[4].label, '≥ 10.00 dB (2) 22.2%');
    const svg = toSvg(legendImage('SINR', exported));
    assert.equal((svg.match(/<circle /g) || []).length, 5);
    assert.match(svg, /fill="#FFA600"/);
    assert.match(svg, /≥ 10\.00 dB \(2\) 22\.2%/);
  }
});

test('report threshold overrides change points and legend without changing normal map thresholds', () => {
  const key = 'LTE_UE_SINR';
  const readings = [-5, 10, 12];
  const workbooks = readings.map((value, i) => ({
    survey: { filename: `${i}.xlsx`, metrics: [{ key, series: [[0, value]] }],
      geography: [{ coords: [151 + i / 100, -32], radio: {} }] },
    tag: `S${i + 1}`, color: '#663399',
  }));
  const thresholdOverride = { cuts: [-5, 0, 5, 12], bands: [
    { label: 'Below -5.00 dB', color: '#FF0000' }, { label: '≥ -5.00 to < 0.00 dB', color: '#FFA600' },
    { label: '≥ 0.00 to < 5.00 dB', color: '#FFFF00' }, { label: '≥ 5.00 to < 10.00 dB', color: '#00FF00' },
    { label: 'Excellent', color: '#123456' },
  ] };
  const input = { workbooks, snapshots: [], key, maxDays: 7 };
  const report = mapFeatures({ ...input, legendMode: 'ue', thresholdOverride });
  assert.deepEqual(report.samples.features.map(({ properties }) => [properties.KPI_BAND, properties.COLOR]), [
    ['≥ -5.00 to < 0.00 dB', '#FFA600'], ['≥ 5 to < 12 dB', '#00FF00'], ['Excellent', '#123456'],
  ]);
  assert.deepEqual(report.thresholdLegend.slice(-2), [
    { label: '≥ 5 to < 12 dB', color: '#00FF00' }, { label: 'Excellent', color: '#123456' },
  ]);
  assert.equal(mapFeatures({ ...input, legendMode: 'thresholds' }).samples.features[1].properties.COLOR, '#008000');
  assert.throws(() => mapFeatures({ ...input, thresholdOverride: { ...thresholdOverride, cuts: [-5, 0, 5, 5] } }), /strictly increasing/);
});

test('marks below-threshold readings red without colouring missing or above-range readings red', () => {
  const cases = [
    ['NR_UE_RSRP_0', [-115.01, -115], 'No coverage: < -115 dBm'],
    ['LTE_UE_SINR', [-5.01, -5], 'Below -5.00 dB'],
    ['NR_UE_SINR_0', [-5.01, -5], 'Below -5.00 dB'],
    ['Speech_MOS_POLQA_Score_DL', [2.99, 3], '< 3 MOS'],
    ['App_Throughput_DL', [9_999, 10_000], '< 10 Mbps'],
    ['App_Throughput_UL', [0, 2_000], '< 2 Mbps'],
  ];
  for (const [key, values, label] of cases) {
    const features = [...values, null].map(VALUE => ({ properties: { DEVICE: 'S1', VALUE } }));
    const legend = applyMapThresholds(key, features);
    assert.deepEqual(legend.find(entry => entry.label === label), { label, color: '#FF0000' }, key);
    assert.deepEqual(features.map(({ properties }) => properties.COLOR === '#FF0000'), [true, false, false], key);
  }
  const maximum = { properties: { DEVICE: 'S1', VALUE: 5 } };
  const above = { properties: { DEVICE: 'S1', VALUE: 5.01 } };
  const key = 'Speech_MOS_POLQA_Score_DL';
  assert.deepEqual(applyMapThresholds(key, [maximum]).map(({ label }) => label), ['4 to 5 MOS', '3 to < 4 MOS', '< 3 MOS']);
  assert.equal(maximum.properties.KPI_BAND, '4 to 5 MOS');
  applyMapThresholds(key, [above]);
  assert.equal(above.properties.KPI_BAND, 'Out-of-range reading');
  assert.equal(above.properties.COLOR, '#717888');
});

test('classifies Nemo throughput in kbps without changing the source values', () => {
  const key = 'App_Throughput_UL';
  const values = [5_000, 10_000, 20_000, 20_001];
  const survey = {
    filename: 'upload.xlsx',
    metrics: [{ key, series: values.map((value, row) => [row, value]) }],
    geography: values.map((_, row) => ({ coords: [151 + row / 100, -32], radio: {} })),
  };
  const map = mapFeatures({ workbooks: [{ survey, tag: 'S1', color: '#663399' }], snapshots: [], key, maxDays: 7 });
  assert.deepEqual(map.samples.features.map(({ properties }) => [properties.VALUE, properties.KPI_BAND]), [
    [5_000, '2 to 5 Mbps'], [10_000, '> 5 to 10 Mbps'], [20_000, '> 10 to 20 Mbps'], [20_001, '> 20 Mbps'],
  ]);
});

test('chooses a dated snapshot by RAT and age, preferring a prior snapshot when tied', () => {
  const prior = parseActix(lte, 'actix 2026-10-13 0810.csv');
  const later = parseActix(lte, 'actix 2026-10-15 0810.csv');
  assert.deepEqual(closestSnapshot([later, prior], 'LTE', '2026-10-14', 1), { snapshot: prior, days: -1 });
  assert.equal(closestSnapshot([prior], 'NR', '2026-10-14', 7), null);
  assert.equal(closestSnapshot([prior], 'LTE', '2026-10-14', 0), null);
  assert.throws(() => parseActix(lte, 'actix.csv'), /snapshot date/);
});

test('reports only the distinct snapshot dates used by the map', () => {
  const snapshots = ['2026-10-15', '2026-10-13', '2026-10-20'].map(day => parseActix(lte, `actix ${day}.csv`));
  const key = 'LTE_UE_RSRP';
  const survey = {
    filename: 'survey.xlsx',
    network: 'telstra',
    metrics: [{ key, series: [[0, -95], [1, -99], [2, -100]] }],
    geography: ['2026-10-15', '2026-10-13', '2026-10-15'].map(day => ({
      day, coords: [151.61, -32.81], radio: { LTE: [987, 8, 1725] },
    })),
  };
  const build = loaded => mapFeatures({ key, maxDays: 0, snapshots: loaded, workbooks: [{ survey, tag: 'S1', color: '#000000' }] });
  assert.deepEqual(build(snapshots).snapshotDays, ['2026-10-13', '2026-10-15']);
  assert.deepEqual(build(snapshots.slice(-1)).snapshotDays, []);
  assert.deepEqual(build([]).snapshotDays, []);
});

test('labels LTE and NR PCI legends with distinct exact or candidate names without guessing ties', () => {
  for (const [rat, key, header] of [
    ['LTE', 'LTE_UE_PCI', 'DL_EARFCN,PCI,ECI'],
    ['NR', 'NR_UE_PCI_0', 'DL_NR_ARFCN,NR_PCI,NCI'],
  ]) {
    const snapshot = parseActix(`SiteID,Latitude,Longitude,${header},CELL_NAME
A,-32,151,1500,8,100,Exact Cell
B,-33,152,1500,8,200,Another Cell
C,-32,151,1500,9,300,Tied Cell A
C,-32,151,1500,9,301,Tied Cell B
D,-32,151,1500,10,400,Other Network Cell`, 'actix 2026-10-13.csv');
    const day = '2026-10-13';
    const device = (tag, network, rows) => ({ tag, color: '#000000', survey: {
      filename: `${tag}.xlsx`, network, metrics: [{ key, series: rows.map(([pci], row) => [row, pci]) }],
      geography: rows.map(([pci, id, coords]) => ({ coords, day, radio: { [rat]: [id, pci, 1500] } })),
    } });
    const workbooks = [
      device('S1', 'telstra', [[8, null, [151, -32]], [8, 100, [151, -32]], [8, null, [152, -33]], [9, null, [151, -32]]]),
      device('S2', 'other', Array.from({ length: 4 }, () => [10, 400, [151, -32]])),
    ];
    const map = mapFeatures({ workbooks, snapshots: [snapshot], key, maxDays: 0 });
    const tied = map.samples.features[3];
    assert.equal(tied.properties[`${rat[0]}_MATCH`], 'Unmatched');
    assert.equal(tied.siteLinks, undefined);
    assert.deepEqual(map.categoryLegend.map(({ value, cells }) => [value, cells]), [
      [10, undefined],
      [8, [{ name: 'Another Cell', exact: false }, { name: 'Exact Cell', exact: true }]],
      [9, undefined],
    ]);
    const legend = mapPointLegend(key, map, []);
    assert.equal(legend.title, 'Legend');
    const filter = mapLegendFilter(map, legend.entries);
    assert.deepEqual(filter.entries.map(({ count }) => count), [4, 3, 1]);
    assert.equal(filter.entries[0].share, '50%');
    assert.equal(filter.samples(filter.entries[0]).features.length, 4);
    const withoutActix = mapFeatures({ workbooks, snapshots: [], key, maxDays: 0 });
    assert.ok(withoutActix.categoryLegend.every(entry => !entry.cells));
  }
});

test('PCI fallback rejects back-facing and remote sectors before selecting the nearest eligible cell', () => {
  const snapshot = parseActix(`SiteID,Latitude,Longitude,Azimuth,Beamwidth,DL_NR_ARFCN,NR_PCI,NCI,CELL_NAME
Away,-32.001,151,180,60,527070,424,100,Facing away
Near,-32.005,151,350,60,527070,424,101,Facing north
Other,-32.01,151,0,60,527070,424,102,Further north
Remote,-32.06,151,0,60,176890,424,103,Remote
Back,-32.002,151,180,60,176890,424,104,Back-facing`, 'NR 2026-10-13.csv');
  const key = 'NR_UE_PCI_0';
  const survey = {
    filename: 'UE1.xlsx', metrics: [{ key, series: [[0, 424], [1, 424], [2, 424]] }],
    geography: [[null, 424, 527070], [null, 424, 176890], [101, 424, 176890]].map(NR =>
      ({ coords: [151, -32], day: snapshot.day, radio: { NR } })),
  };
  const map = mapFeatures({ key, snapshots: [snapshot], workbooks: [mapWorkbook(survey, key, 'S1', '#000000')] });
  assert.deepEqual(map.samples.features.map(({ properties: p }) => [p.N_NAME, p.N_MATCH, p.N_COUNT]), [
    ['Facing north', 'PCI/channel candidate', 2], ['', 'Unmatched', null], ['', 'Unmatched', null],
  ]);
  assert.deepEqual(map.sites.features.map(site => site.properties.CELL_ID), ['101']);
  assert.ok(map.samples.features.slice(1).every(point => !point.siteLinks));
  assert.deepEqual(map.categoryLegend.map(entry => entry.cells), [undefined, [{ name: 'Facing north', exact: false }]]);
});

test('NR checks duplicate identities and falls back on conflicting PCI without rejecting omnidirectional cells', () => {
  const snapshot = parseActix(`SiteID,Latitude,Longitude,Azimuth,Beamwidth,DL_NR_ARFCN,NR_PCI,NCI,CELL_NAME
Back,-32.001,151,180,60,527070,424,101,Back
Omni,-32.044,151,,360,527070,424,101,Omni
Confirmed,-32.002,151,180,60,527070,424,103,Confirmed
Incomplete,-32.043,151,,360,,424,103,Incomplete
Outside,-32.046,151,,,527070,425,102,Outside`, 'NR 2026-10-13.csv');
  const key = 'NR_UE_PCI_0';
  const survey = {
    filename: 'UE1.xlsx', metrics: [{ key, series: [[0, 424], [1, 424], [2, 425], [3, 424]] }],
    geography: [[101, 424], [102, 424], [null, 425], [103, 424]].map(([id, pci]) =>
      ({ coords: [151, -32], day: snapshot.day, radio: { NR: [id, pci, 527070] } })),
  };
  const map = mapFeatures({ key, snapshots: [snapshot], workbooks: [mapWorkbook(survey, key, 'S1', '#000000')] });
  assert.deepEqual(map.samples.features.map(({ properties: p }) => [p.N_NAME, p.N_MATCH]), [
    ['Omni', 'Duplicate ID'], ['Omni', 'PCI/channel candidate'], ['', 'Unmatched'], ['Confirmed', 'Duplicate ID'],
  ]);
});

test('PCI legend search and numeric ordering preserve channel entries and original frequency order', () => {
  const first = { value: 424, channel: 527070, cells: [{ name: 'BGWHZM2', exact: true }] };
  const second = { value: 424, channel: 176890 };
  const low = { value: 8, cells: [{ name: 'Other' }, { name: 'North Site', exact: false }] };
  const high = { value: 925 };
  const entries = [first, high, low, second];
  assert.deepEqual(pciLegendEntries(entries, '', 'ascending'), [low, second, first, high]);
  assert.deepEqual(pciLegendEntries(entries, '', 'descending'), [high, second, first, low]);
  assert.deepEqual(pciLegendEntries(entries, '42', 'frequency'), [first, second]);
  assert.equal(pciLegendEntries(entries, '  gWhZ ', 'ascending')[0], first);
  assert.deepEqual(pciLegendEntries(entries, 'north', 'descending'), [low]);
  assert.deepEqual(pciLegendEntries(entries, '527070', 'ascending'), []);
  assert.deepEqual(pciLegendEntries(entries, ' ', 'frequency'), [first, high, low, second]);
});

test('reused PCI has independent channel colours, legend filters, export labels and sectors', () => {
  for (const [rat, headings, label] of [['LTE', 'DL_EARFCN,PCI,ECI', 'EARFCN'], ['NR', 'DL_NR_ARFCN,NR_PCI,NCI', 'NR-ARFCN']]) {
    const key = radioFields[rat][1];
    const snapshot = parseActix(`SiteID,Latitude,Longitude,Azimuth,Beamwidth,${headings},CELL_NAME
Site,-32,151,0,60,100,424,101,Cell A
Site,-32,151,0,60,200,424,102,Cell B`, `${rat} 2026-10-13.csv`);
    const survey = {
      filename: 'UE1.xlsx', metrics: [{ key, series: [[0, 424], [1, 424], [2, 424]] }],
      geography: [100, 200, 100].map(channel => ({
        coords: [151, -31.999], day: snapshot.day, radio: { [rat]: [null, 424, channel] },
      })),
    };
    const workbooks = [mapWorkbook(survey, key, 'S1', '#000000')];
    const map = mapFeatures({ key, snapshots: [snapshot], workbooks });
    const filter = mapLegendFilter(map, map.categoryLegend);
    const [a, b] = filter.entries;
    assert.deepEqual(filter.entries.map(entry => [entry.label, entry.count, entry.share, entry.cells[0].name]), [
      [`424 · ${label} 100`, 2, '66.7%', 'Cell A'], [`424 · ${label} 200`, 1, '33.3%', 'Cell B'],
    ]);
    assert.notEqual(a.color, b.color);
    assert.deepEqual(map.samples.features.map(({ properties: p }) => [p.VALUE, p.COLOR]), [[424, a.color], [424, b.color], [424, a.color]]);
    assert.deepEqual(filter.samples(a).features.map(f => f.properties.LOG_ROW), [0, 2]);
    assert.deepEqual(filter.samples(b).features.map(f => f.properties.LOG_ROW), [1]);
    const overlay = { ...map, sectors: mapSectors(map, true) };
    assert.deepEqual(overlay.sectors.map(s => s.pciColor), [a.color, b.color]);
    assert.deepEqual(detectedCellOverlay(overlay, filter.samples(b)).sectors.map(s => s.channel), [200]);
    const report = reportMapLegend(key, reportPointLegend(key, map, {}));
    assert.deepEqual(report.entries.map(entry => entry.label), [
      `424 · ${label} 100 (2) 66.7% — Cell A (candidate)`, `424 · ${label} 200 (1) 33.3% — Cell B (candidate)`,
    ]);
    const offline = mapFeatures({ key, snapshots: [], workbooks });
    assert.deepEqual(offline.categoryLegend.map(entry => entry.label), [a.label, b.label]);
  }
});

test('uses the reported LTE eNodeB and resolves its sector before considering nearby PCI reuse', async () => {
  const snapshot = parseActix(`SiteID,Latitude,Longitude,DL_EARFCN,PCI,ECI,ENODEB_ID,CELL_NAME
Far,-32.02,151,1725,0,25601,,Far sector
Far,-32.02,151,1725,1,25602,,Other PCI
Far,-32.02,151,1800,0,25603,,Other channel
Near,-32,151,1725,0,51201,987,Near sector
Wrong,-32,151,1800,1,76801,,Wrong channel`, 'LTE 2026-10-13.csv');
  for (const header of ['LTE Uu RRC eNodeB Id', 'LTE_Uu_RRC_eNodeB_Id', 'LTE_Uu_RRC_eNodeBId']) {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Series Formatted Data').addRows([
      ['Time', 'Longitude', 'Latitude', header, 'LTE_Uu_RRC_ECI', 'LTE_UE_PCI', 'LTE_UE_EARFCN_DL'],
      ['2026-10-13', 151, -32, null, 25601, 0, 1725],
      [null, 151, -32, 100, 51201, 0, 1725],
      [null, 151, -32, null, null, 0, 1725],
      [null, 151, -32.02, 987, null, 0, 1725],
      [null, 151, -32.02, 999, null, 0, 1725],
      [null, 151, -32, null, null, 1, 1725],
      [null, 151, -32, null, 51201, 0, null],
    ]);
    const survey = await parseWorkbook(await workbook.xlsx.writeBuffer(), 'UE.xlsx');
    const key = 'LTE_UE_PCI';
    const map = mapFeatures({ key, snapshots: [snapshot], workbooks: [mapWorkbook(survey, key, 'S1', '#000000')] });
    assert.deepEqual(map.samples.features.map(({ properties: p }) => [p.L_NAME, p.L_MATCH, p.L_COUNT]), [
      ['Near sector', 'PCI/channel candidate', 2],
      ['Far sector', 'Exact ID', 1],
      ['Far sector', 'Exact ID', 1],
      ['Near sector', 'Exact ID', 1],
      ['Far sector', 'PCI/channel candidate', 2],
      ['Other PCI', 'PCI/channel candidate', 1],
      ['', 'Unmatched', null],
    ], header);
    assert.equal(map.samples.features[0].properties.L_KM, 0);
    assert.deepEqual(map.categoryLegend[0].cells, [{ name: 'Far sector', exact: true }, { name: 'Near sector', exact: true }]);
  }
});

test('matches an explicit Actix eNodeB ID without an ECI and rejects unlocated proximity candidates', () => {
  const snapshot = parseActix(`SiteID,Latitude,Longitude,DL_EARFCN,PCI,ENB_ID,CELL_NAME
Site,-32,151,1725,8,123,Known
Missing,,,1725,9,124,No coordinates`, 'LTE 2026-10-13.csv');
  const key = 'LTE_UE_RSRP';
  const survey = {
    filename: 'UE.xlsx',
    metrics: [{ key, series: [[0, -92], [1, -97]] }, { key: 'LTE_Uu_RRC_eNodeB_Id', series: [[0, 123]] }],
    geography: [{}, { LTE: [null, 9, 1725] }].map(radio => ({ coords: [151, -32], day: snapshot.day, radio })),
  };
  const map = mapFeatures({ key, snapshots: [snapshot], workbooks: [mapWorkbook(survey, key, 'S1', '#000000')] });
  assert.deepEqual(map.samples.features.map(({ properties: p }) => [p.L_NAME, p.L_MATCH]), [
    ['Known', 'Exact ID'], ['', 'Unmatched'],
  ]);
});

test('uses per-point LTE proximity without carrying ECI and retains NR identity handover tracking', async () => {
  for (const [rat, fields] of Object.entries(radioFields)) {
    const [, key] = fields;
    const headers = rat === 'LTE' ? 'ECI,PCI,DL_EARFCN' : 'NCI,NR_PCI,DL_NR_ARFCN';
    const snapshot = parseActix(`SiteID,Latitude,Longitude,${headers},CELL_NAME
A,-35,153,100,8,1500,Far
B,-32,151,200,8,1500,Near
C,-32,151,300,8,1600,Other Channel`, 'actix 2026-10-13.csv');
    const device = async (tag, rows) => {
      const workbook = new ExcelJS.Workbook();
      workbook.addWorksheet('Series Formatted Data').addRows([
        ['Time', 'Longitude', 'Latitude', ...fields],
        ...rows.map(([id, pci, channel, gps = true], index) => [
          index === 0 ? '2026-10-13 08:00:00' : null, gps ? 151 : null, -32, id, pci, channel,
        ]),
      ]);
      return mapWorkbook(await parseWorkbook(await workbook.xlsx.writeBuffer(), `${tag}.xlsx`), key, tag, '#000000');
    };
    const first = await device('S1', [
      [null, 8, 1500],
      [100, 8, 1500, false],
      [null, 8, 1500],
      [200, 8, 1500],
      [null, 8, null],
      [null, 9, 1500, false],
      [null, 8, 1500],
      [100, null, 1500, false],
      [null, 8, 1500],
      [null, 8, 1600],
      [null, 8, 1500],
      [999, 8, 1500, false],
      [null, 8, 1500],
    ]);
    const second = await device('S2', [[null, 8, 1500]]);
    const map = mapFeatures({ workbooks: [first, second], key, snapshots: [snapshot], maxDays: 0 });
    const prefix = rat === 'LTE' ? 'L' : 'N';
    const matches = map.samples.features.map(({ properties: p }) => [p.DEVICE, p.LOG_ROW, p[`${prefix}_CELL`], p[`${prefix}_MATCH`]]);
    if (rat === 'LTE') {
      assert.deepEqual(matches, [
        ['S1', 1, '200', 'PCI/channel candidate'],
        ['S1', 3, '200', 'PCI/channel candidate'],
        ['S1', 4, '200', 'Exact ID'],
        ['S1', 5, '', 'Unmatched'],
        ['S1', 7, '200', 'PCI/channel candidate'],
        ['S1', 9, '200', 'PCI/channel candidate'],
        ['S1', 10, '300', 'PCI/channel candidate'],
        ['S1', 11, '200', 'PCI/channel candidate'],
        ['S1', 13, '200', 'PCI/channel candidate'],
        ['S2', 1, '200', 'PCI/channel candidate'],
      ]);
      assert.deepEqual(map.categoryLegend.find(entry => entry.channel === 1500).cells, [{ name: 'Near', exact: true }]);
      assert.deepEqual(map.categoryLegend.find(entry => entry.channel === 1600).cells, [{ name: 'Other Channel', exact: false }]);
      continue;
    }
    assert.deepEqual(matches, [
      ['S1', 1, '200', 'PCI/channel candidate'],
      ['S1', 3, '100', 'Exact ID'],
      ['S1', 4, '200', 'Exact ID'],
      ['S1', 5, '200', 'Exact ID'],
      ['S1', 7, '200', 'PCI/channel candidate'],
      ['S1', 9, '100', 'Exact ID'],
      ['S1', 10, '300', 'PCI/channel candidate'],
      ['S1', 11, '200', 'PCI/channel candidate'],
      ['S1', 13, '', 'Unmatched'],
      ['S2', 1, '200', 'PCI/channel candidate'],
    ], rat);
    assert.deepEqual(map.categoryLegend.find(entry => entry.channel === 1500).cells, [
      { name: 'Far', exact: true }, { name: 'Near', exact: true },
    ]);
    assert.deepEqual(map.categoryLegend.find(entry => entry.channel === 1600).cells, [{ name: 'Other Channel', exact: false }]);
    assert.deepEqual(first.survey.metrics.find(item => item.key === fields[0]).series, [[2, 100], [4, 200], [8, 100], [12, 999]]);
  }
});

test('maps same-row GPS and exports identity-based matches', async () => {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('Series Formatted Data').addRows([
    ['Time', 'Longitude', 'Latitude', 'LTE_UE_RSRP', 'LTE_Uu_RRC_eNodeB_Id', 'LTE_UE_PCI', 'LTE_UE_EARFCN_DL', 'LTE_UE_MCC', 'LTE_UE_MNC'],
    ['2026-10-14 08:00:00', 151.61, -32.81, -95, 3, 8, 1725, 505, '01'],
    [undefined, 151.62, -32.82, -99, 3, 8, 1725],
    [undefined, 151.63, -32.83, -101, null, 9, null],
    [undefined, 0, 0, -103, 3, 8, 1725],
  ]);
  const survey = await parseWorkbook(await workbook.xlsx.writeBuffer(), 'sample <survey>.xlsx');
  const map = mapFeatures({ workbooks: [{ survey, tag: 'S1', color: '#000000' }],
    key: 'LTE_UE_RSRP', snapshots: [parseActix(lte, 'actix 2026-10-13.csv')] });
  const points = map.samples.features.map(({ properties }) => properties);
  assert.deepEqual(points.map(p => [p.L_MATCH, p.L_CELL, p.L_COUNT]), [
    ['Exact ID', '987', 1], ['Exact ID', '987', 1], ['Unmatched', '', null],
  ]);
  assert.deepEqual(points.map(p => p.L_NAME), ['Far LTE', 'Far LTE', '']);
  assert.equal(points[1].L_DAYS, -1);
  assert.deepEqual(map.extent, [-101, -95]);
  assert.equal(map.sites.features.length, 1);
  assert.deepEqual(map.samples.features.map(({ siteLinks }) => siteLinks?.map(({ siteId, exact }) => [
    map.sites.features.find(site => site.id === siteId).geometry.coordinates, exact,
  ])), [[[[153, -35], true]], [[[153, -35], true]], undefined]);
  const comparison = mapComparison({ workbooks: [{ survey, tag: 'S1', color: '#000000' }],
    items: [{ tag: 'S1', name: 'S1', color: '#000000' }], key: 'LTE_UE_RSRP', snapshots: [parseActix(lte, 'actix 2026-10-13.csv')] });
  assert.deepEqual(comparison.points.map(cellTooltipRows), points.map(cellTooltipRows));
  assert.deepEqual(comparison.points.map(({ siteLinks }) => siteLinks?.map(({ siteId, exact }) =>
    [comparison.sites[siteId].geometry.coordinates, exact])), [[[[153, -35], true]], [[[153, -35], true]], undefined]);
  assert.deepEqual(map.sectors, []);
  const kml = makeKml(map, 'LTE <survey>');
  assert.match(kml, /LTE &lt;survey&gt;|sample &lt;survey&gt;/);
  assert.match(kml, /<coordinates>151\.62,-32\.82<\/coordinates>/);
  assert.equal(kml.match(/<Placemark>/g).length, 4);
  const zip = Buffer.from(await makeShapefile(map));
  assert.equal(zip.subarray(0, 4).toString('hex'), '504b0304');
  for (const ext of ['shp', 'shx', 'dbf', 'prj']) assert.ok(zip.includes(`survey_points.${ext}`));
});

test('PCI maps colour co-directed cells separately using the selected radio technology and legend', () => {
  const snapshots = [
    parseActix(`SiteID,Latitude,Longitude,Azimuth,Beamwidth,DL_EARFCN,PCI,ECI,CELL_NAME
site,-32,151,0,60,1725,0,123,SITEFM1
site,-32,151,0,60,1726,8,124,SITEFM1
site,-32,151,120,60,1725,9,125,SITEEM2`, 'actix 2026-10-13.csv'),
    parseActix(`SiteID,Latitude,Longitude,Azimuth,Beamwidth,DL_NR_ARFCN,NR_PCI,NCI,CELL_NAME
site,-32,151,0,60,650000,0,223,SITEVM1
site,-32,151,0,60,650001,8,224,SITEVM1`, 'actix 2026-10-13.csv'),
  ];
  for (const [rat, [, key]] of Object.entries(radioFields)) {
    const survey = {
      filename: 'test.xlsx', network: 'telstra', metrics: [{ key, series: [[0, 0], [1, 8]] }],
      geography: [
        { coords: [151.01, -32.01], day: '2026-10-13', radio: { LTE: [123, 0, 1725], NR: [223, 0, 650000] } },
        { coords: [151.02, -32.02], day: '2026-10-13', radio: { LTE: [124, 8, 1726], NR: [224, 8, 650001] } },
      ],
    };
    const map = mapFeatures({ workbooks: [{ survey, tag: 'S1', color: '#000000' }], key, maxDays: 0, snapshots });
    const styled = mapSectors(map, true);
    assert.deepEqual(styled.filter(sector => sector.pciColor).map(sector => [sector.rat, sector.pci, sector.pciColor]),
      map.categoryLegend.map(({ value, color }) => [rat, value, color]));
    assert.equal(mapSectors(map, false).some(sector => sector.pciColor), false);
    if (rat === 'LTE') {
      assert.deepEqual(sectorLegendGroups(styled).map(({ rat, entries }) => [rat, entries.map(({ label }) => label)]),
        [['LTE', ['E 1800 MHz']], ['NR', ['V 850 MHz']]]);
    }
  }
});

test('keeps co-directed carriers distinct and draws only valid snapshot angles at associated sites', () => {
  const snapshot = parseActix(`SiteID,Latitude,Longitude,Sector_ID,Azimuth,Beamwidth,DL_NR_ARFCN,NR_PCI,NCI,CELL_NAME
site,-32,151,A,360,60,650000,8,123,SITEVM1
site,-32,151,A,0,60,650001,8,124,SITEVM1
site,-32,151,B,0,60,650000,9,125,SITEDM2A
site,-32,151,SITEHM3,120,60,650000,9,130,
site,-32,151,C,,360,650000,10,126,
site,-32,151,D,,60,650000,11,127,SITEJM3
site,-32,151,E,210,361,650000,12,128,
unmatched,-33,152,A,90,60,650000,13,129,`, 'actix 2026-10-13.csv');
  const survey = {
    filename: 'test.xlsx', network: 'telstra',
    metrics: [{ key: 'test', series: [[1, -90]] }],
    geography: { 1: { coords: [151.01, -32.01], day: '2026-10-13', radio: { NR: [123, null, null] } } },
  };
  const map = mapFeatures({ workbooks: [{ survey, tag: 'S1', color: '#000000' }], key: 'test', maxDays: 0, snapshots: [snapshot] });
  assert.deepEqual(map.sectors, [[0, 60, 'V'], [0, 60, 'DA'], [120, 60, 'H'], [0, 360, '']].map(([azimuth, beamwidth, carrier]) =>
    ({ rat: 'NR', coords: [151, -32], azimuth, beamwidth, carrier })));
  assert.deepEqual(map.samples.features[0].siteLinks, [{ siteId: map.sites.features[0].id, exact: true }]);
  assert.deepEqual(map.sites.features[0].angles, { azimuth: 0, beamwidth: 60 });
  assert.equal(map.sites.features[0].carrier, 'V');
  assert.equal(map.samples.features[0].properties.N_NAME, 'SITEVM1');
  assert.equal(map.sites.features.length, 1);
});

test('sector hit testing follows scaled directional bands and omnidirectional rings', () => {
  const base = { rat: 'LTE', coords: [151, -32], azimuth: 350, beamwidth: 60 };
  const [inner, outer] = layoutSectors([{ ...base, carrier: 'E' }, { ...base, carrier: 'F' }]);
  const hit = { x: 4, y: -50 };
  assert.equal(sectorContains(outer, hit, 2), true);
  assert.equal(sectorContains(inner, hit, 2), false);
  assert.equal(sectorContains(outer, hit, 1), false);
  assert.equal(sectorContains(inner, { x: 0, y: -10 }, .5), true);
  assert.equal(sectorContains(outer, { x: 0, y: 25 }, 1), false);
  assert.equal(sectorContains({ ...outer, beamwidth: 360 }, { x: 0, y: 25 }, 1), true);
});

test('cell isolation follows exact and candidate links, not shared PCI or the other radio', () => {
  const samples = { type: 'FeatureCollection', features: [
    { properties: { VALUE: 424 }, siteLinks: [{ siteId: 2, exact: true }, { siteId: 0, exact: false }] },
    { properties: { VALUE: 424 }, siteLinks: [{ siteId: 2, exact: true }, { siteId: 1, exact: true }] },
    { properties: { VALUE: 424 }, siteLinks: [{ siteId: 0, exact: true }] },
    { properties: { VALUE: 424 } },
  ] };
  const [first, second, third] = samples.features;
  assert.deepEqual(samplesLinkedToCells(samples, new Set([0])).features, [first, third]);
  assert.deepEqual(samplesLinkedToCells(samples, new Set([2])).features, [first, second]);
  assert.deepEqual(samplesLinkedToCells(samples, new Set([0, 1])).features, [first, second, third]);
  assert.equal(samples.features.length, 4);
});

test('detected-only overlays follow visible sample links, not the whole site or every cell sharing its PCI', () => {
  const lteSnapshot = parseActix(`SiteID,Latitude,Longitude,Azimuth,Beamwidth,DL_EARFCN,PCI,ECI
site,-32,151,0,60,1725,8,123
site,-32,151,120,60,1725,8,124
site,-32,151,240,60,1725,9,125`, 'actix 2026-10-13.csv');
  const nrSnapshot = parseActix(`SiteID,Latitude,Longitude,Azimuth,Beamwidth,DL_NR_ARFCN,NR_PCI,NCI
site,-32,151,0,60,650000,8,223`, 'actix 2026-10-13.csv');
  const [, key] = radioFields.LTE;
  const survey = {
    filename: 'test.xlsx', network: 'telstra',
    metrics: [{ key, series: [[0, 8], [1, 9], [2, 10]] }],
    geography: [123, 125, 999].map((id, row) => ({
      coords: [151.01 + row / 100, -32.01], day: '2026-10-13', radio: { LTE: [id, 8 + row, 1725], NR: [223, 8, 650000] },
    })),
  };
  const map = mapFeatures({ workbooks: [{ survey, tag: 'S1', color: '#000000' }], key, maxDays: 0, snapshots: [lteSnapshot, nrSnapshot] });
  assert.equal(map.sectors.length, 4);
  const filter = mapLegendFilter(map, map.categoryLegend);
  const overlay = { ...map, sectors: mapSectors(map, true) };
  const summarize = ({ sites, sectors }) => ({
    cells: sites.features.map(site => site.properties.CELL_ID),
    sectors: sectors.map(({ rat, azimuth, pci, pciColor }) => [rat, azimuth, pci, pciColor]),
  });
  const color = value => map.categoryLegend.find(entry => entry.value === value).color;
  assert.deepEqual(summarize(detectedCellOverlay(overlay, map.samples)),
    { cells: ['123', '125'], sectors: [['LTE', 0, 8, color(8)], ['LTE', 240, 9, color(9)]] });
  const isolate = value => summarize(detectedCellOverlay(overlay, filter.samples(filter.entries.find(entry => entry.value === value))));
  assert.deepEqual(isolate(8), { cells: ['123'], sectors: [['LTE', 0, 8, color(8)]] });
  assert.deepEqual(isolate(10), { cells: [], sectors: [] });

  const signal = 'LTE_UE_RSRP';
  survey.metrics.push({ key: signal, series: [[0, -90], [1, -110]] });
  const signalMap = mapFeatures({ workbooks: [mapWorkbook(survey, signal, 'S1', '#000000')],
    key: signal, snapshots: [lteSnapshot, nrSnapshot] });
  const firstSample = { features: signalMap.samples.features.slice(0, 1) };
  const detected = detectedCellOverlay(signalMap, firstSample);
  assert.deepEqual(detected.sites.features.map(site => site.properties.CELL_ID), ['123', '223']);
  assert.deepEqual(detected.sectors.map(({ rat, azimuth }) => [rat, azimuth]), [['LTE', 0], ['NR', 0]]);
});

test('matches unidentified logs as assumed Telstra but skips logs with non-Telstra evidence', async () => {
  const cases = [
    { device: 'UE Telstra', plmn: '50501', result: 'Exact ID', network: 'Telstra' },
    { device: 'UE Telstra', plmn: '505-02', result: 'Skipped: non-Telstra evidence' },
    { device: 'UE Optus', plmn: '50501', result: 'Skipped: non-Telstra evidence' },
    { device: 'UE Vodafone', result: 'Skipped: non-Telstra evidence' },
    { device: 'UE unknown', result: 'Exact ID', network: 'Telstra (assumed)' },
  ];
  const snapshots = [parseActix(lte, 'actix 2026-10-13.csv')];
  for (const { device, plmn, result, network = 'Non-Telstra evidence' } of cases) {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Series Formatted Data').addRows([
      ['Time', 'Longitude', 'Latitude', 'LTE_UE_RSRP', 'LTE_Uu_RRC_eNodeB_Id', 'LTE_UE_PCI', 'LTE_UE_EARFCN_DL', 'Serving_PLMN', 'Nemo_Header_DeviceLabel'],
      ['2026-10-14 08:00:00', 151.61, -32.81, -95, 3, 8, 1725, plmn, device],
      ['2026-10-14 08:00:01', 151.62, -32.82, -99, 3, 8, 1725],
    ]);
    const survey = await parseWorkbook(await workbook.xlsx.writeBuffer(), 'Telstra project.xlsx');
    const map = mapFeatures({
      workbooks: [{ survey, tag: 'S1', color: '#000000' }], snapshots, key: 'LTE_UE_RSRP', maxDays: 7,
    });
    assert.deepEqual(map.samples.features.map(({ properties }) => properties.L_MATCH), [result, result], device);
    assert.ok(map.samples.features.every(({ properties }) => properties.NETWORK === network), device);
    if (result !== 'Exact ID') {
      assert.equal(map.sites.features.length, 0, device);
      assert.ok(map.samples.features.every(sample => !sample.siteLinks), device);
    }
  }
});
