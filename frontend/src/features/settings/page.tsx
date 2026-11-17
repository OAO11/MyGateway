import { LegacyPageContent } from '../../app/legacy-page-content';
import { StatuslineSettings } from './statusline/editor';

export function SettingsPage({ markup }: { markup: string }) {
 const [heading,body]=markup.split('<!--client-statusline-->');
 return <><LegacyPageContent page="settings-heading" markup={heading}/><StatuslineSettings/><LegacyPageContent page="settings" markup={body??''}/></>;
}
