import { LegacyPageContent } from '../../app/legacy-page-content';

export function SessionsPage({ markup }: { markup: string }) {
  return <LegacyPageContent page="sessions" markup={markup} />;
}
