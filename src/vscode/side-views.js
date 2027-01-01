// Keeps Kiln's rail in step with the side views that extensions add. A container only counts while it has a view to show,
// and that changes without any container or extension event: Claude Code's view has a `when` that turns true once the
// extension runs, and views register a moment after their container. So every container's own model is watched too.
// views: VS Code's IViewDescriptorService. list(): the rail's items now. send(items): called with a new list, only when it changed.
export function watchSideViews(views, locations, list, send, schedule = (fn) => setTimeout(fn, 0)) {
  const watched = new WeakSet();
  let last = null, queued = false;
  const watch = () => {
    for (const loc of locations) for (const c of views.getViewContainersByLocation(loc)) {
      const model = views.getViewContainerModel(c);
      if (!model || watched.has(model)) continue;
      watched.add(model);
      model.onDidChangeActiveViewDescriptors?.(refresh);
      model.onDidChangeContainerInfo?.(refresh); // title or icon
    }
  };
  const flush = () => {
    queued = false;
    watch();
    const items = list(), key = JSON.stringify(items);
    if (key !== last) { last = key; send(items); }
  };
  // Many events come in one burst (an install registers containers, then views, then runs the extension): one update for all.
  function refresh() { if (!queued) { queued = true; schedule(flush); } }
  views.onDidChangeViewContainers(refresh);
  views.onDidChangeContainerLocation?.(refresh); // a container dragged between the side bars
  views.onDidChangeContainer?.(refresh); // a view moved to another container
  return refresh;
}
