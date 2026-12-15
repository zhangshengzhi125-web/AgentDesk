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
    static void CodexMembers(){
      var project=new ProjectWindow("修复分页功能并补齐末页测试。");
      var w=project.Window;
      Func<string,ComboBox> select=n=>(ComboBox)w.FindName(n);
      Func<string,TextBox> edit=n=>(TextBox)w.FindName(n);
      Func<string,CheckBox> check=n=>(CheckBox)w.FindName(n);
      Func<string,TextBlock> note=n=>(TextBlock)w.FindName(n);
      Func<string,Button> button=n=>(Button)w.FindName(n);
      var lead=new {side="dsh",id="session-111aaa",title="DSH · 项目协调 · 111aaa",route=new {provider="示例服务",model="规划模型"}};
      var a=new {side="codex",id="11111111-1111-4111-8123-11111112ab34",title="Codex · 分页开发 · 12ab34"};
      var b=new {side="codex",id="22222222-2222-4222-8345-22222223bc45",title="Codex · 测试复核 · 23bc45"};
      var c=new {side="dsh",id="session-444ddd",title="DSH · 数据校验 · 444ddd",route=lead.route};
      var grok=new {side="grok",id="desktop-99999999-5555-4555-8555-99999999cdef",title="Grok · 统计模块 · 99cdef"};
      var catalog=Row(new {supportsCodexMembers=true,maxMembers=7,maxParallel=4,items=new object[]{lead,a,b,c}});
      project.Render(Row(new {state="idle"}));
      project.Catalog(catalog);
      Check(note("GrokHint").Visibility==Visibility.Visible&&note("GrokHint").Text.Contains("刷新"),"registration help when Grok missing");
      Check(select("A").Items.Count==4&&select("B").Items.Count==4,"Codex offered for each member");
      select("Lead").SelectedIndex=0;select("A").SelectedIndex=1;select("B").SelectedIndex=2;
      var allow=check("DevelopA");var consent=check("Consent");
      const string projectScope="仅改示例项目的分页和测试文件，使用本地测试，不安装依赖。";
      const string personal=@"在 C:\Demo 只改 paging.mjs，运行 node --test paging.test.mjs，需要新增依赖就停止。";
      edit("Scope").Text=projectScope;
      edit("Criteria").Text="空列表与末页均有测试记录，逐项复核结果。";
      Check(!consent.IsEnabled&&allow.Visibility==Visibility.Visible&&allow.IsChecked==false&&
        check("DevelopB").IsChecked==false&&w.FindName("DevelopLead")==null,"no execution by default, no development for coordinator");
      allow.IsChecked=true;
      Check(!consent.IsEnabled&&note("State").Text.Contains("成员 A")&&edit("DevelopmentA").MaxLength==600,"Codex requires separate scope");
      edit("DevelopmentA").Text="    ";Check(!consent.IsEnabled,"no whitespace-only grant");
      edit("DevelopmentA").Text="允许\t测试";Check(!consent.IsEnabled,"reject control characters before approval");
      edit("Scope").Text=projectScope+"\r\n越界即停。";
      edit("DevelopmentA").Text=personal+"\r\n不得转派。";
      consent.IsChecked=true;
      var multiline=Row(project.StartRequest());
      Check(multiline.Str("scope")==projectScope+"\n越界即停。"&&
        ((Obj)((Obj)multiline.Get("members")).Get("a")).Str("development_scope")==personal+"\n不得转派。","same LF representation for copied project and member scopes");
      edit("Scope").Text=projectScope;
      edit("DevelopmentA").Text=personal;
      Check(consent.IsEnabled&&!button("Start").IsEnabled&&select("Parallel").Items.Count==1,"text-only reviewer cannot run a second job");
      Render(w,994,723,"codex-member");
      Render(w,870,585,"codex-member-compact");
      var scroll=(ScrollViewer)w.FindName("MemberList");
      Check(scroll.ScrollableHeight>0,"member scope is scrollable on small layouts");
      scroll.ScrollToEnd();Render(w,870,585,"codex-member-scroll");
      Check(scroll.VerticalOffset>0&&button("Start").ActualHeight>0,"small layout reaches final member and approval");
      consent.IsChecked=true;
      var seats=(Obj)Row(project.StartRequest()).Get("members");
      Check(((Obj)seats.Get("a")).Str("development_scope")==personal&&!((Obj)seats.Get("lead")).ContainsKey("development_scope")&&
        !((Obj)seats.Get("b")).ContainsKey("development_scope"),"only opted-in Codex member receives authority");
      Check(project.Confirmation().Contains(personal)&&project.Confirmation().Contains(projectScope),"explicit project and member scopes before launch");
      edit("DevelopmentA").AppendText(" 先检查状态。");
      Check(!consent.IsChecked.Value,"scope change clears final consent");
      consent.IsChecked=true;check("DevelopB").IsChecked=true;
      Check(!consent.IsChecked.Value&&!consent.IsEnabled,"second Codex requires its own permission");
      edit("DevelopmentB").Text="只改统计测试。";select("Parallel").SelectedItem=2;consent.IsChecked=true;
      check("DevelopB").IsChecked=false;
      Check(!consent.IsChecked.Value&&edit("DevelopmentB").Text==""&&(int)select("Parallel").SelectedItem==1,"disable clears scope and lowers parallel cap");
      select("A").SelectedIndex=2;
      Check(!allow.IsChecked.Value&&edit("DevelopmentA").Text==""&&!consent.IsEnabled,"no scope transfer when changing original conversation");
      select("A").SelectedIndex=3;
      Check(allow.Visibility==Visibility.Collapsed&&consent.IsEnabled,"DSH can execute while Codex reviews");
      ((Button)w.FindName("AddMember")).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
      select("C").SelectedIndex=1;check("DevelopC").IsChecked=true;edit("DevelopmentC").Text=personal;consent.IsChecked=true;
      button("RemoveB").RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
      Check(!consent.IsChecked.Value&&!check("DevelopB").IsChecked.Value&&!check("DevelopC").IsChecked.Value&&
        edit("DevelopmentC").Text==""&&select("B").SelectedIndex==1,"shifted member must be re-authorized");
      check("DevelopB").IsChecked=true;edit("DevelopmentB").Text=personal;
      project.Catalog(Row(new {maxMembers=7,maxParallel=4,items=new object[]{lead,a,b,c,grok}}));
      Check(note("GrokHint").Visibility==Visibility.Collapsed&&select("B").SelectedIndex==-1&&
        select("A").Items.Count==3&&edit("DevelopmentB").Text==""&&!consent.IsEnabled,"downgrade removes Codex grants and registered Grok hides hint");
      const string id="88888888-8888-4888-8888-888888123def";
      var active=Row(new {state="waiting",id,members=seats,scope=projectScope,goal="分页开发",criteria="核对测试结果",limit=4,retries=1,items=new object[0]});
      project.Render(active);
      Check(!allow.IsEnabled&&allow.Visibility==Visibility.Collapsed&&button("DutyA").IsEnabled&&button("DutyB").IsEnabled&&
        project.Record().Contains(personal)&&note("HintB").Text.Contains("仅文字复核"),"member scopes visible after reload, grants locked");
      var instruction=ProjectWindow.Standby("codex",a.id,id,personal,projectScope);
      Check(instruction.Contains(personal)&&instruction.Contains(projectScope)&&instruction.Contains("development_scope")&&
        instruction.Contains("expected="+a.id)&&instruction.Contains("project_id="+id)&&instruction.Contains("bridge_project_work")&&
        !instruction.Contains("bridge_review")&&instruction.Contains("next=execute")&&instruction.Contains("next=review")&&
        instruction.Contains("next=continue")&&instruction.Contains("continue_project=true"),"project-only Codex development, review and status instructions");
      Check(!ProjectWindow.Standby("codex",b.id,id).Contains("bridge_project_work"),"read-only member stays on review tool");
      w.Close();
      Console.WriteLine("PASS: scoped Codex development, read-only peer, independent grant resets, registration help and compact layout");
    }
    static void Recovery(){
      var p=new ProjectWindow("开发分页，复核空列表与末页行为。");
      var w=p.Window;
      Func<string,ComboBox> select=k=>(ComboBox)w.FindName(k);
      Func<string,TextBox> edit=k=>(TextBox)w.FindName(k);
      Func<string,Button> button=k=>(Button)w.FindName(k);
      Func<string,CheckBox> check=k=>(CheckBox)w.FindName(k);
      Func<string,bool> visible=k=>((FrameworkElement)w.FindName(k)).Visibility==Visibility.Visible;
      Action<string> click=k=>button(k).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
      var lead=new {side="codex",id="11111111-1111-4111-8111-111111123456",title="Codex · 总体设计 · 123456"};
      var route=new {provider="示例服务",model="开发模型"};
      var a=new {side="dsh",id="session-aaaa11",title="DSH · 分页开发 · aaaa11",route};
      var b=new {side="dsh",id="session-bbbb22",title="DSH · 复核窗口 · bbbb22",route};
      var options=Row(new {supportsRecovery=true,supportsCodexMembers=true,maxMembers=7,maxParallel=4,items=new object[]{lead,a,b}});
      p.Render(Row(new {state="idle"}));p.Catalog(options);
      select("Lead").SelectedIndex=0;select("A").SelectedIndex=1;select("B").SelectedIndex=2;
      edit("Scope").Text="只改示例目录的分页模块和测试。遇到权限不足立即停线。";
      edit("Criteria").Text="分页测试和边界测试均通过。";
      var consent=check("Consent");var auto=check("LeadAuto");var independent=check("Independent");
      Check(visible("RecoverySetup")&&auto.IsChecked.Value&&!independent.IsChecked.Value,"default automatic coordination and opt-in independent work");
      consent.IsChecked=true;
      var managed=Row(p.StartRequest());
      Check(managed.Str("action")=="startManaged"&&(bool)managed.Get("leadAuto")&&!(bool)managed.Get("independent")&&
        p.Confirmation().Contains("协调方自动介入")&&p.Confirmation().Contains("1–3")&&p.Confirmation().Contains(edit("Scope").Text)&&
        p.Confirmation().Contains(edit("Criteria").Text),"coordinator policy, scope and acceptance criteria before launch");
      independent.IsChecked=true;
      Check(!consent.IsChecked.Value,"independence resets consent");
      consent.IsChecked=true;
      Check(Row(p.StartRequest()).Str("action")=="startIndependent"&&(bool)Row(p.StartRequest()).Get("leadAuto")&&
        (int)Row(p.StartRequest()).Get("parallel")==1&&p.Confirmation().Contains("无依赖任务"),"independent rules even in serial mode");
      auto.IsChecked=false;
      Check(!consent.IsChecked.Value,"lead policy change invalidates consent");
      select("Parallel").SelectedItem=2;
      p.Catalog(options);consent.IsChecked=true;
      var modes=Row(p.StartRequest());
      Check(!auto.IsChecked.Value&&(bool)modes.Get("independent")&&!(bool)modes.Get("leadAuto")&&(int)modes.Get("parallel")==2,"independent mode with optional coordination preserved on refresh");
      independent.IsChecked=false;consent.IsChecked=true;
      var original=Row(p.StartRequest());
      Check(original.Str("action")=="startParallel"&&!original.ContainsKey("leadAuto")&&!original.ContainsKey("independent"),"opt out preserves legacy protocol");
      auto.IsChecked=true;independent.IsChecked=true;
      var setup=(ScrollViewer)w.FindName("Setup");
      Render(w,870,585,"project-coordinator-compact");
      setup.ScrollToEnd();Render(w,870,585,"project-coordinator-controls");
      Check(setup.VerticalOffset>0&&independent.ActualHeight>0&&button("Start").ActualHeight>0,"compact access to both policy controls");
      options.Remove("supportsRecovery");p.Catalog(options);
      Check(!visible("RecoverySetup")&&!auto.IsChecked.Value&&!independent.IsChecked.Value&&!consent.IsChecked.Value,"downgrade resets policies");
      const string id="33333333-3333-4333-8333-333333123abc";
      var duty=ProjectWindow.Standby("codex",lead.id,id,lead:true,leadAuto:true,independent:true);
      Check(duty.Contains("bridge_review")&&duty.Contains("追加")&&duty.Contains("依赖")&&duty.Contains("不改派")&&!duty.Contains("bridge_project_work"),"text-only coordinator receives policy");
      var snapshot=Row(new {state="blocked",id,revision=10,goal=edit("Goal").Text,scope=edit("Scope").Text,
        criteria=edit("Criteria").Text,limit=4,retries=1,independent=true,leadAuto=false,members=new {lead,a,b},
        stage="已停线",note="第 2 单未通过复核。请核对执行回报和证据。",current=2,
        recovery=new {retry=new[]{2},advance=new[]{3}},active=new object[0],
        items=new object[]{
          new {title="空列表",owner="a",reviewer="b",batch=1,state="复核通过",attempt=1,report="空列表通过",review="通过",dependsOn=new int[0],paths=new string[0]},
          new {title="末页边界",owner="a",reviewer="b",batch=2,state="已挂起",attempt=3,extraRetries=1,
            report="末页测试仍失败",review="缺少末页证据",dependsOn=new[]{1},paths=new[]{"src/page.mjs"},recoveryNote="补齐原测试",
            history=new[]{new {attempt=1,report="初次回报",review="需要补证据"}},
            coordination=new[]{new {attempt=2,decision="add",extra=1,reason="缺少测试记录"}}},
          new {title="独立统计",owner="b",reviewer="a",batch=3,state="待执行",attempt=0,dependsOn=new int[0],paths=new[]{"src/stats.mjs"}}}});
      p.Render(snapshot);
      Check(visible("OpenRecovery")&&button("Stop").IsEnabled&&!visible("DutyLead")&&!visible("ConfirmRecovery"),"blocked project waits for explicit recovery");
      string record=p.Record();
      Check(new[]{"依赖 第 1 单","初次回报","需要补证据","补齐原测试","缺少测试记录","追加并返工","累计追加返工 1 次","禁止写入文件"}.All(record.Contains),"complete export of dependencies, decisions, notes and retries");
      Render(w,870,585,"project-blocked-compact");
      click("OpenRecovery");
      var choice=select("RecoveryChoice");var extra=select("ExtraRetries");var confirm=check("RecoveryConsent");
      Check(visible("RecoveryPanel")&&choice.Items.Count==3&&!visible("RetryFields")&&!visible("RecoveryConsent")&&
        button("ConfirmRecovery").IsEnabled&&button("Stop").IsEnabled,"explicit coordinator action needs no quota prompt");
      var coordinate=p.RecoveryRequest();
      Check(coordinate.Str("action")=="coordinate"&&(int)coordinate.Get("index")==2&&(int)coordinate.Get("revision")==10&&
        coordinate.Str("id")==id&&(bool)coordinate.Get("confirmed")&&!coordinate.ContainsKey("extra"),"revision-scoped coordination");
      Render(w,994,723,"project-coordinate");
      choice.SelectedIndex=1;
      Check(visible("RetryFields")&&!extra.Items.Contains(0)&&extra.Items.Count==3&&p.RecoveryRequest()==null&&
        edit("RecoveryReview").Text.Contains("缺少末页证据")&&edit("RecoveryReview").Text.Contains(edit("Scope").Text),"exhausted job requires more retries and reviewed evidence");
      edit("RecoveryNote").Text=new string('测',501);confirm.IsChecked=true;
      Check(!button("ConfirmRecovery").IsEnabled&&p.RecoveryRequest()==null,"reject oversized recovery note");
      edit("RecoveryNote").Text="补齐用例。\r\n重新复核。";confirm.IsChecked=true;
      var retry=p.RecoveryRequest();
      Check(retry.Str("action")=="recover"&&(int)retry.Get("extra")==1&&retry.Str("note")=="补齐用例。\n重新复核。"&&
        !retry.ContainsKey("confirmIndependent"),"per-job retry request and canonical note");
      extra.SelectedItem=3;Check(!confirm.IsChecked.Value&&p.RecoveryRequest()==null,"extra attempts invalidate consent");
      confirm.IsChecked=true;edit("RecoveryNote").AppendText(" ");Check(!confirm.IsChecked.Value,"note change invalidates consent");
      Render(w,870,585,"project-recovery-compact");
      Check(edit("RecoveryReview").ActualHeight>=70&&button("ConfirmRecovery").ActualHeight>0,"recovery evidence visible at minimum size");
      choice.SelectedIndex=2;
      Check(!visible("RetryFields")&&edit("RecoveryNote").Text==""&&p.RecoveryRequest()==null,"selection clears permissions and notes");
      confirm.IsChecked=true;
      var advance=p.RecoveryRequest();
      Check(advance.Str("action")=="advance"&&(bool)advance.Get("confirmIndependent")&&(int)advance.Get("index")==3&&
        !advance.ContainsKey("extra")&&!advance.ContainsKey("note"),"explicit independent confirmation for one task");
      Render(w,870,585,"project-advance-compact");
      p.Render(Row(snapshot));Check(p.RecoveryRequest()!=null,"unchanged event preserves selection");
      snapshot["revision"]=11;snapshot["retries"]=2;p.Render(Row(snapshot));
      Check(!visible("RecoveryPanel")&&!confirm.IsChecked.Value&&p.RecoveryRequest()==null,"stale revision invalidates recovery");
      click("OpenRecovery");choice.SelectedIndex=1;
      Check((int)extra.SelectedItem==0&&extra.Items.Count==4,"remaining budget allows no new quota");
      click("BackRecovery");Check(visible("Tracking")&&p.RecoveryRequest()==null,"return without submitting");
      snapshot["active"]=new[]{Row(new {index=2,role="a"})};p.Render(Row(snapshot));
      Check(!visible("OpenRecovery"),"no recovery with pending execution");
      snapshot["active"]=new object[0];p.Render(Row(snapshot));click("OpenRecovery");
      var resumed=Row(snapshot);
      resumed["state"]="waiting";resumed["leadAuto"]=true;resumed["seats"]=new[]{"lead","a","b"};
      resumed["members"]=Row(new {lead,a,b,c=new {side="grok",id="desktop-sample",title="Grok · 已通过任务成员"}});
      resumed["items"]=new object[]{
        Row(new {owner="c",reviewer="a",state="复核通过",attempt=1,batch=1}),
        Row(new {owner="a",reviewer="b",state="待返工",attempt=3,batch=2})};
      p.Render(resumed);
      Check(visible("DutyLead")&&!visible("DutyC")&&!visible("RecoveryPanel")&&p.Record().Contains("协调方自动介入"),"old member with only completed assignments needs no invitation");
      resumed["leadAuto"]=false;resumed["seats"]=new[]{"a","b"};
      p.Render(Row(resumed));
      Check(!visible("DutyLead")&&!visible("DutyC"),"isolated advance invites only assigned executor and reviewer");
      p.Render(Row(snapshot));click("OpenRecovery");
      snapshot["state"]="stopped";p.Render(Row(snapshot));
      Check(!visible("OpenRecovery")&&!visible("RecoveryPanel")&&!button("ConfirmRecovery").IsEnabled&&p.RecoveryRequest()==null,"revocation invalidates even cached choices");
      w.Close();
      Console.WriteLine("PASS: policy defaults, legacy downgrade, blocked project recovery, single-task advance, coordinator decision and stale state");
    }
    static void BackstageProject(){
      var panel=new ProjectWindow();var window=panel.Window;
      Func<string,ComboBox> pick=k=>(ComboBox)window.FindName(k);
      Func<string,TextBox> text=k=>(TextBox)window.FindName(k);
      Func<string,CheckBox> check=k=>(CheckBox)window.FindName(k);
      Func<string,Button> button=k=>(Button)window.FindName(k);
      var route=new {provider="fixture",model="demo"};
      var lead=new {side="dsh",id="session-lead",title="协调",route};
      var a=new {side="dsh",id="session-one",title="第一组",route};
      var b=new {side="dsh",id="session-two",title="第二组",route};
      var c=new {side="codex",id="11111111-1111-4111-8111-111111118888",title="测试组"};
      var catalog=Row(new {supportsRecovery=true,supportsCodexMembers=true,maxMembers=7,maxParallel=4,items=new object[]{lead,a,b,c}});
      panel.Render(Row(new{state="idle"}));panel.Catalog(catalog);
      button("AddMember").RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
      pick("Lead").SelectedIndex=0;pick("A").SelectedIndex=2;pick("B").SelectedIndex=1;pick("C").SelectedIndex=3;
      text("Goal").Text="未提交的分页验证";text("Scope").Text="限定样例目录";text("Criteria").Text="全部用例通过";
      pick("Retries").SelectedItem=2;pick("Limit").SelectedItem=6;pick("Parallel").SelectedItem=2;
      check("DevelopC").IsChecked=true;text("DevelopmentC").Text="仅测试模块";
      check("Independent").IsChecked=true;check("Consent").IsChecked=true;
      var remote=Row(new {state="running",id="remote-project",managedBy="Codex · 654321",revision=5,goal="远端项目",scope="远端范围",
        criteria="核对结果",limit=3,retries=1,members=new{lead,a,b},stage="开发",items=new object[0]});
      panel.Render(remote);
      Check(button("Stop").IsEnabled&&panel.Record().Contains("后台发起")&&panel.Record().Contains("654321")&&
        !panel.Record().Contains("未提交的分页验证")&&!panel.Record().Contains("仅测试模块"),"external project follows live record without leaking local draft");
      var newer=Row(remote);newer["revision"]=6;newer["state"]="paused";panel.Render(newer);
      panel.Render(remote);
      Check(button("Pause").Content.ToString()=="继续"&&!check("Consent").IsChecked.Value,"stale project snapshot ignored");
      var done=Row(newer);done["state"]="stopped";done["revision"]=7;
      panel.Render(done);
      Check(button("New").Content.ToString()=="恢复草稿","previously interrupted editor offered after stop");
      panel.NewDraft();panel.Catalog(catalog);
      Check(text("Goal").Text=="未提交的分页验证"&&text("Scope").Text=="限定样例目录"&&text("Criteria").Text=="全部用例通过"&&
        pick("A").SelectedIndex==2&&pick("B").SelectedIndex==1&&pick("C").SelectedIndex==3&&pick("C").Visibility==Visibility.Visible&&
        (int)pick("Limit").SelectedItem==6&&(int)pick("Retries").SelectedItem==2&&(int)pick("Parallel").SelectedItem==2&&
        check("Independent").IsChecked.Value&&!check("DevelopC").IsChecked.Value&&text("DevelopmentC").Text==""&&
        !check("Consent").IsChecked.Value&&!button("Start").IsEnabled,"project draft restored without permissions");
      window.Close();
      Console.WriteLine("PASS: external project changes preserve local settings, ignore stale updates and clear grants");
    }
    static void BackstageMeeting(){
      var panel=new MeetingWindow();var window=panel.Window;
      Func<string,ComboBox> pick=k=>(ComboBox)window.FindName(k);
      Func<string,TextBox> text=k=>(TextBox)window.FindName(k);
      Func<string,CheckBox> check=k=>(CheckBox)window.FindName(k);
      Func<string,Button> button=k=>(Button)window.FindName(k);
      var route=new {provider="fixture",model="demo"};
      panel.Catalog("dsh",Row(new {items=new[]{new{id="one",title="窗口一",route},new{id="two",title="窗口二",route}},selected="one"}));
      panel.Catalog("grok",Row(new {items=new object[0]}));
      panel.Catalog("codex",Row(new {items=new[]{new{id="codex-01",title="分析"}}}));
      panel.Apply(Row(new {state="idle",supportsLongMeetings=true,supportsAttendance=true}));
      text("Topic").Text="未提交的议题";pick("Rounds").Text="96";
      check("grokJoin").IsChecked=false;check("grokJoin").RaiseEvent(new RoutedEventArgs(CheckBox.ClickEvent));
      button("AddDsh").RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
      pick("dsh2Target").SelectedValue="two";pick("codexTarget").SelectedValue="codex-01";pick("Chair").SelectedIndex=2;
      foreach(string role in new[]{"dsh","dsh2","codex"})check(role+"Grant").IsChecked=true;
      var remote=Row(new {state="running",id="other-meeting",owned=false,managedBy="DSH · 123456",topic="远端议题",chair="human",
        supportsLongMeetings=true,supportsAttendance=true,round=1,rounds=4,count=1,targets=new {dsh="two",codex="codex-01"},
        log=new[]{new{side="dsh",round=1,text="记录第一条"}}});
      panel.Apply(remote);panel.Apply(remote);
      Check(panel.Minutes().Contains("后台发起")&&!panel.Minutes().Contains("未提交的议题")&&panel.Minutes().Contains("123456")&&
        button("Stop").IsEnabled&&!button("Finish").IsEnabled&&((StackPanel)window.FindName("Entries")).Children.Count==1,
        "remote discussion follows progress, avoids duplicate log entries, reserves finish for owner");
      remote["state"]="completed";panel.Apply(remote);text("Summary").Text="个人草稿";
      var next=Row(remote);next["id"]="second";next["state"]="running";panel.Apply(next);
      Check(button("PreviousNotes").Visibility==Visibility.Visible&&text("Summary").Text==""&&!panel.Minutes().Contains("个人草稿"),
        "prior note stays local on the next meeting");
      panel.Apply(Row(new{state="idle",supportsLongMeetings=true,supportsAttendance=true}));
      Check(button("Go").Content.ToString()=="恢复草稿"&&panel.Minutes().Contains("记录第一条"),"service reset keeps transcript and local draft");
      panel.Draft();
      Check(text("Topic").Text=="未提交的议题"&&pick("Rounds").Text=="96"&&(string)pick("dshTarget").SelectedValue=="one"&&
        (string)pick("dsh2Target").SelectedValue=="two"&&(string)pick("codexTarget").SelectedValue=="codex-01"&&
        pick("Chair").SelectedIndex==2&&!check("grokJoin").IsChecked.Value&&
        !check("dshGrant").IsChecked.Value&&!check("dsh2Grant").IsChecked.Value&&!check("codexGrant").IsChecked.Value&&!button("Go").IsEnabled,
        "meeting draft restores seats, topic, chair and rounds without consent");
      window.Close();
      Console.WriteLine("PASS: backend discussion remains stoppable, preserves previous notes and restores unsubmitted local draft");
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
      Check(select("A").Items.Count==3&&select("Lead").Items.Count==4,"old service only accepts a Codex coordinator");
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
      Check(!consent.IsChecked.Value&&!consent.IsEnabled&&select("C").Items.Count==7,"adding a member revokes consent and keeps legacy limits");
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
      p.Catalog(Row(new {supportsCodexMembers=true,maxMembers=7,maxParallel=4,items=team}));
      Check(select("G").Items.Count==8 && select("G").SelectedIndex==7 && !consent.IsChecked.Value,"upgrade keeps the final Grok selection by identity and resets consent");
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
      snapshot["state"]="interrupted";p.Render(Row(snapshot));
      Check(button("Restore").IsEnabled&&button("Restore").Visibility==Visibility.Visible&&!button("Accept").IsEnabled&&
        button("Pause").Visibility!=Visibility.Visible&&button("DutyLead").Visibility!=Visibility.Visible,"interrupted project requires reconciliation");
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
      CodexMembers();
      Recovery();
      BackstageProject();
      BackstageMeeting();
    }
}
