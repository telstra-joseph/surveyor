const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const moveChoice = row => row.querySelector('[data-sort-select]');
const groupFor = row => moveChoice(row)?.checked
  ? [...row.parentElement.children].filter(item => moveChoice(item)?.checked)
  : [row];

export function sortableList(container, onReorder, { scroll = container, blocked = () => false } = {}) {
  const animations = new WeakMap();
  let drag, lasso, suppressClick;

  function move(list, group, before) {
    const rows = [...list.children];
    const remaining = rows.filter(item => !group.includes(item));
    const index = before ? remaining.indexOf(before) : remaining.length;
    const next = [...remaining.slice(0, index), ...group, ...remaining.slice(index)];
    if (rows.every((item, index) => next[index] === item)) return;
    const animate = !reduceMotion() && typeof group[0].animate === 'function';
    const tops = animate ? rows.map(item => item.getBoundingClientRect().top) : [];
    for (const item of rows) animations.get(item)?.cancel();
    for (const item of group) list.insertBefore(item, before);
    if (animate) rows.forEach((item, index) => {
      if (drag?.group.includes(item)) return;
      const offset = tops[index] - item.getBoundingClientRect().top;
      if (offset) animations.set(item, item.animate(
        [{ transform: `translateY(${offset}px)` }, { transform: 'translateY(0)' }],
        { duration: 110, easing: 'ease-out' },
      ));
    });
  }

  function commit(row, group) {
    onReorder(row, [...row.parentElement.children], group);
    row.querySelector('[data-sort-handle]').focus({ preventScroll: true });
  }

  function finish(commitOrder) {
    if (!drag) return;
    const { id, row, group, list, original, frame } = drag;
    drag = undefined;
    cancelAnimationFrame(frame);
    for (const item of group) {
      item.classList.remove('is-dragging');
      item.style.removeProperty('translate');
    }
    if (list.hasPointerCapture(id)) list.releasePointerCapture(id);
    if (commitOrder) {
      if (original.some((item, index) => item !== list.children[index])) commit(row, group);
    } else if (original) {
      for (const item of original) {
        animations.get(item)?.cancel();
        list.append(item);
      }
    }
  }

  function scrollAt(y) {
    const bounds = scroll === document.scrollingElement ? { top: 0, bottom: window.innerHeight } : scroll.getBoundingClientRect();
    if (y < bounds.top + 26) scroll.scrollTop -= 9;
    else if (y > bounds.bottom - 26) scroll.scrollTop += 9;
  }

  function dragFrame() {
    const { list, row, group, y } = drag;
    scrollAt(y);
    const rows = [...list.children].filter(item => !group.includes(item));
    const top = list.getBoundingClientRect().top + list.clientTop;
    const before = rows.find(item => y < top + item.offsetTop + item.offsetHeight / 2);
    move(list, group, before ?? null);
    if (drag.follow) {
      const shift = y - drag.grabOffset - top - row.offsetTop;
      for (const item of group) item.style.translate = `0 ${shift}px`;
    }
    drag.frame = requestAnimationFrame(dragFrame);
  }

  function drawLasso() {
    const { list, choices, startX, startY, x, y } = lasso;
    const bounds = list.getBoundingClientRect();
    const left = Math.max(0, Math.min(startX, x - bounds.left));
    const right = Math.min(bounds.width, Math.max(startX, x - bounds.left));
    const top = Math.max(0, Math.min(startY, y - bounds.top));
    const bottom = Math.min(bounds.height, Math.max(startY, y - bounds.top));
    list.style.setProperty('--lasso-inset', `${top}px ${bounds.width - right}px ${bounds.height - bottom}px ${left}px`);
    for (const [row, choice] of choices) {
      const rect = row.getBoundingClientRect();
      choice.checked = rect.left - bounds.left <= right && rect.right - bounds.left >= left &&
        rect.top - bounds.top <= bottom && rect.bottom - bounds.top >= top;
    }
  }

  function lassoFrame() {
    scrollAt(lasso.y);
    drawLasso();
    lasso.frame = requestAnimationFrame(lassoFrame);
  }

  function finishLasso(commitSelection) {
    if (!lasso) return;
    const { list, id, choices, frame } = lasso;
    lasso = undefined;
    if (frame === undefined) return;
    cancelAnimationFrame(frame);
    document.removeEventListener('keydown', cancelLassoOnEscape, true);
    if (!commitSelection) for (const [, choice, checked] of choices) choice.checked = checked;
    list.classList.remove('is-lassoing');
    list.style.removeProperty('--lasso-inset');
    if (list.hasPointerCapture(id)) list.releasePointerCapture(id);
  }

  function cancelLassoOnEscape(event) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    finishLasso(false);
  }

  container.addEventListener('pointerdown', event => {
    suppressClick = false;
    if (!event.isPrimary || event.button !== 0 || blocked() || drag || lasso) return;
    const handle = event.target.closest('[data-sort-handle]');
    if (!handle) {
      if (event.pointerType !== 'mouse' || event.target.closest('button, input, select, textarea, a')) return;
      const list = event.target.closest('.sortable-list');
      if (!list || !container.contains(list) || !list.querySelector('[data-sort-select]')) return;
      const { left, top } = list.getBoundingClientRect();
      lasso = { id: event.pointerId, list, startX: event.clientX - left, startY: event.clientY - top,
        downX: event.clientX, downY: event.clientY };
      return;
    }
    if (handle.disabled) return;
    const row = handle.closest('li'), list = row.parentElement;
    drag = { id: event.pointerId, row, group: groupFor(row), list, startY: event.clientY,
      grabOffset: event.clientY - row.getBoundingClientRect().top };
    list.setPointerCapture(event.pointerId);
  });
  container.addEventListener('selectstart', event => { if (lasso) event.preventDefault(); });
  container.addEventListener('pointerleave', () => { if (lasso?.frame === undefined) finishLasso(false); });
  container.addEventListener('click', event => {
    if (suppressClick && event.detail) {
      suppressClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  container.addEventListener('pointermove', event => {
    if (lasso?.id === event.pointerId) {
      lasso.x = event.clientX;
      lasso.y = event.clientY;
      if (lasso.frame === undefined && Math.hypot(lasso.x - lasso.downX, lasso.y - lasso.downY) > 4) {
        const { list, id } = lasso;
        lasso.choices = [...list.children].flatMap(row => {
          const choice = moveChoice(row);
          return choice && !choice.disabled ? [[row, choice, choice.checked]] : [];
        });
        suppressClick = true;
        list.setPointerCapture(id);
        document.addEventListener('keydown', cancelLassoOnEscape, true);
        list.classList.add('is-lassoing');
        lassoFrame();
      }
      return;
    }
    if (drag?.id !== event.pointerId) return;
    drag.y = event.clientY;
    if (!drag.original && Math.abs(drag.y - drag.startY) > 3) {
      drag.original = [...drag.list.children];
      drag.follow = !reduceMotion();
      for (const item of drag.group) {
        animations.get(item)?.cancel();
        item.classList.add('is-dragging');
      }
      dragFrame();
    }
  });
  container.addEventListener('pointerup', event => {
    if (lasso?.id === event.pointerId) {
      if (lasso.frame !== undefined) {
        lasso.x = event.clientX;
        lasso.y = event.clientY;
        drawLasso();
      }
      finishLasso(true);
      return;
    }
    if (drag?.id !== event.pointerId) return;
    if (drag.original) {
      drag.y = event.clientY;
      cancelAnimationFrame(drag.frame);
      dragFrame();
    }
    finish(Boolean(drag.original));
  });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    container.addEventListener(type, event => {
      if (drag?.id === event.pointerId) finish(false);
      if (lasso?.id === event.pointerId) finishLasso(false);
    });
  }
  container.addEventListener('keydown', event => {
    if (event.key === 'Escape' && drag) {
      event.preventDefault();
      finish(false);
      return;
    }
    const handle = event.target.closest('[data-sort-handle]');
    if (!handle || handle.disabled || blocked() || drag || lasso || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const row = handle.closest('li');
    const list = row.parentElement, group = groupFor(row), members = new Set(group);
    const up = event.key === 'ArrowUp';
    const remaining = [...list.children].filter(item => !members.has(item));
    const target = up
      ? remaining.findLast(item => item.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING)
      : remaining.find(item => row.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING);
    if (!target) return;
    move(list, group, up ? target : remaining[remaining.indexOf(target) + 1] ?? null);
    commit(row, group);
    handle.scrollIntoView({ block: 'nearest' });
  });
  return { active: () => Boolean(drag || lasso), cancel: () => {
    finish(false);
    finishLasso(false);
  } };
}
