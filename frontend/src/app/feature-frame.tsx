import type { ReactNode } from 'react';

const pageClasses: Record<string, string> = {
  sessions: 'sessions-page',
  usage: 'usage-page',
  'global-logs': 'global-log-page',
  scripts: 'scripts-page',
};

export function FeatureFrame({
  page,
  children,
}: {
  page: string;
  children?: ReactNode;
}) {
  return (
    <main
      id="content"
      data-page={page}
      className={pageClasses[page] ?? ''}
      aria-live="off"
    >
      {children}
    </main>
  );
}
