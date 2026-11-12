import { LegacyPageContent } from '../../app/legacy-page-content';

export function ProvidersPage({ markup }: { markup: string }) {
  return <LegacyPageContent page="providers" markup={markup} />;
}
