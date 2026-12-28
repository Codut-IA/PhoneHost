// node --test test-editor.mjs — rede, editor e relógio simulados
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const source = ['app','cliente'].map(name =>
  readFileSync(new URL('./central/'+name+'.js',import.meta.url),'utf8')).join('\n');
const tick = () => new Promise(resolve=>setImmediate(resolve));
function editor(id=7) {
  const nodes=new Map(), requests=[], timers=new Map(), messages=[];
  function node(key) {
    if (!nodes.has(key)) nodes.set(key,{
      value:'',textContent:'',setAttribute(){},removeAttribute(){},addEventListener(){},
      showModal(){this.open=true;},close(){this.open=false;},reset(){},focus(){},
      getClientRects:()=>[1],querySelector:s=>node(s.startsWith('button')?'saveFile':s)
    });
    return nodes.get(key);
  }
  node('editorForm').tagName='FORM';
  const context=vm.createContext({
    document:{getElementById:node,querySelector:node,querySelectorAll:()=>[],addEventListener(){}},
    window:{addEventListener(){}},location:{hash:'#arquivos'},Blob,AbortController,messages,
    setTimeout(fn,ms){timers.set(fn,ms);return fn;},clearTimeout(fn){timers.delete(fn);},
    fetch(url,{body,signal}) {
      return new Promise((resolve,reject)=>{
        signal?.addEventListener('abort',()=>reject(Error('abortado')),{once:true});
        requests.push({url,data:JSON.parse(body),signal,
          reply:(status,data={})=>resolve(Response.json(data,{status}))});
      });
    }
  });
  vm.runInContext(source+`
    session++;
    user={login:'ana',expires:Date.now()/1000+3600};
    refreshFiles=async text=>messages.push(text);
    openEditor(${id},'main.py','',${id?3:null});
  `,context);
  requests.shift().reply(401);
  node('code').value='print(42)';
  const submit=()=>node('editorForm').onsubmit({preventDefault(){},currentTarget:node('editorForm')});
  return {requests,node,submit,messages,timers,context,
    check:()=>node('checkSave').onclick({preventDefault(){},currentTarget:node('checkSave')}),
    timeout(){const fn=[...timers].find(([,ms])=>ms===25000)?.[0];assert.ok(fn);fn();}};
}

test('espera limitada, dois toques e conferência da revisão sem reenviar o script',async()=>{
  const p=editor();
  await tick();
  const save=p.submit();
  await p.submit();
  assert.equal(p.requests.length,1);
  assert.equal(p.node('code').readOnly,true);
  p.timeout();
  await save;
  assert.equal(p.node('code').readOnly,false);
  assert.equal(p.node('code').value,'print(42)');
  assert.equal(p.node('checkSave').hidden,false);
  assert.equal(p.node('changes').textContent,'Sem confirmação');
  assert.equal(p.requests[0].data.revision,3);
  const check=p.check();
  await p.check();
  assert.deepEqual(p.requests.map(x=>x.url),['/api/save','/api/read']);
  assert.deepEqual(p.requests[1].data,{account:'ana',id:7});
  p.requests[1].reply(200,{name:'main.py',body:'print(42)',revision:4});
  await check;
  assert.equal(p.node('editor').open,false);
  assert.equal(p.messages.length,1);
  assert.equal(p.timers.size,0);
});

test('arquivo novo usa a lista da própria conta e mantém rascunho divergente',async()=>{
  const p=editor(null);
  await tick();
  const save=p.submit();
  p.requests[0].reply(503);
  await save;
  const check=p.check();
  p.requests[1].reply(200,{login:'ana',files:[{id:15,name:'main.py'}]});
  await tick();
  assert.deepEqual(p.requests[2].data,{id:15,account:'ana'});
  p.requests[2].reply(200,{name:'main.py',body:'versão diferente',revision:1});
  await check;
  assert.equal(p.messages.length,0);
  assert.equal(p.node('editor').open,true);
  assert.equal(p.node('code').value,'print(42)');
  assert.equal(p.node('saveFile').disabled,false);
  assert.equal(p.requests.length,3);
});

test('mudança de conta, conflito e falha de leitura não autorizam nova gravação',async()=>{
  const p=editor(null);
  await tick();
  const save=p.submit();
  p.requests[0].reply(409,{error:'Nome em uso'});
  await save;
  const check=p.check();
  p.requests[1].reply(200,{login:'outra',files:[{id:2,name:'main.py'}]});
  await check;
  assert.equal(p.requests.length,2);
  const second=p.check();
  p.timeout();
  await second;
  assert.equal(p.node('code').readOnly,false);
  assert.equal(p.messages.length,0);
  assert.deepEqual(p.requests.map(x=>x.url),['/api/save','/api/state','/api/state']);
  assert.equal(p.timers.size,0);
});

test('saída durante a gravação cancela a espera e não fecha o editor de outra sessão',async()=>{
  const p=editor();
  await tick();
  const saving=p.submit();
  vm.runInContext("session++; byId('editor').close(); clearEditor(); openEditor(8,'outro.py','outro',1);",p.context);
  await saving;
  assert.equal(p.requests[0].signal.aborted,true);
  assert.equal(p.timers.size,0);
  assert.equal(p.node('code').value,'outro');
  assert.equal(p.node('editor').open,true);
  assert.equal(p.node('checkSave').hidden,true);
  assert.equal(p.messages.length,0);
});
