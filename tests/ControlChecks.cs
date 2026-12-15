using System;
using System.IO;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media.Imaging;
using AgentDesk;
using Obj=System.Collections.Generic.Dictionary<string,object>;

public static class ControlChecks {
    static Obj Data(object value){return Json.Decode<Obj>(Json.Encode(value));}
    static void Check(bool ok,string label){if(!ok)throw new InvalidOperationException("Backend control: "+label);}
    static void Screen(Window w,string name){
      var panel=(FrameworkElement)w.Content;
      var size=new Size(870,585);
      panel.Measure(size);panel.Arrange(new Rect(size));panel.UpdateLayout();
      var bitmap=new RenderTargetBitmap(870,585,96,96,System.Windows.Media.PixelFormats.Pbgra32);
      bitmap.Render(panel);
      var png=new PngBitmapEncoder();png.Frames.Add(BitmapFrame.Create(bitmap));
      using(var output=File.Create(".build/control-"+name+".png"))png.Save(output);
    }
    public static void Run(){
      var p=new ControlWindow();
      var w=p.Window;
      Func<string,Button> button=k=>(Button)w.FindName(k);
      Func<string,TextBox> text=k=>(TextBox)w.FindName(k);
      Func<string,CheckBox> flag=k=>(CheckBox)w.FindName(k);
      Action<string> click=k=>button(k).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
      Func<int,StackPanel> seat=i=>(StackPanel)((Border)((StackPanel)w.FindName("Seats")).Children[i]).Child;
      Func<int,ComboBox> pick=i=>seat(i).Children.OfType<ComboBox>().Single();
      var route=new {provider="示例服务",model="开发模型"};
      var catalog=Data(new {items=new object[]{
        new {side="dsh",id="session-900101",title="DSH · 分页验证 · 900101",route},
        new {side="codex",id="codex-900102",title="Codex · 设计审查 · 900102"},
        new {side="dsh",id="session-900103",title="DSH · 统计分析 · 900103",route},
        new {side="grok",id="desktop-900104",title="Grok · 交叉复核 · 900104"}
      }});
      var before=Data(new {instance="host1",revision=1,project=new {state="idle",summary="暂无后台项目"},
        meeting=new {state="idle",summary="暂无后台讨论"}});
      p.Render(before);p.Catalog(catalog);
      Check(!button("Inspect").IsEnabled&&p.GrantRequest()==null,"no initial consent");
      flag("TaskGrant").IsChecked=true;pick(0).SelectedIndex=0;
      text("Scope").Text="仅验证示例项目的分页逻辑，允许执行离线测试。\r\n越界即停。";
      Check(button("Inspect").IsEnabled,"one task target");
      flag("Meeting").IsChecked=true;click("AddMember");
      pick(1).SelectedIndex=0;Check(!button("Inspect").IsEnabled,"no duplicates");
      pick(1).SelectedIndex=1;text("Rounds").Text="0";Check(!button("Inspect").IsEnabled,"reject zero rounds");
      text("Rounds").Text="9999";Check(button("Inspect").IsEnabled,"finite long meeting");
      flag("Project").IsChecked=true;Check(!button("Inspect").IsEnabled,"three needed");
      click("AddMember");pick(2).SelectedIndex=3;
      Check(!button("Inspect").IsEnabled,"Grok requires fixed paths");
      text("Sheet").Text=@"C:\Demo\sheet.md";text("Report").Text=@"C:\Demo\reports";
      Check(button("Inspect").IsEnabled,"verified paths");
      pick(2).SelectedIndex=2;
      var dev=seat(1).Children.OfType<CheckBox>().Single();dev.IsChecked=true;
      Check(!button("Inspect").IsEnabled,"missing Codex scope");
      seat(1).Children.OfType<TextBox>().Single().Text="在示例目录中只改 paging.mjs，运行 node --test。";
      flag("LeadAuto").IsChecked=true;flag("Independent").IsChecked=true;
      Screen(w,"editor");
      ((ScrollViewer)w.FindName("EditScroll")).ScrollToEnd();Screen(w,"participants");
      click("Inspect");
      Check(!button("Allow").IsEnabled&&text("Summary").Text.Contains("分页逻辑")&&text("Summary").Text.Contains("paging.mjs"),"scope and members shown before grant");
      flag("Consent").IsChecked=true;
      var q=p.GrantRequest();
      Check(q.Str("action")=="grant"&&q.Str("instance")=="host1"&&(int)q["revision"]==1&&q.Str("sheet")==""&&
        q.Str("scope").Contains("\n")&&!q.Str("scope").Contains("\r")&&(bool)q["confirmed"]&&(int)q["rounds"]==9999,"wire request");
      var people=(Obj[])q["participants"];
      Check(people.Length==3&&people[1].Str("development_scope").Contains("paging.mjs")&&!people[0].ContainsKey("development_scope"),"scoped Codex only");
      Screen(w,"review");
      p.Render(before);Check(p.GrantRequest()!=null,"ordinary events preserve pending consent");
      text("Scope").Text+="x";Check(p.GrantRequest()==null&&!button("Allow").IsEnabled,"edits invalidate consent");
      click("Inspect");flag("Consent").IsChecked=true;
      p.Disconnect();Check(!dev.IsChecked.Value&&!flag("Consent").IsChecked.Value&&p.GrantRequest()==null,"disconnect resets approvals");
      p.Render(before);p.Catalog(catalog);click("Inspect");flag("Consent").IsChecked=true;
      p.Render(Data(new {instance="host2",revision=1}));
      Check(p.GrantRequest()==null&&!flag("Consent").IsChecked.Value,"new host resets consent");
      q["id"]="grant-000123";
      var active=Data(new {instance="host2",revision=2,policy=q,project=new {id="project-111aaa",state="running",summary="检查分页边界 · 第 1 批 · 已通过 1/3"},
        meeting=new {state="idle",summary="暂无后台讨论"},tasks=new[]{new {id="ticket-111bbb",title="DSH · 统计分析",state="reported",summary="已完成独立核对。"}},
        activity=new[]{new {time=1000000L,actor="本人",action="开通后台",detail="已授权本机原会话。"},new {time=1500000L,actor="Codex · 900102",action="启动项目",detail="检查分页边界"}}});
      p.Render(active);
      Check(button("Revoke").IsEnabled&&button("Inspect").Visibility==Visibility.Collapsed&&text("Summary").Text.Contains("900102")&&p.GrantRequest()==null,"policy locked");
      Check(text("Activity").Text.IndexOf("启动项目")<text("Activity").Text.IndexOf("开通后台")&&text("Progress").Text.Contains("1/3")&&text("Progress").Text.Contains("独立核对"),"live progress and chronology");
      Screen(w,"active");
      p.Render(Data(new {instance="host2",revision=3}));
      Check(!button("Revoke").IsEnabled&&!button("Allow").IsEnabled&&p.GrantRequest()==null,"revoke does not reapprove");
      w.Close();
      Console.WriteLine("PASS: backend roster, purpose, review, scoped grant, progress, reconnect and revocation");
    }
}
