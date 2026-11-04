// Original official assets, packaged locally. Provenance: assets/clients/sources.json.
export {CLIENT_LABELS as clientNames} from '../core/client-registry.js';
const files={
 "claude": "claude.svg",
 "codex": "codex.png",
 "opencode": "opencode.png",
 "gemini": "gemini.png",
 "grok": "grok.jpg",
 "openclaw": "openclaw.svg",
 "pi": "pi.svg",
 "minimax": "minimax.ico",
 "kimi": "kimi.png",
 "deepseek": "deepseek.svg"
};
export function clientIcon(client){
 if(!Object.hasOwn(files,client))return '';
 const source=new URL('../../assets/clients/'+files[client],import.meta.url).href;
 return `<span class="cli-icon" data-cli-icon="${client}" aria-hidden="true"><img src="${source}" alt="" draggable="false"></span>`;
}
