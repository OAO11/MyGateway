import {Call, Events} from '@wailsio/runtime';
import type {GatewayAPI, GatewayMethod, MethodResult, PromptAnswer, PromptState} from './contracts.ts';
const gateway: GatewayAPI = {
 invoke: <K extends GatewayMethod>(method:K, payload?:unknown):Promise<MethodResult<K>> => Call.ByName('mygateway/internal/desktop.Service.Invoke',method,payload ?? null),
 promptState: ():Promise<PromptState|null> => Call.ByName('mygateway/internal/desktop.Service.PromptState'),
 answerPrompt: (answer:PromptAnswer):Promise<void> => Call.ByName('mygateway/internal/desktop.Service.AnswerPrompt',answer),
 onPrompt: callback => Events.On('gateway:prompt',event=>callback(event.data as PromptState|null)),
 onChange: callback => Events.On('gateway:changed',()=>callback()),
};
export const gatewayAPI = Object.freeze(gateway);
