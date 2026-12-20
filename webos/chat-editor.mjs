/** Bounded, explicit user reviews of one change in the active GridCraft sheet. */
const range = {type:'string', minLength:2, maxLength:21};
const input = {type:'string', minLength:1, maxLength:256};
const bool = {type:'boolean'};
const list = items => ({type:'array', minItems:1, maxItems:16, items});
const command = (id, description, properties, required = Object.keys(properties)) => ({
  id, description, parameters:{type:'object', properties, required, additionalProperties:false}
});

export const commands = [
  command('grid-read-cells', 'Ask to share displayed values in the active GridCraft sheet. Use A1 or A1:B3, up to 16 cells. Set formulas true for formulas instead of calculated values.', {range, formulas:bool}, ['range']),
  command('grid-set-cell', 'Ask to enter one value in a cell on the active GridCraft sheet. Use A1 and nonempty input such as 40, =B2+C2 or =SUM(B2:B5).', {cell:{type:'string', minLength:2, maxLength:10}, input}),
  command('grid-set-cells', 'Ask to fill a rectangle on the active GridCraft sheet in one edit. Give the exact range and matching rows of nonempty strings, 16 cells at most.', {range, values:list(list(input))}),
  command('grid-format-cells', 'Ask to apply or remove a single font style on the active GridCraft sheet. Use A1 or A1:B3, up to 16 cells.', {range, style:{type:'string', enum:['bold','italic','underline']}, enabled:bool}),
  command('grid-select-cells', 'Ask to show and select cells on the active GridCraft sheet. Use A1 or A1:B3, up to 16 cells. No contents are shared.', {range}),
  command('grid-history', 'Undo or redo one change in the workbook. Changes by you and chat share the same history.',
    {direction:{type:'string',enum:['undo','redo']}})
];

const ensure = condition => {
  if (!condition) throw Error('Check the open workbook, sheet and requested cells, then ask again.');
};
function point(value) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(value);
  ensure(match);
  const col = [...match[1]].reduce((n,c) => 26*n+c.charCodeAt(0)-64, 0);
  const row = Number(match[2]);
  ensure(col <= 16384 && row <= 1048576);
  return {row,col};
}
function rectangle(value, limit = 16) {
  ensure(typeof value === 'string' && value.length <= 21);
  const bounds = value.split(':');
  ensure(bounds.length <= 2 && (bounds.length === 1 || bounds[0] !== bounds[1]));
  const first = point(bounds[0]), last = point(bounds.at(-1));
  const width = last.col-first.col+1, height = last.row-first.row+1;
  ensure(width > 0 && height > 0 && width*height <= limit);
  return {first, last, width, height};
}
function cellName({row,col}) {
  let name = '';
  while (col) {
    col--;
    name = String.fromCharCode(65+col%26) + name;
    col = Math.floor(col/26);
  }
  return name+row;
}
const ordinary = text => typeof text === 'string' && !!text.trim() && text.isWellFormed() &&
  !/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(text);
function valueOf(text, dest) {
  ensure(ordinary(text) && text.length <= 256);
  if (!text.startsWith('=')) {
    ensure(!/^[=+@]/.test(text.trimStart()) && (!text.trimStart().startsWith('-') || /^-\d+(?:\.\d+)?%?$/.test(text)));
    return text;
  }
  // Never forward arbitrary functions, links, external references, or scripts.
  const sum = /^=(?:SUM|AVERAGE|MIN|MAX|COUNT)\(([A-Z0-9:]+)\)$/i.exec(text);
  if (sum) {
    const bounds = sum[1].toUpperCase().split(':');
    const {first,last} = rectangle(bounds.length===2 && bounds[0]===bounds[1] ? bounds[0] : sum[1].toUpperCase(), 1000);
    ensure(dest.row < first.row || dest.row > last.row || dest.col < first.col || dest.col > last.col);
  } else {
    const tokens = text.slice(1).toUpperCase().split(/([+*/-])/);
    ensure(tokens.length <= 31);
    for (let i=0;i<tokens.length;i+=2) {
      if (/^\d+(\.\d+)?$/.test(tokens[i])) continue;
      point(tokens[i]);
      ensure(tokens[i] !== cellName(dest));
    }
  }
  return text;
}

