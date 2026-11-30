const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function sortableList(container, onReorder, { scroll = container, blocked = () => false, groupFor = row => [row] } = {}) {
  const animations = new WeakMap();
  let drag;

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

  function dragFrame() {
    const { list, row, group, y } = drag;
    const bounds = scroll === document.scrollingElement ? { top: 0, bottom: window.innerHeight } : scroll.getBoundingClientRect();
    if (y < bounds.top + 26) scroll.scrollTop -= 9;
    else if (y > bounds.bottom - 26) scroll.scrollTop += 9;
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

  container.addEventListener('pointerdown', event => {
    const handle = event.target.closest('[data-sort-handle]');
    if (!handle || handle.disabled || !event.isPrimary || event.button !== 0 || blocked() || drag) return;
    const row = handle.closest('li'), list = row.parentElement;
    drag = { id: event.pointerId, row, group: groupFor(row), list, startY: event.clientY,
      grabOffset: event.clientY - row.getBoundingClientRect().top };
    list.setPointerCapture(event.pointerId);
  });
  container.addEventListener('pointermove', event => {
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
    if (drag?.id !== event.pointerId) return;
    if (drag.original) {
      drag.y = event.clientY;
      cancelAnimationFrame(drag.frame);
      dragFrame();
    }
    finish(Boolean(drag.original));
  });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    container.addEventListener(type, event => { if (drag?.id === event.pointerId) finish(false); });
  }
  container.addEventListener('keydown', event => {
    if (event.key === 'Escape' && drag) {
      event.preventDefault();
      finish(false);
      return;
    }
    const handle = event.target.closest('[data-sort-handle]');
    if (!handle || handle.disabled || blocked() || drag || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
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
  return { active: () => Boolean(drag), cancel: () => finish(false) };
}
