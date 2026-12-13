window.__ModuleLoader__.load({
  id:'@local/agentdesk',
  factory(require) {
    const R=require('react'), h=R.createElement
    const {useEffect,useRef,useState}=R
    const ID='@local/agentdesk',kind='local-agentdesk'
    async function request(q) {
      const fetcher=window.__DSH_TRANSPORT__?.fetch||window.fetch.bind(window)
      const r=await fetcher('api/local-agentdesk/act',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(q),cache:'no-store'})
      if (!r.ok) throw Error('协作台暂未连接，请检查插件。')
      const v=await r.json()
      if (!v.ok) throw Error(v.error)
      return v
    }
    const Icon=()=>h('svg',{width:19,height:19,viewBox:'0 0 24 24',stroke:'currentColor',fill:'none',strokeWidth:1.7,strokeLinejoin:'round',strokeLinecap:'round'},h('path',{d:'M3 7h17l-4-4M21 17H4l4 4M3 7v5M21 17v-5'}))
    function Switch({source,open}) {
      useEffect(()=>{
        const beat=()=>{if(document.visibilityState!=='hidden'&&source)request({op:'front',side:'dsh',id:source}).catch(()=>{})}
        beat()
        const timer=setInterval(beat,3500)
        return ()=>clearInterval(timer)
      },[source])
      return h('button',{type:'button',title:'协作台 · 选择窗口','aria-label':'协作台',onClick:open,style:{cursor:'pointer',display:'inline-flex',gap:4,alignItems:'center',border:0,background:'transparent',color:'inherit',padding:5}},h(Icon),'协作台')
    }
    const css='.cbx{display:flex;flex-direction:column;height:100%;padding:14px;gap:10px;box-sizing:border-box;overflow:auto;font:inherit;font-size:13px;color:var(--dsw-alias-label-primary)}.cbx *{box-sizing:border-box}.cbx div.r{display:flex;gap:6px;flex-wrap:wrap;align-items:center}.cbx input,.cbx select,.cbx textarea,.cbx button{font:inherit;padding:7px 9px;max-width:100%;background:var(--dsw-alias-bg-base,transparent);color:inherit;border:1px solid var(--dsw-alias-border-l2,#9daaca66);border-radius:8px}.cbx button{cursor:pointer}.cbx .on{background:#3e59cc;color:white}.cbx button:disabled{opacity:.55;cursor:default}.cbx .log{flex:1;overflow:auto;min-height:120px}.cbx .msg{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.6;background:#8a9bc419;padding:10px;margin:5px 0 13px;border-radius:8px}.cbx small{opacity:.8;font-size:12px}.cbx textarea{resize:vertical;min-height:65px;flex-shrink:0}.cbx .issue{color:var(--dsw-alias-state-error-primary,#b65d27);overflow-wrap:anywhere}'
    function Panel({source}) {
      const [side,setSide]=useState('codex'),[id,setId]=useState(''),[rows,setRows]=useState([]),[data,setData]=useState({})
      const [bound,setBound]=useState(''),[error,err]=useState(''),[sending,sendingSet]=useState(false),[drafts,draft]=useState({})
      const [plan,setPlan]=useState(false),[topic,setTopic]=useState(''),[rounds,setRounds]=useState(''),[note,setNote]=useState('')
      const log=useRef(null),generation=useRef(0),seq=useRef(0)
      const isD=side==='dsh', name=isD?'DSH':side==='grok'?'Grok':'Codex',text=drafts[side+id]||'',target=rows.find(x=>x.id===id)
      const act=(op,extra)=>request({side,id,source,op,...extra})
      const setText=value=>draft(d=>({...d,[side+id]:value}))
      async function select(next) {
        const token=++seq.current
        err('')
        try {
          const r=await act('select',{id:next})
          if (token===seq.current) {setId(r.id);setData({});generation.current++}
        } catch(e) {if(token===seq.current)err(e.message)}
      }
      function change(s) {
        if (s===side) return
        seq.current++;generation.current++;setRows([]);setData({});setId('');setSide(s);err('')
      }
      useEffect(()=>{
        let alive=true,timer,last=0
        async function refresh() {
          const turn=seq.current
          try {
            if (Date.now()-last>3100) {
              const r=await act('list')
              if (!alive||turn!==seq.current)return
              setRows(r.items);setBound(r.bound);last=Date.now()
              if (!id && r.selected && r.items.some(x=>x.id===r.selected)) setId(r.selected)
            }
            if (id) {
              const r=await act('read')
              if (alive&&turn===seq.current) setData(r)
            }
          } catch(e){if(alive&&turn===seq.current) err(e.message)}
          finally { if(alive)timer=setTimeout(refresh,id?950:1800) }
        }
        refresh()
        return ()=>{alive=false;clearTimeout(timer)}
      },[side,id,source,generation.current])
      const last=data.messages?.at(-1)
      useEffect(()=>{if(log.current)log.current.scrollTop=log.current.scrollHeight},[id,last?.seq,last?.text])
      async function send() {
        if (!id||!text.trim()||sending||data.busy||data.waiting)return
        sendingSet(true);err('')
        try {const r=await act('send',{text});setText('');if(r.queued)err(r.note)}
        catch(e){err(e.message)}
        finally{sendingSet(false)}
      }
      const button=(label,fn,active,disabled)=>h('button',{type:'button',className:active?'on':'',onClick:fn,disabled},label)
      const changed=id&&data.selected!==undefined&&id!==data.selected
      return h('section',{className:'cbx','aria-label':'协作台'},h('style',null,css),
        h('div',{className:'r'},h('strong',null,'会话窗口'),button('Codex',()=>change('codex'),side==='codex'),button('DSH',()=>change('dsh'),isD),button('Grok',()=>change('grok'),side==='grok'),button('提议讨论',()=>setPlan(!plan),plan),button('连接当前 DSH',()=>{if(!isD)change('dsh');request({op:'select',side:'dsh',id:source}).then(()=>{setData({});setId(source)}).catch(e=>err(e.message))})),
        plan&&h('div',{className:'r'},
          h('textarea',{style:{width:'100%'},maxLength:2000,placeholder:'仅填写愿意与参与者分享的议题',value:topic,onChange:e=>setTopic(e.target.value)}),
          h('label',{},'轮数 ',h('input',{'aria-label':'约定轮数',type:'text',inputMode:'numeric',maxLength:4,style:{width:100},placeholder:'1 至 9999',value:rounds,onChange:e=>setRounds(e.target.value)})),
          button('由我发起并汇总',async()=>{try{const r=await act('meeting',{action:'propose',topic,rounds:Number(rounds),source});setNote(r.note);err('')}catch(e){err(e.message)}},true,!topic.trim()||!/^[1-9][0-9]{0,3}$/.test(rounds)||!source),note&&h('small',null,note)),
        side==='grok'&&button('＋ 新建 Grok 终端对话',async()=>{const token=++seq.current;try{const r=await act('new');if(token===seq.current){setId(r.id);setData({});err('')}}catch(e){err(e.message)}}),
        h('select',{value:id,'aria-label':'选择目标窗口',onChange:e=>select(e.target.value)},h('option',{value:'',disabled:true},rows.length?'选择一个'+name+' 对话':'暂无可用窗口'),rows.map(r=>h('option',{value:r.id,key:r.id},(r.manual?'桌面收件 · ':r.front?'当前 · ':r.busy?'忙碌 · ':r.active?'已加载 · ':'')+r.title+(r.route?' · '+r.route.provider+' / '+r.route.model:'')+' · '+r.id.slice(-6)))),
        side==='codex'&&id&&h('div',{className:'r'},button(bound===id?'取消本会话授权':'允许此 DSH 会话调用',async()=>{try{const r=await act('bind',{enabled:bound!==id});setBound(r.bound);err('')}catch(e){err(e.message)}}),h('small',null,bound===id?'已授权 codex_bridge 读写此目标':'仅手动操作')),
        changed&&h('div',{className:'r'},'其他窗口已更换目标',button('重新选中',()=>select(id)),data.selected&&button('跟随切换',()=>select(data.selected))),
        error&&h('div',{className:'issue',role:'alert'},error),
        h('div',{className:'log',ref:log},!id?h('p',null,'选择对话后查看最近消息。可以随时切换，草稿按窗口保留。'):
          (data.messages||[]).map((m,i)=>h('div',{key:i},h('small',null,(m.role==='notice'?'协作台':m.role==='pending'?'临时收件箱 · 待接收':m.role==='user'?'输入':name)+(m.partial?' · 生成中':'')),h('div',{className:'msg'},m.text)))),
        h('small',null,data.waiting?'请在原窗口处理确认':data.busy?'目标正在工作…':(target?'发往 '+name+' · '+target.title+(data.route?' · '+data.route.provider+' / '+data.route.model:''):'选中目标后才能发送')),
        h('textarea',{value:text,rows:3,maxLength:16000,placeholder:'输入文字，Ctrl + Enter 发送',disabled:!id||sending,onChange:e=>setText(e.target.value),onKeyDown:e=>{if(e.key==='Enter'&&e.ctrlKey){e.preventDefault();send()}}}),
        button(sending?'发送中…':'发送到 '+name,send,true,!text.trim()||!target||changed||sending||data.busy||data.waiting))
    }
    return {inject:['slots','sidebarRight','sidebarRightTabs'],apply(ctx){
      ctx.effect(()=>ctx.sidebarRightTabs.register({id:ID,kind,title:()=>'协作台',guide:[{id:kind,order:43,title:()=>'协作台',description:()=>'选择并接续 Codex 或 DSH 对话',icon:Icon}]}))
      const slot=(name,options,component)=>ctx.slots.inject(name,()=>ctx.slots.register({name,...options,inject:source=>({source})},props=>h(component,{source:props.source||props.sessionId,open:()=>ctx.sidebarRight.openTab(kind),key:props.source})))
      slot('conversation.session.header.utilities',{id:ID,order:43},Switch)
      slot('sidebar.right.pane.tab',{key:ID},Panel)
    }}
  }
})