function plan(id, args, state) {
  const schema = commands.find(c => c.id===id)?.parameters;
  ensure(schema && args && typeof args==='object' && !Array.isArray(args) &&
    Object.keys(args).every(k => Object.hasOwn(schema.properties,k)) &&
    schema.required.every(k => Object.hasOwn(args,k)));
  const {sheet} = state;
  if(id==='grid-history'){
    ensure(['undo','redo'].includes(args.direction) && !state.protected);
    const undo=args.direction==='undo', verb=undo?'Undo':'Redo';
    return {command:'edit.'+args.direction,params:{},review:{
      title:verb+' one change in this workbook?',confirmLabel:verb,mutation:true,
      rows:[['Active sheet',sheet]],details:'The workbook history is shared across sheets.',
      message:undo?'Undo the last change, made by you or chat.':'Restore the last change you undid.'}};
  }
  const address = id==='grid-set-cell' ? args.cell : args.range;
  const {first,width,height} = rectangle(address);
  const rows = [['Sheet',sheet],['Cells',address]];
  const params = {sheet,range:address};
  const review = {rows,mutation:false,details:'No other sheets will be shared.'};
  if (id==='grid-read-cells') {
    const {formulas=false} = args;
    ensure(typeof formulas==='boolean' && !(formulas && state.protected));
    return {command:'sheet.read',params:{...params,formatted:true,formulas},review:{...review,
      title:formulas?'Share formulas and values?':'Share displayed values?',confirmLabel:'Share cells',
      message:'Share the sheet name and '+(formulas?'formulas or displayed values':'displayed values')+' for these cells with this chat.',
      details:'No cells will change.'}};
  }
  if (id==='grid-select-cells') {
    return {command:'selection.set',params,review:{...review,title:'Select these cells?',confirmLabel:'Select cells',
      message:'Move the selection in GridCraft. The cell contents stay private.',details:'No values or formatting will change.'}};
  }
  ensure(!state.protected);
  if (id==='grid-format-cells') {
    const {style,enabled} = args;
    ensure(['bold','italic','underline'].includes(style) && typeof enabled==='boolean');
    rows.push(['Style',(enabled?'Apply ':'Remove ')+style]);
    return {command:'home.'+style,params:{...params,on:enabled},review:{...review,mutation:true,
      title:'Change cell formatting?',confirmLabel:'Change formatting',
      message:'Change the selected font style on these cells. The cell contents stay private.'}};
  }
  const single = id==='grid-set-cell';
  if (single) ensure(!address.includes(':'));
  const values = single ? [[args.input]] : args.values;
  ensure(Array.isArray(values) && values.length===height);
  values.forEach((row,y) => {
    ensure(Array.isArray(row) && row.length===width);
    row.forEach((entry,x) => {
      const dest={col:first.col+x,row:first.row+y};
      rows.push([cellName(dest),valueOf(entry,dest)]);
    });
  });
  return {command:'range.setValues',params:{...params,values},review:{...review,mutation:true,
    title:single?'Enter this value?':'Enter these values?',confirmLabel:single?'Enter value':'Enter values',
    message:'This replaces any values or formulas in the cells shown, including unsaved edits. The previous contents stay private.',
    details:'GridCraft interprets numbers, dates and formulas as if you typed them.'}};
}

