export function renderClientModelList(entries, esc) {
 return entries.map(({provider, models}) =>
  `<div class="client-provider-models"><span class="client-provider-name">${esc(provider.name)}</span><ul class="client-provider-model-names" aria-label="${esc(provider.name)}的已配置模型">${[...models].map(name => `<li class="client-model-chip">${esc(name)}</li>`).join('')}</ul></div>`
 ).join('');
}
