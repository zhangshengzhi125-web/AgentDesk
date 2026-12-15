using System;
using System.IO;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media.Imaging;
using AgentDesk;
using Obj=System.Collections.Generic.Dictionary<string,object>;

public static class ServiceChecks {
    static void Check(bool pass,string name){if(!pass)throw new InvalidOperationException("Independent service: "+name);}
    static Obj Row(object value){return Json.Decode<Obj>(Json.Encode(value));}
    static void Render(Window w,string name){
      var panel=(FrameworkElement)w.Content;
      var size=new Size(882,590);
      panel.Measure(size);panel.Arrange(new Rect(size));panel.UpdateLayout();
      var bmp=new RenderTargetBitmap(882,590,96,96,System.Windows.Media.PixelFormats.Pbgra32);
      bmp.Render(panel);
      var png=new PngBitmapEncoder();png.Frames.Add(BitmapFrame.Create(bmp));
      using(var output=File.Create(".build/service-"+name+".png"))png.Save(output);
    }
    // All input is synthetic. Do not load a real endpoint or run any command.
    public static void Run(){
      var page=new ServiceWindow();
      var w=page.Window;
      Func<string,Button> button=k=>(Button)w.FindName(k);
      Func<string,TextBox> text=k=>(TextBox)w.FindName(k);
      Func<string,TextBlock> label=k=>(TextBlock)w.FindName(k);
      Func<string,ComboBox> choice=k=>(ComboBox)w.FindName(k);
      Action<string> click=k=>button(k).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
      var consent=(CheckBox)w.FindName("Consent");
      var list=(ListBox)w.FindName("Projects");
      var adapters=new[]{
        new {id="lead",title="规划",type="stdio",develop=false},
        new {id="a",title="文档",type="stdio",develop=true},
        new {id="b",title="测试",type="stdio",develop=true},
        new {id="c",title="审核",type="stdio",develop=false}
      };
      var service=new {id="project-123abc",source="service",state="interrupted",goal="修订分页文档",updated=1711000000000L,revision=7};
      var dsh=new {id="project-456def",source="dsh",state="review",goal="检查统计结果",updated=1710000000000L,revision=11};
      var projects=new[]{service,dsh};
      var catalog=Row(new {adapters,configRevision="cfg-A",projects,configPath=@"C:\Demo\adapters.json"});
      Check(button("StartService").Visibility==Visibility.Visible&&!button("Start").IsEnabled,"offline manual startup");
      page.Catalog(Row(new {canSetup=true,configRevision="empty",adapters=new object[0],projects=new object[0]}));
      Check(button("Setup").Visibility==Visibility.Visible&&!consent.IsEnabled,"setup is optional and grants nothing");
      page.Catalog(catalog);
      Check(button("Setup").Visibility==Visibility.Collapsed&&choice("Lead").Items.Count==4,"manual adapter roster");
      choice("Lead").SelectedIndex=0;choice("A").SelectedIndex=1;choice("B").SelectedIndex=1;
      text("Goal").Text="修订分页文档";text("Scope").Text="仅改分页文档。\r\n不得提交。";text("Criteria").Text="示例符合边界条件。";
      Check(!consent.IsEnabled&&!button("Start").IsEnabled,"reject duplicates");
      choice("B").SelectedIndex=3;choice("A").SelectedIndex=0;choice("Lead").SelectedIndex=1;
      Check(!consent.IsEnabled,"insufficient execution capability");
      choice("Lead").SelectedIndex=0;choice("A").SelectedIndex=1;choice("B").SelectedIndex=2;
      Check(choice("Parallel").Items.Count==1&&!choice("Parallel").IsEnabled&&!button("RemoveMember").IsEnabled,
        "two members by default, text work is serial");
      Check(consent.IsEnabled&&page.StartRequest()==null,"no implicit start");
      consent.IsChecked=true;
      Check(page.StartRequest().Str("repo")==""&&page.StartRequest().Str("scope").Contains("\n")&&
        !page.StartRequest().Str("scope").Contains("\r"),"text mode, normalized scope");
      text("Repo").Text="relative-path";
      Check(consent.IsChecked==false&&!consent.IsEnabled,"no relative repository or inherited consent");
      text("Repo").Text=@"C:\Demo\Docs";
      Check(choice("Parallel").Items.Count==2&&choice("Parallel").SelectedIndex==0,"parallel is opt-in");
      choice("Parallel").SelectedIndex=1;
      consent.IsChecked=true;
      var body=Row(page.StartRequest());
      Check(body.Str("configRevision")=="cfg-A"&&body.Str("action")=="start"&&
        ((Obj)body.Get("members")).Str("b")=="b"&&Object.Equals(body.Get("parallel"),2),"explicit roster and configuration");
      catalog["configRevision"]="cfg-B";page.Catalog(catalog);
      Check(!button("Start").IsEnabled&&!consent.IsChecked.Value&&choice("A").SelectedIndex==1,"configuration change resets approval");
      consent.IsChecked=true;click("AddMember");
      Check(!consent.IsChecked.Value&&!consent.IsEnabled&&!button("AddMember").IsEnabled,"adding a member clears consent and respects catalog length");
      choice("C").SelectedIndex=1;Check(!consent.IsEnabled,"duplicate additional member rejected");
      choice("C").SelectedIndex=3;consent.IsChecked=true;click("RemoveMember");
      Check(!consent.IsChecked.Value&&choice("C").SelectedIndex==-1&&consent.IsEnabled,"removed seat cleared");
      var expanded=adapters.Concat(Enumerable.Range(4,5).Select(i=>new {id="worker-"+i,title="开发 "+i,type="stdio",develop=true})).ToArray();
      page.Catalog(Row(new {adapters=expanded,configRevision="cfg-large",projects,configPath=@"C:\Demo\adapters.json"}));
      int slot=3;
      foreach(var name in new[]{"C","D","E","F","G"}){click("AddMember");choice(name).SelectedIndex=slot++;}
      Check(!button("AddMember").IsEnabled&&choice("Parallel").Items.Count==4,"seven members, four-way cap");
      choice("Parallel").SelectedItem=4;consent.IsChecked=true;
      var large=Row(page.StartRequest());
      Check(Object.Equals(large.Get("parallel"),4)&&((Obj)large.Get("members")).Count==8&&
        ((Obj)large.Get("members")).Str("g")=="worker-7","all seven member IDs and lead sent");
      Render(w,"expanded");
      list.SelectedIndex=1;page.Render(Row(dsh));click("New");
      Check(choice("G").SelectedIndex==7&&Object.Equals(choice("Parallel").SelectedItem,4)&&!consent.IsChecked.Value,
        "large draft retained across archive browsing without approval");
      consent.IsChecked=true;text("Repo").Clear();
      Check(choice("Parallel").Items.Count==1&&choice("Parallel").SelectedIndex==0&&!consent.IsChecked.Value,
        "removing repository lowers concurrency and clears consent");
      page.Catalog(catalog);Check(!consent.IsEnabled&&button("RemoveMember").IsEnabled,"shrunken roster requires reconciliation");
      for(int i=0;i<5;i++)click("RemoveMember");
      text("Repo").Text=@"C:\Demo\Docs";choice("Parallel").SelectedIndex=1;
      consent.IsChecked=true;choice("B").SelectedIndex=3;
      Check(choice("Parallel").Items.Count==1&&!consent.IsChecked.Value,"fewer developers lower parallel cap");
      choice("B").SelectedIndex=2;choice("Parallel").SelectedIndex=1;
      Render(w,"editor");
      var scroll=(ScrollViewer)w.FindName("EditorScroll");
      scroll.ScrollToEnd();Render(w,"repo");
      Check(scroll.VerticalOffset>0&&button("Start").ActualHeight>0,"compact layout reaches Git controls and approval");
      var project=Row(new {
        service.id,service.source,service.state,service.revision,service.goal,scope="仅改分页文档。",criteria="示例符合边界条件。",
        note="项目中断。请核对原单和已执行的操作。",members=new {lead=adapters[0],a=adapters[1],b=adapters[2]},
        repo=@"C:\Demo\Docs",interruptedSteps=new[]{new {index=2,role="b",kind="implement",task_id="check-paused-0002"}},
        items=new[]{
          new {title="补充分页示例",state="复核通过",task="完善文档",owner="a",reviewer="b",attempt=1,report="已添加示例",review="符合预期",
            space=new {path=@"C:\Demo\Work\1",branch="agentdesk/example/1",@base="123abc"}},
          new {title="补充边界条件",state="开发中",task="增加索引",owner="b",reviewer="a",attempt=1,report="",review="",
            space=new {path=@"C:\Demo\Work\2",branch="agentdesk/example/2",@base="123abc"}}
        },
        events=new[]{new {time=1711000000000L,text="完成第一项复核。",task_id="task-123abc"}}
      });
      consent.IsChecked=true;
      list.SelectedIndex=0;page.Render(Row(project));
      Check(text("Report").Text.Contains("check-paused-0002"),"in-flight receipt retained for reconciliation");
      Check(page.ActionRequest("restore")==null&&!consent.IsChecked.Value&&consent.IsEnabled,"interrupted job needs approval");
      consent.IsChecked=true;
      var restore=page.ActionRequest("restore");
      Check(restore.Str("id")==service.id&&Object.Equals(restore.Get("revision"),7)&&restore.Str("configRevision")=="cfg-B"&&
        page.ActionRequest("resume")==null,"bind restore to project and version");
      click("Tasks");Check(text("Report").Text.Contains("已添加示例"),"original reports available");
      click("Events");Check(text("Report").Text.Contains("task-123abc"),"event receipts");
      click("Changes");Check(Object.Equals(page.DiffRequest().Get("index"),1),"one-based diff request");
      page.RenderDiff(Row(new {files=new[]{new {status="M",path="docs/pages.md"}},diff="@@ -1 +1 @@\n-旧示例\n+新示例",truncated=true}));
      Check(label("DiffHint").Text.Contains("截断")&&text("Diff").Text.Contains("docs/pages.md"),"truncation warning");
      Render(w,"changes");
      choice("Task").SelectedIndex=1;
      Check(text("Diff").Text==""&&Object.Equals(page.DiffRequest().Get("index"),2),"task switch clears stale diff");
      project["revision"]=8;project["state"]="running";page.Render(Row(project));
      Check(!consent.IsChecked.Value&&page.ActionRequest("pause")!=null&&page.ActionRequest("restore")==null,"active project");
      project["revision"]=9;project["state"]="paused";page.Render(Row(project));
      Check(page.ActionRequest("pause")==null&&page.ActionRequest("resume")!=null,"paused project");
      project["revision"]=10;project["state"]="review";page.Render(Row(project));
      Check(page.ActionRequest("accept")==null&&consent.IsEnabled,"human acceptance only");
      consent.IsChecked=true;Check(page.ActionRequest("accept")!=null,"explicit acceptance");
      page.Render(Row(new {service.id,service.source,state="running",revision=5}));
      Check(page.ActionRequest("pause")==null,"stale update ignored");
      list.SelectedIndex=1;page.Render(Row(dsh));
      Check(!consent.IsChecked.Value&&page.ActionRequest("accept")==null&&page.ActionRequest("stop")==null&&
        !button("Changes").IsEnabled&&label("Hint").Text.Contains("只读"),"DSH archive stays read-only");
      text("Search").Text="123abc";Check(list.Items.Count==1,"archive search");
      click("New");Check(text("Goal").Text==service.goal&&choice("A").SelectedIndex==1&&!consent.IsChecked.Value,"draft retained separately");
      consent.IsChecked=true;page.Disconnect();
      Check(page.StartRequest()==null&&!consent.IsChecked.Value&&!consent.IsEnabled&&button("StartService").Visibility==Visibility.Visible,
        "disconnect clears approval");
      Console.WriteLine("PASS: independent archive, adapter capability and version, consent, draft, manual recovery, diff and acceptance");
    }
}
