import { LegacyPageContent } from '../../app/legacy-page-content';

export function ScriptsPage({ markup }: { markup: string }) {
  return <LegacyPageContent page="scripts" markup={markup} />;
}
