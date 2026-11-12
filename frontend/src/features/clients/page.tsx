import { LegacyPageContent } from '../../app/legacy-page-content';

export function ClientsPage({ markup }: { markup: string }) {
  return <LegacyPageContent page="clients" markup={markup} />;
}
