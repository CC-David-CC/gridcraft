// The native registry is packaged by build.py. The shared Craft transport
// owns discovery, schema validation and the per-server stdio channel.
const text=(value,isError=false)=>({content:[{type:'text',text:isError?value:JSON.stringify(value)}],isError});
const refuse=reason=>({result:text(reason,true)});
const workbook=path=>typeof path==='string' && /^\/workspace\/.+\.xlsx$/i.test(path) &&
  path.startsWith('/workspace/') && path.slice(11).split('/').every(p=>p && !p.startsWith('.') && !/[\x00-\x1f\\]/.test(p));

export function gridcraftServer(craftServer,tools,api) {
  const linked=()=>{
    const link=api.state().linked;
    return link?.app==='gridcraft' && link.separateCursor ? link : null;
  };
  const describe=l=>({window:Number(l.window),doc:Number(l.window),active:true,
    path:l.path?.toLowerCase().endsWith('.xlsx')?'/workspace/'+l.path:null});
  return craftServer(tools,async(name,args,link,signal,request)=>{
    if(name==='agent_folders')return {result:text({read_folder:'/workspace',write_folder:'/workspace'})};
    const current=linked();
    if(name==='list_windows')return {link:current?.link??null,
      result:text({windows:current?[describe(current)]:[],scope:'linked window only'})};
    if(name==='new_workbook'||name==='open_workbook'){
      if(api.state().linked)return refuse('Disconnect the current editor before opening a workbook.');
      if(name==='open_workbook'&&!workbook(args.path))return refuse('Choose an XLSX under /workspace.');
      const w=await api.open(name==='new_workbook'?'gridcraft':args.path,signal);
      signal.throwIfAborted();
      if(w.app!=='gridcraft'||!w.next||api.state().linked)throw Error('Open unconfirmed.');
      const target=await api.share(w.window,signal), now=linked();
      if(!now||target.link!==now.link||now.window!==w.window)throw Error('Link changed.');
      return {link:now.link,result:text(describe(now))};
    }
    if(!current||!link||link!==current.link||
      [args.window,args.doc].some(id=>id!==undefined&&id!==Number(current.window)))
      return refuse('Check list_windows and read the linked sheet before editing.');
    if(name==='save_workbook'&&args.path!==undefined&&!workbook(args.path))
      return refuse('Choose an XLSX under /workspace.');
    const {window,doc,...input}=args;
    const answer=await api.gridcraft(link,name,input,signal,request);
    if(answer.applied===false)return {...refuse('No edit applied. Refresh list_windows and read the target cells again.'),link:null};
    if(!Array.isArray(answer.content))throw Error('Unconfirmed result.');
    return {result:{content:answer.content,isError:answer.isError===true},
      ...(answer.status==='saved'&&linked()?.link!==link?{link:null}:{})};
  });
}
