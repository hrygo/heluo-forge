// Only the isolated desktop probe provides this client-side registration marker.
window.__ModuleLoader__.load({
  id: 'stats-preview',
  factory() {
    return {
      apply(ctx) {
        ctx.provide('forgeStatsPreview', { enabled: true });
      },
    };
  },
});
