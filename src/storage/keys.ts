/** All storage keys in one place, with the area they live in. */
export const KEYS = {
  /** local */ settings: 'settings',
  /** local */ vaultBlob: 'vault.blob',
  /** session */ vaultUnlocked: 'vault.unlocked',
  /** session */ activeRuns: 'runs.active',
  /** local */ recentRuns: 'runs.recent',
  /** session */ logs: 'logs',
  /** local */ itemStatus: 'items.status',
  /** session */ probeTabs: 'probes.tabs',
  /** session */ drops: 'drops.active',
  /** local */ health: 'health',
  /** local */ healthActive: 'health.active',
} as const;
