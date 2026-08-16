import { withWorkspace } from '../db.js';
import * as core from '../settings.js';

/**
 * Settings live behind the services layer like everything else, so the dashboard and any
 * later adapter share one definition of what may be configured and how.
 *
 * Note what is *not* here: no `getSecret`. Nothing outside `packages/core` can read a
 * stored credential back out — the screen shows a masked preview and where the value
 * came from, and that's the whole surface.
 */

export function listSettings(workspace: string): Promise<core.SettingStatus[]> {
  return withWorkspace(workspace, () => core.listSettings());
}

export function setSetting(
  workspace: string,
  key: string,
  value: string,
  by = 'human',
): Promise<void> {
  if (!core.isSettingKey(key)) throw new Error(`Unknown setting "${key}"`);
  return withWorkspace(workspace, () => core.setSetting(key, value, by));
}

export function clearSetting(workspace: string, key: string): Promise<void> {
  if (!core.isSettingKey(key)) throw new Error(`Unknown setting "${key}"`);
  return withWorkspace(workspace, () => core.clearSetting(key));
}

export function settingsSecretConfigured(): boolean {
  return core.settingsSecretConfigured();
}

export { SettingsSecretMissing } from '../settings.js';
export type { SettingStatus, SettingKey } from '../settings.js';
