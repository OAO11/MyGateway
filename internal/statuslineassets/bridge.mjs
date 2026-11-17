// Preview uses the same renderer as Claude, with upstream's explicit preview context.
// It does not execute commands, fetch usage, or read live transcripts.
import {
 source_default, updateColorMap, initConfigPath, loadSettings, getConfigLoadError,
 getWidgetCatalog, getWidget, preRenderAllWidgets, calculateMaxWidthsFromPreRendered,
 renderStatusLine, countPowerlineStartCapSlots, getPowerlineThemes,
} from './dist/ccstatusline-3tcnryv5.js';
import {advanceGlobalSeparatorIndex,advanceGlobalPowerlineThemeIndex} from './dist/ccstatusline-rdsx5ab1.js';
let raw='';
for await (const part of process.stdin) {raw+=part;if(raw.length>2*1024*1024)throw Error('Preview input too large');}
const input=JSON.parse(raw);
initConfigPath(input.config);
const settings=await loadSettings();
if(getConfigLoadError())throw Error('Invalid statusline component configuration');
source_default.level=settings.colorLevel;
updateColorMap();
const catalog=getWidgetCatalog(settings).map(entry=>{
 const widget=getWidget(entry.type);
 return {...entry,color:widget?.getDefaultColor?.()??'white',supportsColors:widget?.supportsColors?.({type:entry.type})??false,supportsRawValue:widget?.supportsRawValue?.()??false};
});
const context={isPreview:true,terminalWidth:input.width??100,minimalist:settings.minimalistMode};
const rendered=preRenderAllWidgets(settings.lines,settings,context);
const widths=calculateMaxWidthsFromPreRendered(rendered,settings);
let globalSeparatorIndex=0,globalPowerlineThemeIndex=0,globalPowerlineStartCapIndex=0;
const lines=settings.lines.map((widgets,lineIndex)=>{
 const result=renderStatusLine(widgets,settings,{...context,lineIndex,globalSeparatorIndex,globalPowerlineThemeIndex,globalPowerlineStartCapIndex},rendered[lineIndex],widths);
 globalSeparatorIndex=advanceGlobalSeparatorIndex(globalSeparatorIndex,widgets,rendered[lineIndex]);
 if(settings.powerline.enabled && settings.powerline.continueThemeAcrossLines)globalPowerlineThemeIndex=advanceGlobalPowerlineThemeIndex(globalPowerlineThemeIndex,rendered[lineIndex]);
 if(settings.powerline.enabled)globalPowerlineStartCapIndex+=countPowerlineStartCapSlots(widgets,rendered[lineIndex]);
 return result;
});
console.log(JSON.stringify({lines,catalog,settings,themes:getPowerlineThemes()}));
