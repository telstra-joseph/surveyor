import { escapeMarkup, workbookName } from './charts.js';
import { thresholdProfile, thresholdRange, validateThresholds } from './map-thresholds.js';
import { reportMetricName } from './report-labels.js';
import { sortableList } from './sortable-list.js';

const steps = ['Choose workbooks', 'Choose KPIs', 'Customise PowerPoint', 'Arrange report sections'];
const kpiOrderStorageKey = 'surveyor-report-kpi-order';
const cellIdentityKeys = new Set(['LTE_Uu_RRC_ECI', 'NR_RRC_CellAccessRelatedInfo_cellIdentity_0']);
const checkbox = (value, label, checked, number = '') => `<label class="checkbox-label">
  ${number ? `<strong>${number}</strong>` : ''}
  <input type="checkbox" value="${escapeMarkup(String(value))}" ${checked ? 'checked' : ''}>
  <span>${escapeMarkup(label)}</span></label>`;
const moveArrow = down => `<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
  <path ${down ? 'transform="rotate(180 12 12)"' : ''} d="M5 3h14M12 21V7m-5 5 5-5 5 5" fill="none"
    stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
const moveButtons = (name, index, count) => `<div class="actions">
  <button type="button" data-move="-1" aria-label="Move ${escapeMarkup(name)} up" ${index === 0 ? 'disabled' : ''}>${moveArrow(false)}</button>
  <button type="button" data-move="1" aria-label="Move ${escapeMarkup(name)} down" ${index === count - 1 ? 'disabled' : ''}>${moveArrow(true)}</button>
