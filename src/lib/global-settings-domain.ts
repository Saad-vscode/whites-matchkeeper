export type SettingValue = boolean | string | number | null;
export function resolveGlobalDefault<T extends SettingValue>(configuration: Record<string, SettingValue>, key: string, fallback: T): T {
  return (configuration[key] ?? fallback) as T;
}