// Validate the browser subset before native dispatch, including calls through
// execute_command. No implicit keyboard selection or sheet-qualified addresses.
function validateTool(name,a,s) {
  const only=(...keys)=>ensure(a && typeof a==='object' && !Array.isArray(a) &&
    Object.keys(a).every(k=>keys.includes(k)));
  const box=()=>rectangle(a.range,256);
  const cell=v=>{ensure(typeof v==='string');return point(v);};
  const flag=v=>ensure(v===undefined||typeof v==='boolean');
  const query=v=>ensure(v===undefined||ordinary(v)&&v.length<=80);
  switch(name){
    case 'execute_command': {
      only('command','params');
      const p=a.params===undefined?{}:a.params;
      ensure(typeof a.command==='string'&&p&&typeof p==='object'&&!Array.isArray(p));
      const alias=new Map([
        ['document.inspect','inspect_workbook'],['sheet.read','read_range'],
        ['selection.set','select'],['range.setValues','write_range'],
        ['cell.set','set_cell'],['cell.get','get_cell'],['edit.undo','undo'],['edit.redo','redo'],
        ['formulas.functions','list_functions'],['formulas.evaluate','evaluate_formula']
      ]).get(a.command);
      if(alias)return validateTool(alias,p,s);
      const kind=a.command.split('.')[1];
      ensure(['home.bold','home.italic','home.underline','home.numberFormat'].includes(a.command));
      const key=kind==='numberFormat'?'format':'on';
      ensure(Object.keys(p).length===2&&Object.hasOwn(p,key)&&Object.hasOwn(p,'range'));
      return validateTool('format_range',{range:p.range,[kind]:p[key]},s);
    }
    case 'inspect_workbook': only();break;
    case 'read_range':
      only('range','formatted','formulas','sheet');box();
      ensure(a.sheet===undefined||a.sheet===s.sheet);flag(a.formatted);flag(a.formulas);break;
    case 'get_cell': only('cell');cell(a.cell);break;
    case 'set_cell': only('cell','input');cell(a.cell);
      if(!Number.isFinite(a.input)&&typeof a.input!=='boolean')valueOf(a.input,cell(a.cell));break;
    case 'write_range': {
      only('range','values','parse');flag(a.parse);
      const {first,height,width}=box(), rows=a.values;
      ensure(Array.isArray(rows)&&Array.isArray(rows[0])&&rows[0].length>0&&rows.length*rows[0].length<=256);
      ensure(!a.range.includes(':')||(rows.length===height&&rows[0].length===width));
      ensure(first.row+rows.length<=1048577&&first.col+rows[0].length<=16385);
      rows.forEach((row,y)=>{
        ensure(Array.isArray(row)&&row.length===rows[0].length);
        row.forEach((v,x)=>{
          if(v===null||Number.isFinite(v)||typeof v==='boolean'||v==='')return;
          valueOf(v,{row:first.row+y,col:first.col+x});
        });
      });
      break;
    }
    case 'select': {
      only('range','active');
      const {first,last}=box();
      if(a.active!==undefined){
        const p=cell(a.active);
        ensure(p.row>=first.row&&p.row<=last.row&&p.col>=first.col&&p.col<=last.col);
      }
      break;
    }
    case 'format_range':
      only('range','bold','italic','underline','numberFormat');box();
      ensure(Object.keys(a).length>1);
      for(const key of ['bold','italic','underline'])flag(a[key]);
      ensure(a.numberFormat===undefined||['General','0','0.00','0%','0.00%','#,##0.00','"$"#,##0.00','$#,##0.00'].includes(a.numberFormat));
      break;
    case 'sort_range': {
      only('range','keys','header');
      const {first,last,width,height}=box();
      ensure(typeof a.header==='boolean'&&height>Number(a.header)&&Array.isArray(a.keys)&&
        a.keys.length>0&&a.keys.length<=width);
      const seen=new Set();
      for(const key of a.keys){
        ensure(typeof key==='string'&&/^[A-Z]{1,3}( (asc|desc))?$/.test(key));
        const col=point(key.split(' ')[0]+'1').col;
        ensure(col>=first.col&&col<=last.col&&!seen.has(col));seen.add(col);
      }
      break;
    }
    case 'filter': {
      only('range','column','values','clear','blanks');
      const {first,last,height}=box();
      ensure(height>1&&typeof a.column==='string'&&/^[A-Z]{1,3}$/.test(a.column));
      const col=point(a.column+'1').col;
      ensure(col>=first.col&&col<=last.col);flag(a.clear);flag(a.blanks);
      if(a.clear)ensure(a.values===undefined&&a.blanks===undefined);
      else ensure(Array.isArray(a.values)&&a.values.length>0&&a.values.length<=256&&
        a.values.every(v=>Number.isFinite(v)||typeof v==='boolean'||ordinary(v)&&v.length<=256));
      break;
    }
    case 'create_table':
      only('range','style','header','name');
      ensure(box().height>1&&(a.header===undefined||a.header===true));
      ensure(a.style===undefined||['TableStyleLight9','TableStyleMedium2'].includes(a.style));
      ensure(a.name===undefined||typeof a.name==='string'&&/^[A-Za-z_][A-Za-z0-9_]{0,79}$/.test(a.name));
      break;
    case 'insert_chart': {
      only('range','type','title','at');
      const {width,height}=box();
      ensure(width>1&&height>1&&['column','bar','line','pie'].includes(a.type));query(a.title);
      if(a.at!==undefined)cell(a.at);
      break;
    }
    case 'screenshot':
      only('path');
      ensure(ordinary(a.path)&&/^\/workspace\/.+\.png$/i.test(a.path)&&a.path.startsWith('/workspace/')&&
        a.path.slice(11).split('/').every(part=>part&&!part.startsWith('.')&&!part.includes('\\')));
      break;
    case 'list_commands': only('search');query(a.search);break;
    case 'list_functions': only('search','category');query(a.search);query(a.category);ensure(a.search||a.category);break;
    case 'undo':case 'redo': only('steps');ensure(a.steps===undefined||a.steps===1);break;
    case 'evaluate_formula':
      only('formula','cell');ensure(ordinary(a.formula));
      valueOf(a.formula.startsWith('=')?a.formula:'='+a.formula,a.cell?cell(a.cell):{row:0,col:0});break;
    case 'save_workbook': only('path');ensure(a.path===undefined||ordinary(a.path)&&/^\/workspace\/.+\.xlsx$/i.test(a.path));break;
    default:ensure(false);
  }
  return name;
}