</div>`;

export function defaultReportKpiOrder(keys) {
  const metrics = keys.filter(key => !cellIdentityKeys.has(key));
  const isNr = key => /^(?:5G[\s_-]+)?NR(?:[\s_-]|$)/i.test(key);
  const firstNr = metrics.findIndex(isNr);
  const ordered = firstNr < 0 ? metrics :
    [...metrics.slice(0, firstNr), ...metrics.slice(firstNr).filter(isNr), ...metrics.slice(firstNr).filter(key => !isNr(key))];
  return [...ordered, ...keys.filter(key => cellIdentityKeys.has(key))];
}

export function applySavedKpiOrder(keys, saved) {
  const remaining = new Set(keys);
  return [...saved.filter(key => remaining.delete(key)), ...defaultReportKpiOrder([...remaining])];
}

export function parseSavedKpiLayout(text) {
  const stored = JSON.parse(text ?? '[]');
  const { order, excluded } = Array.isArray(stored)
    ? { order: stored, excluded: stored.filter(key => cellIdentityKeys.has(key)) }
    : stored ?? {};
  const isKeyList = list => Array.isArray(list) && list.every(key => typeof key === 'string');
  if (!isKeyList(order) || !isKeyList(excluded)) throw new Error('Invalid saved layout.');
  return { order, excluded };
}

export function excludedReportKpiKeys({ order, excluded }) {
  return new Set([...excluded, ...[...cellIdentityKeys].filter(key => !order.includes(key))]);
}

export function groupReportFloors(surveys, order) {
  const groups = new Map();
  for (const index of order) {
    const { planId, planName } = surveys[index];
    const id = planId ?? null;
    if (!groups.has(id)) groups.set(id, { id, title: planName || 'No floor plan', workbookIndexes: [] });
    groups.get(id).workbookIndexes.push(index);
  }
  return groups;
}

const customTitle = ({ id, name }) => name.trim() || `Section ${id}`;
const defaultSection = sections => Math.min(...sections.map(({ id }) => id));

export function customReportSections(sections, assignments, order, addDividers) {
  const groups = new Map(sections.map(section => {
    const title = customTitle(section);
    return [section.id, { title, workbookIndexes: [], dividerTitle: addDividers ? title : undefined }];
  }));
  const fallback = groups.get(defaultSection(sections));
  for (const [index, workbook] of order.entries()) {
    const group = groups.get(assignments.get(workbook)) ?? fallback;
    group.workbookIndexes.push(index);
  }
  return [...groups.values()].filter(section => section.workbookIndexes.length);
}

export function reportOptions(openButton, getSurveys, onExport) {
  const dialog = document.getElementById('report-dialog');
  const form = document.getElementById('report-options');
  const title = document.getElementById('report-step-title');
  const content = document.getElementById('report-step-content');
  const error = document.getElementById('report-options-error');
  const status = document.getElementById('report-order-status');
  const back = document.getElementById('report-back');
  const next = document.getElementById('report-next');
  const nextGlyph = next.querySelector('svg');
  const nextLabel = next.querySelector('span');
  const stepPanels = [title.parentElement, content];
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let step, surveys, selected, order, floorOrder, kpiOrder, excludedKeys, overrides, floorSections, addDividers, dividerTitles, smartCombined;
  let animations, savedKpiLayout, kpiStorageError;
  let customSections, customAssignments, nextSectionId;

  const metrics = () => order.flatMap(i => surveys[i].metrics);
  const availableKeys = () => {
    const available = new Set(metrics().map(metric => metric.key));
    return kpiOrder.filter(key => available.has(key));
  };
  const editableKeys = () => [...new Set(metrics().filter(metric =>
    !excludedKeys.has(metric.key) && metric.geoCount && thresholdProfile(metric.key)).map(metric => metric.key))];
  const workbookLabel = i => `workbook ${i + 1}: ${workbookName(surveys[i])}`;
  const hasFloorPlans = () => order.some(i => surveys[i].planId != null);
  const floors = () => {
    const groups = groupReportFloors(surveys, order);
    const ids = [...new Set([...floorOrder, ...groups.keys()])];
    return ids.filter(id => groups.has(id)).map(id => groups.get(id));
  };
  const dividerName = ({ id, title }) => dividerTitles.get(id)?.trim() || title;
  const floorName = floor => addDividers ? dividerName(floor) : floor.title;

  function renderCustomisation() {
    const hasPlans = hasFloorPlans();
    content.innerHTML = `<div class="report-option">
      <label class="checkbox-label"><input type="checkbox" id="report-add-dividers" ${addDividers ? 'checked' : ''}
        aria-controls="report-divider-titles" aria-describedby="report-divider-hint"><span>Section divider slides</span></label>
      <p class="report-hint" id="report-divider-hint">Add a slide before each section.${hasPlans ? '' : ' Name sections and assign workbooks in the next step.'}</p>
      <div id="report-divider-titles" ${addDividers && hasPlans ? '' : 'hidden'}>${hasPlans ? floors().map((floor, index) => `<label>
        Divider title for <span data-divider-name>${escapeMarkup(dividerName(floor))}</span>
        <input type="text" maxlength="120" data-divider-title="${index}"
          value="${escapeMarkup(dividerTitles.get(floor.id) ?? floor.title)}">
      </label>`).join('') : ''}</div>
      </div>
      <div class="report-option">
        <label class="checkbox-label"><input type="checkbox" id="report-smart-combined" ${smartCombined ? 'checked' : ''}
          aria-describedby="report-smart-combined-hint"><span>Smart combined slides</span></label>
        <p class="report-hint" id="report-smart-combined-hint">Show up to four UEs together for the same KPI within a section. Maps and different chart types stay separate.</p>
      </div>
      <h4>Map thresholds</h4>`;
    const keys = editableKeys();
    if (!keys.length) {
      content.insertAdjacentHTML('beforeend', '<p class="report-hint">None of the selected KPIs have editable map thresholds.</p>');
      return;
    }
    content.insertAdjacentHTML('beforeend', keys.map((key, index) => {
      const base = thresholdProfile(key);
      const draft = overrides.get(key) ?? base;
      return `<details data-threshold="${index}">
        <summary>${escapeMarkup(reportMetricName(key))}</summary>
        <div class="report-cutoffs">${draft.cuts.map((value, i) => `<label>Cutoff ${i + 1} (${base.unit})
          <input type="number" step="any" data-cut="${i}" value="${Number.isFinite(value) ? value : ''}"></label>`).join('')}</div>
        ${base.bands.map(({ interval }, i) => `<div class="report-band">
          <span data-range="${interval}">${thresholdRange({ ...base, cuts: draft.cuts }, interval)}</span>
          <label>Band ${i + 1} label<input type="text" maxlength="80" data-label="${i}" value="${escapeMarkup(draft.bands[i].label)}"></label>
          <label>Colour<input type="color" data-color="${i}" value="${draft.bands[i].color}" aria-label="Band ${i + 1} colour"></label>
        </div>`).join('')}
        <button type="button" data-reset>Restore default thresholds</button>
      </details>`;
    }).join(''));
  }

  function renderOrder() {
    const custom = floorSections && !hasFloorPlans();
    const items = floorSections ? floors().map(floor => ({
      name: floorName(floor), description: `${floor.workbookIndexes.length} ${floor.workbookIndexes.length === 1 ? 'workbook' : 'workbooks'}`,
    })) : order.map(id => ({ name: workbookLabel(id), number: id + 1, label: workbookName(surveys[id]) }));
    content.innerHTML = `<label>PowerPoint layout
      <select id="report-layout">
        <option value="sections"${floorSections ? ' selected' : ''}>${hasFloorPlans() ? 'One section per floor plan' : 'User-defined custom'}</option>
        <option value="comparison"${floorSections ? '' : ' selected'}${addDividers ? ' disabled' : ''}>Compare workbooks by KPI</option>
      </select></label>
      ${addDividers ? '<p class="report-hint">To compare workbooks by KPI, go back and turn off divider slides.</p>' : ''}
      ${custom ? renderCustomSections() : `${floorSections ? '' : '<p class="report-hint">Move workbooks up or down to set their order within the comparisons.</p>'}
      <ol class="report-order">${items.map(({ name, description, number, label }, i) => `<li tabindex="-1">
        <span>${number ? `<strong>${number}</strong> · ${escapeMarkup(label)}` : `${escapeMarkup(name)} · ${description}`}</span>${moveButtons(name, i, items.length)}
      </li>`).join('')}</ol>`}`;
  }

  function renderCustomSections() {
    const fallback = defaultSection(customSections);
    return `<div class="actions"><button type="button" data-add-section>Add section</button></div>
      <ol class="report-order">${customSections.map(({ id, name }, i) => `<li tabindex="-1">
        <label>Section ${id} name<input type="text" data-section-name="${id}" maxlength="120"
          placeholder="Section ${id}" value="${escapeMarkup(name)}"></label>
        ${moveButtons(`section ${id}`, i, customSections.length)}
        ${customSections.length > 1 ? `<button type="button" data-remove-section="${id}" class="danger-action"
          aria-label="Remove section ${id}">Remove</button>` : ''}
      </li>`).join('')}</ol>
      <p class="report-hint">Assign each workbook to a section. Empty sections are skipped.</p>
      ${order.map(workbook => `<label><strong>${workbook + 1}</strong> · ${escapeMarkup(workbookName(surveys[workbook]))}
        <select data-workbook-section="${workbook}">${customSections.map(section => `<option value="${section.id}"
          ${section.id === (customAssignments.get(workbook) ?? fallback) ? 'selected' : ''}>${escapeMarkup(customTitle(section))}</option>`).join('')}</select>
      </label>`).join('')}`;
  }

  function renderChoices() {
    const keys = availableKeys();
    content.innerHTML = `<div class="actions report-choice-actions">
      <button type="button" data-select="all">Select all</button>
      <button type="button" class="danger-action" data-select="none">Clear selection</button>
      ${step === 1 ? '<button type="button" data-save-kpi-layout>Save as default layout</button>' : ''}
    </div>${step === 0
      ? `<div class="report-choices" role="group" aria-label="Workbooks">${surveys.map((_, i) =>
        checkbox(i, workbookName(surveys[i]), selected.has(i), i + 1)).join('')}</div>`
      : `<span id="report-kpi-order-hint" hidden>Use the Up or Down arrow key to move this KPI or the selected group.</span>
        <ol class="report-order report-kpi-order sortable-list" aria-label="KPIs">${keys.map(key => {
          const name = reportMetricName(key);
          return `<li>
            <button type="button" data-sort-handle aria-label="Reorder ${escapeMarkup(name)}"
              aria-keyshortcuts="ArrowUp ArrowDown" aria-describedby="report-kpi-order-hint"><span aria-hidden="true">&#8942;&#8942;</span></button>
            ${checkbox(key, name, !excludedKeys.has(key))}
            <label class="checkbox-label kpi-move-choice">
              <input type="checkbox" data-sort-select aria-label="Select ${escapeMarkup(name)} to move">Move
            </label>
          </li>`;
        }).join('')}</ol>`}`;
    if (step === 1 && kpiStorageError) error.textContent = kpiStorageError;
  }

  const kpiKey = row => row.querySelector('input:not([data-sort-select])').value;
  const kpiSort = sortableList(content, (row, rows, group) => {
    const keys = new Set(rows.map(kpiKey));
    const ordered = rows.map(kpiKey).values();
    kpiOrder = kpiOrder.map(key => keys.has(key) ? ordered.next().value : key);
    const position = rows.indexOf(group[0]) + 1;
    status.textContent = group.length > 1
      ? `Moved ${group.length} KPIs to positions ${position}–${position + group.length - 1} of ${rows.length}.`
      : `${reportMetricName(kpiKey(row))} moved to position ${position} of ${rows.length}.`;
  }, { blocked: () => Boolean(animations) });

  function render() {
    title.textContent = steps[step];
    document.getElementById('report-step-number').textContent = `STEP ${step + 1} OF ${steps.length}`;
    error.textContent = '';
    status.textContent = '';
    back.hidden = step === 0;
    const finalStep = step === steps.length - 1;
    next.classList.toggle('powerpoint-action', finalStep);
    nextGlyph.toggleAttribute('hidden', !finalStep);
    nextLabel.textContent = finalStep ? 'PowerPoint' : 'Next';
    if (finalStep) next.setAttribute('aria-label', 'Download PowerPoint');
    else next.removeAttribute('aria-label');
    if (step < 2) renderChoices();
    else if (step === 2) renderCustomisation();
    else renderOrder();
    content.scrollTop = 0;
    title.focus();
  }

  function stopTransition() {
    for (const animation of animations || []) animation.cancel();
    animations = undefined;
    content.inert = false;
  }

  async function changeStep(direction) {
    if (reduceMotion.matches || !content.animate) {
      step += direction;
      render();
      return;
    }
    const frame = (opacity, offset) => ({ opacity, transform: `translateX(${offset}px)` });
    const animate = (frames, duration) => stepPanels.map(panel =>
      panel.animate(frames, { duration, easing: 'ease-out', fill: 'both' }));
    const outgoing = animations = animate([frame(1, 0), frame(0, -16 * direction)], 110);
    content.inert = true;
    await Promise.allSettled(outgoing.map(animation => animation.finished));
    if (animations !== outgoing || !dialog.open) return;
    stopTransition();
    step += direction;
    render();
    const incoming = animations = animate([frame(0, 16 * direction), frame(1, 0)], 170);
    await Promise.allSettled(incoming.map(animation => animation.finished));
    if (animations === incoming) stopTransition();
  }

  function captureStep(validate) {
    if (step < 2) {
      const values = [...content.querySelectorAll('input:checked:not([data-sort-select])')].map(input => input.value);
      if (step === 0) {
        const ids = values.map(Number);
        selected = new Set(ids);
        order = [...order.filter(id => selected.has(id)), ...ids.filter(id => !order.includes(id))];
      } else {
        const checked = new Set(values);
        for (const key of availableKeys()) {
          if (checked.has(key)) excludedKeys.delete(key);
          else excludedKeys.add(key);
        }
      }
      if (validate && !values.length) {
        error.textContent = `Select at least one ${step === 0 ? 'workbook' : 'KPI'}.`;
        content.querySelector('input')?.focus();
        return false;
      }
    } else if (step === 2 && validate) {
      for (const details of content.querySelectorAll('[data-threshold]')) {
        const key = editableKeys()[Number(details.dataset.threshold)];
        if (!overrides.has(key)) continue;
        const message = validateThresholds(key, overrides.get(key));
        if (message) {
          error.textContent = `${reportMetricName(key)}: ${message}`;
          details.open = true;
          details.querySelector('summary').focus();
          return false;
        }
      }
    }
    return true;
  }

  openButton.addEventListener('click', () => {
    stopTransition();
    surveys = getSurveys();
    order = surveys.map((_, i) => i);
    savedKpiLayout = { order: [], excluded: [] };
    kpiStorageError = '';
    try {
      savedKpiLayout = parseSavedKpiLayout(localStorage.getItem(kpiOrderStorageKey));
    } catch (cause) {
      kpiStorageError = `Could not load the default KPI layout: ${cause.message}`;
    }
    kpiOrder = applySavedKpiOrder([...new Set(metrics().map(metric => metric.key))], savedKpiLayout.order);
    selected = new Set(order);
    excludedKeys = excludedReportKpiKeys(savedKpiLayout);
    overrides = new Map();
    floorSections = true;
    floorOrder = [];
    customSections = [{ id: 1, name: '' }];
    customAssignments = new Map();
    nextSectionId = 2;
    addDividers = false;
    smartCombined = false;
    dividerTitles = new Map();
    step = 0;
    dialog.showModal();
    render();
  });
  document.getElementById('report-cancel').addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => {
    if (kpiSort.active()) {
      event.preventDefault();
      kpiSort.cancel();
    }
  });
  dialog.addEventListener('close', () => {
    if (!dialog.open) {
      kpiSort.cancel();
      stopTransition();
    }
  });
  back.addEventListener('click', () => {
    if (animations || kpiSort.active()) return;
    captureStep(false);
    void changeStep(-1);
  });
  content.addEventListener('input', ({ target }) => {
    error.textContent = '';
    if (target.id === 'report-smart-combined') {
      smartCombined = target.checked;
      return;
    }
    if (target.id === 'report-add-dividers') {
      addDividers = target.checked;
      if (addDividers) floorSections = true;
      content.querySelector('#report-divider-titles').hidden = !addDividers || !hasFloorPlans();
      return;
    }
    if (target.matches('[data-divider-title]')) {
      const floor = floors()[Number(target.dataset.dividerTitle)];
      dividerTitles.set(floor.id, target.value);
      target.closest('label').querySelector('[data-divider-name]').textContent = dividerName(floor);
      return;
    }
    if (target.id === 'report-layout') {
      floorSections = target.value === 'sections';
      renderOrder();
      content.querySelector('#report-layout').focus();
    }
    if (target.matches('[data-section-name]')) {
      const section = customSections.find(({ id }) => id === Number(target.dataset.sectionName));
      section.name = target.value;
      for (const option of content.querySelectorAll(`[data-workbook-section] option[value="${section.id}"]`)) {
        option.textContent = customTitle(section);
      }
    }
    if (target.matches('[data-workbook-section]')) customAssignments.set(Number(target.dataset.workbookSection), Number(target.value));
    const details = target.closest('[data-threshold]');
    if (!details) return;
    const key = editableKeys()[Number(details.dataset.threshold)];
    const cuts = [...details.querySelectorAll('[data-cut]')].map(input => input.valueAsNumber);
    const bands = [...details.querySelectorAll('[data-label]')].map((input, i) => ({
      label: input.value, color: details.querySelector(`[data-color="${i}"]`).value,
    }));
    const base = thresholdProfile(key);
    if (cuts.every((n, i) => n === base.cuts[i]) &&
        bands.every(({ label, color }, i) => label === base.bands[i].label && color.toUpperCase() === base.bands[i].color)) overrides.delete(key);
    else overrides.set(key, { cuts, bands });
    for (const span of details.querySelectorAll('[data-range]')) {
      span.textContent = cuts.every(Number.isFinite) ? thresholdRange({ ...base, cuts }, Number(span.dataset.range)) : 'Enter all cutoffs';
    }
  });
  content.addEventListener('click', ({ target }) => {
    const moveButton = target.closest('button[data-move]:enabled');
    if (target.matches('[data-select]')) {
      for (const box of content.querySelectorAll('input:not([data-sort-select])')) box.checked = target.dataset.select === 'all';
      error.textContent = '';
    } else if (target.matches('[data-save-kpi-layout]')) {
      if (!captureStep(true)) return;
      const keys = new Set(availableKeys());
      const saved = {
        order: [...new Set([...keys, ...savedKpiLayout.order])],
        excluded: [...keys].filter(key => excludedKeys.has(key))
          .concat(savedKpiLayout.excluded.filter(key => !keys.has(key))),
      };
      try {
        localStorage.setItem(kpiOrderStorageKey, JSON.stringify(saved));
        savedKpiLayout = saved;
        error.textContent = kpiStorageError = '';
        status.textContent = 'Default KPI layout saved.';
      } catch (cause) {
        error.textContent = `Could not save the default KPI layout: ${cause.message}`;
      }
    } else if (target.matches('[data-reset]')) {
      const { threshold } = target.closest('details').dataset;
      const open = [...content.querySelectorAll('details[open]')].map(item => item.dataset.threshold);
      const scroll = content.scrollTop;
      overrides.delete(editableKeys()[Number(threshold)]);
      renderCustomisation();
      for (const i of open) content.querySelector(`[data-threshold="${i}"]`).open = true;
      content.querySelector(`[data-threshold="${threshold}"] [data-reset]`).focus({ preventScroll: true });
      content.scrollTop = scroll;
      error.textContent = '';
    } else if (target.matches('[data-add-section]')) {
      const id = nextSectionId++;
      customSections.push({ id, name: '' });
      renderOrder();
      content.querySelector(`[data-section-name="${id}"]`).focus();
    } else if (target.matches('[data-remove-section]')) {
      const removed = Number(target.dataset.removeSection);
      customSections = customSections.filter(({ id }) => id !== removed);
      for (const [workbook, id] of customAssignments) {
        if (id === removed) customAssignments.delete(workbook);
      }
      renderOrder();
      content.querySelector('[data-add-section]').focus();
    } else if (moveButton) {
      const list = content.querySelector('.report-order');
      const i = [...list.children].indexOf(moveButton.closest('li'));
      const direction = moveButton.dataset.move;
      const position = i + Number(direction);
      const count = list.children.length;
      let name;
      if (floorSections && !hasFloorPlans()) {
        name = customTitle(customSections[i]);
        [customSections[i], customSections[position]] = [customSections[position], customSections[i]];
      } else if (floorSections) {
        const groups = floors();
        name = floorName(groups[i]);
        floorOrder = groups.map(({ id }) => id);
        [floorOrder[i], floorOrder[position]] = [floorOrder[position], floorOrder[i]];
      } else {
        name = workbookLabel(order[i]);
        [order[i], order[position]] = [order[position], order[i]];
      }
      renderOrder();
      const row = content.querySelector('.report-order').children[position];
      (row.querySelector(`[data-move="${direction}"]:enabled`) || row).focus();
      status.textContent = `${name} moved to position ${position + 1} of ${count}.`;
    }
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (animations || kpiSort.active() || event.submitter !== next || !captureStep(true)) return;
    if (step < steps.length - 1) {
      void changeStep(1);
    } else {
      dialog.close();
      onExport({ surveys: order.map(i => ({ ...surveys[i], sourceIndex: i })), keys: availableKeys().filter(key => !excludedKeys.has(key)), smartCombined,
        sections: !floorSections ? undefined : !hasFloorPlans() ? customReportSections(customSections, customAssignments, order, addDividers)
          : floors().map(floor => ({
          title: floor.title, workbookIndexes: floor.workbookIndexes.map(i => order.indexOf(i)),
          dividerTitle: addDividers ? dividerName(floor) : undefined,
        })),
        thresholdOverrides: Object.fromEntries(editableKeys().filter(key => overrides.has(key)).map(key => [key, overrides.get(key)])) });
    }
  });
}
