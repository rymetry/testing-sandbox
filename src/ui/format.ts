const KB = 1024;

export function summarize(values: Record<string, string | boolean>): string {
  return Object.entries(values)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(', ');
}

export function formatSize(bytes: number): string {
  // KB に丸めると 1024 になる値は "1024 KB" ではなく MB で表示する。
  if (Math.round(bytes / KB) >= KB) return `${(bytes / KB / KB).toFixed(1)} MB`;
  if (bytes >= KB) return `${Math.round(bytes / KB)} KB`;
  return `${bytes} B`;
}
