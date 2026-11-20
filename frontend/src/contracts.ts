import type {StatuslineView} from './features/settings/statusline/model.ts';
export type ClientId = 'codex' | 'claude' | 'opencode' | 'pi';
export type Protocol = 'responses' | 'messages' | 'chat';
export interface Model {
 id:string; keyId?:string; listed:boolean; displayName:string; requestModel:string;
 reasoningLevels:string[]; reasoningDefault:string; inputModalities:string[];
 contextWindow:number; maxInput:number; maxOutput:number; context1m:boolean;
 opencodeProtocol:Protocol; clients:string[]; settingsManual?:boolean;
 metadataSource?:string; metadataVendor?:string; defaultProfile?:string;
 limitSources?:Record<string,string>; upstreamLimitFields?:Record<string,string>;
 capabilitySource?:string; missing?:boolean; pinned?:boolean; catalogSeen?:boolean; officialModelId?:string;
}
export interface Provider {id:string;name:string;baseUrl:string;kind:string;protocols:Protocol[];authMode:string;enabled:boolean;models:Model[];hasKey:boolean;keyCount:number;keyRefs?:{id:string;label:string;legacy?:boolean}[];lastDiscovery?:string;createdAt:string}
export interface NetworkSettings {mode:'system'|'manual'|'direct';proxyUrl:string}
export interface AppUpdateStatus {packageKind?:"program"|"setup";currentVersion:string;latestVersion:string;status:string;available:boolean;showNotice:boolean;supported:boolean;checkedAt:string;publishedAt:string;error:string;downloaded:number;total:number;progress:number;retrying?:boolean;attempt?:number;maxAttempts?:number;hasToken?:boolean}
export interface ClientRouting {mode:'direct'|'aggregate'|'providers';activeProviderId:string;providerIds:string[];modelIds:string[];defaultModel:string}
export interface ClientStatus {installed?:boolean;version?:string;path?:string;status?:string;error?:string;reason?:string;canUpdate?:boolean;currentVersion?:string;latestVersion?:string;method?:string;remainingPath?:string}
export interface Session {key:string;client:ClientId;id:string;directory:string;directoryKey:string;title:string;updatedAt:string;createdAt?:string;model?:string;source?:string;file?:string;resumable?:boolean}
export interface SessionEntry {id:string;kind:'message'|'tool'|'result'|'event';role?:string;time?:string;text?:string;name?:string;callId?:string;input?:string;output?:string;status?:string;phase?:string;truncated?:boolean}
export interface SessionTranscript {session:Session;entries:SessionEntry[];nextCursor:string;hasMore:boolean;warnings:string[]}
export interface SessionDeletionResult {cancelled?:boolean;deleted?:number;removed?:{client:ClientId;id:string}[];partial?:boolean;errors?:string[];warnings?:string[]}
export interface SessionData {sessions:Session[];groups:{key:string;directory:string;count:number;updatedAt:string}[];warnings:string[];sources?:unknown[];loading?:boolean;deleting?:boolean;error?:string;scannedAt?:string;truncated?:boolean;unknownCount?:number}
export interface UsageStatus {totalRequests?:number;savedThisRun?:number;error?:string;failedWrites?:number;saved?:number;pending?:number}
export interface PromptState {id:string;kind:'delete'|'confirm'|'info'|'file'|'trust'|'install'|'update'|'uninstall'|'config';phase:'ready'|'preparing'|'validating'|'deleting'|'cleaning'|'updating'|'installing'|'uninstalling';title:string;text:string;warning?:string;confirmLabel?:string;detailsLabel?:string;details?:string[];count?:number;error?:string;progress?:string;file?:{mode:'open'|'save';extensions:string[];directory:string;defaultName:string}}
export interface PromptAnswer {id:string;presented?:boolean;confirmed?:boolean;value?:unknown}
export type GatewayMethod = 'profileArchive'|'exportUsage'|'routingPreset'|'previewClient'|'testRoute'|'routeInfo'|'getStatusline'|'previewStatusline'|'saveStatusline'|'restoreStatusline'|'saveTheme'|'getProviderKey'|'confirmAction'|'browseFiles'|'snapshot'|'usageQuery'|'deleteGlobalLogs'|'chooseFileDirectory'|'chooseFile'|'scriptList'|'scriptOpenDirectory'|'scriptGet'|'scriptLogs'|'scriptImport'|'scriptSave'|'scriptDelete'|'scriptPause'|'scriptRestart'|'checkProviders'|'saveMenuOrder'|'saveGatewayPort'|'saveNetworkSettings'|'saveAppUpdateSettings'|'checkAppUpdate'|'dismissAppUpdate'|'installAppUpdate'|'saveProvider'|'saveProviderOrder'|'deleteProvider'|'deleteProviders'|'discover'|'setClient'|'sync'|'restore'|'sessions'|'sessionTranscript'|'refreshSessions'|'deleteSessions'|'copySession'|'toggleGateway'|'setAutostart'|'openData'|'refreshClients'|'showClientErrorDetails'|'checkClientUpdates'|'installClient'|'uninstallClient'|'updateClient'|'updateAllClients'|'importProviders'|'exportProviders'|'importLegacyData';
export interface FileListing {directory:string;parent:string;entries:{name:string;path:string;directory:boolean;size?:number}[];total:number;offset:number;hasMore:boolean;items?:unknown[];extensions?:string[];roots?:{name:string;path:string}[]}
export interface OperationResult {client?:string;cancelled?:boolean;message?:string;saved?:boolean;started?:boolean;count?:number;port?:number;version?:string;remainingPath?:string;updated?:number;failed?:number;checked?:number;newClients?:string[];autoSync?:{client:string;status:string;error?:string;message?:string;requiresRestart?:boolean}[]}
export interface AppSnapshot {routingPresetNames?:string[];theme?:{preset:string;hue:number;saturation:number};clientCheck?:{running:boolean;message:string;failed:boolean;checkedAt:string};network:NetworkSettings;appUpdates:{hasToken:boolean};appUpdate:AppUpdateStatus;providers:Provider[];clients:Record<ClientId,ClientRouting>;syncStatus:Record<string,{dirty?:boolean;lastError?:string;time?:string}>;menuOrder:string[];runtime:RuntimeStatus;clientsDetected:Record<string,ClientStatus>;clientUpdates:Record<string,ClientStatus>;clientOperations:Record<string,ClientStatus>;clientInstallations:Record<string,ClientInstallation>;clientUpdateBatch:{running?:boolean;targets?:string[];completed?:number;total?:number;currentClient?:string;error?:string;results?:OperationResult[]};paths:Record<string,string>;backups:{client:string;time:string;files:string[];pending?:boolean}[];providerChecks?:Record<string,ProviderCheck>;sessionStatus?:Pick<SessionData,'loading'|'deleting'|'error'|'scannedAt'>;port:number;launchAtLogin:boolean}
export interface ProviderCheck {id:string;providerId?:string;status:string;error?:string;latencyMs?:number;httpStatus?:number;checkedAt?:string}
export interface ClientInstallation {canInstall?:boolean;canUninstall?:boolean;channel?:string;directory?:string;packageDirectory?:string;reason?:string}
export interface ScriptInstance {providerId:string;provider:string;scriptId:string;scriptName:string;runId:string;status:string;error:string;startedAt:number;port:number}
export interface ScriptLogStatus {error:string;failed:number;dropped:number}
export interface ScriptRecord {id:string;name:string;code:string;enabled:boolean;providerIds:string[];maxRetries:number;baseDelayMs:number;maxDelayMs:number;createdAt:string;updatedAt:string;managedFile:string;managedPath:string;storageStatus:string;storageError:string;approved:boolean;bytes:number}
export interface ScriptLogRow {seq:number;time:number;runId:string;scriptId:string;scriptName:string;providerId:string;provider:string;level:string;message:string}
export interface ScriptLogResult {rows:ScriptLogRow[];total:number;page:number;pageSize:number;pages:number;snapshot:number}
export interface ScriptsResult {scripts:ScriptRecord[];instances:ScriptInstance[];paused:string[];logs:ScriptLogStatus;storage:{directory:string;warnings:string[];migrationError?:string}}
export interface RuntimeStatus {
 running:boolean;lastError:string;port:number;startupReadyMs:number;tray:boolean;encryption:string;dataDir:string;requestCount:number;
 usage:UsageStatus;autoSync:{running?:boolean;currentClient?:ClientId;results?:OperationResult[]};
 scripts:{instances:ScriptInstance[];paused:string[];logs:ScriptLogStatus};
 storage:{mode:string;scriptDir:string;profileDir:string;sessionDir:string;tempDir:string;logsDir:string;crashesDir:string;migration:{status:string;source?:string;destination?:string;message?:string}};
}
export interface UsageRow {
 id?:string;startedAt?:number;client?:ClientId;providerId:string;provider:string;model?:string;endpoint?:string;status?:number;outcome?:string;providerName?:string;keyId?:string;keyLabel?:string;clientModel?:string;upstreamModel?:string;upstreamRequestId?:string;requestSource?:string;coverageReason?:string;
 inputTokens:number|null;outputTokens:number|null;newInputTokens?:number|null;totalTokens:number|null;cacheReadTokens:number|null;cacheWriteTokens?:number|null;reasoningTokens?:number|null;
 durationMs?:number|null;firstTokenMs?:number|null;tokensPerSecond?:number|null;streaming?:number;reasoningEffort?:string|null;errorMessage?:string|null;usageState?:string;usageNote?:string|null;
 requestedReasoningEffort?:string|null;reportedReasoningEffort?:string|null;
 routeId?:string|null;reportedModel?:string|null;
 requests?:number;successes?:number;errors?:number;lastAt?:number;avgDurationMs?:number|null;avgFirstTokenMs?:number|null;
}
export interface UsageResult {
 rows:UsageRow[];summary:Record<string,number|null>;chart:{label:string;requests:number;tokens:number|null;knownUsage:number}[];bucket:string;
 counts:{requests:number;providers:number;models:number};totalRows:number;page:number;pageSize:number;pageCount:number;snapshot:number;
 options:{providers:{id:string;name:string}[];models:string[];statuses:number[]};history:{total:number;first:number|null;retention:string};refreshedAt:string;
}
export interface SpecializedResults {
 routeInfo:{provider:string;keyLabel:string;model:string;protocol:string;last?:{startedAt:number;status:number;outcome:string}|null};testRoute:{ok:boolean;status:number;requestId:string};previewClient:{changes:{file:string;field:string;kind:'add'|'update'|'remove';before:string;after:string}[]};profileArchive:{message?:string;cancelled?:boolean};exportUsage:{count:number;cancelled?:boolean};
 saveGatewayPort:{port:number;running:boolean;autoSync:NonNullable<OperationResult['autoSync']>};
 getStatusline:StatuslineView;previewStatusline:StatuslineView;saveStatusline:StatuslineView;restoreStatusline:StatuslineView;
 getProviderKey:{key:string};snapshot:AppSnapshot;checkProviders:ProviderCheck[];sessions:SessionData;deleteSessions:SessionDeletionResult;sessionTranscript:SessionTranscript;browseFiles:FileListing;
 chooseFileDirectory:{cancelled:boolean;directory?:string};chooseFile:{cancelled:boolean;path?:string;directory?:string};usageQuery:UsageResult;
 scriptList:ScriptsResult;scriptGet:ScriptRecord;scriptLogs:ScriptLogResult;
 discover:{models:Model[];catalogKeys:NonNullable<Provider['keyRefs']>;lastDiscovery:string;warning?:string};checkClientUpdates:Record<string,ClientStatus>;
}
export type MethodResult<K extends GatewayMethod> = K extends keyof SpecializedResults ? SpecializedResults[K] : OperationResult;
export interface GatewayAPI {
 invoke<K extends GatewayMethod>(method:K,payload?:unknown):Promise<MethodResult<K>>;
 promptState():Promise<PromptState|null>;
 answerPrompt(answer:PromptAnswer):Promise<void>;
 onPrompt(callback:(state:PromptState|null)=>void):()=>void;
 onChange(callback:()=>void):()=>void;
}
declare global {interface Window {gateway:GatewayAPI}}
