import { LegacyPageContent } from '../../app/legacy-page-content';

export function LogsPage({ markup }: { markup: string }) {
  return <LegacyPageContent page="global-logs" markup={markup} />;
}
