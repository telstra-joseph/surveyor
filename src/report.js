import PptxGenJS from 'pptxgenjs';
import { binsPerPage, callDropKey, chart, datasetColor, datasets, deviceName, dropSeriesLegend, isPciKpi, modes, sourceTable, theme } from './charts.js';
import { reportMapLegend, reportMetricName } from './report-labels.js';

const hex = color => color.slice(1);
const slideWidth = 13 + 1 / 3;
const pageHeight = 7.5;
const combinedLimit = 4;
const dateFormat = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

function surveyDateLabel(surveys) {
  const days = [...new Set(surveys.flatMap(survey => survey.days || []))].sort();
  if (!days.length) return 'Log date not recorded';
  const first = new Date(days[0]);
  return days.length === 1 ? dateFormat.format(first) : dateFormat.formatRange(first, new Date(days.at(-1)));
}

export async function makeReport({ location, surveys, keys, maps = [], sections, smartCombined = false }, onProgress) {
  const deck = new PptxGenJS();
  deck.layout = 'LAYOUT_WIDE';
  deck.title = `${location} Network Survey`;
  deck.lang = 'en-AU';
  deck.theme = { headFontFace: theme.display, bodyFontFace: theme.font, lang: 'en-AU' };
  const addText = (slide, value, options) => slide.addText(value, {
    margin: 0, fontFace: theme.font, color: hex(theme.ink), fontSize: 14, ...options,
  });
  const shape = (slide, type, color, options) => slide.addShape(deck.ShapeType[type], {
    fill: { color: hex(color) }, line: { transparency: 100 }, ...options,
  });
  let sectionTitle = sections ? 'Title' : undefined;
  if (sectionTitle) deck.addSection({ title: sectionTitle });
  const cover = deck.addSlide({ sectionTitle });
  cover.background = { color: hex(theme.cream) };
  shape(cover, 'rect', theme.navy, { x: 8.15, y: 0, w: slideWidth - 8.15, h: pageHeight });
  shape(cover, 'ellipse', theme.blue, { x: 8.85, y: 1.65, w: 3.65, h: 3.65 });
  shape(cover, 'ellipse', theme.coral, { x: 10.77, y: 4.65, w: 1.7, h: 1.7 });
  addText(cover, `${location}\nNetwork Survey`, {
    x: .52, y: 2.92, w: 7.05, h: 1.75, fontFace: theme.display, fontSize: 40, fit: 'shrink',
  });
  addText(cover, surveyDateLabel(surveys), { x: .52, y: 5.21, w: 6.7, h: .38, fontSize: 16 });

  let slideNumber = 1;
  const addDivider = title => {
    const slide = deck.addSlide({ sectionTitle });
    slideNumber++;
    slide.background = { color: hex(theme.navy) };
    shape(slide, 'rect', theme.coral, { x: .54, y: 2.45, w: .75, h: .07 });
    addText(slide, title, { x: .54, y: 2.75, w: 12.25, h: 1.5, color: hex(theme.paper),
      fontFace: theme.display, fontSize: 42, fit: 'shrink' });
  };
  const addPage = (title, subtitle) => {
    const slide = deck.addSlide({ sectionTitle });
    slide.background = { color: hex(theme.paper) };
    addText(slide, title, { x: .52, y: .42, w: 12.25, h: .6, fontFace: theme.display, fontSize: 31, fit: 'shrink' });
    if (subtitle) addText(slide, subtitle, { x: .52, y: 1.04, w: 12.25, h: .34, color: hex(theme.muted), fontSize: 16, fit: 'shrink' });
    shape(slide, 'rect', theme.grid, { x: .52, y: 6.97, w: 12.3, h: .012 });
    addText(slide, `Page ${++slideNumber}`, { x: .52, y: 7.06, w: .95, h: .2, fontSize: 9 });
    addText(slide, location, { x: 8.8, y: 7.06, w: 4, h: .2, align: 'right', fontSize: 9, fit: 'shrink' });
    return slide;
  };

  const addGroupPages = (title, mode, items, groupLabel, dropSeries) => {
    const showDropLegend = dropSeries && items.length === 1;
    const detectedDrops = dropSeries && dropSeriesLegend(items);
    const rows = mode === 'series' ? [] : sourceTable(items);
    const pages = Math.max(1, Math.ceil(rows.length / binsPerPage));
    const entries = showDropLegend ? detectedDrops : items;
    for (let page = 0; page < pages; page++) {
      const subtitle = `${modes[mode]}${groupLabel}${pages > 1 ? ` | ${page + 1} of ${pages}` : ''}`;
      const slide = addPage(title, subtitle);
      if (mode === 'statistics') {
        slide.addTable([['Statistic', ...items.map(item => item.name)], ...rows.slice(page * binsPerPage, (page + 1) * binsPerPage)
          .map(({ label, values }) => [label, ...values.map(value => String(value ?? 'Not reported'))])], {
          x: .58, y: 1.85, w: 9, fontFace: theme.font, fontSize: 10, autoPage: false, border: { color: hex(theme.grid), pt: .6 },
        });
      } else {
        const plot = chart(title, mode, items, page);
        const scale = 9.2 / plot.width;
        const x0 = .54, y0 = 1.54;
        for (const mark of plot.marks) {
          const x = x0 + mark.x * scale, y = y0 + mark.y * scale;
          if (mark.kind === 'text') {
            const centeredWidth = Math.max(1.05, mark.value.length * mark.size * scale * .6);
            const w = mark.align === 'right' ? .92 : mark.align === 'center' ? centeredWidth : 8;
            const offset = mark.align === 'right' ? w : mark.align === 'center' ? w / 2 : 0;
            addText(slide, mark.value, { x: x - offset, y: y - .1, w, h: .2, fontSize: mark.size * scale * 72, align: mark.align, color: hex(mark.color) });
          } else {
            shape(slide, mark.kind === 'dot' ? 'ellipse' : 'rect', mark.color, { x, y, w: mark.w * scale, h: mark.h * scale });
          }
        }
        addText(slide, dropSeries
          ? detectedDrops.length ? 'Each dot marks a detected call drop.' : 'No call drops detected in this workbook group.'
          : mode === 'histogram'
          ? 'Workbook counts: a missing bin is not a reported zero.'
          : 'Each dot represents a recorded value. Workbook rows are not aligned in time.', {
          x: .5, y: 5.74, w: 9, h: .28, fontSize: 11,
        });
      }
      if (!entries.length) continue;
      addText(slide, 'Legend', { x: 10.0, y: 1.72, w: 2.7, h: .35, fontFace: theme.display, fontSize: 16 });
      slide.addTable(entries.map(({ name, color, label }) => [
        { text: '', options: { fill: { color: hex(color) } } }, showDropLegend ? label : name,
      ]), {
        x: 10.0, y: 2.17, colW: [.2, 2.6], rowH: .35, margin: .06,
        fontFace: theme.font, fontSize: 10, color: hex(theme.ink),
        fill: { color: hex(theme.cream) }, border: { color: hex(theme.paper), pt: .6 }, autoPage: false,
      });
    }
  };

  const addMapImage = (slide, title, map, area) => {
    const scale = Math.min(area.w / map.width, area.h / map.height);
    const w = map.width * scale, h = map.height * scale;
    const x = area.x + (area.w - w) / 2, y = area.y + (area.h - h) / 2;
    slide.addImage({ data: map.image, x, y, w, h, altText: `${title} survey map` });
    if (!map.plan && map.attribution) {
      const inset = Math.min(.06, w / 8, h / 8);
      const creditHeight = Math.min(.16, h - 2 * inset);
      const creditWidth = Math.min(w - 2 * inset, map.attribution.length * .1 + 2 * inset);
      const fontSize = Math.min(7, (creditWidth - inset) * 72 / map.attribution.length, creditHeight * 54);
      addText(slide, map.attribution, {
        x: x + w - creditWidth - inset, y: y + h - creditHeight - inset, w: creditWidth, h: creditHeight,
        fontSize, align: 'right', valign: 'mid', wrap: false, fit: 'shrink', margin: [0, inset * 36, 0, inset * 36],
        fill: { color: hex(theme.paper) },
      });
    } else if (!map.plan && map.missingBasemap) {
      addText(slide, 'Basemap unavailable', { x: area.x, y: area.y + area.h - .02, w: 2, h: .14, fontSize: 8 });
    }
    return y + h;
  };
  const addLegendTable = (page, entries, x, y, width) => {
    page.addTable(entries.map(({ label, color, shape: swatchShape }) => [
      { text: '', options: swatchShape === 'circle' ? {} : { fill: { color: hex(color) } } }, label,
    ]), {
      x, y, colW: [.2, width - .2], rowH: .25, margin: .03, fontFace: theme.font, fontSize: 10,
      color: hex(theme.ink), fill: { color: hex(theme.cream) },
      border: { color: hex(theme.paper), pt: .6 }, autoPage: false,
    });
    entries.forEach(({ color, shape: swatchShape }, index) => {
      if (swatchShape === 'circle') shape(page, 'ellipse', color, { x: x + .03, y: y + index * .25 + .055, w: .14, h: .14 });
    });
  };
  const addLegendPages = (title, legendTitle, entries, onMap, groupLabel) => {
    const perColumn = 18, perSlide = perColumn * 3;
    for (let start = onMap; start < entries.length; start += perSlide) {
      const end = Math.min(start + perSlide, entries.length);
      const page = addPage(title, `${legendTitle}${groupLabel} | Values ${start + 1}–${end} of ${entries.length}`);
      for (let index = start; index < end; index += perColumn) {
        addLegendTable(page, entries.slice(index, Math.min(index + perColumn, end)), .54 + 4.1 * (index - start) / perColumn, 1.65, 3.95);
      }
    }
  };
  const addMapPage = (title, map, groupLabel) => {
    const subtitle = groupLabel.replace(/^ \| /, '');
    const slide = addPage(title, subtitle);
    const { title: legendTitle, entries } = reportMapLegend(map.key, map.legend);
    const rowsPerMapColumn = 16, legendColumnWidth = 2.58, columnGap = .12;
    const twoColumns = isPciKpi(map.key) && entries.length > rowsPerMapColumn;
    const legendWidth = twoColumns ? 2 * legendColumnWidth + columnGap : legendColumnWidth;
    const legendX = 12.78 - legendWidth, y = subtitle ? 1.48 : 1.2;
    addMapImage(slide, title, map, { x: .54, y, w: legendX - .70, h: 6.84 - y });
    const onMap = rowsPerMapColumn * (twoColumns ? 2 : 1);
    addText(slide, legendTitle, { x: legendX, y: 1.49, w: legendWidth, h: .35, fontFace: theme.display, fontSize: 16, fit: 'shrink' });
    if (entries.length) addLegendTable(slide, entries.slice(0, rowsPerMapColumn), legendX, 1.89, legendColumnWidth);
    if (twoColumns) addLegendTable(slide, entries.slice(rowsPerMapColumn, onMap), legendX + legendColumnWidth + columnGap, 1.89, legendColumnWidth);
    if (entries.length > onMap) addText(slide, `+${entries.length - onMap} values on following slides`, {
      x: legendX, y: 6.13, w: legendWidth, h: .2, fontSize: 9,
    });
    addLegendPages(title, legendTitle, entries, onMap, groupLabel);
  };

  const addCombinedMapPage = (title, panels, sectionLabel) => {
    const slide = addPage(title, sectionLabel.replace(/^ \| /, ''));
    const columnWidth = 5.99, legendWidth = 1.98, mapWidth = columnWidth - legendWidth - .14;
    const rowHeight = panels.length > 2 ? 2.6 : 5.2;
    const onMap = panels.length > 2 ? 8 : 16;
    const legends = panels.map(({ map, name }, index) => {
      const { title: legendTitle, entries } = reportMapLegend(map.key, map.legend);
      const right = index % 2 === 1, x = .54 + (right ? columnWidth + .26 : 0);
      const y = 1.48 + Math.floor(index / 2) * (rowHeight + .12);
      const mapX = right ? x : x + legendWidth + .14;
      const legendX = right ? x + mapWidth + .14 : x;
      const caption = !sectionLabel && map.plan ? `${name} | Floor plan: ${map.plan}` : name;
      const imageBottom = addMapImage(slide, `${title} — ${name}`, map, { x: mapX, y, w: mapWidth, h: rowHeight - .47 });
      addText(slide, caption, { x: mapX, y: imageBottom + .16, w: mapWidth, h: .22, fontSize: 10, bold: true, fit: 'shrink', wrap: false });
      addText(slide, legendTitle, { x: legendX, y, w: legendWidth, h: .25, fontSize: 11, bold: true, fit: 'shrink' });
      entries.slice(0, onMap).forEach(({ label, color, shape: swatchShape }, i) => {
        const rowY = y + .28 + i * .23;
        shape(slide, 'rect', theme.cream, { x: legendX, y: rowY, w: legendWidth, h: .22 });
        shape(slide, swatchShape === 'circle' ? 'ellipse' : 'rect', color, { x: legendX + .04, y: rowY + .06, w: .10, h: .10 });
        addText(slide, label, { x: legendX + .18, y: rowY, w: legendWidth - .22, h: .22, fontSize: 8, fit: 'shrink', wrap: false });
      });
      if (entries.length > onMap) addText(slide, `+${entries.length - onMap} values on following slides`, {
        x: legendX, y: y + .3 + onMap * .23, w: legendWidth, h: .2, fontSize: 8, fit: 'shrink',
      });
      return { legendTitle, entries, label: ` | ${caption}${sectionLabel}` };
    });
    for (const { legendTitle, entries, label } of legends) addLegendPages(title, legendTitle, entries, onMap, label);
  };

  let completed = 0;
  const total = keys.length * (sections?.length ?? 1);
  const addKpiPages = (key, workbookIndexes, sectionLabel = '') => {
    const title = reportMetricName(key);
    const mapsByWorkbook = new Map(maps.filter(map => map.key === key).map(map => [map.workbookIndex, map]));
    const workbooks = workbookIndexes.map(index => surveys[index]);
    const chartsByWorkbook = new Map();
    for (const mode of key === callDropKey ? ['series', 'histogram', 'statistics'] : ['histogram', 'series', 'statistics']) {
      for (const item of datasets(workbooks, key, mode)) {
        if (!chartsByWorkbook.has(item.index)) chartsByWorkbook.set(item.index, { mode, item });
      }
    }
    const groups = new Map();
    workbookIndexes.forEach((workbookIndex, index) => {
      const map = mapsByWorkbook.get(workbookIndex);
      const chart = chartsByWorkbook.get(index);
      if (!map && !chart) return;
      const mode = map ? 'map' : chart.mode;
      const groupKey = smartCombined ? mode : index;
      if (!groups.has(groupKey)) groups.set(groupKey, { mode, items: [] });
      groups.get(groupKey).items.push({ map, chart, name: deviceName(workbooks[index]) });
    });
    for (const { mode, items } of groups.values()) {
      for (let i = 0; i < items.length; i += combinedLimit) {
        const batch = items.slice(i, i + combinedLimit);
        const [{ name, map }] = batch;
        const label = batch.length === 1 ? ` | ${name}${sectionLabel}` : sectionLabel;
        if (mode === 'map') {
          if (batch.length > 1) addCombinedMapPage(title, batch, sectionLabel);
          else addMapPage(title, map, map.plan && !sectionLabel ? `${label} | Floor plan: ${map.plan}` : label);
        } else {
          const charts = batch.map(({ chart: { item } }, index) => ({
            ...item, tag: '', color: batch.length > 1 ? datasetColor(index) : item.color,
          }));
          addGroupPages(title, mode, charts, label, key === callDropKey && mode === 'series');
        }
      }
    }
    onProgress?.(++completed, total);
  };
  if (sections) {
    const sectionNames = sections.map(({ title, dividerTitle }) => dividerTitle || title);
    for (const [index, { workbookIndexes, dividerTitle }] of sections.entries()) {
      const title = sectionNames[index];
      // PptxGenJS assigns slides by title, so keep names unique until all slides are assigned.
      sectionTitle = `${index + 1}. ${title}`;
      deck.addSection({ title: sectionTitle });
      if (dividerTitle) addDivider(dividerTitle);
      const before = slideNumber;
      for (const key of keys) {
        addKpiPages(key, workbookIndexes, ` | ${title}`);
      }
      if (slideNumber === before) addPage(title, 'No data for the selected KPIs');
    }
    sectionNames.forEach((title, index) => { deck.sections[index + 1].title = title; });
  } else {
    const workbookIndexes = surveys.map((_, index) => index);
    for (const key of keys) addKpiPages(key, workbookIndexes);
  }
  return deck.write({ outputType: 'arraybuffer', compression: true });
}
