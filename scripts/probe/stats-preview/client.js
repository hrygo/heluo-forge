// Synthetic daily figures and personal monthly amounts (in cents). No gateway
// request or price calculation. This file never goes into an employee bundle.
window.__ModuleLoader__.load({
  id: 'stats-preview',
  factory() {
    return {
      apply(ctx) {
        ctx.provide('forgeStatsPreview', {
          sample(today) {
            const end = Date.parse(today);
            const start = new Date(end);
            start.setUTCDate(1);
            start.setUTCMonth(start.getUTCMonth() - 2);
            const days = [];
            for (let time = +start; time <= end; time += 86400000) {
              const day = new Date(time);
              const seed = (time / 86400000 * 7919) % 16381;
              const weekend = [0, 6].includes(day.getUTCDay());
              const input = weekend && seed % 3 ? 0 : Math.floor((15000 + (seed * 37 % 180000)) / (weekend ? 4 : 1));
              days.push({ date: day.toISOString().slice(0, 10), input, output: Math.round(input * (0.12 + seed % 20 / 100)) });
            }
            return { days, budget: { total: 50000, used: 17320, remaining: 32680 } };
          },
        });
      },
    };
  },
});
