import { LegacyPageContent } from '../../app/legacy-page-content';

export function WorkbenchPage({ markup }: { markup: string }) {
  return <LegacyPageContent page="overview" markup={markup} />;
}
