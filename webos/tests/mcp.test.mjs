// Original synthetic workbooks and grants. No real storage or inference.
import assert from 'node:assert/strict';
import test from 'node:test';
import {createChatEditor} from '../chat-editor.mjs';
import {gridcraftServer} from '../mcp.mjs';

function setup(){
  const control=new AbortController(),calls=[],marks=[],released=[],grants=new WeakSet();
  const sheet={instanceId:'i',sessionId:'s',documentId:'1',resourceId:'draft:1',revision:'1',
    inputGeneration:0,sheet:'Sheet1',sheetIndex:0,protected:false,visibility:'Visible',mode:'Ready',selection:'H4'};
  let held=false,admit;
  const editor=createChatEditor({
    state:async()=>({...sheet}),generation:()=>sheet.inputGeneration,
    authorize:async(token,target)=>{
      assert.equal(target.operation,'gridcraft-mcp');
      return grants.delete(token);
    },
    holdStep(){
      assert.equal(held,false);
      held=true;
      return {settled:Promise.resolve(),release(){held=false;}};
    },
    async issue(owner,call,before,check){
      if(admit)await admit();
      check();calls.push(call);
      if(call.name==='set_cell')sheet.revision=String(Number(before.revision)+1);
      return {isError:false,content:[{type:'text',text:'ok'}]};
    },
    mark:(...args)=>marks.push(args),release:owner=>released.push(owner)
  });
  const grant=()=>{const token={};grants.add(token);return token;};
  const opened=editor.openWriter(control.signal,()=>!control.signal.aborted,()=>{});
  const write=async(name,args={},token=grant())=>(await opened).write('gridcraft-mcp',{name,arguments:args},token,()=>{});
  return {control,calls,marks,released,grant,sheet,opened,write,delay:f=>{admit=f;}};
}

test('agent selection and one-use permission are independent of keyboard focus',async()=>{
  const f=setup(),token=f.grant();
  await f.write('select',{range:'B2:C2'},token);
  assert.deepEqual(f.marks[0].slice(1),['Sheet1','B2:C2']);
  await assert.rejects(f.write('select',{range:'A1'},token));
  await assert.rejects(f.write('select',{range:'A1'},{}));
  assert.equal(f.sheet.selection,'H4');
  f.sheet.selection='K1';f.sheet.inputGeneration++;
  await f.write('set_cell',{cell:'B2',input:5});
  assert.equal(f.sheet.selection,'K1');
  f.control.abort();
  assert.deepEqual(f.released,[f.marks[0][0]]);
  await assert.rejects(f.write('get_cell',{cell:'A1'}));
  assert.equal(f.calls.length,2);
});

test('stale revisions require a read and never follow a different owner, session or sheet',async()=>{
  const f=setup();
  await f.opened;f.sheet.revision='2';
  assert.equal((await f.write('set_cell',{cell:'B2',input:4})).applied,false);
  assert.equal((await f.write('undo')).applied,false);
  await f.write('get_cell',{cell:'B2'});
  await f.write('set_cell',{cell:'B2',input:5});
  assert.deepEqual(f.calls.map(c=>c.name),['get_cell','set_cell']);
  for(const key of ['instanceId','sessionId','documentId','resourceId','sheet','sheetIndex','protected','visibility','mode']){
    const old=f.sheet[key];f.sheet[key]='changed';
    await assert.rejects(f.write('read_range',{range:'A1'}));
    f.sheet[key]=old;
  }
  assert.equal(f.calls.length,2);
});

test('unsupported commands, sheet jumps, bad shapes and unsafe formulas never reach dispatch',async()=>{
  const f=setup();
  for(const [name,args] of [
    ['read_range',{range:'Sheet2!A1'}],['read_range',{range:'A1',sheet:'Sheet2'}],
    ['read_range',{range:'A1:Z10'}],['read_range',{range:'A0'}],
    ['write_range',{range:'A1:B2',values:[[1,2],[3]]}],
    ['write_range',{range:'XFD1048576',values:[[1,2]]}],
    ['write_range',{range:'B2',values:[['=B2']]}],
    ['set_cell',{cell:'B2',input:'=INDIRECT("A1")'}],
    ['execute_command',{command:'file.open',params:{path:'other.xlsx'}}],
    ['execute_command',{command:'cell.set',params:{cell:'A1',input:1,doc:1}}],
    ['execute_command',{command:'selection.set',params:{range:'A1',active:'B2'}}],
    ['format_range',{range:'A1',fontName:'test'}],['undo',{steps:2}],['grid-set-cell',{cell:'A1',input:3}]
  ])await assert.rejects(f.write(name,args));
  assert.equal(f.calls.length,0);
  await f.write('execute_command',{command:'cell.set',params:{cell:'A1',input:4}});
  assert.equal(f.calls.length,1);
});

