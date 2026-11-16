import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import test from 'node:test';
import {themedColor,themeDeclarationValue} from '../theme-colors.ts';
import {oklchToRgb} from '../src/core/theme-color-math.ts';
import {DEFAULT_THEME,THEME_PRESETS,normalizeTheme} from '../src/core/theme.ts';

const cssDir=new URL('../src/renderer/',import.meta.url);
const stylesheets=readdirSync(cssDir).filter(name=>name.endsWith('.css')).map(name=>readFileSync(new URL(name,cssDir),'utf8')).join('\n');
const expand=hex=>{let h=hex.slice(1).toLowerCase();if(h.length<6)h=[...h].map(c=>c+c).join('');return h;};

test('the default theme renders every rewritten colour exactly as before',()=>{
 const colours=new Set(stylesheets.match(/#[0-9a-fA-F]{3,8}(?![0-9a-zA-Z_-])/g));
 let rewritten=0;
 for(const hex of colours){
  const value=themedColor(hex);if(!value)continue;rewritten++;
  const [,l,c,h]=value.match(/^oklch\(([\d.]+) calc\(([\d.]+) \* var\(--theme-sat,1\)\) calc\(([\d.]+) \+ var\(--theme-hue,0\)\)/).map(Number);
  const rgb=oklchToRgb({l,c,h}).map(v=>Math.round(v*255));
  const original=[0,2,4].map(i=>parseInt(expand(hex).slice(i,i+2),16));
  assert.ok(rgb.every((v,i)=>Math.abs(v-original[i])<=1),`${hex} would render as rgb(${rgb})`);
 }
 assert.ok(rewritten>1000,'the brand colours are themed');
});

test('greys and status colours never follow the theme',()=>{
 for(const hex of ['#ffffff','#888888','#13a475','#16803d','#e76d7b','#b71c2f','#cc8252','#e7a008','#9678e0'])assert.equal(themedColor(hex),null,hex);
});

test('SVG artwork is swappable at runtime while gradient references are untouched',()=>{
 assert.equal(themeDeclarationValue("url('/assets/ui/dialog-waves.svg') right top/cover"),"var(--asset-dialog-waves, url('/assets/ui/dialog-waves.svg')) right top/cover");
 assert.equal(themeDeclarationValue("url('#overview-grid-fill')"),"url('#overview-grid-fill')");
 assert.equal(themeDeclarationValue("url('/assets/ui/delete-art.png') center"),"url('/assets/ui/delete-art.png') center");
});

test('saved themes are validated before they are applied',()=>{
 assert.deepEqual(normalizeTheme(null),DEFAULT_THEME);
 assert.deepEqual(normalizeTheme({preset:'unknown'}),DEFAULT_THEME);
 assert.deepEqual(normalizeTheme({preset:'custom',hue:-30,saturation:400}),{preset:'custom',hue:330,saturation:140});
 const emerald=THEME_PRESETS.find(item=>item.id==='emerald');
 assert.deepEqual(normalizeTheme({preset:'emerald',hue:1,saturation:1}),{preset:'emerald',hue:emerald.hue,saturation:emerald.saturation});
 assert.equal(THEME_PRESETS[0].id,'blue');assert.equal(THEME_PRESETS[0].saturation,100);
});
