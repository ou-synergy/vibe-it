/** Cursor configuration transformations. No filesystem mutation here. */
const events=['beforeSubmitPrompt','afterFileEdit','afterTabFileEdit'] as const;
function object(value:unknown):value is Record<string,unknown>{return !!value&&typeof value==='object'&&!Array.isArray(value);}
function parse(raw:string|undefined):Record<string,unknown>{
 const data:unknown=raw===undefined?{version:1,hooks:{}}:JSON.parse(raw);
 if(!object(data)||(data.version!==undefined&&data.version!==1))throw Error('Unsupported Cursor configuration');
 if(data.hooks!==undefined&&!object(data.hooks))throw Error('Invalid Cursor hooks');
 return data;
}
export function cursorConfig(raw:string|undefined,command:(event:string)=>string,remove=false):Record<string,unknown>{
 const data=parse(raw),hooks={...(data.hooks as Record<string,unknown>|undefined)};
 for(const event of events){
  const previous=hooks[event];
  if(previous!==undefined&&!Array.isArray(previous))throw Error('Invalid Cursor hook list: '+event);
  const cmd=command(event),list=(previous??[]) as unknown[];
  const owns=(item:unknown)=>object(item)&&Object.keys(item).length===1&&item.command===cmd;
  const changed=list.filter(item=>!owns(item));
  if(remove){if(changed.length!==list.length){if(changed.length)hooks[event]=changed;else delete hooks[event];}}
  else{
   // A user-modified hook with the same command is not owned. Do not duplicate it.
   if(changed.some(item=>object(item)&&item.command===cmd))throw Error('Existing Cursor hook was modified; inspect it before installing: '+event);
   hooks[event]=[...changed,{command:cmd}];
  }
 }
 return {...data,hooks};
}
