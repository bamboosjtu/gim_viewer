import type { ViewerNavigationCommands } from '../../../shared/viewerNavigationCommands.js';

export function bindPatrolDoorTarget(
  port: ViewerNavigationCommands,
  nearest: () => string | undefined,
  prompt: (id?: string) => string,
) {
  const hint = (value: string) => {
    if (port.doorHint === value) return;
    port.doorHint = value;
    port.dispatchEvent(new Event('change'));
  };
  return {
    pick: nearest,
    refresh: () => hint(port.mode === 'walking' ? prompt(nearest()) : ''),
    reset: () => hint(''),
  };
}
