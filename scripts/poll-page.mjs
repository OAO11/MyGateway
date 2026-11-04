// Poll asynchronous IPC explicitly; this Playwright build treats a returned Promise as truthy.
export async function pollPage(page,predicate,arg,options={}){
 const timeout=options.timeout??30000,start=Date.now();
 do{const result=await page.evaluate(predicate,arg);if(result)return result;await page.waitForTimeout(50);}while(Date.now()-start<timeout);
 throw new Error('Asynchronous page condition did not settle within '+timeout+'ms');
}
