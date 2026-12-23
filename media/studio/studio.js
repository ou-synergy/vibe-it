(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  let state = { rows: [], detail: null, selectedId: null, insights: { total: 0 }, history: {files:[], checkpoints:[], selectedFile:null} };
  let query = '', filter = 'All', tab = 'story', promptQuery = '', promptFocusVersion = null, promptsOnly = false;
  let annotationCompare = {annotationId:null,from:'original',to:'current'};
  let historyCompare = {fileUri:null,from:null,to:'current'};
  function node(tag, className, content) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (content !== undefined && content !== null) el.textContent = String(content);
    return el;
  }
  function button(label, className, fn) { const el = node('button', className, label); el.addEventListener('click', fn); return el; }
  function add(parent, ...children) { children.forEach(x => { if (x) parent.appendChild(x); }); return parent; }
  function date(v) { try { return new Date(v).toLocaleString(); } catch { return String(v); } }
  function request(type, extra) { vscode.postMessage({ type, ...extra }); }
  function card(title) { const el = node('section','card'); add(el, node('h3','',title)); return el; }
  function subTitle(label, value) { const el=node('div','line'); add(el,node('span','',label),node('b','', value === 0 ? '0' : value || 'Not recorded')); return el; }
  /** Compact and accessible: selectors are the main action; old per-revision shortcuts remain available. */
  function versionPicker(title, options, selection, onCompare, prefix, helpText) {
    const cardEl=card(title);
    const hint=node('p','small muted',helpText);cardEl.appendChild(hint);
    const grid=node('div','compareGrid');
    function field(name, side) {
      const group=node('div','compareField');
      const label=node('label','compareLabel',name);
      const select=node('select','select');select.id=`${prefix}-${side}`;label.setAttribute('for',select.id);
      select.setAttribute('aria-label',name);
      for(const option of options){const item=node('option','',option.label);item.value=option.id;select.appendChild(item);}
      select.value=selection[side];
      select.addEventListener('change',()=>{selection[side]=select.value;update();});
      group.append(label,select);grid.appendChild(group);return select;
    }
    const left=field('Left version', 'from');
    const right=field('Right version', 'to');
    cardEl.appendChild(grid);
    const actions=node('div','actions compareActions');
    const swap=button('⇄  Swap sides','secondary',()=>{
      const old=selection.from;selection.from=selection.to;selection.to=old;
      left.value=selection.from;right.value=selection.to;update();
    });
    const compare=button('Compare selected versions','primary',()=>onCompare(selection.from,selection.to));
    add(actions,swap,compare);cardEl.appendChild(actions);
    const note=node('p','small muted');note.setAttribute('role','status');cardEl.appendChild(note);
    function update(){
      const same=selection.from===selection.to;
      compare.disabled=same || options.length<2;
      note.textContent=same?'Choose two different versions to compare.':'Opens a read-only diff in VS Code. It does not change your code.';
    }
    update();return cardEl;
  }
  function render() {
    app.replaceChildren();
    const root = node('div','layout'), side=node('aside','side'), main=node('main','workspace'), rail=node('aside','rail');
    add(root,side,main,rail);app.appendChild(root);
    const brand=node('div','brand'); add(brand,node('div','eyebrow','YOUR AI CODE WORKSPACE'),node('h1','','Vibe-It Studio'),node('p','','Understand · Review · Verify')); side.appendChild(brand);
    const publishLink=button('↗  Publish & Review','secondary',()=>request('openPublishReview')); publishLink.style.margin='12px 14px 0'; side.appendChild(publishLink);
    const search=node('input','search'); search.placeholder=tab==='history'?'Find files in local history…':'Search all annotations…'; search.value=query; search.setAttribute('aria-label','Search all annotations'); search.addEventListener('input',()=>{ query=search.value; renderList(); }); side.appendChild(search);
    const filters=node('div','filterRow'); side.appendChild(filters); if(tab!=='history') ['All','Needs attention','Tests passed','Reviewed'].forEach(label=>filters.appendChild(button(label,'chip'+(filter===label?' active':''),()=>{filter=label;render();})));
    const list=node('div','list'); side.appendChild(list);
    function renderList(){list.replaceChildren();const q=query.trim().toLowerCase();if(tab==='history'){for(const f of (state.history?.files||[]).filter(x=>!q||x.relativePath.toLowerCase().includes(q))){const item=button('', 'item'+(f.fileUri===state.history.selectedFile?' active':''),()=>request('historySelect',{fileUri:f.fileUri}));add(item,node('div','file',f.relativePath),node('div','meta',`${f.count} checkpoints · ${date(f.latest)}`));list.appendChild(item);}if(!list.children.length)list.appendChild(node('p','empty','No local snapshots yet. Open and edit a source file, or save a restore point.'));return;}const rows=state.rows.filter(r=>(!q||[r.file,r.tool,r.model,r.prompt,r.searchHistory,r.notes,r.preview,r.status].join(' ').toLowerCase().includes(q))&&(filter==='All'||(filter==='Needs attention'&&['Untested','Needs review','Tests failed','Not sure'].includes(r.status))||(filter==='Tests passed'&&r.status==='Tests passed')||(filter==='Reviewed'&&r.status==='Manually reviewed')));for(const r of rows){const item=button('','item'+(r.id===state.selectedId?' active':''),()=>request('select',{id:r.id}));item.append(node('div','file',r.file));item.append(node('div','meta',`${r.tool}  ·  lines ${r.location}  ·  ${r.versions} rev.`));item.append(node('div','snippet',r.prompt||r.preview||'No description'));list.appendChild(item);}if(!rows.length)list.appendChild(node('p','empty','No matching contributions.'));}renderList();
    const d=state.detail;
    if(tab==='history') {
      const top=node('div','toprow'); add(top,node('div','eyebrow','Vibe-It / LOCAL HISTORY'),node('span','pill','Private · Offline')); main.appendChild(top);
      add(main,node('h2','','Restore points, without Git'),node('p','muted','Automatic source-file checkpoints are saved privately in VS Code extension storage. No commits or pushes required.'));
      const actions=node('div','actions'); actions.style.marginTop='18px';add(actions,button('+  File checkpoint','primary',()=>request('historyCheckpoint')),button('+  Project checkpoint','secondary',()=>request('historyProjectCheckpoint')));main.appendChild(actions);
      const tabs=node('div','tabs');main.appendChild(tabs);[['story','Story'],['prompt','Prompt & code'],['evolution','Evolution'],['review','Review & notes'],['history','Local history'],['insights','Insights']].forEach(([key,label])=>tabs.appendChild(button(label,'tab'+(tab===key?' active':''),()=>{tab=key;render();})));
      const h=state.history||{files:[],checkpoints:[],projectSets:[]};const current=h.files.find(f=>f.fileUri===h.selectedFile);
      if(h.projectSets?.length){const sets=card('Named project checkpoints');sets.appendChild(node('p','small muted','Groups of independent source-file restore points. Browse individual files below to compare or restore; no bulk rollback is performed.'));for(const set of h.projectSets.slice(0,5))sets.appendChild(node('div','line',`${set.label} · ${set.files} files · ${date(set.recordedAt)}`));main.appendChild(sets);} 
      if(!current){main.appendChild(node('div','empty','No tracked files yet. Open a source file and make an edit, save it, or run “Vibe-It: Create Local Restore Point”.'));}
      else {
        const head=card(current.relativePath);add(head,node('p','small muted',`${current.count} local checkpoints, newest first. Edits are auto-grouped after a pause; identical content is deduplicated.`));const headActions=node('div','actions');add(headActions,button('↗  Open file','secondary',()=>request('historyOpen',{fileUri:current.fileUri})),button('+  Checkpoint this file','secondary',()=>request('historyCheckpoint')),button('Delete history…','quiet',()=>request('historyDeleteFile',{fileUri:current.fileUri})));head.appendChild(headActions);main.appendChild(head);
        // Compare any two retained snapshots, or a snapshot with the current file.
        const historyOptions=h.comparisonOptions||[];
        if(historyCompare.fileUri!==current.fileUri){
          historyCompare={fileUri:current.fileUri,from:historyOptions.find(x=>x.id.startsWith('checkpoint:'))?.id||'current',to:'current'};
        }
        const historyIds=new Set(historyOptions.map(x=>x.id));
        if(!historyIds.has(historyCompare.from))historyCompare.from=historyOptions.find(x=>x.id.startsWith('checkpoint:'))?.id||'current';
        if(!historyIds.has(historyCompare.to))historyCompare.to='current';
        if(historyOptions.length>1){
          main.appendChild(versionPicker('Compare local checkpoints',historyOptions,historyCompare,
            (from,to)=>request('historyCompareVersions',{fileUri:current.fileUri,from,to}),
            'history-compare','Choose any two retained file checkpoints, or compare a checkpoint with the current file. Older checkpoints may have been pruned.'));
        }
        const timeline=node('div','timeline');
        for(const [index,entry] of h.checkpoints.entries()){const item=node('article','event historyEvent');add(item,node('strong','',entry.label||({'opened':'File opened','edit-idle':'Editing checkpoint','saved':'File saved','external-change':'Changed on disk','manual':'Named restore point','before-restore':'Safety backup','restored':'Restored revision','renamed':'File renamed'}[entry.reason]||'Local checkpoint')),node('p','',`${date(entry.recordedAt)} · ${(entry.byteSize/1024).toFixed(1)} KB · ${entry.annotationIds.length} linked annotation(s)`));const btns=node('div','actions');add(btns,button('Diff vs current','secondary',()=>request('historyCompare',{fileUri:current.fileUri,checkpointId:entry.id})));if(index<h.checkpoints.length-1)btns.appendChild(button('Diff vs prior','secondary',()=>request('historyComparePrevious',{fileUri:current.fileUri,checkpointId:entry.id})));btns.appendChild(button('Restore…','quiet',()=>request('historyRestore',{fileUri:current.fileUri,checkpointId:entry.id})));item.appendChild(btns);
          if(entry.linked?.length){const related=node('div','relatedLinks');related.appendChild(node('div','small muted','Related annotations'));for(const a of entry.linked){related.appendChild(button(`${a.tool} · ${a.status}`,'relatedLink',()=>{tab='story';request('historyOpenAnnotation',{id:a.id});}));}item.appendChild(related);}
          timeline.appendChild(item);}
        const c=card('File timeline');c.appendChild(timeline);main.appendChild(c);
      }
      add(rail,node('h3','','HOW THIS WORKS'),subTitle('Files tracked',h.files.length),subTitle('Stored locally','No Git required'),subTitle('Latest snapshots',current?.count||0),node('p','small muted','Compare opens VS Code’s native diff. Restore creates a safety checkpoint and applies an undoable, unsaved edit. Review changes before saving.'));
      add(rail,node('p','small muted','Vibe-It skips common dependency folders and sensitive filenames; adjust exclusions and limits in Settings. History is kept on this computer, not synchronized across devices.'));
      return;
    }
    if(!d){const tabs=node('div','tabs');main.appendChild(tabs);[['history','Local history'],['insights','Insights']].forEach(([key,label])=>tabs.appendChild(button(label,'tab'+(tab===key?' active':''),()=>{tab=key;render();})));main.appendChild(node('div','empty','No annotations yet. Your local file history is still available. Select code in the editor and annotate it to begin tracking AI contributions.'));return;}
    const top=node('div','toprow');add(top,node('div','eyebrow','CONTRIBUTION / '+d.id.slice(-9)),node('span','pill',d.status));main.appendChild(top);
    add(main,node('h2','',d.file),node('div','subline',`Lines ${d.location}   ·   ${d.tool}   ·   ${d.model}`));
    const actions=node('div','actions');actions.style.marginTop='20px';add(actions,button('↗  Open code','primary',()=>request('reveal')),button('⧉  Copy record','secondary',()=>request('copy')),button('Remember decision','secondary',()=>request('rememberDecision',{id:state.selectedId})));main.appendChild(actions);
    const tabs=node('div','tabs');main.appendChild(tabs);[['story','Story'],['prompt','Prompt & code'],['evolution','Evolution'],['review','Review & notes'],['history','Local history'],['insights','Insights']].forEach(([key,label])=>tabs.appendChild(button(label,'tab'+(tab===key?' active':''),()=>{tab=key;render();})));
    if (tab==='insights') {
      const data=state.insights;
      const description=node('div','summary');add(description,node('h3','','Project activity and review readiness'),node('p','','These metrics describe captured annotations. They do not measure developer productivity, correctness or time saved. A task execution does not prove code coverage.'));main.appendChild(description);
      const kpis=node('div','kpis');
      for(const [number,label] of [[data.total,'Tracked contributions'],[data.reviewCount,'Have review flags'],[data.currentTasks,'Have a passed task on current snapshot'],[data.unknownSource,'Unknown provenance'],[data.withPrompt,'Prompts recorded'],[data.edited,'Have unattributed editor revisions']]){const k=node('div','kpi');add(k,node('b','',number),node('span','',label));kpis.appendChild(k);}main.appendChild(kpis);
      const sources=card('Recorded source breakdown');
      if (!data.tools.length) sources.appendChild(node('p','muted','No records yet.'));
      for (const [tool,count] of data.tools){const entry=node('div','sourceEntry');const label=node('div','sourceLabel',`${tool} · ${count}`);const bar=node('div','sourceTrack');const fill=node('div','sourceFill');fill.style.width=`${Math.round(count/Math.max(data.total,1)*100)}%`;bar.appendChild(fill);add(entry,label,bar);sources.appendChild(entry);}main.appendChild(sources);
      const note=card('Interpretation');note.appendChild(node('p','muted','These are counts of captured records and task execution outcomes, not independently verified attribution accuracy or actual test coverage. Use the Review filter to inspect individual cases.'));main.appendChild(note);
    } else if (tab==='story'){
      const summary=node('div','summary');add(summary,node('h3','','The contribution at a glance'),node('p','',`Recorded with ${d.tool}${d.model==='Not recorded'?'':` (${d.model})`}. ${d.revisions.length} code snapshot(s) preserved. Verification state: ${d.status}. ${d.hasUntrackedEdits?'The latest editor content differs from the last captured revision.':'The latest captured snapshot matches the tracked content.'}`));main.appendChild(summary);
      const kpis=node('div','kpis');for(const [a,b] of [[d.revisions.length,'Saved revisions'],[d.evidence.length,'Task runs'],[d.reviews.length,'Review flags']]){const k=node('div','kpi');add(k,node('b','',a),node('span','',b));kpis.appendChild(k);}main.appendChild(kpis);
      const compareAny=button('Compare any two versions','secondary',()=>{tab='evolution';render();});
      compareAny.style.marginBottom='18px';main.appendChild(compareAny);
      const c=card('Contribution timeline');const timeline=node('div','timeline');d.revisions.forEach((r,i)=>{const event=node('div','event');add(event,node('strong','',`${i===0?'Original capture':'Revision'} ${r.version} · ${r.origin==='editor-unknown'?'Editor change (actor unknown)':r.origin==='user-linked'?'Developer-linked Claude prompt':r.origin==='legacy-unknown'?'Imported revision (origin unknown)':r.tool}`),node('p','',`${date(r.time)}${r.prompt?' · Linked prompt recorded':''}`),button('Compare with current','secondary',()=>request('compare',{version:r.version})));if(r.prompt||r.origin==='editor-unknown'){event.appendChild(button(r.prompt?'View linked prompt':'Link prompt','secondary',()=>{promptFocusVersion=r.version;promptQuery='';tab='prompt';render();}));}timeline.appendChild(event);});if(!d.revisions.length)timeline.append(node('p','muted','No revisions recorded'));c.appendChild(timeline);main.appendChild(c);
      if(d.reviews.length){const flag=node('div','notice');flag.textContent='Review attention: '+d.reviews.join(' · ');main.appendChild(flag);}
    } else if(tab==='prompt'){
      const trail=d.promptTrail||[];
      const captured=trail.filter(r=>r.isCapturedPrompt);
      const linkedPromptCount=captured.reduce((total,r)=>total+Math.max(1,(r.relatedPrompts||[]).length),0);
      const heading=card('Prompt history · linked to code revisions');
      add(heading,node('p','muted','Each recorded AI prompt appears with the revision and code change captured at that time. Editor-origin changes have no new verified prompt. Unrelated chat messages are not collected automatically.'));
      const totals=node('div','promptStats');
      add(totals,node('strong','',`${linkedPromptCount} recorded prompt ${linkedPromptCount===1?'link':'links'}`),node('span','muted',`across ${trail.length} code revisions`));
      heading.appendChild(totals);
      const controls=node('div','promptControls');
      const search=node('input','search promptSearch');search.placeholder='Find prompts, models, or changed code…';search.setAttribute('aria-label','Search this contribution prompt history');search.value=promptQuery;
      const toggle=button(promptsOnly?'Show all revisions':'Prompts only','secondary',()=>{promptsOnly=!promptsOnly;toggle.textContent=promptsOnly?'Show all revisions':'Prompts only';drawTrail();});
      controls.append(search,toggle);heading.appendChild(controls);main.appendChild(heading);
      const container=node('div','promptTrail');main.appendChild(container);
      function drawTrail(){
        container.replaceChildren();
        const q=promptQuery.trim().toLowerCase();
        const entries=[...trail].reverse().filter(r=>(!promptsOnly||r.isCapturedPrompt)&&(!q||[r.prompt,r.tool,r.model,r.changedText,...(r.relatedPrompts||[]).map(op=>op.prompt),`revision ${r.version}`].join(' ').toLowerCase().includes(q)));
        if(!entries.length){container.appendChild(node('p','empty',q?'No matching recorded prompts or revisions.':'No captured prompts for this contribution.'));return;}
        for(const r of entries){
          const c=card(`Revision ${r.version} · ${r.tool}`);c.classList.add('promptCard');if(r.version===promptFocusVersion)c.classList.add('focusedPrompt');
          const metadata=node('p','small muted',`${date(r.recordedAt)}${r.model?' · '+r.model:''}${r.operationId?' · Agent operation recorded':''}`);
          c.appendChild(metadata);
          if((r.relatedPrompts||[]).length>1){
            c.appendChild(node('div','promptLabel',`${r.relatedPrompts.length} CLAUDE TOOL OPERATIONS · REPLAYED IN ORDER`));
            c.appendChild(node('p','small muted','The final code snapshot is linked to this operation sequence. Individual intermediate code snapshots were not recorded.'));
            r.relatedPrompts.forEach((op,i)=>{
              const item=node('div','operationPrompt');
              add(item,node('strong','',`Operation ${i+1}${op.model?' · '+op.model:''}`),node('pre','promptText',op.prompt),button('Copy this prompt','secondary',()=>request('copyOperationPrompt',{version:r.version,operationIndex:i})));
              c.appendChild(item);
            });
          }else if(r.prompt){
            c.appendChild(node('div','promptLabel',r.origin==='user-linked'?'DEVELOPER-LINKED PROMPT · NOT AUTOMATICALLY VERIFIED':r.origin==='legacy-unknown'?'PROMPT IN LEGACY RECORD · ORIGIN UNVERIFIED':'PROMPT RECORDED WITH THIS REVISION'));
            c.appendChild(node('pre','promptText',r.prompt));
          }else{
            c.appendChild(node('p','muted',r.origin==='editor-unknown'?'No automatically confirmed AI prompt: actor unknown. If this came from Claude using a shell tool, you can link the prompt manually.':'No prompt was recorded for this revision.'));
          }
          if(r.origin==='editor-unknown'){
            const linkForm=node('div','linkPromptForm');
            const field=node('textarea','notes');field.placeholder='Paste the Claude prompt that led to this change…';field.rows=3;field.maxLength=20000;field.setAttribute('aria-label',`Link prompt to revision ${r.version}`);
            const linkButton=button('Link prompt (user-confirmed)','secondary',()=>{
              const prompt=field.value.trim();if(!prompt){field.focus();return;}
              request('linkPrompt',{version:r.version,prompt});
            });
            add(linkForm,field,linkButton);c.appendChild(linkForm);
          }
          const codeDetails=node('details','codeDetails');
          const summary=node('summary','',`Code change captured for revision ${r.version}`);codeDetails.appendChild(summary);
          codeDetails.appendChild(node('pre','code',r.changedText||'(No changed-code text was captured)'));c.appendChild(codeDetails);
          const actions=node('div','actions promptActions');
          if(r.prompt)actions.appendChild(button('Copy prompt','secondary',()=>request('copyPrompt',{version:r.version})));
          actions.appendChild(button('Compare with current','secondary',()=>request('compare',{version:r.version})));
          c.appendChild(actions);container.appendChild(c);
        }
        if(promptFocusVersion!==null){const focus=container.querySelector('.focusedPrompt');if(focus)requestAnimationFrame(()=>focus.scrollIntoView({block:'nearest'}));promptFocusVersion=null;}
      }
      search.addEventListener('input',()=>{promptQuery=search.value;drawTrail();});
      drawTrail();
    } else if(tab==='evolution'){
      const options=d.comparisonOptions||[];
      if(annotationCompare.annotationId!==d.id){annotationCompare={annotationId:d.id,from:'original',to:'current'};}
      const valid=new Set(options.map(x=>x.id));
      if(!valid.has(annotationCompare.from))annotationCompare.from='original';
      if(!valid.has(annotationCompare.to))annotationCompare.to='current';
      if(options.length>1){
        main.appendChild(versionPicker('Compare any two code versions',options,annotationCompare,
          (from,to)=>request('compareVersions',{id:d.id,from,to}),
          'annotation-compare','Pick an original capture, saved revision, or the latest tracked annotation text. Older revisions remain available; the comparison does not alter code.'));
      }
      if(d.hasUntrackedEdits) main.appendChild(node('div','notice','The current content differs from the latest saved revision; its origin has not been established.'));
      for(const r of [...d.revisions].reverse()){const c=card(`Revision ${r.version} · ${r.origin==='editor-unknown'?'Editor edit, attribution unknown':r.origin==='user-linked'?'Claude prompt linked by developer':r.origin==='legacy-unknown'?'Legacy revision, attribution unknown':r.tool}`);add(c,node('p','small muted',date(r.time)));if(r.prompt){add(c,node('p','small muted',`Recorded prompt: ${r.prompt.length>180?r.prompt.slice(0,180)+'…':r.prompt}`),button('View full prompt','secondary',()=>{promptFocusVersion=r.version;promptQuery='';tab='prompt';render();}));}else if(r.origin==='editor-unknown'){c.appendChild(button('Link a Claude prompt','secondary',()=>{promptFocusVersion=r.version;promptQuery='';tab='prompt';render();}));}add(c,node('pre','code',r.fullText),button('Compare to current','secondary',()=>request('compare',{version:r.version})));main.appendChild(c);}
    } else {
      const c=card('Review and verification label');const warn=node('div','notice',d.statusCurrent===false?'This manual status predates the latest code edits. Recheck before relying on it.':d.statusCurrent===null?'This status has no saved code-snapshot link (legacy or never updated). It is a manual claim, not an executed test.':'This status was manually selected for the tracked code snapshot, not verified by an executed task.');c.appendChild(warn);
      const sel=node('select','select');['Untested','Needs review','Tests passed','Tests failed','Manually reviewed','Not sure'].forEach(value=>{const opt=node('option','',value);opt.value=value;sel.appendChild(opt);});sel.value=d.status;sel.addEventListener('change',()=>request('status',{status:sel.value}));add(c,sel);main.appendChild(c);
      const tasks=card('Recorded VS Code task evidence');
      tasks.appendChild(node('p','small muted','Task results are linked to a code snapshot. Vibe-It cannot prove that a task tested this specific function.'));
      tasks.appendChild(button('▶  Run and record a VS Code task','primary',()=>request('runTask')));
      if(!d.evidence.length)tasks.appendChild(node('p','muted','No task executions recorded yet.'));
      for(const evidence of [...d.evidence].reverse()){
        const line=node('div','line');add(line,node('b','',`${evidence.taskName}: ${evidence.outcome}`),node('span','',`${date(evidence.time)} · ${evidence.current?'Same tracked code snapshot':'Code changed since task'} · coverage not established`));tasks.appendChild(line);
      }
      main.appendChild(tasks);
      const notes=card('Developer notes');const textarea=node('textarea','inputArea');textarea.value=d.notes;textarea.placeholder='Record questions, decisions, and what still needs checking…';textarea.setAttribute('aria-label','Developer notes');notes.appendChild(textarea);notes.appendChild(button('Save notes','primary',()=>request('notes',{notes:textarea.value})));main.appendChild(notes);
    }
    rail.appendChild(node('h3','','CONTRIBUTION DETAILS'));
    add(rail,subTitle('Source',d.tool),subTitle('Model',d.model),subTitle('Capture method',d.captureMethod),subTitle('Provenance',d.provenance),subTitle('Created',date(d.recordedAt)),subTitle('Recorded status',d.status));
    if(d.provenance==='unknown')add(rail,node('div','notice','Source provenance is not verified.'));
    add(rail,button('Open in editor','secondary',()=>request('reveal')),button('Copy contribution JSON','secondary',()=>request('copy')));
    const foot=node('p','small muted','Annotations are stored locally in VS Code workspace state; file checkpoints are stored separately in extension storage. Review prompts and code before exporting.');foot.style.marginTop='30px';rail.appendChild(foot);
  }
  window.addEventListener('message',event=>{if(event.data?.type==='goStory'){tab='story';render();}if(event.data?.type==='snapshot'){state=event.data;if(state.openHistory)tab='history';render();}});
  document.addEventListener('keydown',event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'){event.preventDefault();const search=document.querySelector('.search');search?.focus();search?.select();}});
  vscode.postMessage({type:'ready'});
})();
