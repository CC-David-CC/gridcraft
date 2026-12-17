import test from 'node:test';
import assert from 'node:assert/strict';
import {createChatEditor} from '../chat-editor.mjs';

test('only the exact native state of a confirmed AutoSave can continue a live edit',async()=>{
  const item='a1b2c3d4-0000-0000-0000-000000000000';
  const pin=(version,sha='a',path='work.xlsx')=>JSON.stringify({path,sha256:sha.repeat(64),acceptedRevision:item+'.'+version});
  const binding=pin(1), saved=pin(2,'b');
  const sheet={instanceId:'i',sessionId:'s',documentId:'1',resourceId:'work.xlsx',inputGeneration:4,
    revision:'23',autosave:true,binding,sheet:'Sheet1',visibility:'Visible',mode:'Ready',
    selection:'A1',cell:'A1',protected:false,history:{depth:1,label:'Edit',redoDepth:0,redo:null}};
  let state=sheet;
  const proof={from:40,to:46,revision:'23',generation:4,binding,saved};
  let receipt=proof;
  const editor=createChatEditor({state:async()=>structuredClone(state),savedStep:()=>receipt});
  const before=await editor.capture();
  const clean={...sheet,revision:'24',binding:saved};
  state=clean;
  const continueStep=()=>editor.afterAutosave(before.stamp,40,46);
  assert.deepEqual(await continueStep(),await editor.capture());
  await assert.rejects(editor.afterAutosave(before.stamp,39,46));
  await assert.rejects(editor.afterAutosave(before.stamp,40,47));
  for(const patch of [
    {inputGeneration:5},{revision:'23'},{revision:'25'},{selection:'A2'},{cell:'B1'},{sheet:'Other'},{autosave:false},
    {history:{...sheet.history,label:'Other'}},{mode:'Edit'},{protected:true},{binding:pin(2,'c')},
    {resourceId:'other.xlsx'},{documentId:'3'},{instanceId:'new'},{sessionId:'another'}
  ]){
    state={...clean,...patch};
    await assert.rejects(continueStep(),JSON.stringify(patch));
  }
  for(const other of [pin(3),pin(2,'a','other.xlsx'),pin(2).replace('a1b2c3d4','eeff0011'),binding]){
    receipt={...proof,saved:other};
    state={...clean,binding:other};
    await assert.rejects(continueStep());
  }
  state=clean;
  for(const other of [null,{...proof,generation:3},{...proof,revision:'22'},{...proof,binding:saved}]){
    receipt=other;
    await assert.rejects(continueStep());
  }
});

function setup() {
  const sheet = {instanceId:'instance', sessionId:'session', documentId:'1', resourceId:'draft:1',
    inputGeneration:1, revision:'9', sheet:'Budget', visibility:'Visible', mode:'Ready', selection:'C3'};
  const calls = [], candidate = {}, grants = [];
  let during;
  const editor = createChatEditor({
    generation:()=>sheet.inputGeneration,
    state:async()=>structuredClone(sheet),
    authorize:async (caller,target)=>{
      grants.push(target);
      await during?.();
      return caller===candidate;
    },
    async run(command,params) {
      calls.push({command,params});
      if(command==='sheet.read')return {sheet:sheet.sheet,range:params.range,values:[['35']],history:'private'};
      sheet.revision=String(Number(sheet.revision)+1);
      if(sheet.history){
        sheet.history=command==='edit.undo'
          ?{depth:sheet.history.depth-1,label:'Typed',redoDepth:sheet.history.redoDepth+1,redo:sheet.history.label}
          :{depth:sheet.history.depth+1,label:'Set Values',redoDepth:0,redo:null};
      }
      return {cells:params.values?.flat().length};
    }
  });
  return {editor,sheet,calls,grants,candidate,simulate(fn){during=fn;}};
}

test('a single review fills the exact rows through one native edit, preserving formula text',async()=>{
  const f=setup(), {stamp}=await f.editor.capture();
  const values=[['Title','Fee'],['Items','35'],['Total','=SUM(B2:B2)']];
  const args={range:'A1:B3',values};
  const review=await f.editor.review('grid-set-cells',args,stamp);
  assert.deepEqual(review.rows.at(-1),['B3',values[2][1]]);
  const {result}=await f.editor.execute('grid-set-cells',args,stamp,f.candidate,()=>{});
  assert.deepEqual(f.calls,[{command:'range.setValues',params:{sheet:'Budget',range:'A1:B3',values}}]);
  assert.deepEqual(result,{status:'edited',range:'A1:B3'});
  assert.equal(f.grants[0].operation,'grid-set-cells');
});

test('delayed authorization cannot move an edit to another sheet, cell selection or revision',async()=>{
  for(const change of [{revision:'10'},{documentId:'2'},{inputGeneration:2},{selection:'B4'},{sheet:'Income'},{mode:'Editing'}]){
    const f=setup(), {stamp}=await f.editor.capture();
    f.simulate(()=>Object.assign(f.sheet,change));
    await assert.rejects(f.editor.execute('grid-set-cell',{cell:'A1',input:'99'},stamp,f.candidate,()=>{}));
    assert.equal(f.calls.length,0);
  }
});

