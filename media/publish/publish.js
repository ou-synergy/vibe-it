(function(){
  'use strict';
  const vscode=acquireVsCodeApi();
  const app=document.getElementById('app');
  let snapshot={drafts:[],draft:null,annotations:[],findings:[],git:{available:false,changedFiles:[]}};
  let working={id:null,title:'',purpose:'',constraints:'',annotationIds:[]};
  let search='', section='prepare', includePrompts=false, dirty=false;
  let capsulePrompts=false, capsuleRevisions=false;
  const el=(tag,className,text)=>{const n=document.createElement(tag);if(className)n.className=className;if(text!==undefined)n.textContent=String(text);return n;};
  const add=(parent,...children)=>{children.forEach(child=>{if(child)parent.appendChild(child);});return parent;};
  const button=(label,cls,fn,disabled=false)=>{const b=el('button',cls,label);b.type='button';b.disabled=!!disabled;b.addEventListener('click',fn);return b;};
  const ask=(type,body={})=>vscode.postMessage({type,...body});
  function field(label,value,onInput,description,multi=false){
    const wrap=el('div','field'), id='f-'+label.replace(/\W/g,'').toLowerCase();
    const caption=el('label','fieldLabel',label);caption.htmlFor=id;
    const control=el(multi?'textarea':'input','fieldControl');control.id=id;control.value=value;control.maxLength=multi?4000:120;
    control.addEventListener('input',()=>{onInput(control.value); dirty=true;updateSaveState();});
    add(wrap,caption,control);
    if(description)add(wrap,el('p','helper',description));
    return wrap;
  }
  const short=(s,n=80)=>String(s||'').length>n?String(s).slice(0,n-1)+'…':String(s||'');
  const stamp=s=>{try{return new Date(s).toLocaleString();}catch{return s;}};
  function selectFromSnapshot(draft){
    working=draft?{id:draft.id,title:draft.title,purpose:draft.purpose,constraints:draft.constraints,annotationIds:[...draft.annotationIds]}:{id:null,title:'',purpose:'',constraints:'',annotationIds:[]};
    dirty=false;
  }
  function updateSaveState(){const b=document.getElementById('save-package');if(b){b.disabled=!working.title.trim()||!working.annotationIds.length;}}
  function render(){
    app.replaceChildren();
    const shell=el('div','shell'),nav=el('aside','nav'),main=el('main','main');add(shell,nav,main);app.appendChild(shell);
    add(nav,el('div','eyebrow','Vibe-It'),el('h1','brand','Publish & Review'),el('p','muted tiny','Choose what to share, or publish all in one approved action.'));
    nav.appendChild(button('+ New review package','secondary newButton',()=>{if(!confirmDiscard())return;selectFromSnapshot(null);section='prepare';ask('newDraft');render();}));
    const packages=el('nav','packageList');packages.setAttribute('aria-label','Saved review packages');
    packages.appendChild(el('h2','navTitle','Local packages'));
    if(!snapshot.drafts.length)packages.appendChild(el('p','muted tiny','No saved packages yet.'));
    for(const d of snapshot.drafts){
      const b=button(short(d.title), 'package'+(working.id===d.id?' selected':''),()=>{
        if(dirty&&!confirmDiscard()){return;}
        dirty=false; ask('selectDraft',{id:d.id});
      });
      add(b,el('span','tiny muted',d.selectedCount+' contributions · '+stamp(d.updatedAt)));packages.appendChild(b);
    }
    nav.appendChild(packages);
    const note=el('div','navFoot');add(note,el('strong','', 'Local by default'),el('p','tiny muted','Saving a package never commits, pushes, or uploads your code. Full prompts are excluded from summary exports.'));nav.appendChild(note);
    const header=el('header','pageHeader');
    const title=el('div','');add(title,el('div','eyebrow','REVIEW WORKSPACE'),el('h2','',working.id?'Prepare a trustworthy handoff':'Create a review package'));
    const actions=el('div','headerActions');
    const save=button('Save locally','primary',()=>ask('saveDraft',{title:working.title,purpose:working.purpose,constraints:working.constraints,annotationIds:working.annotationIds}),!working.title.trim()||!working.annotationIds.length);save.id='save-package';actions.appendChild(save);
    if(working.id)actions.appendChild(button('Delete…','ghost',()=>ask('deleteDraft')));
    add(header,title,actions);main.appendChild(header);
    const tabs=el('div','tabs');tabs.setAttribute('role','tablist');
    for(const [name,label] of [['prepare','1 · Prepare'],['check','2 · Check'],['share','3 · Share']]){
      const b=button(label,'tab'+(section===name?' active':''),()=>{section=name;render();});b.setAttribute('role','tab');b.setAttribute('aria-selected',section===name?'true':'false');tabs.appendChild(b);
    }
    main.appendChild(tabs);
    if(section==='prepare')renderPrepare(main);
    if(section==='check')renderCheck(main);
    if(section==='share')renderShare(main);
  }
  function confirmDiscard(){return !dirty || window.confirm('Unsaved changes to this package will be discarded. Continue?');}
  function renderPrepare(main){
    const sectionCard=el('section','panel');
    add(sectionCard,el('h3','','What is this change for?'),el('p','muted','Use one review package for one coherent task. This is a developer-defined grouping, not an inferred AI session.'));
    add(sectionCard,field('Package title',working.title,v=>working.title=v,'Example: Add priority-queue deletion'),
      field('Purpose',working.purpose,v=>working.purpose=v,'What should the change accomplish?',true),
      field('Constraints / questions for reviewers',working.constraints,v=>working.constraints=v,'What must remain unchanged? What needs extra attention?',true));
    main.appendChild(sectionCard);
    const listPanel=el('section','panel');
    const row=el('div','sectionRow');add(row,el('h3','',`Choose contributions (${working.annotationIds.length} selected)`));listPanel.appendChild(row);
    const selectionActions=el('div','buttonRow');
    add(selectionActions,button('Select all annotations','secondary',()=>{working.annotationIds=snapshot.annotations.map(a=>a.id);dirty=true;render();}),button('Clear selection','secondary',()=>{working.annotationIds=[];dirty=true;render();}));
    listPanel.appendChild(selectionActions);
    const inp=el('input','search');inp.type='search';inp.placeholder='Filter by file, model, source or status';inp.value=search;inp.setAttribute('aria-label','Filter contributions');
    inp.addEventListener('input',()=>{search=inp.value;updateContributionList(list);});listPanel.appendChild(inp);
    const list=el('div','contributions');listPanel.appendChild(list);updateContributionList(list);main.appendChild(listPanel);
    const foot=el('p','footNote','Selected contributions remain in their original local records. A package only holds references and the code hashes recorded when you save it.');main.appendChild(foot);
  }
  function updateContributionList(list){
    list.replaceChildren();const q=search.trim().toLowerCase();const records=snapshot.annotations.filter(a=>!q||[a.file,a.tool,a.model,a.provenance,a.verificationStatus].join(' ').toLowerCase().includes(q));
    if(!records.length){list.appendChild(el('p','muted','No matching contributions.'));return;}
    for(const a of records){
      const label=el('label','contribution');
      const check=el('input','checkbox');check.type='checkbox';check.checked=working.annotationIds.includes(a.id);
      check.addEventListener('change',()=>{
        if(check.checked){if(!working.annotationIds.includes(a.id))working.annotationIds.push(a.id);}
        else working.annotationIds=working.annotationIds.filter(id=>id!==a.id);
        dirty=true;updateSaveState();
        const heading=document.querySelector('.sectionRow h3');if(heading)heading.textContent=`Choose contributions (${working.annotationIds.length} selected)`;
      });
      const info=el('span','contributionInfo');add(info,el('strong','',a.file),el('span','muted tiny',`${a.tool}${a.model?' · '+a.model:''} · ${a.verificationStatus} · ${a.promptCount} recorded prompt(s)`));
      const open=button('Inspect','textButton',event=>{event.stopPropagation();ask('openStudio',{id:a.id});});
      open.addEventListener('click',event=>event.preventDefault());
      add(label,check,info);const wrap=el('div','contributionRow');add(wrap,label,open);list.appendChild(wrap);
    }
  }
  function renderCheck(main){
    if(!working.id){main.appendChild(el('p','notice','Save the package first to evaluate the selected contributions against current records.'));return;}
    if(dirty){main.appendChild(el('p','notice','Unsaved selection changes. Save the package to refresh the review findings.'));}
    const panel=el('section','panel');add(panel,el('h3','','Review readiness'),el('p','muted','Warnings are based on recorded data, not an AI judgment that the code is correct.'));
    const summary=el('div','metrics');
    for(const [value,label] of [[working.annotationIds.length,'Selected contributions'],[snapshot.currentTaskPasses,'Current snapshot task passes'],[snapshot.unverified,'No current passing task']]){
      const tile=el('div','metric');add(tile,el('strong','',String(value||0)),el('span','muted tiny',label));summary.appendChild(tile);
    }
    panel.appendChild(summary);
    if(!snapshot.findings.length)panel.appendChild(el('p','notice','No issues detected in the checks we support. That does not establish correctness or test coverage.'));
    for(const f of snapshot.findings){const n=el('div','finding');add(n,el('span','dot '+(f.severity==='needs-attention'?'warn':'info')),el('div','findingText'));add(n.lastChild,el('strong','',f.label),el('p','muted tiny',f.detail));panel.appendChild(n);}
    if(snapshot.changedSinceDraft?.length && !dirty){panel.appendChild(button('Update comparison baseline after review…','secondary',()=>ask('refreshBaseline')));}
    main.appendChild(panel);
    const git=snapshot.git;const gitPanel=el('section','panel');add(gitPanel,el('h3','','Working-tree context (read only)'));
    if(!git.available){gitPanel.appendChild(el('p','muted',git.error||'Open a Git repository to inspect working-tree changes. Git is optional.'));}
    else{
      add(gitPanel,el('p','muted',`${git.branch||'Unknown branch'} · ${short(git.head||'',12)}`),el('p','muted tiny','Files reported by Git are not automatically attributed to this package or to AI.'));
      const chosen=new Set(snapshot.annotations.filter(a=>working.annotationIds.includes(a.id)).map(a=>a.file.replaceAll('\\','/')));
      const extra=git.changedFiles.filter(f=>!chosen.has(f.replaceAll('\\','/')));
      if(extra.length){add(gitPanel,el('h4','',`${extra.length} other changed file(s) in this Git repository`));for(const f of extra.slice(0,12))gitPanel.appendChild(el('p','fileRow',f));}
      else gitPanel.appendChild(el('p','muted','No other changed paths shown by Git. This does not establish task scope.'));
    }
    main.appendChild(gitPanel);
  }
  function renderShare(main){
    const card=el('section','panel');
    add(card,el('h3','','Choose what to share'),el('p','muted','Export a local Markdown handoff. These export buttons never commit or push any data.'));
    for(const [choice,title,description] of [
      [false,'Review summary (recommended)','Purpose, selected files, recorded source categories, and verification gaps. Raw prompts, code, and snapshots excluded.'],
      [true,'Detailed prompt report','Includes captured prompts for selected annotations. Explicit confirmation is required; review for secrets before sharing.']]){
      const opt=el('label','choice'+(includePrompts===choice?' selected':''));const radio=el('input','');radio.type='radio';radio.name='privacy';radio.checked=includePrompts===choice;
      radio.addEventListener('change',()=>{includePrompts=choice;render();});const text=el('span','');add(text,el('strong','',title),el('span','muted tiny',description));add(opt,radio,text);card.appendChild(opt);
    }
    const enabled=!!working.id&&!dirty&&working.annotationIds.length>0;
    const exportActions=el('div','buttonRow');
    add(exportActions,button('Export Markdown…','primary exportButton',()=>ask('export',{detail:includePrompts?'prompts':'summary'}),!enabled),
      button('Copy summary for PR','secondary exportButton',()=>ask('copySummary'),!enabled));
    card.appendChild(exportActions);
    if(dirty)card.appendChild(el('p','notice','Save the latest package selection before exporting.'));
    else if(!working.id)card.appendChild(el('p','helper','Create and save a review package first.'));
    main.appendChild(card);
    renderCapsules(main,enabled);
  }

  function renderCapsules(main,enabled){
    const git=snapshot.git, panel=el('section','panel gitCapsules');
    add(panel,el('h3','','Share through Git or GitHub'),
      el('p','muted','Choose whether to share detailed history with teammates, post a short summary to a GitHub pull request, or both. Nothing is uploaded without your approval.'));

    // Keep the existing Source Control and local HEAD-link commands available,
    // but present them as supporting tools rather than another publishing path.
    const repo=el('div','gitRepoStatus');
    if(!git.available||!git.root||!git.head){
      repo.appendChild(el('p','notice',git.error||'Open a trusted local Git repository and make at least one commit to use Git sharing.'));
      repo.appendChild(el('p','muted tiny','You can still export a local review summary above without Git.'));
      repo.appendChild(button('Open VS Code Source Control','secondary',()=>ask('openGit')));
      panel.appendChild(repo);main.appendChild(panel);return;
    }
    add(repo,el('strong','','Git repository connected'),
      el('p','muted tiny',`Branch: ${git.branch||'Unknown'} · HEAD: ${short(git.head,12)}`),
      el('p','muted tiny','Vibe-It uses the first local workspace folder. Commit your latest code before checking annotations against HEAD.'));
    panel.appendChild(repo);

    const all=el('section','gitStep');
    add(all,el('h4','','Publish all annotations'),
      el('p','muted tiny',`${snapshot.annotations.length} current workspace annotation(s). Preview all records and changed annotated files, then commit and push in one approved action. No saved package is needed.`),
      el('p','muted tiny','Requires a named branch already synchronized with its remote and no staged changes. Commits include whole annotated files, not just highlighted regions. Raw prompts and previous code are optional.'),
      button('Preview commit & push all…','primary',()=>ask('publishAll'),!snapshot.annotations.length||!git.branch||git.branch==='(detached HEAD)'));
    panel.appendChild(all);
    add(panel,el('h3','','Share selected annotations'),el('p','muted tiny','Use the existing review package workflow to choose individual contributions.'));

    const tools=el('details','gitAdvanced');
    tools.appendChild(el('summary','','Other Git tools (optional)'));
    tools.appendChild(el('p','muted tiny','Source Control helps you commit or push code. Linking HEAD only saves a commit reference in your Review Package; it does not check annotations, save a capsule, or upload anything.'));
    if(snapshot.draft?.linkedCommit){
      tools.appendChild(el('p','muted tiny',`Saved commit reference: ${short(snapshot.draft.linkedCommit,16)} (not a code-match check).`));
    }
    const toolsRow=el('div','buttonRow');
    add(toolsRow,button('Open VS Code Source Control','secondary',()=>ask('openGit')),
      button('Link current HEAD reference','secondary',()=>ask('linkCommit'),!working.id||dirty||!git.head));
    tools.appendChild(toolsRow);panel.appendChild(tools);

    const makeStep=(heading,description)=>{
      const part=el('section','gitStep');add(part,el('h4','',heading),el('p','muted tiny',description));panel.appendChild(part);return part;
    };

    const prepare=makeStep('1 · Save a Review Capsule',
      'Select annotations in Prepare, save the Review Package, then check that each selected code region matches your latest local commit (HEAD). Matching does not prove who wrote the code.');
    const checks=snapshot.gitCheck;
    if(checks&&checks.commit===git.head){
      const list=el('div','gitResults');
      add(list,el('h4','','Commit checks'));
      for(const result of checks.checks){
        const row=el('div','gitCheck');
        const status=el('span','gitStatus '+(result.status==='matched'?'gitMatched':'gitUnmatched'),result.status==='matched'?'Matches HEAD':result.status.replaceAll('-',' '));
        const info=el('div','');add(info,el('strong','',result.path),el('p','muted tiny',result.explanation));
        add(row,status,info);
        if(result.status==='relocation-available'&&result.suggestedRange){
          const suggestion=result.suggestedRange;
          row.appendChild(button('Review exact relink…','secondary',()=>ask('relinkExact',{id:result.id,suggestedRange:suggestion})));
        }
        list.appendChild(row);
      }
      prepare.appendChild(list);
    }
    const share=el('div','gitOptions');
    const p=el('label','gitOption');const pBox=el('input','');pBox.type='checkbox';pBox.checked=capsulePrompts;pBox.addEventListener('change',()=>{capsulePrompts=pBox.checked;});
    add(p,pBox,el('span','','Include raw prompts (off by default)'));
    const r=el('label','gitOption');const rBox=el('input','');rBox.type='checkbox';rBox.checked=capsuleRevisions;rBox.addEventListener('change',()=>{capsuleRevisions=rBox.checked;});
    add(r,rBox,el('span','','Include earlier code snapshots (off by default)'));
    add(share,p,r);prepare.appendChild(share);
    const row=el('div','buttonRow');
    add(row,
      button('Check against HEAD','secondary',()=>ask('checkCapsule'),!enabled),
      button('Preview exact data','secondary',()=>ask('previewCapsule',{prompts:capsulePrompts,revisionCode:capsuleRevisions}),!enabled),
      button('Save capsule locally','primary',()=>ask('saveCapsule',{prompts:capsulePrompts,revisionCode:capsuleRevisions}),!enabled||!!(checks&&checks.checks.some(c=>c.status!=='matched'))));
    prepare.appendChild(row);
    if(!enabled){
      prepare.appendChild(el('p','helper',!working.id?'Create and save a Review Package in Prepare first.':
        dirty?'Save your updated Review Package before using Git sharing.':'Select and save at least one annotation in Prepare.'));
    }else{
      prepare.appendChild(el('p','footNote','Saving a capsule writes only to local Git notes. It does not commit or push your source code. Check the JSON preview before saving.'));
    }

    const detailed=makeStep('2 · Share detailed history with teammates (optional)',
      'Push capsules to Git notes when you want another Vibe-It user to fetch them. GitHub does not show these detailed records on the PR page. Pushing notes can share every capsule saved in your local notes reference.');
    const remote=el('div','buttonRow');
    add(remote,button('Push capsules to remote…','secondary',()=>ask('pushCapsules')),
      button('Fetch shared capsules…','secondary',()=>ask('fetchCapsules')),
      button('View capsules at HEAD','secondary',()=>ask('openCapsules')),
      button('Browse historical capsules','secondary',()=>ask('openCapsuleExplorer')),
      button('Merge fetched notes…','ghost',()=>ask('mergeCapsules')));
    detailed.appendChild(remote);

    const github=makeStep('3 · Post a summary on a GitHub pull request (optional)',
      'First push your code branch and open a GitHub pull request. Save a capsule for the PR\'s latest commit, then preview and approve the comment. Reviewers can read it on GitHub without installing Vibe-It.');
    const githubActions=el('div','buttonRow');
    add(githubActions,button('Publish to GitHub PR…','primary',()=>ask('publishGitHubPR'),!enabled),
      button('Copy capsule PR summary','secondary',()=>ask('copyCapsulePR')));
    github.appendChild(githubActions);
    github.appendChild(el('p','footNote','This posts a short comment only: no raw prompts or earlier source code, and no automatic code or Git-note push. The PR head must match the capsule commit.'));
    panel.appendChild(el('p','footNote','Git notes are stored under refs/notes/vibeit. Fetching notes and posting a GitHub comment are separate actions. Remote access and repository policies may affect sharing.'));
    main.appendChild(panel);
  }

  window.addEventListener('message',ev=>{
    if(ev.data?.type==='saved'){dirty=false;return;}
    if(ev.data?.type!=='snapshot')return;
    snapshot=ev.data;
    if(!dirty){selectFromSnapshot(snapshot.draft);}
    render();
  });
  vscode.postMessage({type:'ready'});
})();
