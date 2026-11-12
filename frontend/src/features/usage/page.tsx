import { LegacyPageContent } from '../../app/legacy-page-content';

export function UsagePage({ markup }: { markup: string }) {
  return <LegacyPageContent page="usage" markup={markup} />;
}
