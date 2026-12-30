import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

function demo(){
  const nodes = {labCode:{tagName:'TEXTAREA'},labExample:{},labDownload:{},labMessage:{},labFile:{},labSize:{},labPending:{},labConfirm:{},labNext:{}};
  const files = [];
  const listeners = new Map();
  const window = {
    addEventListener(type,fn){listeners.set(type,fn);},
    removeEventListener(type,fn){if (listeners.get(type)===fn) listeners.delete(type);}
  };
  const document = {getElementById:k=>nodes[k],querySelectorAll:()=>[],
    createElement:()=>({click(){files.push(this);}})};
  const URL = {createObjectURL:blob=>blob,revokeObjectURL(){}};
  const code=readFileSync(new URLGlobal('./central/app.js',import.meta.url),'utf8');
  vm.runInNewContext(code,{document,window,URL,Blob,setTimeout:fn=>fn()});
  return {...nodes,files,listeners};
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

function paste(editor,text,start=0,end=editor.value.length) {
  editor.selectionStart=start;
  editor.selectionEnd=end;
  let blocked=false;
  editor.onpaste({clipboardData:{getData(type){
    assert.equal(type,'text/plain');
    return text;
  }},preventDefault(){blocked=true;}});
  return blocked;
}

test('colar além de 128 KiB preserva o exemplo e avisa sobre o conteúdo que será baixado',()=>{
  const {labCode,labMessage,labDownload}=demo();
  const old=labCode.value;
  for (const text of ['a'.repeat(131072)+'FIM','á'.repeat(65537),'🐍'.repeat(32769)]) {
    assert.equal(paste(labCode,text),true);
    assert.equal(labCode.value,old);
    assert.match(labMessage.textContent,/128 KiB/);
    assert.equal(labDownload.disabled,false);
  }
});

test('desconta a seleção, normaliza quebras do Windows e aceita o limite exato',()=>{
  const {labCode}=demo();
  labCode.value='a'.repeat(131072);
  assert.equal(paste(labCode,'á',4,5),true);
  assert.equal(paste(labCode,'á',4,6),false);
  assert.equal(paste(labCode,'a\r\nb',0,3),false);
  assert.equal(paste(labCode,'🐍',0,4),false);
});

test('entrada sem evento de colagem mantém o texto completo e bloqueia download excessivo',()=>{
  const html=readFileSync(new URL('./central/index.html',import.meta.url),'utf8');
  assert.doesNotMatch(html.match(/<textarea[^>]*id="labCode"[^>]*>/)[0],/maxlength/i);
  const {labCode,labDownload,files}=demo();
  labCode.value='x'.repeat(131072)+'FIM';
  labCode.oninput();
  labDownload.onclick();
  assert.equal(files.length,0);
  assert.ok(labCode.value.endsWith('FIM'));
  labCode.value='ok';
  labCode.oninput();
  assert.equal(labDownload.disabled,false);
});

test('rascunhos em outros exemplos também protegem a saída até a confirmação individual',()=>{
  const p=demo();
  const edit=text=>{p.labCode.value=text;p.labCode.oninput();};
  assert.equal(p.listeners.has('beforeunload'),false);
  edit('print(1)');
  p.labExample.value='lista';
  p.labExample.onchange();
  assert.match(p.labPending.textContent,/estudos.py/);
  assert.equal(p.labNext.hidden,false);
  edit('print(2)');
  p.labDownload.onclick();
  assert.equal(p.labConfirm.hidden,false);
  assert.ok(p.listeners.has('beforeunload'));
  p.labConfirm.onclick();
  const event={preventDefault(){this.prevented=true;}};
  p.listeners.get('beforeunload')(event);
  assert.equal(event.prevented,true);
  assert.doesNotMatch(p.labPending.textContent,/lista.py/);
  p.labNext.onclick();
  assert.equal(p.labExample.value,'estudos');
  assert.equal(p.labCode.value,'print(1)');
  p.labDownload.onclick();
  p.labConfirm.onclick();
  assert.equal(p.listeners.has('beforeunload'),false);
  assert.equal(p.labPending.textContent,'');
});

test('uma solicitação antiga não confirma texto novo e desfazer libera a saída',()=>{
  const p=demo();
  const initial=p.labCode.value;
  p.labCode.value='rascunho';
  p.labCode.oninput();
  p.labDownload.onclick();
  p.labCode.value='rascunho novo';
  p.labCode.oninput();
  assert.equal(p.labConfirm.hidden,true);
  p.labConfirm.onclick();
  assert.equal(p.listeners.has('beforeunload'),true);
  p.labCode.value=initial;
  p.labCode.oninput();
  assert.equal(p.listeners.has('beforeunload'),false);
});

test('o atalho percorre os três rascunhos sem descartar nenhum',()=>{
  const p=demo();
  for (const id of ['estudos','lista','orcamento']) {
    p.labExample.value=id;
    p.labExample.onchange();
    p.labCode.value='print("'+id+'")';
    p.labCode.oninput();
  }
  for (const id of ['estudos','lista','orcamento']) {
    p.labNext.onclick();
    assert.equal(p.labCode.value,'print("'+id+'")');
  }
});
