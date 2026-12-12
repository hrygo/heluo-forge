window.__ModuleLoader__.load({
  id: 'forge-coremail-s0-component',
  factory() {
    return {
      name: 'forge-coremail-s0-component',
      apply(ctx) {
        ctx.effect(() => {
          document.body.setAttribute('data-forge-coremail-s0', 'active');
          return () => document.body.removeAttribute('data-forge-coremail-s0');
        });
      },
    };
  },
});
