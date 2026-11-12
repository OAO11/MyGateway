import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { modulePages } from './module-pages';
import { Navigation } from './navigation';
import { FeatureFrame } from './feature-frame';

function FeatureHost({ page, markup }: { page: string; markup: string }) {
  const Page = modulePages[page] ?? modulePages.overview;
  return (
    <FeatureFrame page={page}>
      <Page markup={markup} />
    </FeatureFrame>
  );
}

export interface ModuleState {
  activePage: string;
  providerCount: number;
  menuOrder: unknown;
  pageMarkup?: string;
}

export interface ReactModules {
  update(state: ModuleState): void;
  unmount(): void;
}

export function mountReactModules(
  initialState: ModuleState,
  onNavigate: (page: string) => void,
): ReactModules {
  const navigationElement = document.getElementById('react-navigation');
  const pageElement = document.getElementById('react-page-root');
  if (!navigationElement || !pageElement) {
    throw new Error('React application mount point is missing');
  }

  const navigationRoot: Root = createRoot(navigationElement);
  const pageRoot: Root = createRoot(pageElement);
  let pageMarkup = initialState.pageMarkup ?? '';
  const render = (state: ModuleState) => {
    if (state.pageMarkup !== undefined) pageMarkup = state.pageMarkup;
    navigationRoot.render(
      <Navigation {...state} onNavigate={onNavigate} />,
    );
    pageRoot.render(<FeatureHost page={state.activePage} markup={pageMarkup} />);
  };

  flushSync(() => render(initialState));

  return {
    update(state) {
      flushSync(() => render(state));
    },
    unmount() {
      navigationRoot.unmount();
      pageRoot.unmount();
    },
  };
}
