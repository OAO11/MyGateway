import { LegacyPageContent } from '../../app/legacy-page-content';

export function SettingsPage({ markup }: { markup: string }) {
  return <LegacyPageContent page="settings" markup={markup} />;
}
