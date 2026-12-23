/**
 * Settings' sections, and where every ?tab= name lands. The names from before the sections were combined
 * still work: each opens the section its settings moved to, at the right card. They're also how links
 * point at one card (`/settings?tab=whatsnew`).
 */
export type SettingsTab = 'general' | 'privacy' | 'iphone' | 'notifications' | 'trading212' | 'data' | 'about' | 'guide';

export const SETTINGS_TABS: { key: SettingsTab; label: string; icon: string; hint: string }[] = [
  { key: 'general', label: 'General', icon: 'settings', hint: 'Your name, how Coil looks, and how paydays count' },
  { key: 'privacy', label: 'Privacy', icon: 'lock', hint: 'A passcode, and hiding amounts' },
  { key: 'iphone', label: 'iPhone', icon: 'phone', hint: 'Open Coil on your phone, and send payments from it as they happen' },
  { key: 'notifications', label: 'Notifications', icon: 'bell', hint: 'Bills, payday, your week and budgets' },
  { key: 'trading212', label: 'Trading 212', icon: 'trending-up', hint: 'Syncing your investments' },
  { key: 'data', label: 'Data', icon: 'archive', hint: 'Health checks, backups, export and demo data' },
  { key: 'about', label: 'About & updates', icon: 'info', hint: 'Your version, and what changed in each one' },
  { key: 'guide', label: 'Guide', icon: 'book', hint: 'How to set Coil up and use every page' },
];

/** Names for one card: the section it's in, and the card to scroll to unless it's the first. */
export const SETTINGS_CARDS: Record<string, { tab: SettingsTab; card?: string }> = {
  profile: { tab: 'general' },
  appearance: { tab: 'general', card: 'appearance' },
  display: { tab: 'general', card: 'display' },
  budgeting: { tab: 'general', card: 'budgeting' },
  lock: { tab: 'privacy' },
  devices: { tab: 'iphone' },
  applepay: { tab: 'iphone', card: 'capture' },
  whatsnew: { tab: 'about', card: 'whatsnew' },
};

/** Where a ?tab= value goes; anything unknown opens General. */
export function settingsPlace(raw: string | null): { tab: SettingsTab; card?: string } {
  const own = SETTINGS_TABS.find((t) => t.key === raw);
  if (own) return { tab: own.key };
  return raw && Object.hasOwn(SETTINGS_CARDS, raw) ? SETTINGS_CARDS[raw] : { tab: 'general' };
}
