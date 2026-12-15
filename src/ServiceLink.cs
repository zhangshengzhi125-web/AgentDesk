using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Security.Principal;
using System.Threading;
using System.Text.RegularExpressions;
using Obj=System.Collections.Generic.Dictionary<string,object>;

namespace AgentDesk {
  internal static class ServiceLink {
    const string Offline="独立服务未连接。请启动服务，或核对正在运行的版本。";
    static string Root {
      get {
        var home=Environment.GetEnvironmentVariable("AGENTDESK_DATA");
        return String.IsNullOrEmpty(home)?Harness.Data:Path.Combine(home,"AgentDesk");
      }
    }
    static NamedPipeClientStream Connect(object request) {
      var info=Json.Decode<Obj>(File.ReadAllText(Path.Combine(Root,"service.json"),Json.Utf8));
      Guid token,instance;
      var name=info.Str("name")??"";
      const string prefix="AgentDesk-Service-";
      if(!name.StartsWith(prefix,StringComparison.Ordinal)||!Guid.TryParseExact(name.Substring(prefix.Length),"D",out instance)||
         !Guid.TryParseExact(info.Str("secret"),"D",out token))throw new BridgeException(Offline);
      if(info.Str("version")!=GrokSidebar.Build)
        throw new BridgeException("独立服务版本不一致，请在原版面板结束工作并退出服务，再启动新版。");
      var body=Json.Decode<Obj>(Json.Encode(request));
      body["secret"]=token.ToString("D");body["client"]="desktop";
      var pipe=new NamedPipeClientStream(".",name,PipeDirection.InOut,PipeOptions.Asynchronous,TokenImpersonationLevel.Anonymous);
      try {
        pipe.Connect(900);
        var bytes=Json.Utf8.GetBytes(Json.Encode(body)+"\n");
        pipe.Write(bytes,0,bytes.Length);
        return pipe;
      }catch{pipe.Dispose();throw;}
    }
    internal static Obj Request(object body) {
      try{
        using(var pipe=Connect(body))
        using(var reader=new StreamReader(pipe,Json.Utf8)){
          var read=reader.ReadLineAsync();
          if(!read.Wait(115000))throw new BridgeException("服务未确认操作，请刷新后核对，避免重复提交。");
          var text=read.GetAwaiter().GetResult();
          if(text==null||text.Length>16000000)throw new BridgeException(Offline);
          var result=Json.Decode<Obj>(text);
          if(!Object.Equals(result.Get("ok"),true))throw new BridgeException(result.Str("error")??"操作未确认，请刷新核对。");
          return result;
        }
      }catch(BridgeException){throw;}
      catch(Exception){throw new BridgeException(Offline);}
    }
    internal static void Follow(Action<Obj> notify,Action offline,CancellationToken token) {
      try {
        using(var pipe=Connect(new {action="subscribe"}))
        using(var reader=new StreamReader(pipe,Json.Utf8))
        using(var cancel=token.Register(()=>pipe.Dispose())){
          string line;
          while(!token.IsCancellationRequested&&(line=reader.ReadLine())!=null&&line.Length<1024)
            notify(Json.Decode<Obj>(line));
        }
      }catch(IOException){}catch(TimeoutException){}catch(ObjectDisposedException){}catch(BridgeException){}
      finally{if(!token.IsCancellationRequested)offline();}
    }
    static string Node() {
      foreach(var entry in (Environment.GetEnvironmentVariable("PATH")??"").Split(';')){
        string path=entry.Trim('"');
        if(!Regex.IsMatch(path,@"^[A-Za-z]:[\\/]"))continue;
        var exe=Path.Combine(path,"node.exe");
        if(File.Exists(exe))return exe;
      }
      throw new BridgeException("未找到 node.exe。独立服务需要 Node.js 22.13 或更高版本。");
    }
    internal static void Start() {
      Directory.CreateDirectory(Root);
      var script=Path.Combine(Harness.Root,"service","service.js");
      if(!File.Exists(script))script=Path.GetFullPath(Path.Combine(Harness.Root,"..","dsh-plugin","service.js"));
      if(!File.Exists(script))throw new BridgeException("缺少独立服务文件，请核对安装目录。");
      using(var ready=new AutoResetEvent(false))
      using(var watcher=new FileSystemWatcher(Root,"service.json")){
        Action signal=()=>{try{ready.Set();}catch(ObjectDisposedException){}};
        watcher.Created+=(s,e)=>signal();watcher.Renamed+=(s,e)=>signal();
        watcher.EnableRaisingEvents=true;
        try{Request(new {action="list"});return;}catch(BridgeException){}
        var start=new ProcessStartInfo(Node(),"\""+script+"\""){
          WorkingDirectory=Path.GetDirectoryName(script),UseShellExecute=false,
          CreateNoWindow=true,WindowStyle=ProcessWindowStyle.Hidden};
        foreach(string k in new[]{"NODE_OPTIONS","NODE_PATH","ELECTRON_RUN_AS_NODE"})start.EnvironmentVariables.Remove(k);
        using(var process=Process.Start(start)){
          process.EnableRaisingEvents=true;
          process.Exited+=(s,e)=>signal();
          if(!process.HasExited)ready.WaitOne(15000);
          try{Request(new {action="list"});}
          catch(BridgeException){throw new BridgeException("独立服务未就绪。请核对 Node.js 版本、服务版本和本机项目档案。");}
        }
      }
    }
  }
}
