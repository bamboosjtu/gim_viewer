import { createPortBinding } from '../../shared/portBinding.js';
export type ProjectInputKind = 'gim' | 'ifc';
export interface ProjectOpenPresentation {
  chooseGim(): Promise<File | null>;
  chooseIfc(): Promise<File[]>;
  setBusy(kind: ProjectInputKind, busy: boolean): void;
  resetInput(kind: ProjectInputKind): void;
}
const binding = createPortBinding<ProjectOpenPresentation>();
export function bindProjectOpenPresentation(value: ProjectOpenPresentation): () => void {
  return binding.bind(value);
}
export function projectOpenPresentation(): ProjectOpenPresentation {
  return binding.require('Project open presentation missing');
}
