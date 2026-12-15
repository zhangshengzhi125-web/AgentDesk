using System;
using System.IO;
using System.IO.Pipes;
using System.Threading;
using System.Linq;
using System.Security.Principal;
using System.Text.RegularExpressions;
using Obj = System.Collections.Generic.Dictionary<string,object>;

namespace AgentDesk
{
    internal static class Live
    {
        public const string Offline = "尚未连接。安装后请完全退出并重新打开 DeepSeek Harness，连接后这里会自动刷新。";
        static string ServiceFolder()
        {
            string folder = Environment.GetEnvironmentVariable("AGENTDESK_DATA");
            return String.IsNullOrEmpty(folder)?Harness.Data:Path.Combine(folder,"AgentDesk");
        }
        internal static string Endpoint(bool requireProjects=false,bool requireCodexMembers=false)
        {
            string path = Path.Combine(ServiceFolder(), "host.json");
            if (!File.Exists(path)) throw new BridgeException(Offline);
            var host=Json.Decode<Obj>(File.ReadAllText(path,Json.Utf8));
            if(requireProjects&&!Object.Equals(host.Get("supportsProjects"),true))
                throw new BridgeException("当前 DSH 服务未启用项目协作。请先加载新版服务。");
            if(requireCodexMembers&&!Object.Equals(host.Get("supportsCodexMembers"),true))
                throw new BridgeException("当前服务不支持 Codex 开发成员。请先加载新版服务，不要改用普通值守。");
            string name = host.Str("name");
            if (name==null || !Regex.IsMatch(name,@"\AAgentDesk-[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}\z"))
                throw new BridgeException(Offline);
            return name;
        }
        // Register the filesystem listener before checking the file to close
        // the rename/read race. Only a new endpoint can unblock a lost wait.
        static string NextHost(string previous,CancellationToken cancel)
        {
            using(var changed=new AutoResetEvent(false))
            using(var watcher=new FileSystemWatcher(ServiceFolder(),"host.json")){
                Action notify=()=>{try{changed.Set();}catch(ObjectDisposedException){}};
                watcher.Created+=(s,e)=>notify();watcher.Changed+=(s,e)=>notify();
                watcher.Renamed+=(s,e)=>notify();watcher.Error+=(s,e)=>notify();
                watcher.EnableRaisingEvents=true;
                for(;;){
                    cancel.ThrowIfCancellationRequested();
                    string current=null;
                    try{current=Endpoint();}catch(BridgeException){}catch(IOException){}
                    if(current!=null&&current!=previous)return current;
                    WaitHandle.WaitAny(new WaitHandle[]{cancel.WaitHandle,changed});
                }
            }
        }
        internal static Obj GrokWait(string expected,string code,CancellationToken cancel)
        {
            string requestId=Guid.NewGuid().ToString("D");
            string endpoint=Endpoint();
            bool continuation=false;
            for(;;){
                cancel.ThrowIfCancellationRequested();
                try{
                    var result=Invoke(null,null,request:new {op="standby",scope="task",expected,code,hold=true,
                        reconnect=requestId,continuation},client:"Grok",token:cancel,hold:true,endpoint:endpoint);
                    if(result.Str("kind")!="service-restart")return result;
                }catch(BridgeException e){if(e.Message!=Offline)throw;}
                endpoint=NextHost(endpoint,cancel);
                continuation=true;
            }
        }
        internal static void FollowService(object q,Action<Obj> receive,Action offline,CancellationToken token)
        {
            string endpoint=Endpoint();
            while(!token.IsCancellationRequested){
                try{Watch(q,"desktop",receive,token,endpoint);}
                catch(IOException){}catch(TimeoutException){}
                if(token.IsCancellationRequested)return;
                offline();
                endpoint=NextHost(endpoint,token);
            }
        }
        internal static void Watch(object q,string client,Action<Obj> receive,CancellationToken token,string endpoint=null)
        {
            using(var pipe=new NamedPipeClientStream(".",endpoint??Endpoint(),PipeDirection.InOut,PipeOptions.Asynchronous,TokenImpersonationLevel.Anonymous)){
                pipe.Connect(1600);
                using(var reader=new StreamReader(pipe,Json.Utf8))
                using(var close=token.Register(()=>pipe.Dispose())){
                    var bytes=Json.Utf8.GetBytes(Json.Encode(Envelope(q,client))+"\n");
                    pipe.Write(bytes,0,bytes.Length);
                    string line;
                    while(!token.IsCancellationRequested&&(line=reader.ReadLine())!=null&&line.Length<=4096){
                        Obj v=Json.Decode<Obj>(line);
                        if(v.Str("kind")=="closed")break;
                        receive(v);
                    }
                }
            }
        }
        public static Obj Invoke(string side,string op,string id=null,string text=null,bool refresh=false,
            bool fromCodex=false,string ticket=null,CancellationToken token=default(CancellationToken),string number=null,string target=null,object request=null,string client="desktop",bool hold=false,string endpoint=null)
        {
            token.ThrowIfCancellationRequested();
            try
            {
                using (var pipe = new NamedPipeClientStream(".",endpoint??Endpoint(),PipeDirection.InOut,PipeOptions.Asynchronous,TokenImpersonationLevel.Anonymous))
                {
                    pipe.Connect(600);
                    using (var reader = new StreamReader(pipe,Json.Utf8))
                    using (var stop = token.Register(()=>pipe.Dispose()))
                    {
                        byte[] bytes=Json.Utf8.GetBytes(Json.Encode(request==null?(object)new {side,op,id,text,refresh,ticket,number,target,client=fromCodex?"Codex":"desktop"}:Envelope(request,client))+"\n");
                        pipe.Write(bytes,0,bytes.Length);
                        var job = reader.ReadLineAsync();
                        var command=request==null?null:Json.Decode<Obj>(Json.Encode(request));
                        bool verify=command.Str("op")=="project"&&command.Str("action")=="accept";
                        if (!job.Wait(hold?Timeout.Infinite:verify?115000:24000,token)) throw new BridgeException("DSH 响应超时。请先查看原窗口，避免重复发送。");
                        var line=job.GetAwaiter().GetResult();
                        if (line==null||line.Length>2000000) throw new BridgeException(Offline);
                        var result=Json.Decode<Obj>(line);
                        if (!Object.Equals(result.Get("ok"),true)) throw new BridgeException(result.Str("error")??"DSH 返回失败。");
                        return result;
                    }
                }
            }
            catch (BridgeException) { throw; }
            catch (Exception) {
                token.ThrowIfCancellationRequested();
                throw new BridgeException(op=="send"?"连接中断。请检查原窗口是否接收了消息，不要直接重复发送。":Offline);
            }
        }
        static Obj Envelope(object body,string client) {
            var msg=Json.Decode<Obj>(Json.Encode(body));
            msg["client"]=client;
            return msg;
        }
        internal static Obj Request(object body) { return Invoke(null,null,request:body); }
        public static bool Connected()
        {
            try { return Object.Equals(Invoke("dsh","status").Get("version"),2); }
            catch (BridgeException) { return false; }
        }

