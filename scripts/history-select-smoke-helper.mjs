// Exercise the control a user sees, while retaining the native value as the assertion.
export async function chooseHistorySelect(page,id,value){
 const trigger=page.locator('#'+id+'-trigger');
 await trigger.click();
 const menu=page.locator('#'+id+'-menu');
 const option=menu.locator('[role="option"]');
 const index=await menu.locator('[role="option"]').evaluateAll((items,value)=>items.findIndex(item=>item.dataset.value===String(value)),value);
 if(index<0)throw new Error('No option '+value+' in '+id);
 await option.nth(index).click();
 await page.waitForFunction(({id,value})=>document.getElementById(id)?.value===String(value),{id,value});
}
