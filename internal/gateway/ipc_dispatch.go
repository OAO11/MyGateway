package gateway

import (
	"context"
	"errors"
)

func (b *Backend) dispatchModule(ctx context.Context, method string, payload any, input M) (any, error) {
	switch method {
	case "profileArchive":
		return b.profileArchive(ctx, input)
	case "getStatusline", "previewStatusline", "saveStatusline", "restoreStatusline":
		return b.invokeStatusline(ctx, method, payload)
	case "routingPreset", "routeInfo", "testRoute", "previewClient", "checkClientUpdates", "installClient", "refreshClients", "restore", "setClient", "showClientErrorDetails", "sync", "uninstallClient", "updateAllClients", "updateClient":
		return b.invokeClients(ctx, method, payload, input)
	case "checkProviders", "deleteProvider", "deleteProviders", "discover", "exportProviders", "getProviderKey", "importProviders", "saveProvider", "saveProviderOrder":
		return b.invokeProviders(ctx, method, payload, input)
	case "scriptDelete", "scriptGet", "scriptImport", "scriptList", "scriptLogs", "scriptPause", "scriptRestart", "scriptSave":
		return b.invokeScripts(ctx, method, payload, input)
	case "copySession", "deleteSessions", "refreshSessions", "sessionTranscript", "sessions":
		return b.invokeSessions(ctx, method, payload, input)
	case "checkAppUpdate", "dismissAppUpdate", "installAppUpdate", "saveAppUpdateSettings", "saveGatewayPort", "saveMenuOrder", "saveTheme", "saveNetworkSettings", "setAutostart":
		return b.invokeSettings(ctx, method, payload, input)
	case "browseFiles", "chooseFile", "chooseFileDirectory", "confirmAction", "importLegacyData", "openData", "scriptOpenDirectory", "snapshot", "toggleGateway":
		return b.invokeSystem(ctx, method, payload, input)
	case "exportUsage", "deleteGlobalLogs", "usageQuery":
		return b.invokeUsage(ctx, method, payload, input)
	default:
		return nil, errors.New("未知操作：" + method)
	}
}
