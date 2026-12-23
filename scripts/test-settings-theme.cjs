'use strict';
// Isolated VS Code theme integration tests; no user settings or network are touched.
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const oldLoad = Module._load;
const saved = new Map();
let currentTheme='My Dark Theme', kind=1, response='Switch to Light', workspaceOverride=false, automatic=false, throwUpdate=false;
const updates=[], alerts=[];
const colors={Dark:1, Light:2, HighContrast:3, HighContrastLight:4};
const vscode={
 ColorThemeKind:colors, ConfigurationTarget:{Global:1},
 window:{activeColorTheme:{get kind(){return kind;}},
   showInformationMessage: async(...args)=>{alerts.push(args[0]);return response;},
   showWarningMessage:async(msg)=>{alerts.push(msg);return undefined;},
   showErrorMessage:async(msg)=>{alerts.push(msg);return undefined;}},
 workspace:{getConfiguration(section){
   if(section==='window')return {get:()=>automatic};
   assert.equal(section,'workbench');return {
     get:(key)=>key==='colorTheme'?currentTheme:key==='preferredLightColorTheme'?'Default Light Modern':key==='preferredDarkColorTheme'?'Default Dark Modern':undefined,
     inspect:()=>({workspaceValue:workspaceOverride?'Project Dark':undefined}),
     update:async(key,value,target)=>{assert.equal(key,'colorTheme');assert.equal(target,1);if(throwUpdate)throw new Error('readonly');updates.push(value);currentTheme=value;kind=/Light/i.test(value)?2:1;}
   };
 }}
};
Module._load=function(request,parent,isMain){if(request==='vscode')return vscode;return oldLoad.call(this,request,parent,isMain);};
const {isLightTheme,setLightThemeForVSCode}=require('../out/ui/ThemePreference');
const ctx={globalState:{get:(key)=>saved.get(key),update:async(key,value)=>{saved.set(key,value);}}};
(async()=>{
try{
 assert.equal(isLightTheme(),false);
 assert.equal(await setLightThemeForVSCode(ctx,true),true);
 assert.deepEqual(updates,['Default Light Modern']);assert.equal(isLightTheme(),true);
 assert.equal(saved.get('vibeit.appearance.previousNonLightTheme'),'My Dark Theme');
 assert.equal(await setLightThemeForVSCode(ctx,false),true);
 assert.equal(currentTheme,'My Dark Theme');
 assert.equal(await setLightThemeForVSCode(ctx,false),true);assert.equal(updates.length,2,'idempotent');
 response=undefined;assert.equal(await setLightThemeForVSCode(ctx,true),false);assert.equal(updates.length,2,'canceled');
 response='Switch to Light';workspaceOverride=true;
 assert.equal(await setLightThemeForVSCode(ctx,true),false);assert.equal(updates.length,2,'workspace override');
 workspaceOverride=false;automatic=true;
 assert.equal(await setLightThemeForVSCode(ctx,true),false);assert.equal(updates.length,2,'automatic color scheme');
 automatic=false;throwUpdate=true;
 assert.equal(await setLightThemeForVSCode(ctx,true),false);assert.equal(updates.length,2,'update failure');
 throwUpdate=false;kind=4;assert.equal(isLightTheme(),true,'high-contrast light');
 console.log('PASS: VS Code-wide light/dark toggle, previous-theme restore, cancellation, workspace override, auto scheme, errors and high contrast.');
}finally{Module._load=oldLoad;}
})().catch(error=>{console.error(error);process.exitCode=1;});