test('disallow extra, malformed, hidden, external, unbounded and misleading instructions',async()=>{
  const f=setup(), {stamp}=await f.editor.capture();
  for(const args of [
    {range:'A1:B1',values:[['1']]},{range:'A1:A17',values:[['1']]},{range:'A1',values:[['']]},
    {range:'B1:A1',values:[['3']]},{range:'A1',values:[['7']],sheet:'Other'},
    ...['=CUSTOM("abc")','=A1+4','=SUM(A1:A2)','=SUM(C1:C1001)','=Other!B1','\u202e123','  =C1','1\n2'].map(input=>({range:'A1',values:[[input]]}))
  ])await assert.rejects(f.editor.review('grid-set-cells',args,stamp));
  for(const range of ['A0','A1048577','XFE1','A1:ZZZ200','A1,A3','B2:C10']){
    await assert.rejects(f.editor.review('grid-read-cells',{range},stamp));
  }
  await assert.rejects(f.editor.review('grid-set-cell',{cell:'A1:B4',input:'password'},stamp));
  await assert.rejects(f.editor.review('file.save',{path:'Unrelated.xlsx'},stamp));
  assert.equal(f.calls.length,0);
});

test('share only the reviewed sheet and cells, with explicit formula mode',async()=>{
  const f=setup(), {stamp}=await f.editor.capture();
  const {result}=await f.editor.execute('grid-read-cells',{range:'C4'},stamp,f.candidate,()=>{});
  assert.deepEqual(result,{sheet:'Budget',range:'C4',formulas:false,values:[['35']]});
  assert.deepEqual(f.calls,[{command:'sheet.read',params:{range:'C4',formatted:true,sheet:'Budget',formulas:false}}]);
  f.sheet.protected=true;
  const latest=await f.editor.capture();
  await assert.rejects(f.editor.review('grid-read-cells',{range:'A1',formulas:true},latest.stamp));
  await assert.rejects(f.editor.review('grid-format-cells',{range:'A1',style:'bold',enabled:true},latest.stamp));
});

test('a fresh account grant and a current chat context are both necessary',async()=>{
  const f=setup();
  f.sheet.binding='current';
  f.sheet.autosave=true;
  const {stamp}=await f.editor.capture();
  const args={range:'B1',style:'bold',enabled:true};
  assert.match((await f.editor.review('grid-format-cells',args,stamp)).details,/AutoSave is on/);
  await assert.rejects(f.editor.execute('grid-format-cells',args,stamp,{},()=>{}));
  await assert.rejects(f.editor.execute('grid-format-cells',args,stamp,f.candidate,()=>{throw Error('Chat closed');}));
  assert.equal(f.calls.length,0);
});

test('Undo and Redo use current native history across both paths, never an earlier snapshot',async()=>{
  async function edited(){
    const f=setup();
    f.sheet.history={depth:1,label:'Typed',redoDepth:0,redo:null};
    const {stamp}=await f.editor.capture();
    const edit=await f.editor.execute('grid-set-cell',{cell:'A1',input:'35'},stamp,f.candidate,()=>{});
    assert.equal(f.editor.commands.filter(x=>x.id==='grid-history').length,1);
    await f.editor.execute('grid-read-cells',{range:'A1'},edit.stamp,f.candidate,()=>{});
    return {...f,stamp:edit.stamp};
  }
  const f=await edited();
  assert.equal(await f.editor.history('undo',f.stamp,()=>{}),true);
  assert.equal(f.calls.at(-1).command,'edit.undo');
  await assert.rejects(f.editor.history('undo',f.stamp,()=>{}));
  const current=await f.editor.capture();
  const redo=await f.editor.execute('grid-history',{direction:'redo'},current.stamp,f.candidate,()=>{});
  assert.deepEqual(redo.result,{status:'redone'});
  assert.equal(f.calls.at(-1).command,'edit.redo');
  await assert.rejects(f.editor.history('redo',redo.stamp,()=>{}),{name:'HistoryEmptyError'});
  f.sheet.binding='saved by AutoSave';
  await assert.rejects(f.editor.history('undo',redo.stamp,()=>{}));
  const saved=await f.editor.capture();
  assert.equal(await f.editor.history('undo',saved.stamp,()=>{}),true);
  const typed=await f.editor.capture();
  assert.deepEqual((await f.editor.execute('grid-history',{direction:'undo'},typed.stamp,f.candidate,()=>{})).result,
    {status:'undone'});
  assert.equal(f.sheet.history.redo,'Typed');
  for(const change of [{inputGeneration:2},{revision:'11'},{sheet:'Other'},{history:{depth:4,label:'Typed',redo:null}}]){
    const g=await edited();
    Object.assign(g.sheet,change);
    await assert.rejects(g.editor.history('undo',g.stamp,()=>{}));
    assert.equal(g.calls.filter(x=>x.command==='edit.undo').length,0);
  }
  const h=await edited();
  await assert.rejects(h.editor.history('undo',h.stamp,()=>{throw Error('Stopped');}));
  assert.equal(h.calls.filter(x=>x.command==='edit.undo').length,0);
  const stopped=Object.assign(()=>{},{refresh:async()=>{throw Error('Permission changed');}});
  await assert.rejects(h.editor.execute('grid-set-cell',{cell:'A1',input:'789'},h.stamp,h.candidate,stopped));
  await assert.rejects(h.editor.history('undo',h.stamp,stopped));
  assert.equal(h.calls.length,2);
});