test('cancellation before commit revokes the queued request',async()=>{
  const f=setup();
  f.delay(()=>f.control.abort());
  await assert.rejects(f.write('set_cell',{cell:'B2',input:42}));
  assert.deepEqual(f.calls,[]);
});

test('the native registry drives the namespace and only the linked window can receive a tool',async()=>{
  let target=null;
  const calls=[],tools=[{name:'future_tool'}];
  const dispatch=gridcraftServer((list,fn)=>{assert.equal(list,tools);return fn;},tools,{
    state:()=>({linked:target}),
    async open(app){return {app,window:'9',next:'ready'};},
    async share(window){return target={link:'a',app:'gridcraft',separateCursor:true,window,path:'Untitled'};},
    async gridcraft(link,name,args,signal,request){calls.push({link,name,args,request});return {content:[]};}
  });
  const signal=new AbortController().signal;
  for(const path of ['/tmp/a.xlsx','/workspace/.hidden/a.xlsx','/workspace/../a.xlsx','/workspace/other.docx'])
    assert.equal((await dispatch('open_workbook',{path},null,signal)).result.isError,true);
  assert.equal((await dispatch('new_workbook',{},null,signal)).link,'a');
  const request={tool:'mcp__gridcraft__future_tool',operation:'op_'+'0'.repeat(32)};
  await dispatch('future_tool',{window:9,doc:9,example:1},'a',signal,request);
  for(const args of [{window:17},{doc:3}])
    assert.equal((await dispatch('future_tool',args,'a',signal)).result.isError,true);
  target={...target,link:'b'};
  assert.equal((await dispatch('future_tool',{},'a',signal)).result.isError,true);
  assert.deepEqual(calls,[{name:'future_tool',link:'a',args:{example:1},request}]);
});

test('bound table, chart, sorting and filter arguments to the linked rectangle',async()=>{
  const f=setup();
  for(const [name,args] of [
    ['filter',{range:'A1:B4',column:'C',values:['a']}],
    ['filter',{range:'A1:B4',column:'B',clear:true,values:['a']}],
    ['filter',{column:'A',clear:true}],
    ['sort_range',{range:'B2:C5',keys:['A'],header:true}],
    ['sort_range',{range:'A1:B4',keys:['A','A desc'],header:false}],
    ['sort_range',{range:'A1:B4',keys:['A backwards'],header:true}],
    ['insert_chart',{range:'A1:B4',type:'column',at:'Sheet2!C1'}],
    ['create_table',{range:'A1:B4',style:'Other'}],
    ['execute_command',{command:'data.sort',params:{keys:['A']}}],
  ])await assert.rejects(f.write(name,args));
  assert.equal(f.calls.length,0);
  await f.write('sort_range',{range:'A1:B4',keys:['A desc','B'],header:true});
  await f.write('filter',{range:'A1:B4',column:'A',values:['a','c']});
  assert.deepEqual(f.marks[0].slice(1),['Sheet1','A1:B4']);
  assert.equal(f.sheet.selection,'H4');
});

test('capture requires a fresh one-use grant, a stable sheet and an explicit workspace PNG',async()=>{
  const f=setup(), token=f.grant(), args={path:'/workspace/Documents/shot.png'};
  for(const path of ['shot.png','/workspace/../shot.png','/workspace/.private/p.png','/workspace/a.xlsx','/workspace//a.png'])
    await assert.rejects(f.write('screenshot',{path}));
  await f.write('screenshot',args,token);
  await assert.rejects(f.write('screenshot',args,token));
  f.sheet.revision='2';
  assert.equal((await f.write('screenshot',args)).applied,false);
  assert.equal(f.calls.length,1);
  await f.write('get_cell',{cell:'A1'});
  f.delay(()=>f.control.abort());
  await assert.rejects(f.write('screenshot',args));
  assert.equal(f.calls.length,2);
});
