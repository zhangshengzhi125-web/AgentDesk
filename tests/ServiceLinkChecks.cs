using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using AgentDesk;
using Obj=System.Collections.Generic.Dictionary<string,object>;

// Exercise the production C# client and installed JavaScript layout together.
// No user profile, desktop window, adapter invocation or project is needed.
public static class ServiceLinkChecks {
    static void Check(bool ok,string why){if(!ok)throw new InvalidOperationException(why);}
    static Obj FileData(string path){return Json.Decode<Obj>(File.ReadAllText(path,Json.Utf8));}
    static string Isolate(){
        var desktop=new DirectoryInfo(Harness.Root);
        var trial=desktop.Parent;
        Check(desktop.Name=="desktop"&&Regex.IsMatch(trial.Name,@"\AAgentDesk service-[0-9a-f]{32}\z")&&
            String.Equals(new DirectoryInfo(Path.GetTempPath()).FullName.TrimEnd('\\'),trial.Parent.FullName.TrimEnd('\\'),
                StringComparison.OrdinalIgnoreCase),"Require the disposable service-link.ps1 runtime.");
        var home=Path.Combine(trial.FullName,"data");
        Check(!Directory.Exists(home)&&File.Exists(Path.Combine(desktop.FullName,"service","service.js")),"Require a new test data directory.");
        Directory.CreateDirectory(home);
        Environment.SetEnvironmentVariable("AGENTDESK_DATA",home);
        foreach(var key in new[]{"DSH_HOME","GROK_HOME","CODEX_HOME"})Environment.SetEnvironmentVariable(key,Path.Combine(home,key));
        string root=Path.Combine(home,"AgentDesk");
        var bound=typeof(ServiceLink).GetProperty("Root",BindingFlags.NonPublic|BindingFlags.Static);
        Check(bound!=null&&root==(string)bound.GetValue(null,null)&&!Directory.Exists(root),"Refuse to use an existing service.");
        return root;
    }
    static void CheckEmpty(string config){
        var list=ServiceLink.Request(new {action="list"});
        Check(list.Str("version")==GrokSidebar.Build&&list.Str("configPath")==config,"Wrong service or data directory.");
        Check(Json.Encode(list.Get("projects"))=="[]"&&Json.Encode(list.Get("adapters"))=="[]"&&
            !list.ContainsKey("errorHint"),"Expected an empty project and adapter catalog.");
    }
    static void Exercise(string root,bool cancel){
        var endpoint=Path.Combine(root,"service.json");
        var config=Path.Combine(root,"adapters.json");
        Check(!File.Exists(endpoint),"A previous test endpoint leaked.");
        using(var ready=new ManualResetEventSlim())
        using(var changed=new ManualResetEventSlim())
        using(var offline=new ManualResetEventSlim())
        using(var cancellation=new CancellationTokenSource()){
            Task subscription=null;
            Process host=null;
            try{
                ServiceLink.Start();
                var first=FileData(endpoint);
                host=Process.GetProcessById(Convert.ToInt32(first.Get("pid")));
                Check(host.ProcessName.ToLowerInvariant()=="node"&&!host.HasExited&&host.Handle!=IntPtr.Zero,"Invalid local runtime.");
                CheckEmpty(config);
                ServiceLink.Start();
                Check(FileData(endpoint).Str("name")==first.Str("name"),"Repeated start changed the service instance.");
                subscription=Task.Run(()=>ServiceLink.Follow(msg=>{
                    if(msg.Str("kind")=="ready"&&msg.Str("version")==GrokSidebar.Build)ready.Set();
                    if(msg.Str("kind")=="change")changed.Set();
                },()=>offline.Set(),cancellation.Token));
                Check(ready.Wait(10000),"Subscriber missing initial readiness.");
                File.WriteAllText(config,"{\"version\":1,\"adapters\":[]}",Json.Utf8);
                Check(changed.Wait(10000),"Adapter file notification was not delivered.");
                CheckEmpty(config);
                bool refused=false;
                try{ServiceLink.Request(new {action="shutdown",confirmed=false});}
                catch(BridgeException){refused=true;}
                Check(refused&&!host.HasExited,"Unconfirmed shutdown was allowed.");
                if(cancel){
                    cancellation.Cancel();
                    Check(subscription.Wait(5000)&&!offline.IsSet,"Cancelled subscription was not detached cleanly.");
                    CheckEmpty(config);
                }
                ServiceLink.Request(new {action="shutdown",confirmed=true});
                Check(host.WaitForExit(10000)&&host.ExitCode==0&&!File.Exists(endpoint),"Runtime did not close cleanly.");
                Check(subscription.Wait(5000)&&offline.IsSet!=cancel,"Unexpected subscription shutdown notification.");
            }finally{
                cancellation.Cancel();
                if(File.Exists(endpoint)){
                    try{ServiceLink.Request(new {action="shutdown",confirmed=true});}catch(BridgeException){}
                }
                if(host!=null)host.Dispose();
                if(subscription!=null)subscription.Wait(5000);
            }
        }
    }
    public static int Main(){
        try{
            var root=Isolate();
            Exercise(root,true);
            Exercise(root,false);
            Console.WriteLine("PASS: installed service start, idempotent connection, catalog, subscriber, cancellation, shutdown and restart");
            return 0;
        }catch(Exception e){Console.Error.WriteLine(e.Message);return 1;}
    }
}
