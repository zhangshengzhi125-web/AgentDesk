using System;
using System.IO;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media.Imaging;
using AgentDesk;
using Obj=System.Collections.Generic.Dictionary<string,object>;

public static class ProjectChecks {
    static void Check(bool ok,string why){if(!ok)throw new InvalidOperationException("Project: "+why);}
    static Obj Row(object value){return Json.Decode<Obj>(Json.Encode(value));}
    static void Render(Window w,int width,int height,string name){
      var layout=(FrameworkElement)w.Content;
      var size=new Size(width,height);
      layout.Measure(size);layout.Arrange(new Rect(size));layout.UpdateLayout();
      var bitmap=new RenderTargetBitmap(width,height,96,96,System.Windows.Media.PixelFormats.Pbgra32);
      bitmap.Render(layout);
      var png=new PngBitmapEncoder();png.Frames.Add(BitmapFrame.Create(bitmap));
      using(var file=File.Create(".build/"+name+".png"))png.Save(file);
    }
    public static void Run(){
      // Do not show or raise Loaded. These fixtures never open a live service.
      var p=new ProjectWindow("修复分页与任务统计，提交两份测试报告。");
      var w=p.Window;
      Func<string,ComboBox> select=k=>(ComboBox)w.FindName(k);
      Func<string,TextBox> edit=k=>(TextBox)w.FindName(k);
      Func<string,Button> button=k=>(Button)w.FindName(k);
      Func<string,TextBlock> label=k=>(TextBlock)w.FindName(k);
      Action<string> click=k=>button(k).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
      var consent=(CheckBox)w.FindName("Consent");
      var route=new {provider="示例服务",model="开发模型"};
      var lead=new {side="codex",id="11111111-1111-4111-8111-111111123456",title="Codex · 总体设计 · 123456"};
      var a=new {side="dsh",id="session-aaaa11",title="DSH · 开发窗口 · aaaa11",route};
      var b=new {side="grok",id="desktop-22222222-2222-4222-8222-222222bbbb22",title="Grok · 统计模块 · bbbb22"};
      var c=new {side="dsh",id="session-cccc33",title="DSH · 交叉复核 · cccc33",route};
      var options=Row(new {maxMembers=7,maxParallel=4,items=new object[]{lead,a,b,c}});
      p.Render(Row(new {state="idle"}));p.Catalog(options);
      Check(select("Lead").SelectedIndex<0&&!consent.IsEnabled&&!button("Start").IsEnabled,"empty default");
      Check(select("A").Items.Count==3&&select("Lead").Items.Count==4,"only coordinator may be Codex");
      Check(edit("Goal").Text.StartsWith("修复分页")&&(int)select("Limit").SelectedItem==4&&(int)select("Retries").SelectedItem==1,"seed and limits");
      select("Lead").SelectedIndex=0;select("A").SelectedIndex=0;select("B").SelectedIndex=0;
      edit("Scope").Text="仅改测试目录中的分页和统计模块。权限不足或需要新增依赖时停止。";
      edit("Criteria").Text="覆盖空列表、末页和重复事件。所有断言通过，原始数据保持不变。";
      Check(!consent.IsEnabled,"duplicate role rejected");
      select("B").SelectedIndex=1;
      Check(!consent.IsEnabled&&((FrameworkElement)w.FindName("GrokPaths")).Visibility==Visibility.Visible,"paths required");
      edit("Sheet").Text=@"C:\Demo\计划.md";edit("ReportPath").Text="relative";
      Check(!consent.IsEnabled,"relative path refused");
      edit("ReportPath").Text=@"C:\Demo\回报";
      Check(consent.IsEnabled&&!button("Start").IsEnabled,"no unattended start");
      consent.IsChecked=true;Check(button("Start").IsEnabled,"allowed plan");
      var request=Row(p.StartRequest());
      Check(request.Str("action")=="start"&&(bool)request.Get("confirmed")&&(int)request.Get("limit")==4,"explicit confirmation");
      Check((int)request.Get("parallel")==1&&select("Parallel").Items.Count==2,"default sequential and worker cap");
      select("Parallel").SelectedItem=2;
      Check(!consent.IsChecked.Value&&consent.Content.ToString().Contains("2 单并行"),"parallel change revokes approval");
      consent.IsChecked=true;
      var pair=Row(p.StartRequest());
      Check((int)pair.Get("parallel")==2&&pair.Str("action")=="startParallel","use new operation even with three windows");
      select("Limit").SelectedItem=1;
      Check(!consent.IsChecked.Value&&!select("Parallel").IsEnabled&&(int)select("Parallel").SelectedItem==1,"one task forces serial");
      select("Limit").SelectedItem=4;
      Check((int)select("Parallel").SelectedItem==1,"never reenable parallel automatically");
      consent.IsChecked=true;
      Check(((request.Get("members") as Obj).Get("lead") as Obj).Str("id")==lead.id,"selected identity");
      select("Retries").SelectedIndex=2;Check(!consent.IsChecked.Value,"reset on retry budget change");
      consent.IsChecked=true;edit("Goal").AppendText(" ");Check(!consent.IsChecked.Value,"reset on content changes");
      consent.IsChecked=true;select("B").SelectedIndex=2;Check(!consent.IsChecked.Value,"reset on role change");
      consent.IsChecked=true;Check(Row(p.StartRequest()).Str("sheet")=="","hidden paths excluded");
      p.Catalog(options);Check(!consent.IsChecked.Value,"fresh authorization after refresh");
      select("B").SelectedIndex=1;
      Check(button("DutyLead").Visibility==Visibility.Collapsed,"no project waiting instruction before start");
      Render(w,994,723,"project-setup");
      Render(w,870,585,"project-compact");
      var d=new {side="dsh",id="session-dddd44",title="DSH · 数据校验 · dddd44",route};
      var e=new {side="dsh",id="session-eeee55",title="DSH · 界面设计 · eeee55",route};
      var f=new {side="dsh",id="session-ffff66",title="DSH · 交付清单 · ffff66",route};
      var g=new {side="grok",id="desktop-77777777-7777-4777-8777-777777aaaa77",title="Grok · 边界测试 · aaaa77"};
      var team=new object[]{lead,a,b,c,d,e,f,g};
      var expanded=Row(new {maxMembers=7,maxParallel=4,items=team});
      p.Catalog(Row(new {items=team}));
      Check(!button("AddMember").IsEnabled&&label("MembersHint").Text.Contains("升级"),"4.6 cannot silently drop new members");
      p.Catalog(expanded);
      Check(button("AddMember").IsEnabled&&label("Count").Text.StartsWith("3 / 8"),"new service supports eight windows");
      consent.IsChecked=true;click("AddMember");
      Check(!consent.IsChecked.Value&&!consent.IsEnabled&&select("C").Items.Count==7,"adding a member revokes consent, excludes Codex");
      select("C").SelectedIndex=1;Check(!consent.IsEnabled,"late slot duplicate rejected");
      select("C").SelectedIndex=2;consent.IsChecked=true;
      Check(Row(p.StartRequest()).Str("action")=="startGroup","four or more users require group operation");
      select("Parallel").SelectedItem=3;
      Check(!consent.IsChecked.Value&&select("Parallel").Items.Count==3,"three workers support three concurrent tasks");
      consent.IsChecked=true;
      click("RemoveB");
      Check((int)select("Parallel").SelectedItem==2&&select("Parallel").Items.Count==2&&!consent.IsChecked.Value,"shrink concurrency and invalidate");
      Check(!consent.IsChecked.Value&&select("B").SelectedIndex==2&&select("C").SelectedIndex<0,"remove middle slot and shift left");
      Check(label("Warning").Text.Contains("前移"),"role reassignment warning");
      select("Parallel").SelectedItem=1;
      Check(((FrameworkElement)w.FindName("GrokPaths")).Visibility==Visibility.Collapsed,"remove last Grok hides paths");
      consent.IsChecked=true;
      Check(Row(p.StartRequest()).Str("action")=="start"&&(Row(p.StartRequest()).Get("members") as Obj).Count==3,"three users omit former slots");
      select("B").SelectedIndex=1;
      foreach(var member in new[]{"C","D","E","F","G"}){
        click("AddMember");
        Check(select(member).SelectedIndex<0&&button("Remove"+member).IsEnabled,"new slot starts empty");
        select(member).SelectedIndex=member[0]-'A';
      }
      Check(!button("AddMember").IsEnabled&&label("Count").Text.StartsWith("8 / 8")&&consent.IsEnabled,"eight window cap");
      select("Limit").SelectedItem=12;
      Check(select("Parallel").Items.Count==4,"client cap is four independent tasks");
      select("Parallel").SelectedItem=4;
      consent.IsChecked=true;
      var fullRequest=Row(p.StartRequest());
      Check((int)fullRequest.Get("parallel")==4&&fullRequest.Str("action")=="startParallel","parallel permission before submit");
      var assigned=fullRequest.Get("members") as Obj;
      Check(assigned.Count==8&&(assigned.Get("g") as Obj).Str("id")==g.id&&consent.Content.ToString().Contains("8 个窗口"),"explicit eight-member authorization");
      p.Catalog(Row(new {maxMembers=7,maxParallel=2,items=team}));
      Check(!consent.IsChecked.Value&&(int)select("Parallel").SelectedItem==2&&select("Parallel").Items.Count==2,"honor smaller service cap");
      p.Catalog(Row(new {maxMembers=7,items=team}));
      Check(!select("Parallel").IsEnabled&&!consent.IsChecked.Value&&(int)select("Parallel").SelectedItem==1&&label("ParallelHint").Text.Contains("顺序"),"pre-parallel service");
      consent.IsChecked=true;
      Check(Row(p.StartRequest()).Str("action")=="startGroup","old service remains sequential");
      p.Catalog(Row(new {items=team}));
      Check(!consent.IsChecked.Value&&!consent.IsEnabled&&select("G").SelectedIndex==6&&label("State").Text.Contains("升级"),"service downgrade preserves draft without starting it");
      p.Catalog(expanded);
      select("Limit").SelectedItem=4;
      Render(w,994,723,"project-expanded");
      select("Parallel").SelectedItem=2;
      Render(w,994,723,"project-parallel");
      var scroll=(ScrollViewer)w.FindName("MemberList");
      Check(scroll.ScrollableHeight>0,"expanded team fits a scrollable list");
      scroll.ScrollToEnd();
      Render(w,870,585,"project-expanded-compact");
      Check(scroll.VerticalOffset>0,"small window reaches final member");
      p.Catalog(Row(new {maxMembers=7,items=team.Take(7).ToArray()}));
      Check(select("G").SelectedIndex<0&&!consent.IsEnabled,"disappearing final member blocks start");
      const string id="33333333-3333-4333-8333-333333123abc";
      var snapshot=Row(new {state="waiting",id,revision=7,goal=edit("Goal").Text,scope=edit("Scope").Text,criteria=edit("Criteria").Text,limit=4,retries=2,
        members=new {lead,a,b},sheet=edit("Sheet").Text,report=edit("ReportPath").Text,
        stage="等待成员 B 接入",note="请在成员 B 的 Grok 原会话发送本项目值守指令。",current=2,
        items=new[]{new {title="修复分页",owner="a",state="通过",attempt=2,report="分页验证通过",review="页码边界复核通过。"},
                    new {title="修复任务统计",owner="b",state="等待执行",attempt=1,report="",review=""}},
        events=new[]{new {time=1800000000000L,text="已收到分页回报",task_id="sample-ticket"}},summary=""});
      p.Render(snapshot);
      Check(button("Pause").IsEnabled&&button("Stop").IsEnabled&&button("Accept").Visibility==Visibility.Collapsed,"waiting controls");
      Check(button("DutyB").Visibility==Visibility.Visible&&button("DutyA").Visibility==Visibility.Collapsed&&button("DutyLead").IsEnabled,"scoped invite roles");
      string invite=ProjectWindow.Standby("grok",b.id,id);
      Check(invite.Contains("scope=task")&&invite.Contains("project_id="+id)&&invite.Contains("expected="+b.id)&&invite.Contains("project_prompt")&&invite.Contains("continue_project=true"),"project-only standby");
      Check(ProjectWindow.Standby("codex",lead.id,id).Contains("bridge_review"),"Codex read-only worker");
      Check(edit("Details").Text.Contains("修复任务统计")&&edit("Details").Text.Contains("复核成员 A"),"follow current and infer classic peer");
      Check(((FrameworkElement)w.FindName("SeatG")).Visibility==Visibility.Collapsed&&button("AddMember").Visibility==Visibility.Collapsed,"only live members shown");
      select("History").SelectedIndex=4;
      snapshot["state"]="running";snapshot["stage"]="成员 B 执行中";snapshot["note"]="当前任务已领取，正在等待验证结果。";
      p.Render(snapshot);
      Check(edit("Details").Text.Contains("页码边界")&&select("History").SelectedIndex==4,"preserve selected receipt");
      Render(w,994,723,"project-tracking");
      snapshot["state"]="paused";p.Render(snapshot);Check((string)button("Pause").Content=="继续","resume");
      snapshot["state"]="blocked";p.Render(Row(snapshot));Check(button("Stop").IsEnabled&&button("Pause").Visibility==Visibility.Collapsed,"blocked cannot resume");
      snapshot["state"]="review";snapshot["summary"]="请验收两份交付。";p.Render(snapshot);
      Check(button("Accept").IsEnabled&&button("Accept").Visibility==Visibility.Visible&&edit("Details").Text.Contains("请验收"),"manual acceptance");
      Check(p.Record().Contains("sample-ticket")&&p.Record().Contains("页码边界")&&p.Record().Contains("请验收"),"export includes evidence");
      snapshot["state"]="accepted";p.Render(snapshot);
      Check(button("New").IsEnabled&&button("Stop").Visibility==Visibility.Collapsed&&button("DutyLead").Visibility==Visibility.Collapsed,"terminal state");
      var incoming=new ProjectWindow("来自上一次讨论的结论");
      incoming.Render(Row(snapshot));
      Check(((TextBox)incoming.Window.FindName("Goal")).Text=="来自上一次讨论的结论"&&
        ((Button)incoming.Window.FindName("Start")).Visibility==Visibility.Visible,"a previous terminal project does not replace the meeting draft");
      incoming.Window.Close();
      p.Render(Row(new {state="idle"}));
      Check(p.Record().Contains("sample-ticket")&&!button("Accept").IsEnabled,"service reset preserves last visible result without permission");
      var large=Row(snapshot);
      large["members"]=Row(new {lead,a,b,c,d,e,f,g});
      large["id"]="33333333-3333-4333-8333-333333456def";large["state"]="running";large["current"]=1;
      large["items"]=new object[]{Row(new {title="核对任务统计",owner="e",reviewer="g",state="复核中",attempt=1,report="统计已核对",review=""})};
      large["stage"]="交叉复核";large["note"]="等待成员 G 复核。";
      p.Render(large);
      Check(label("PickedG").Text==g.title&&button("DutyG").IsEnabled&&button("DutyF").Visibility==Visibility.Collapsed,"recovered project exposes only matching invitations");
      Check(edit("Details").Text.Contains("复核成员 G")&&p.Record().Contains("执行成员 E")&&p.Record().Contains(g.id),"dynamic member identities and reviewer exported");
      Check(button("RemoveG").Visibility==Visibility.Collapsed&&button("AddMember").Visibility==Visibility.Collapsed,"running roster locked");
      Render(w,994,723,"project-expanded-tracking");
      var parallel=Row(large);
      parallel["id"]="33333333-3333-4333-8333-333333789abc";
      parallel["parallel"]=2;parallel["batch"]=2;parallel["current"]=3;
      parallel["stage"]="第 2 批开发";parallel["note"]="成员 A 正在开发，成员 G 等待接入。";
      parallel["items"]=new object[]{
        Row(new {title="核对数据接口",owner="c",reviewer="e",state="复核通过",attempt=1,batch=1,paths=new string[0]}),
        Row(new {title="修复分页",owner="a",reviewer="d",state="开发中",attempt=1,batch=2,paths=new[]{"ui/pages","tests/page.mjs"}}),
        Row(new {title="修复任务统计",owner="g",reviewer="d",state="等待接入",attempt=1,batch=2,paths=new[]{"stats"}}),
        Row(new {title="联调验收",owner="f",reviewer="c",state="待执行",attempt=0,batch=3,paths=new string[0]})};
      parallel["active"]=new object[]{
        Row(new {index=2,role="a",kind="implement",stage="开发",waiting=false,task_id="active-ticket"}),
        Row(new {index=3,role="g",kind="implement",stage="开发",waiting=true,task_id=""})};
      p.Render(parallel);
      var bar=(ProgressBar)w.FindName("Progress");
      Check(bar.Maximum==4&&bar.Value==1&&label("Counter").Text.Contains("1 / 4"),"parallel progress uses passed reviews");
      Check(edit("Details").Text.Contains("等待值守接入")&&edit("Details").Text.Contains("联调验收")&&edit("Details").Text.Contains("成员 G"),"show all tasks and pending waits");
      Check(p.Record().Contains("第 2 批")&&p.Record().Contains("2 单并行")&&p.Record().Contains("active-ticket")&&p.Record().Contains("tests/page.mjs"),"export parallel snapshot");
      Render(w,994,723,"project-parallel-tracking");
      Render(w,870,585,"project-parallel-tracking-compact");
      select("History").SelectedIndex=4;
      Check(edit("Details").Text.Contains("单独执行"),"exclusive batch without paths");
      select("History").SelectedIndex=5;
      p.Render(Row(parallel));
      Check(edit("Details").Text.Contains("ui/pages")&&edit("Details").Text.Contains("tests/page.mjs"),"selected job shows all declared paths");
      Console.WriteLine("PASS: parallel limits, explicit consent, legacy compatibility, event-driven progress and batch record");
      p.Render(Row(new {state="idle"}));
      Check(!button("DutyG").IsEnabled&&!button("Stop").IsEnabled&&p.Record().Contains(g.id),"detached large project preserves record only");
      w.Close();
      Console.WriteLine("PASS: project roles, consent invalidation, project-scoped standby, event selection, manual acceptance and service reset");
    }
}
