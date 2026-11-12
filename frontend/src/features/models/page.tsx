import { LegacyPageContent } from '../../app/legacy-page-content';

export function ModelsPage({ markup }: { markup: string }) {
  return <LegacyPageContent page="models" markup={markup} />;
}
