/** Warm the existing lazy module promise without creating a viewer or binding a session. */
export function preloadSubstationViewer() {
  return Promise.all([
    import('../../../services/presentation/viewerUIBinding.js').then(
      ({ prepareViewerBindingModules }) => prepareViewerBindingModules(),
    ),
    import('../../../viewer/modelPresentation.js'),
  ]);
}
