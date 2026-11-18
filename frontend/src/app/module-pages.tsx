import type { ComponentType } from 'react';
import { ClientsPage } from '../features/clients/page';
import { LogsPage } from '../features/logs/page';
import { ModelsPage } from '../features/models/page';
import { ProvidersPage } from '../features/providers/page';
import { ScriptsPage } from '../features/scripts/page';
import { SessionsPage } from '../features/sessions/page';
import { SettingsPage } from '../features/settings/page';
import { StatuslinePage } from '../features/settings/statusline/page';
import { UsagePage } from '../features/usage/page';
import { WorkbenchPage } from '../features/workbench/page';

export const modulePages: Record<string, ComponentType<{ markup: string }>> = {
  overview: WorkbenchPage,
  providers: ProvidersPage,
  models: ModelsPage,
  clients: ClientsPage,
  sessions: SessionsPage,
  scripts: ScriptsPage,
  'global-logs': LogsPage,
  usage: UsagePage,
  settings: SettingsPage,
  statusline: StatuslinePage,
};