        public static Obj Tool(string name, Obj args, CancellationToken token)
        {
            if (name=="dsh_inbox") {
                if(args.Count!=0)throw new BridgeException("收件箱列表不需要参数。");
                return Invoke("dsh","inbox",fromCodex:true,token:token);
            }
            if (name=="dsh_receive") {
                Guid a,b;
                if(args.Count!=2 || !Guid.TryParseExact(args.Str("number"),"D",out a) || !Guid.TryParseExact(args.Str("target"),"D",out b))
                    throw new BridgeException("请输入待收件编号和目标 Codex 对话编号。");
                return Invoke("dsh","receive",fromCodex:true,token:token,number:args.Str("number"),target:args.Str("target"));
            }
            string id=args.Str("window_id");
            if(name=="dsh_windows")
            {
                if(args.Count!=0)throw new BridgeException("列表操作不需要参数。");
                return Invoke("dsh","list",refresh:true,fromCodex:true,token:token);
            }
            if (String.IsNullOrWhiteSpace(id)||id.Length>250||id.Any(Char.IsControl)) throw new BridgeException("请选择列表中的完整窗口编号。");
            if (name=="dsh_window_select" || name=="dsh_window_read") {
                if(args.Count!=1)throw new BridgeException("只接受窗口编号。");
                return Invoke("dsh",name=="dsh_window_select"?"select":"read",id,fromCodex:true,token:token);
            }
            if (args.Keys.Any(k=>k!="window_id"&&k!="message"&&k!="wait_seconds")) throw new BridgeException("参数不受支持。");
            string msg=args.Str("message");
            if (String.IsNullOrWhiteSpace(msg)||msg.Length>16000||msg.Contains("\0")) throw new BridgeException("请输入 1 到 16000 个字符。");
            object wait=args.ContainsKey("wait_seconds")?args.Get("wait_seconds"):35;
            if (!(wait is int)||(int)wait<0||(int)wait>45)throw new BridgeException("等待秒数应在 0 到 45 之间。");
            var sent=Invoke("dsh","send",id,msg,fromCodex:true,token:token);
            var until=DateTime.UtcNow.AddSeconds((int)wait);
            while (DateTime.UtcNow<until)
            {
                if (token.WaitHandle.WaitOne(800)) token.ThrowIfCancellationRequested();
                var r=Invoke("dsh","result",id,fromCodex:true,ticket:sent.Str("ticket"),token:token);
                if (Object.Equals(r.Get("done"),true)||Object.Equals(r.Get("waiting"),true)) {r["accepted"]=true;return r;}
            }
            sent["done"]=false;
            sent["note"]="已送达。稍后用 dsh_window_read 查看目标窗口，不要重发。";
            return sent;
        }
    }
}
