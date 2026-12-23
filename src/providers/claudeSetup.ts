/** Modify only exact groups owned by this installation. Preserve user settings. */
export function claudeConfig(raw:string|undefined,command:(event:string)=>string,windows:boolean,remove=false):Record<string,unknown>{
 const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
 const data:unknown=raw===undefined?{}:JSON.parse(raw);
 if(!object(data)||data.hooks!==undefined&&!object(data.hooks))throw Error('Invalid Claude settings');
 const hooks={...(data.hooks as Record<string,unknown>|undefined)};
 for(const event of ['UserPromptSubmit','PreToolUse','PostToolUse','PostToolUseFailure']){
  const existing=hooks[event];if(existing!==undefined&&!Array.isArray(existing))throw Error('Invalid Claude hook group: '+event);
  const cmd=command(event), own={...(event!=='UserPromptSubmit'?{matcher:'Write|Edit|MultiEdit'}:{}),hooks:[{type:'command',...(windows?{shell:'powershell'}:{}),command:cmd,timeout:5}]};
  const list=(existing??[]) as unknown[];
  const exact=(item:unknown)=>JSON.stringify(item)===JSON.stringify(own);
  const remaining=list.filter(item=>!exact(item));
  if(remaining.some(item=>object(item)&&Array.isArray(item.hooks)&&item.hooks.some(h=>object(h)&&h.command===cmd)))throw Error('Existing Claude hook was modified; review it first.');
  if(!remove)remaining.push(own);
  if(remaining.length)hooks[event]=remaining;else delete hooks[event];
 }
 return {...data,hooks};
}
