import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

function demo(){
  const nodes = {labCode:{tagName:'TEXTAREA'},labExample:{},labDownload:{},labMessage:{},labFile:{},labSize:{}};
  const files = [];
  const document = {getElementById:k=>nodes[k],querySelectorAll:()=>[],
    createElement:()=>({click(){files.push(this);}})};
  const URL = {createObjectURL:blob=>blob,revokeObjectURL(){}};
  const code=readFileSync(new URLGlobal('./central/app.js',import.meta.url),'utf8');
  vm.runInNewContext(code,{document,URL,Blob,setTimeout:fn=>fn()});
  return {...nodes,files};
}
const URLGlobal = URL;

test('sem API ou conta, o editor preserva o rascunho e baixa somente texto em UTF-8',async()=>{
  const {labCode,labExample,labDownload,files}=demo();
  labCode.value='print("ação")';
  labExample.value='lista';
  labExample.onchange();
  assert.match(labCode.value,/tarefas/);
  labExample.value='estudos';
  labExample.onchange();
  labDownload.onclick();
  assert.equal(files.length,1);
  assert.equal(files[0].download,'estudos.py');
  assert.equal(await files[0].href.text(),'print("ação")');
});

test('o limite de 128 KiB considera bytes e o nome de download é controlado',()=>{
  const {labCode,labExample,labDownload,files}=demo();
  labCode.value='á'.repeat(65537);
  labCode.oninput();
  assert.equal(labDownload.disabled,true);
  labDownload.onclick();
  assert.equal(files.length,0);
  labCode.value='á'.repeat(65536);
  labExample.value='../../outro';
  labExample.onchange();
  labDownload.onclick();
  assert.equal(files[0].download,'estudos.py');
});
