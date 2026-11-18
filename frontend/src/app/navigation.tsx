import {
  Activity,
  BarChart3,
  Code2,
  History,
  Layers3,
  Plug,
  SlidersHorizontal,
  Server,
  Terminal,
  type LucideIcon,
} from 'lucide-react';
import { Button } from '../components/ui/button';
import { MENU_ITEMS, normalizeMenuOrder } from '../core/preferences';

const menuIcons: Record<string, LucideIcon> = {
  overview: Activity,
  providers: Server,
  models: Layers3,
  clients: Plug,
  sessions: History,
  scripts: Code2,
  'global-logs': History,
  usage: BarChart3,
  settings: SlidersHorizontal,
  statusline: Terminal,
};

export function Navigation({
  activePage,
  providerCount,
  menuOrder,
  onNavigate,
}: {
  activePage: string;
  providerCount: number;
  menuOrder: unknown;
  onNavigate: (page: string) => void;
}) {
  const items = new Map(MENU_ITEMS.map((item) => [item.id, item]));
  const orderedItems = normalizeMenuOrder(menuOrder)
    .map((id) => items.get(id))
    .filter((item): item is (typeof MENU_ITEMS)[number] => Boolean(item));

  return (
    <>
      {orderedItems.map(({ id, label }) => {
        const Icon = menuIcons[id];
        const active = id === activePage;
        return (
          <Button
            key={id}
            type="button"
            variant="navigation"
            className={active ? 'active' : undefined}
            data-page={id}
            aria-current={active ? 'page' : undefined}
            onClick={() => onNavigate(id)}
          >
            <Icon aria-hidden="true" />
            {label}
            {id === 'providers' && (
              <span id="nav-count" className="nav-count">
                {providerCount}
              </span>
            )}
          </Button>
        );
      })}
    </>
  );
}
