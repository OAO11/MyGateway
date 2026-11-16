// Colour maths shared by the build step (frontend/theme-colors.ts) and the runtime theme.
// Themes work in OKLCH so a colour keeps its perceived lightness when its hue changes:
// rotating HSL hue turned the dark brand blue into a glaring green that white text
// could not be read on.
export type Oklch = {l:number;c:number;h:number;alpha:number};
const BRAND_HUE_MIN=198,BRAND_HUE_MAX=242;

function channels(hex:string){
 let h=hex.replace('#','').toLowerCase();
 if(h.length===3||h.length===4)h=[...h].map(c=>c+c).join('');
 if(!/^([0-9a-f]{6}|[0-9a-f]{8})$/.test(h))return null;
 return {rgb:[0,2,4].map(i=>parseInt(h.slice(i,i+2),16)/255),alpha:h.length===8?parseInt(h.slice(6),16)/255:1};
}
export function hslHue([r,g,b]:number[]){
 const max=Math.max(r,g,b),delta=max-Math.min(r,g,b);
 if(delta<0.012)return null;
 const hue=max===r?((g-b)/delta)%6:max===g?(b-r)/delta+2:(r-g)/delta+4;
 return (hue*60+360)%360;
}
const toLinear=(v:number)=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4;
const fromLinear=(v:number)=>v<=0.0031308?12.92*v:1.055*v**(1/2.4)-0.055;
export function rgbToOklch([r,g,b]:number[],alpha=1):Oklch{
 const [lr,lg,lb]=[r,g,b].map(toLinear);
 const l=Math.cbrt(0.4122214708*lr+0.5363325363*lg+0.0514459929*lb),m=Math.cbrt(0.2119034982*lr+0.6806995451*lg+0.1073969566*lb),s=Math.cbrt(0.0883024619*lr+0.2817188376*lg+0.6299787005*lb);
 const L=0.2104542553*l+0.793617785*m-0.0040720468*s,A=1.9779984951*l-2.428592205*m+0.4505937099*s,B=0.0259040371*l+0.7827717662*m-0.808675766*s;
 return {l:L,c:Math.hypot(A,B),h:(Math.atan2(B,A)*180/Math.PI+360)%360,alpha};
}
function oklchToLinear({l,c,h}:{l:number;c:number;h:number}){
 const a=c*Math.cos(h*Math.PI/180),b=c*Math.sin(h*Math.PI/180);
 const L=(l+0.3963377774*a+0.2158037573*b)**3,M=(l-0.1055613458*a-0.0638541728*b)**3,S=(l-0.0894841775*a-1.291485548*b)**3;
 return [4.0767416621*L-3.3077115913*M+0.2309699292*S,-1.2684380046*L+2.6097574011*M-0.3413193965*S,-0.0041960863*L-0.7034186147*M+1.707614701*S];
}
// Reduce chroma until the colour fits sRGB, which keeps its hue and lightness intact.
export function oklchToRgb(color:{l:number;c:number;h:number}){
 let c=color.c,rgb=oklchToLinear(color);
 for(let i=0;i<24&&rgb.some(v=>v<-0.0005||v>1.0005);i++){c*=0.94;rgb=oklchToLinear({...color,c});}
 return rgb.map(v=>fromLinear(Math.min(1,Math.max(0,v))));
}
// A brand colour is a shade of the interface blue. Greys and status colours return null.
export function brandColor(hex:string):Oklch|null{
 const parsed=channels(hex);if(!parsed)return null;
 const hue=hslHue(parsed.rgb);
 if(hue===null||hue<BRAND_HUE_MIN||hue>BRAND_HUE_MAX)return null;
 return rgbToOklch(parsed.rgb,parsed.alpha);
}
export function hexToOklch(hex:string){const parsed=channels(hex);return parsed?rgbToOklch(parsed.rgb,parsed.alpha):null;}
const byte=(v:number)=>Math.round(v*255).toString(16).padStart(2,'0');
export function shiftHex(hex:string,hueShift:number,saturation:number){
 const color=brandColor(hex);if(!color)return hex;
 const rgb=oklchToRgb({l:color.l,c:color.c*saturation,h:color.h+hueShift});
 return '#'+rgb.map(byte).join('')+(color.alpha<1?byte(color.alpha):'');
}
export const HEX_COLOR=/#[0-9a-fA-F]{3,8}(?![0-9a-zA-Z_-])/g;