export function createChatEditor({state, authorize, run, generation, holdStep, savedStep, issue, mark, release}) {
  const capture = async () => {
    const s = await state();
    ensure(s && s.mode==='Ready' && s.visibility==='Visible' && ordinary(s.sheet) && s.sheet.length<=31);
    return {...s,stamp:JSON.stringify(s)};
  };
  async function current(stamp) {
    const s = await capture();
    ensure(s.stamp===stamp);
    return s;
  }
  async function step(direction,stamp,check){
    const before=await current(stamp);
    ensure(['undo','redo'].includes(direction) && typeof check==='function' && before.history && !before.protected);
    const undo=direction==='undo', previous=before.history;
    const label=undo?previous.label:previous.redo;
    if(label===null)throw new DOMException('Nothing to '+direction+'.','HistoryEmptyError');
    ensure(typeof label==='string');
    await check.refresh?.();
    check();
    await run('edit.'+direction,{},before);
    const after=await capture();
    ensure(after.documentId===before.documentId && after.resourceId===before.resourceId &&
      after.binding===before.binding && after.inputGeneration===before.inputGeneration &&
      after.revision!==before.revision && after.history?.depth===previous.depth+(undo?-1:1) &&
      after.history.redoDepth===previous.redoDepth+(undo?1:-1) &&
      (undo?after.history.redo:after.history.label)===label);
    return {stamp:after.stamp,result:{status:undo?'undone':'redone'}};
  }
  const consumed=new WeakSet();
  async function openWriter(signal,attached,firstCheck){
    const owner=crypto.randomUUID();
    let previous=await capture(),busy=false,refreshRequired=false;
    firstCheck();
    ensure(!previous.protected);
    signal.throwIfAborted();
    signal.addEventListener('abort',()=>release?.(owner),{once:true});
    const same=s=>['instanceId','sessionId','documentId','resourceId','sheetIndex','sheet'].every(k=>s[k]===previous[k])&&!s.protected;
    return Object.freeze({
      async write(id,input,candidate,check){
        ensure(id==='gridcraft-mcp'&&candidate&&!consumed.has(candidate)&&!busy);
        consumed.add(candidate);
        const active=()=>{signal.throwIfAborted();ensure(attached());check();};
        active();
        const call=structuredClone(input), hold=holdStep();
        busy=true;
        try{
          await hold.settled;
          const before=await capture();
          active();
          const {instanceId,sessionId,documentId,resourceId}=before;
          ensure(await authorize(candidate,{instanceId,sessionId,documentId,resourceId,operation:id})===true);
          active();
          ensure(same(before));
          const tool=validateTool(call.name,call.arguments,before);
          const read=['get_cell','read_range','inspect_workbook'].includes(tool);
          if(!read&&(refreshRequired||before.revision!==previous.revision||before.binding!==previous.binding)){
            refreshRequired=true;
            return {status:'document-changed',applied:false};
          }
          ensure(generation()===before.inputGeneration);
          const result=await issue(owner,call,before,active);
          if(result?.status==='saved'){
            previous={...before,revision:result.revision,binding:result.binding};
            return result;
          }
          const after=await capture();
          active();
          ensure(same(after)&&after.inputGeneration===before.inputGeneration&&before.binding===after.binding);
          if(read||tool==='screenshot')ensure(after.revision===before.revision);
          ensure(Array.isArray(result?.content));
          if(!result.isError){
            previous=after;refreshRequired=false;
            if(tool==='select'||tool==='filter'){
              const range=call.name==='execute_command'?call.arguments.params.range:call.arguments.range;
              mark?.(owner,before.sheet,range);
            }
          }
          return result;
        }finally{busy=false;hold.release();}
      }
    });
  }
  return {
    commands,generation,holdStep,...(issue?{openWriter}:{}),
    async afterAutosave(stamp,from,to) {
      const save=savedStep?.(), previous=JSON.parse(stamp);
      ensure(save && save.from===from && save.to===to && from<to && previous.autosave===true &&
        previous.inputGeneration===save.generation && previous.revision===save.revision && previous.binding===save.binding);
      const base=JSON.parse(save.binding), next=JSON.parse(save.saved);
      const [item,ordinal]=base.acceptedRevision.split('.');
      ensure(base.path===previous.resourceId && next.path===base.path &&
        next.acceptedRevision===item+'.'+(BigInt(ordinal)+1n));
      // host_state in document_host.rs counts dirty -> clean as one change.
      // A second advance, or any different selection or history, ends the turn.
      const current=await capture();
      const revision=String(BigInt(previous.revision)+1n);
      ensure(save===savedStep() && JSON.stringify({...previous,revision,binding:save.saved})===current.stamp);
      return {stamp:current.stamp,documentId:current.documentId,resourceId:current.resourceId};
    },
    async history(direction,stamp,check){
      await step(direction,stamp,check);
      return true;
    },
    async capture() {
      const {stamp,documentId,resourceId} = await capture();
      return {stamp,documentId,resourceId};
    },
    async review(id,args,stamp) {
      const copy = structuredClone(args);
      const state=await current(stamp);
      const {review}=plan(id,copy,state);
      if(review.mutation && state.binding) {
        review.details+=state.autosave?' AutoSave is on. GridCraft will try to save this workbook automatically.':' AutoSave is off. Save the workbook in GridCraft to keep your changes.';
      }
      return review;
    },
    async execute(id,args,stamp,candidate,check) {
      const copy = structuredClone(args);
      const before = await current(stamp);
      const {command,params,review} = plan(id,copy,before);
      const {instanceId,sessionId,documentId,resourceId,sheet} = before;
      ensure(candidate && await authorize(candidate,{instanceId,sessionId,documentId,resourceId,operation:id})===true);
      if(id==='grid-history')return step(copy.direction,stamp,check);
      await current(stamp);
      await check.refresh?.();
      check();
      const applied = await run(command,params,before);
      const after = await capture();
      ensure(before.inputGeneration===after.inputGeneration && sheet===after.sheet &&
        after.documentId===documentId && after.resourceId===resourceId && after.binding===before.binding);
      const {range} = params, {height,width} = rectangle(range);
      let result;
      if (command==='sheet.read') {
        ensure(after.stamp===stamp && applied?.range===range && applied.sheet===sheet &&
          Array.isArray(applied.values) && applied.values.length===height &&
          applied.values.every(row => Array.isArray(row) && row.length===width &&
            row.every(v => typeof v==='string' && v.isWellFormed())) &&
          JSON.stringify(applied.values).length<=3000);
        result={sheet,range,formulas:params.formulas,values:applied.values};
      } else if (command==='selection.set') {
        ensure(after.selection===range);
        result={status:'selected',range};
      } else {
        ensure(review.mutation && after.revision!==before.revision);
        if (command==='range.setValues') ensure(applied?.cells===width*height);
        result={status:command==='range.setValues'?'edited':'formatted',range};
      }
      return {stamp:after.stamp,result};
    }
  };
}
