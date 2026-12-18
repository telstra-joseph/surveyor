const pointsPerSecond = 60;

export function playbackClock(counts, index, previous, speed) {
  let budget = 0;
  return (now, nextSpeed) => {
    budget += (now - previous) * speed * pointsPerSecond / 1000;
    previous = now;
    speed = nextSpeed;
    // Reveal simultaneous points together and skip steps with no plotted points.
    while (index < counts.length && counts[index] <= budget) {
      budget -= counts[index];
      index++;
    }
    return index;
  };
}

export function sampleTimeline(features) {
  if (features.length < 2) return;
  const times = new Set(features.map(sample => sample.time));
  const dated = Boolean(features[0].properties.SURVEYDAY);
  const recorded = times.size > 1 && !times.has(undefined) &&
    features.every(sample => Boolean(sample.properties.SURVEYDAY) === dated);
  const steps = [...(recorded ? times : new Set(features.map(sample => sample.properties.LOG_ROW)))].sort((a, b) => a - b);
  if (steps.length < 2) return;
  const day = time => Math.floor(time / 86_400_000);
  const multipleDays = recorded && day(steps[0]) !== day(steps.at(-1));
  const milliseconds = recorded && steps.some(time => time % 1000);
  const position = sample => recorded ? sample.time : sample.properties.LOG_ROW;
  function label(value) {
    if (!recorded) return `Row ${value}`;
    const iso = new Date(value).toISOString();
    const clock = iso.slice(11, milliseconds ? 23 : 19);
    if (!multipleDays) return clock;
    return dated ? `${iso.slice(0, 10)} ${clock}` : `Day ${day(value) + 1} ${clock}`;
  }
  return {
    length: steps.length,
    recorded,
    pointCounts(rows) {
      const counts = new Map();
      for (const row of rows) {
        const step = position(row);
        counts.set(step, (counts.get(step) || 0) + 1);
      }
      return steps.map(step => counts.get(step) || 0);
    },
    latestFrame(rows) {
      const latest = [];
      let cutoff = -Infinity;
      for (const sample of rows) {
        const step = position(sample);
        if (step < cutoff) continue;
        if (step > cutoff) latest.length = 0;
        latest.push(sample);
        cutoff = step;
      }
      return latest;
    },
    frame(index) {
      if (!index) return { label: 'Start', includes: () => false };
      const cutoff = steps[index - 1];
      return {
        label: label(cutoff),
        includes: index === steps.length ? undefined : (time, row) => (recorded ? time : row) <= cutoff,
      };
    },
  };
}
