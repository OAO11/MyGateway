type Ref = {id:string;label:string};

// Use public key identities for grouping; labels may be edited at any time.
export function catalogGroups<T>(refs:readonly Ref[], rows:T[], owner:(row:T)=>string, includeEmpty=false) {
 const groups=new Map<string,{id:string;label:string;rows:T[]}>();
 refs.forEach((ref,i)=>groups.set(ref.id,{id:ref.id,label:ref.label||`Key ${i+1}`,rows:[]}));
 for(const row of rows){
  const id=owner(row)||'';
  if(!groups.has(id))groups.set(id,{id,label:id?'未识别渠道':'手动 / 旧版未分组',rows:[]});
  groups.get(id).rows.push(row);
 }
 return [...groups.values()].filter(group=>includeEmpty||group.rows.length);
}
