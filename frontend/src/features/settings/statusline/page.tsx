import { LegacyPageContent } from '../../../app/legacy-page-content';
import { StatuslineSettings } from './editor';

export function StatuslinePage({ markup }: { markup: string }) {
  return (
    <>
      <LegacyPageContent page="statusline" markup={markup} />
      <StatuslineSettings />
    </>
  );
}
