export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatElapsedSeconds(milliseconds: number): string {
  return (milliseconds / 1000).toFixed(1) + ' s';
}

export function formatMetres(metres: number): string {
  // Preserve positive zero when a small negative coordinate rounds to zero.
  return Number(metres.toFixed(3)).toFixed(3);
}

export function formatNumericInput(value: number): string {
  return String(Number(value.toFixed(4)));
}
