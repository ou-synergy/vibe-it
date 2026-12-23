import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {verifiedClaudeCheckpoints,VerifiedCheckpoint} from './claudeCheckpoints';
import {AgentEvent, validAgentEvent, matchAgentEvents, normalizeFileTools, AgentTrace} from './eventCore';

import {ProviderId,providers,providerIds} from '../providers/registry';
import {configureCline,removeCline} from '../providers/clineSetup';
import {claudeConfig} from '../providers/claudeSetup';
import {cursorConfig} from '../providers/cursorSetup';
import {adapterFor} from '../providers/adapters';
export type AgentProvider = ProviderId;
const MARK = 'vibeit-owned-agent-capture-v1';
const IGNORED_EVENT_LINES = 350;
const PREVIOUS_RUNNER_SHA256='dacb4f6395f9628cbf3dc7e3c8bd3f0f99541e652ddcc00198386ec880d985a2';
const ORIGINAL_RUNNER_SHA256='de74a4d355b80626030c9ffb734ce62d5920ecb8d4293bd8b12c37b2048799ce';

export class AgentCaptureService {
  private root?: string;
  private eventFile?: string;
  private runner?: string;
  private readonly readerConsumed = new Set<string>();
  private eventCache?:{key:string;events:AgentEvent[]};
  private consumedWrite:Promise<void>=Promise.resolve();
  /** Track only files first created by Vibe-It; never delete a user-owned config
   * simply because removing our hook leaves no hook groups. */
  private readonly createdTargetsKey='vibeit.createdAgentHookConfigs.v1';
  private async rememberCreatedTarget(target:string):Promise<void> {
    const saved=this.context.workspaceState.get<string[]>(this.createdTargetsKey,[]);
    if(!saved.includes(target)){
      await this.context.workspaceState.update(this.createdTargetsKey,[...saved,target].slice(-32));
    }
  }
  private async unmarkCreatedTarget(target:string):Promise<void> {
    const saved=this.context.workspaceState.get<string[]>(this.createdTargetsKey,[]);
    if(saved.includes(target))await this.context.workspaceState.update(this.createdTargetsKey,saved.filter(x=>x!==target));
  }
  private createdTarget(target:string):boolean {
    return this.context.workspaceState.get<string[]>(this.createdTargetsKey,[]).includes(target);
  }
  constructor(private readonly context:vscode.ExtensionContext, private readonly diagnostic:vscode.OutputChannel) {
    const folders=vscode.workspace.workspaceFolders ?? [];
    // Only enable when workspace has one unambiguous local filesystem root.
    if (folders.length!==1 || folders[0].uri.scheme!=='file') {return;}
    this.root=path.resolve(folders[0].uri.fsPath);
    const hash=createHash('sha256').update(this.root).digest('hex').slice(0,20);
    const dir=path.join(context.globalStorageUri.fsPath,'agent-capture',hash);
    this.eventFile=path.join(dir,'events.jsonl');
    this.runner=path.join(dir,'hook.cjs');
    for (const id of context.workspaceState.get<string[]>('vibeit.consumedAdapterOperations',[])) {this.readerConsumed.add(id);}
  }
  get enabled():boolean {return !!this.root && vscode.workspace.isTrusted;}
  getRoot():string|undefined {return this.root;}
  private async ensureRunner():Promise<void> {
    if (!this.runner) {throw Error('Open a single local folder in a VS Code-compatible editor.');}
    await fs.promises.mkdir(path.dirname(this.runner),{recursive:true,mode:0o700});
    const source=await fs.promises.readFile(path.join(this.context.extensionPath,'media','agents','hook.cjs'));
    const stat=await fs.promises.lstat(this.runner).catch((error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return undefined;throw error;});
    if(!stat){await fs.promises.writeFile(this.runner,source,{mode:0o600,flag:'wx'});return;}
    if(!stat.isFile()||stat.isSymbolicLink())throw Error('Private runner is not a regular file. Review the capture installation.');
    const old=await fs.promises.readFile(this.runner);
    if(old.equals(source))return;
    if(![ORIGINAL_RUNNER_SHA256,PREVIOUS_RUNNER_SHA256].includes(createHash('sha256').update(old).digest('hex')))throw Error('Private runner differs from the known original/rebuild releases. Review or back it up before reinstalling capture.');
    const temp=this.runner+'.'+randomUUID()+'.tmp';
    try{
      await fs.promises.writeFile(temp,source,{mode:0o600,flag:'wx'});
      if(!(await fs.promises.readFile(this.runner)).equals(old))throw Error('Private runner changed during setup. Retry after inspecting it.');
      await fs.promises.rename(temp,this.runner);
    }finally{await fs.promises.rm(temp,{force:true}).catch(()=>undefined);}
  }
  /** Existing explicit Cursor setup is the only automatic upgrade authority here.
   * Never install a new provider or rewrite project configuration at activation. */
  async refreshOriginalCursorRunner():Promise<boolean>{
    if(!this.enabled||!this.runner)return false;
    try{
      const target=this.target('cursor');const stat=await fs.promises.lstat(target);
      if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1_000_000)return false;
      const raw=await fs.promises.readFile(target,'utf8');
      const config=JSON.parse(raw);
      for(const event of ['beforeSubmitPrompt','afterFileEdit','afterTabFileEdit']){
        const list=config?.hooks?.[event];
        if(!Array.isArray(list)||list.filter(x=>x&&typeof x==='object'&&Object.keys(x).length===1&&x.command===this.command('cursor',event)).length!==1)return false;
      }
      const runner=await fs.promises.lstat(this.runner);
      if(!runner.isFile()||runner.isSymbolicLink())return false;
      const old=await fs.promises.readFile(this.runner);
      if(![ORIGINAL_RUNNER_SHA256,PREVIOUS_RUNNER_SHA256].includes(createHash('sha256').update(old).digest('hex')))return false;
      await this.ensureRunner();this.diagnostic.appendLine('Refreshed unchanged earlier private runner for existing Cursor setup. Restart the agent if it cached hooks.');return true;
    }catch{return false;}
  }
  private command(provider:'copilot'|'gemini'|'codex'|'cursor'|'cline'|'claude',event:string,platform: 'posix'|'windows'=process.platform==='win32'?'windows':'posix'):string {
    if (!this.runner || !this.eventFile || !this.root) {throw Error('Agent capture is not available.');}
    const args=[this.runner,provider,event,this.eventFile,this.root];
    // Quotes cannot cause injection on either supported platform.
    if (platform==='windows') {return '& node '+[...args,MARK].map(a=>"'"+a.replace(/'/g,"''")+"'").join(' ');}
    return 'node '+[...args,MARK].map(a=>"'"+a.replace(/'/g,"'\\''")+"'").join(' ');
  }
  private target(provider:AgentProvider):string {
    if (!this.root) {throw Error('Agent capture requires one local workspace folder.');}
    return path.join(this.root,...providers[provider].configPath);
  }
  async install(provider:AgentProvider):Promise<void> {
    if (!this.enabled || !this.root) {throw Error('Agent capture needs a trusted single-folder local workspace.');}
    await this.ensureRunner();
    if(provider==='cline'){await configureCline(this.root,event=>this.command('cline',event,'posix'));return;}
    const target=this.target(provider);
    await fs.promises.mkdir(path.dirname(target),{recursive:true});
    const targetExisted=await fs.promises.access(target).then(()=>true,()=>false);
    if(provider==='claude') {
      const old=await fs.promises.readFile(target,'utf8').catch((error:NodeJS.ErrnoException)=>{if(error.code!=='ENOENT')throw error;return undefined;});
      const data=claudeConfig(old,event=>this.command('claude',event),process.platform==='win32');
      if(old!==undefined)await fs.promises.writeFile(path.join(path.dirname(this.runner!),`claude-hooks-${randomUUID()}.backup.json`),old,{mode:0o600,flag:'wx'});
      await fs.promises.writeFile(target,JSON.stringify(data,null,2)+'\n','utf8');
    } else if(provider==='cursor') {
      const old=await fs.promises.readFile(target,'utf8').catch((error:NodeJS.ErrnoException)=>{if(error.code!=='ENOENT')throw error;return undefined;});
      const data=cursorConfig(old,event=>this.command('cursor',event));
      if(old)await fs.promises.writeFile(path.join(path.dirname(this.runner!),`cursor-hooks-${randomUUID()}.backup.json`),old,{mode:0o600,flag:'wx'});
      await fs.promises.writeFile(target,JSON.stringify(data,null,2)+'\n','utf8');
    } else if (provider==='copilot') {
      const existing=await fs.promises.readFile(target,'utf8').catch(()=>undefined);
      if (existing && !existing.includes(MARK)) {throw Error('A different vibeit.json already exists. Vibe-It will not overwrite it.');}
      let spec:Record<string,unknown>={version:1,hooks:{}};
      if (existing) {
        const parsed:unknown=JSON.parse(existing);
        if (!parsed || typeof parsed!=='object' || Array.isArray(parsed)) {throw Error('Invalid Copilot hook configuration.');}
        spec=parsed as Record<string,unknown>;
      }
      const hooks=spec.hooks;
      if (!hooks || typeof hooks!=='object' || Array.isArray(hooks)) {throw Error('Invalid Copilot hooks structure.');}
      const merged={...(hooks as Record<string,unknown>)};
      for (const event of ['userPromptSubmitted','postToolUse']) {
        const previous=merged[event];
        if (previous!==undefined && !Array.isArray(previous)) {throw Error('Invalid Copilot hooks.'+event+' structure.');}
        const own={type:'command',bash:this.command('copilot',event,'posix'),powershell:this.command('copilot',event,'windows'),timeoutSec:5};
        merged[event]=[...((previous??[]) as unknown[]).filter(item=>!JSON.stringify(item).includes(MARK)),own];
      }
      spec.hooks=merged;
      await fs.promises.writeFile(target,JSON.stringify(spec,null,2)+'\n','utf8');
    } else if(provider==='codex') {
      // Codex project hooks require user review/trust within Codex itself.
      // Merge only Vibe-It groups, leaving every unrelated hook untouched.
      const old=await fs.promises.readFile(target,'utf8').catch(()=>undefined);
      let data:Record<string,unknown>={};
      if(old){
        const parsed:unknown=JSON.parse(old);
        if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)) {throw Error('Codex hooks.json is not a JSON object.');}
        data=parsed as Record<string,unknown>;
      }
      if(data.hooks!==undefined && (!data.hooks||typeof data.hooks!=='object'||Array.isArray(data.hooks))){throw Error('Invalid Codex hooks structure.');}
      const hooks={...(data.hooks as Record<string,unknown>||{})};
      for(const event of ['UserPromptSubmit','PreModelRequest','PostModelRequest','PostToolUse']){
        const previous=hooks[event];
        if(previous!==undefined&&!Array.isArray(previous)){throw Error('Invalid Codex hooks.'+event);}
        const own={...(event==='PostToolUse'?{matcher:'apply_patch|Write|Edit|write_file|edit_file|replace'}:{}),hooks:[{
          type:'command',command:this.command('codex',event,'posix'),commandWindows:this.command('codex',event,'windows'),
          timeout:5,statusMessage:'Recording Vibe-It local capture evidence'
        }]};
        hooks[event]=[...((previous??[]) as unknown[]).filter(item=>!JSON.stringify(item).includes(MARK)),own];
      }
      // Keep a private, exact backup of the former config before editing it.
      if(old){
        const backup=path.join(path.dirname(this.runner!),`codex-hooks-${Date.now()}.backup.json`);
        await fs.promises.writeFile(backup,old,{encoding:'utf8',mode:0o600});
      }
      data.hooks=hooks;
      await fs.promises.writeFile(target,JSON.stringify(data,null,2)+'\n','utf8');
    } else if (provider==='gemini') {
      let data:Record<string,unknown>={};
      const old=await fs.promises.readFile(target,'utf8').catch(()=>undefined);
      if(old) {
        const value:unknown=JSON.parse(old);
        if (!value || typeof value!=='object' || Array.isArray(value)) {throw Error('Gemini settings is not a JSON object.');}
        data=value as Record<string,unknown>;
      }
      const hooks=data.hooks;
      if (hooks!==undefined && (!hooks || typeof hooks!=='object' || Array.isArray(hooks))) {throw Error('Gemini hooks configuration has unexpected structure.');}
      const merged={...(hooks as Record<string,unknown>||{})};
      for(const key of ['BeforeAgent','BeforeModel','AfterTool']) {
        const oldList=merged[key];
        if(oldList!==undefined && !Array.isArray(oldList)) {throw Error(`Gemini hooks.${key} is not a list.`);}
        const own={hooks:[{name:MARK,type:'command',command:this.command('gemini',key),timeout:5000}]};
        merged[key]=[...((oldList??[]) as unknown[]).filter(v=>JSON.stringify(v).indexOf(MARK)===-1),own];
      }
      if(old) {
        const backup=path.join(path.dirname(this.runner!),`gemini-settings-${Date.now()}.backup.json`);
        await fs.promises.writeFile(backup,old,{encoding:'utf8',mode:0o600});
      }
      data.hooks=merged;
      await fs.promises.writeFile(target,JSON.stringify(data,null,2)+'\n','utf8');
    } else {
      const existing=await fs.promises.readFile(target,'utf8').catch(()=>undefined);
      if(existing && !existing.includes(MARK)) {throw Error('A different OpenCode plugin named vibeit-tracker.js already exists.');}
      const pluginSource=await fs.promises.readFile(path.join(this.context.extensionPath,'media','agents','opencode-plugin.js.txt'),'utf8');
      const file=pluginSource.replaceAll('__VIBEIT_EVENT_FILE__',JSON.stringify(this.eventFile)).replaceAll('__VIBEIT_ROOT__',JSON.stringify(this.root));
      if(existing && existing!==file) {throw Error('Existing OpenCode Vibe-It plugin has been modified. Refusing to overwrite user changes.');}
      await fs.promises.writeFile(target,file,'utf8');
    }
    if(!targetExisted)await this.rememberCreatedTarget(target);
    this.diagnostic.appendLine(`Installed ${provider} hook configuration at ${target}. Private event log: ${this.eventFile}`);
  }
  async remove(provider:AgentProvider):Promise<void> {
    if(!this.enabled) {throw Error('Open a trusted single-folder workspace.');}
    if(provider==='cline'){await removeCline(this.root!,event=>this.command('cline',event,'posix'));return;}
    const file=this.target(provider);
    let old:string;
    try {old=await fs.promises.readFile(file,'utf8');} catch {return;}
    if(provider==='claude') {
      const data=claudeConfig(old,event=>this.command('claude',event),process.platform==='win32',true);
      if(!Object.keys(data.hooks as object).length&&Object.keys(data).every(k=>k==='hooks')&&this.createdTarget(file)){await fs.promises.unlink(file);await this.unmarkCreatedTarget(file);}
      else await fs.promises.writeFile(file,JSON.stringify(data,null,2)+'\n','utf8');
      return;
    }
    if(provider==='cursor') {
      const data=cursorConfig(old,event=>this.command('cursor',event),true);
      const hooks=data.hooks as Record<string,unknown>;
      if(!Object.keys(hooks).length&&Object.keys(data).every(k=>k==='hooks'||k==='version')&&this.createdTarget(file)){await fs.promises.unlink(file);await this.unmarkCreatedTarget(file);}
      else await fs.promises.writeFile(file,JSON.stringify(data,null,2)+'\n','utf8');
      return;
    }
    if(provider==='codex') {
      const parsed:unknown=JSON.parse(old);
      if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)) {throw Error('Invalid Codex hooks configuration.');}
      const data=parsed as Record<string,unknown>;
      const hooks=data.hooks;
      if(!hooks||typeof hooks!=='object'||Array.isArray(hooks)){throw Error('Invalid Codex hooks structure.');}
      const remaining={...(hooks as Record<string,unknown>)};
      for(const event of ['UserPromptSubmit','PreModelRequest','PostModelRequest','PostToolUse']){
        if(!Array.isArray(remaining[event])){continue;}
        const groups=(remaining[event] as unknown[]).filter(item=>!JSON.stringify(item).includes(MARK));
        if(groups.length){remaining[event]=groups;} else {delete remaining[event];}
      }
      if(Object.keys(remaining).length===0 && Object.keys(data).every(key=>key==='hooks') && this.createdTarget(file)){
        await fs.promises.unlink(file);
        await this.unmarkCreatedTarget(file);
      }else{data.hooks=remaining;await fs.promises.writeFile(file,JSON.stringify(data,null,2)+'\n','utf8');}
      return;
    }
    if(provider==='gemini') {
      const data=JSON.parse(old) as Record<string,unknown>;
      const hooks=data.hooks as Record<string,unknown> | undefined;
      if(!hooks) {return;}
      for(const key of ['BeforeAgent','BeforeModel','AfterTool']) {
        if(Array.isArray(hooks[key])) {hooks[key]=(hooks[key] as unknown[]).filter(v=>!JSON.stringify(v).includes(MARK));}
      }
      await fs.promises.writeFile(file,JSON.stringify(data,null,2)+'\n','utf8');
      return;
    }
    if (!old.includes(MARK)) {throw Error('Refusing to delete a non-Vibe-It agent hook.');}
    if(provider==='opencode') {
      const template=await fs.promises.readFile(path.join(this.context.extensionPath,'media','agents','opencode-plugin.js.txt'),'utf8');
      const expected=template.replaceAll('__VIBEIT_EVENT_FILE__',JSON.stringify(this.eventFile)).replaceAll('__VIBEIT_ROOT__',JSON.stringify(this.root));
      if(old!==expected) {throw Error('OpenCode plugin has local edits. Refusing to delete a modified file.');}
      await fs.promises.unlink(file);
      return;
    }
    const parsed:unknown=JSON.parse(old);
    if (!parsed || typeof parsed!=='object' || Array.isArray(parsed)) {throw Error('Invalid Copilot hook configuration.');}
    const data=parsed as Record<string,unknown>;
    const hooks=data.hooks;
    if(!hooks || typeof hooks!=='object' || Array.isArray(hooks)) {throw Error('Invalid Copilot hook structure.');}
    const remaining={...(hooks as Record<string,unknown>)};
    for (const event of ['userPromptSubmitted','postToolUse']) {
      if(Array.isArray(remaining[event])) {
        const filtered=(remaining[event] as unknown[]).filter(item=>!JSON.stringify(item).includes(MARK));
        if(filtered.length) {remaining[event]=filtered;} else {delete remaining[event];}
      }
    }
    if(Object.keys(remaining).length===0 && Object.keys(data).every(key=>key==='version'||key==='hooks') && this.createdTarget(file)) {
      await fs.promises.unlink(file);
      await this.unmarkCreatedTarget(file);
    } else {
      data.hooks=remaining;
      await fs.promises.writeFile(file,JSON.stringify(data,null,2)+'\n','utf8');
    }
  }
  async recordConsumed(ids:readonly string[]):Promise<void> {
    if(!ids.length) {return;}
    ids.forEach(id=>this.readerConsumed.add(id));
    // Up to 350 retained events x 32 bounded targets. Keep the ledger large
    // enough for per-file keys and serialize writes to avoid lost checkpoints.
    while(this.readerConsumed.size>12000)this.readerConsumed.delete(this.readerConsumed.keys().next().value!);
    const snapshot=[...this.readerConsumed];
    const write=this.consumedWrite.then(()=>this.context.workspaceState.update('vibeit.consumedAdapterOperations',snapshot));
    this.consumedWrite=write.catch(()=>undefined);await write;
  }
  loadRecentEvents():AgentEvent[] {
    if (!this.enabled || !this.eventFile) {return [];}
    let data:string;
    try {
      const stat=fs.statSync(this.eventFile);
      // Reader never parses arbitrarily large logs from external hooks.
      if(stat.size>18*1024*1024) {return [];}
      const key=JSON.stringify([stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs]);
      if(this.eventCache?.key===key)return this.eventCache.events;
      data=fs.readFileSync(this.eventFile,'utf8');
      this.eventCache={key,events:[]};
    }catch {return [];}
    const results:AgentEvent[]=[];
    for(const line of data.split(/\r?\n/).slice(-500)) {
      if (!line || line.length>210000) {continue;}
      try {const event:unknown=JSON.parse(line);if(validAgentEvent(event)) {const normalized=adapterFor(event.provider).normalizeEvent(event);if(normalized)results.push(normalized);}}catch{}
    }
    const recent=results.slice(-IGNORED_EVENT_LINES);if(this.eventCache)this.eventCache.events=recent;return recent;
  }
  freshClaudeCheckpoints(since:number):VerifiedCheckpoint[]{return this.enabled&&this.root?verifiedClaudeCheckpoints(this.loadRecentEvents(),this.root,this.readerConsumed,since):[];}
  match(before:string, after:string, filename:string, observedAt?:number, conflict?:()=>void):AgentTrace|undefined {
    if(!this.enabled || !this.root) {return undefined;}
    return matchAgentEvents(before,after,filename,this.root,this.loadRecentEvents(),this.readerConsumed,Date.now(),observedAt,conflict);
  }
  async diagnostics():Promise<string> {
    if(!this.root) {return 'Not available: open one local folder in VS Code.';}
    const events=this.loadRecentEvents();
    const count=(provider:AgentProvider)=>events.filter(e=>e.provider===provider).length;
    const tools=events.filter(e=>e.kind==='tool');
    const replayable=tools.filter(e=>adapterFor(e.provider).operations(e).length>0);
    const models=[...new Set(events.filter(e=>!e.modelKind||e.modelKind==='response').map(e=>typeof e.model==='string'?e.model:'').filter(Boolean))].slice(-12);
    const selectedModels=[...new Set(events.filter(e=>e.modelKind==='selected'||e.modelKind==='requested'||e.modelKind==='completed-request').map(e=>e.model).filter(Boolean))].slice(-12);
    const installation: string[]=[];
    for(const provider of providerIds()){
      const config=this.target(provider);
      const contents=await fs.promises.readFile(config,'utf8').catch(()=>undefined);
      installation.push(`${provider}: ${contents?.includes(MARK)?'configured (not proof of execution)':'not configured by Vibe-It'}`);
    }
    const runnerStatus=(()=>{try{return fs.readFileSync(this.runner!).equals(fs.readFileSync(path.join(this.context.extensionPath,'media','agents','hook.cjs')))?'current':'outdated; rerun setup';}catch{return 'not installed';}})();
    return `Vibe-It extension: ${this.context.extension?.packageJSON?.version??'unknown'} | Status: ${new Date().toISOString()}\nEditor: ${vscode.env?.appName??'VS Code-compatible editor'} | API: ${vscode.version??'unknown'} | OS: ${process.platform} | Runner: ${runnerStatus}\nPrivate local agent-capture log: ${this.eventFile}\nRecent events (last ${IGNORED_EVENT_LINES} records): Copilot/VS Code Chat ${count('copilot')}, Gemini CLI ${count('gemini')}, OpenCode ${count('opencode')}, Codex ${count('codex')}, Cursor ${count('cursor')}, Cline ${count('cline')}, Claude ${count('claude')}.\n`+
      `Verified native Claude checkpoints (recent, unconsumed): ${this.freshClaudeCheckpoints(Date.now()-180_000).length}.\n`+
      `Tool events: ${tools.length} observed, ${replayable.length} with a supported deterministic replay format, ${tools.length-replayable.length} unsupported formats. An eligible tool event is NOT proof that attribution succeeded.\n`+
      `Model identifiers observed (excluding selected/request-only): ${models.length?models.join(', '):'none; model remains unknown'}.\n`+
      `Selected/requested model IDs (not response proof): ${selectedModels.join(', ')||'none'}.\n`+
      `Hook configuration: ${installation.join('; ')}.\n`+
      `Source attribution requires an exact, unambiguous before/after replay. Codex hook trust is separate; Bounded update-only or add-only patches and explicit file edits are eligible; shell, move and delete patches remain unattributed.`;
  }
}
