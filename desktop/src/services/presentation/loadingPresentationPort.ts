import { createPortBinding } from '../../shared/portBinding.js';
export interface LoadingPresentation {
  showLoading(text: string): void;
  hideLoading(): void;
  resetLoadingClock(): void;
  scheduleHideLoading(current: () => boolean, delay: number): ReturnType<typeof setTimeout>;
}
const binding = createPortBinding<LoadingPresentation>();
export function bindLoadingPresentation(value: LoadingPresentation): () => void {
  return binding.bind(value);
}
export function showLoading(text: string): void {
  binding.require('Loading presentation missing').showLoading(text);
}
export function hideLoading(): void {
  binding.require('Loading presentation missing').hideLoading();
}
export function resetLoadingClock(): void {
  binding.require('Loading presentation missing').resetLoadingClock();
}
export function scheduleHideLoading(
  current: () => boolean,
  delay: number,
): ReturnType<typeof setTimeout> {
  return binding.require('Loading presentation missing').scheduleHideLoading(current, delay);
}
