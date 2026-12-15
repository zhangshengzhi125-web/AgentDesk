using System;
using System.IO;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using AgentDesk;
using Obj = System.Collections.Generic.Dictionary<string,object>;

internal static class BridgeChecks
{
    static void Require(bool condition, string name)
    {
        if (!condition) throw new InvalidOperationException(name);
    }
    static void Reject(Action check)
    {
        try { check(); } catch(BridgeException) { return; }
        throw new InvalidOperationException("Expected rejection");
    }
    static void Render(Window window, int width, int height, string name)
    {
        var content = (FrameworkElement)window.Content;
        var size = new Size(width,height);
        content.Measure(size);
        content.Arrange(new Rect(size));
        content.UpdateLayout();
        var bmp = new RenderTargetBitmap(width,height,96,96,PixelFormats.Pbgra32);
        bmp.Render(content);
        var png = new PngBitmapEncoder();
        png.Frames.Add(BitmapFrame.Create(bmp));
        using (var file = File.Create(".build/" + name + ".png")) png.Save(file);
    }

    static void CheckGrokDiscovery()
    {
        var desk=new LiveDesktop("grok");
        var win=desk.Window;
        var list=(ListBox)win.FindName("Targets");
        var search=(TextBox)win.FindName("Search");
        var input=(TextBox)win.FindName("Draft");
        var join=(Button)win.FindName("GrokJoin");
        var send=(Button)win.FindName("Send");
        var tasks=(Button)win.FindName("Tasks");
        var empty=Json.Decode<Obj>(Json.Encode(new {release=4,loadedVersion="5.1.0",supportsTasks=true,supportsStandby=true,items=new object[0]}));
        desk.Catalog(empty);
        var sidebar=new GrokSidebar("请展开 Grok 侧边栏");
        desk.ShowSidebar(sidebar);
        Require(list.Items.Count==0&&((TextBlock)win.FindName("LeftHint")).Text.Contains("展开"),"empty Grok hint");
        sidebar.Add("示例项目","验收记录1h","验收记录");
        sidebar.Add("Portal","Release notes4d","Release notes");
        sidebar.Add("无关元素","标题","菜单");
        sidebar.Add("示例项目",""," \t");
        desk.ShowSidebar(sidebar);
        Require(list.Items.Count==2&&list.Items.OfType<WindowRow>().All(r=>r.Id==null),"sidebar has no bridge addresses");
        search.Text="pOrTaL";
        Require(list.Items.Count==1&&((WindowRow)list.Items[0]).Title=="Release notes","case-insensitive project search");
        search.Text="不存在";
        Require(list.Items.Count==0&&((TextBlock)win.FindName("LeftHint")).Text.Contains("没有匹配"),"empty search hint");
        search.Text="验收";
        Require(list.Items.Count==1,"title search");
        list.SelectedIndex=0;
        search.Clear();
        Require(!input.IsEnabled&&!send.IsEnabled&&!tasks.IsEnabled&&join.Visibility==Visibility.Visible,"preview cannot send or dispatch");
        Require(((TextBlock)win.FindName("Heading")).Text=="验收记录","preview title");
        Render(win,1016,710,"grok-discovery");
        var registered=new {id="desktop-00000000-0000-4000-a000-0000000000ab",title="验收记录",manual=true,project="Grok 桌面 · 已登记"};
        var found=Json.Decode<Obj>(Json.Encode(new {release=4,loadedVersion="5.1.0",supportsTasks=true,supportsStandby=true,items=new[]{registered}}));
        desk.Catalog(found);
        Require(list.Items.Count==2&&list.SelectedIndex==-1&&!input.IsEnabled&&!tasks.IsEnabled,"no target selected by display label");
        search.Text="示例项目";
        Require(list.Items.Count==1&&((WindowRow)list.Items[0]).Id==registered.id,"registered address with searchable sidebar label");
        search.Clear();
        Render(win,1016,710,"grok-registered");
        var second=new {id="desktop-00000000-0000-4000-a000-0000000000ac",title="验收记录",manual=true,project="Grok 桌面 · 已登记"};
        desk.Catalog(Json.Decode<Obj>(Json.Encode(new {release=4,items=new[]{second,registered}})));
        search.Text="示例项目";
        Require(list.Items.Count==2&&list.Items.OfType<WindowRow>().All(r=>r.Id!=null&&r.Detail.Contains("核对编号"))&&list.SelectedIndex==-1,"one label and multiple registrations keep distinct addresses");
        search.Text="0000ac";
        Require(list.Items.Count==1&&((WindowRow)list.Items[0]).Id==second.id&&!input.IsEnabled,"query by suffix never selects a destination");
        search.Clear();
        desk.Catalog(found);
        sidebar.Add("其他项目","验收记录5m","验收记录");
        desk.ShowSidebar(sidebar);
        search.Text="验收记录";
        Require(list.Items.Count==3&&list.Items.OfType<WindowRow>().Count(r=>r.Id==null)==2,"ambiguous sidebar titles remain separate");
        list.SelectedIndex=2;
        Require(!input.IsEnabled&&!send.IsEnabled&&!tasks.IsEnabled,"duplicate cannot inherit ID");
        desk.ShowSidebar(new GrokSidebar());
        Require(list.Items.Count==1&&((WindowRow)list.Items[0]).Id==registered.id&&!input.IsEnabled,"registration survives hidden sidebar");
        desk.Choose(registered.id,false);
        desk.Render(new Obj{{"selected",registered.id},{"messages",new object[0]}});
        Require(input.IsEnabled&&((TextBlock)win.FindName("Intro")).Text.Contains("收取"),"registered inbox explains manual receipt");
        var banner=(FrameworkElement)win.FindName("Notice");
        var alert=(TextBlock)win.FindName("Alert");
        var queued=new Obj{{"ticket","mock-001"},{"queued",true},{"note","已暂存 10 分钟。请在 Grok 桌面原对话里说「接收并回复协作台消息」。"}};
        string destination="grok|"+registered.id;
        desk.ShowQueued("grok|"+second.id,queued);
        Require(banner.Visibility!=Visibility.Visible,"late queue response cannot label another destination");
        desk.ShowQueued(destination,queued);
        var pending=Json.Decode<Obj>(Json.Encode(new {selected=registered.id,manual=true,busy=true,messages=new[]{new {role="pending",text="LOOP-000000000001",seq="mock-001"}}}));
        desk.Render(pending);
        Require(banner.Visibility==Visibility.Visible&&!send.IsEnabled,"pending hint visible and send disabled");
        var delivered=Json.Decode<Obj>(Json.Encode(new {selected=registered.id,manual=true,busy=false,messages=new[]{
            new {role="user",text="LOOP-000000000001",seq="request"},new {role="assistant",text="LOOP-000000000001",seq="response"}}}));
        desk.Render(delivered);
        Require(((StackPanel)win.FindName("Lines")).Children.Count==2,"one request and one response");
        Render(win,1016,710,"receipt-qa");
        Require(banner.Visibility==Visibility.Collapsed&&alert.Text=="","reply clears pending banner");
        input.Text="下一条草稿";
        Require(send.IsEnabled,"send re-enabled after reply");
        desk.ShowQueued(destination,queued);
        desk.Render(pending);
        var expired=Json.Decode<Obj>(Json.Encode(new {selected=registered.id,manual=true,busy=false,messages=new[]{new {role="notice",text="Grok 桌面收件已超时。",seq="error"}}}));
        desk.Render(expired);
        Require(banner.Visibility==Visibility.Collapsed&&((StackPanel)win.FindName("Lines")).Children.Count==1&&send.IsEnabled,"timeout clears queue hint but keeps failure message");
        desk.ShowQueued(destination,queued);
        desk.Render(pending);
        var change=new Obj{{"selected",second.id},{"messages",new object[0]}};
        desk.Render(change);
        Require(banner.Visibility==Visibility.Visible&&alert.Text.Contains("切换目标")&&!send.IsEnabled,"queue cleanup does not hide a selection warning");
        desk.Render(delivered);
        Require(banner.Visibility==Visibility.Collapsed&&input.Text=="下一条草稿","draft survives receipt transitions");
        Console.WriteLine("PASS: pending Grok notice, actual reply, timeout, target changes, draft and send state");
        var sleeping=Json.Decode<Obj>(Json.Encode(new {release=4,supportsTasks=true,loadedVersion="5.1.0",items=new[]{new {id=registered.id,title="等待原会话恢复 · 0000ab",offline=true}}}));
        search.Clear();
        desk.Catalog(sleeping);
        desk.Choose(registered.id,true);
        Require(tasks.IsEnabled&&!input.IsEnabled&&!send.IsEnabled&&!((Button)win.FindName("Detach")).IsEnabled,"dormant queue is not a message route");
        Require(((TextBlock)win.FindName("IntroTitle")).Text.Contains("恢复"),"recovery cue");
        Render(win,1016,710,"queue-dormant");
        desk.Catalog(found);
        Require(!send.IsEnabled,"reconnecting must not select a route implicitly");
        input.Text="过期窗口的草稿";
        desk.Catalog(empty);
        Require(list.Items.Count==0&&!input.IsEnabled&&input.Text.Length==0&&join.Visibility==Visibility.Visible,"expired registration returns to discovery, draft is isolated");
        win.Close();
        var meet=new MeetingWindow();
        meet.Catalog("grok",empty);
        meet.Apply(new Obj{{"state","idle"}});
        var choice=(ComboBox)meet.Window.FindName("grokTarget");
        var hint=(TextBlock)meet.Window.FindName("grokHelp");
        Require(choice.Items.Count==1&&hint.Text.Contains("接入原对话"),"meeting directs to registration");
        meet.Catalog("grok",sleeping);
        Require(choice.Items.Count==1,"an offline queue is never a participant");
        meet.Catalog("grok",found);
        meet.Apply(new Obj{{"state","idle"}});
        Require(choice.Items.Count==2&&choice.SelectedIndex==0&&hint.Text.Contains("按编号"),"meeting keeps independent choice after registration");
        meet.Window.Close();
        Console.WriteLine("PASS: Grok discovery, filtering, ambiguous names, read-only preview and registration");
    }

    static void WaitForReply(TextBox draft, int timeout)
    {
        var frame = new System.Windows.Threading.DispatcherFrame();
        var tick = new System.Windows.Threading.DispatcherTimer { Interval = TimeSpan.FromMilliseconds(80) };
        var until = DateTime.UtcNow.AddSeconds(timeout);
        tick.Tick += (s,e) => { if (!draft.IsReadOnly || DateTime.UtcNow > until) frame.Continue = false; };
        tick.Start();
        System.Windows.Threading.Dispatcher.PushFrame(frame);
        tick.Stop();
        Require(!draft.IsReadOnly,"Desktop response timed out");
    }

    // Called only by the explicit live test. Exercise the real WPF send handler
    // offscreen, resuming exactly the test conversation started through Codex.
    static void Relay(string id)
    {
        var app = new Application();
        var first = Conversations.Read(id);
        Require(first.Count == 1 && first.Turns[0].Source == "Codex" &&
            first.Turns[0].Prompt.StartsWith("【协作台联调】"), "Test session required");
        var desktop = new Desktop();
        var win = desktop.Window;
        desktop.Select(first);
        var draft = (TextBox)win.FindName("Draft");
        draft.Text = "上条消息中要记住的代号是什么？只回复代号，不带标点。";
        ((Button)win.FindName("Send")).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        WaitForReply(draft,125);
        Console.OutputEncoding = Json.Utf8;
        Console.WriteLine(((TextBlock)win.FindName("Notice")).Text);
        var second = Conversations.Read(id);
        Require(second.Count == 2 && second.Turns.Last().Source == "我", "Desktop follow-up missing");
        Render(win,940,640,"live");
        win.Close();
        app.Shutdown();
    }

    static void Pump(Func<bool> predicate,int timeout,string error)
    {
        var frame=new System.Windows.Threading.DispatcherFrame();
        var tick=new System.Windows.Threading.DispatcherTimer{Interval=TimeSpan.FromMilliseconds(100)};
        var until=DateTime.UtcNow.AddSeconds(timeout);
        tick.Tick+=(s,e)=>{if(predicate()||DateTime.UtcNow>until)frame.Continue=false;};
        tick.Start();System.Windows.Threading.Dispatcher.PushFrame(frame);tick.Stop();
        Require(predicate(),error);
    }
    static void QueueFollow(string id)
    {
        string root=Environment.GetEnvironmentVariable("AGENTDESK_DATA");
        Require(!String.IsNullOrEmpty(root)&&Path.GetFullPath(root).StartsWith(Path.GetFullPath(".build")+Path.DirectorySeparatorChar+"runtime-")&&File.Exists(Path.Combine(root,"profiles","web","node_modules","@local","fixture","index.js")),"Isolated test profile required");
        Console.OutputEncoding=Json.Utf8;
        var app=new Application();
        var view=new TaskWindow("grok",id,"Isolated queue",null);
        var win=view.Window;
        System.Threading.SynchronizationContext.SetSynchronizationContext(new System.Windows.Threading.DispatcherSynchronizationContext(win.Dispatcher));
        var status=(TextBlock)win.FindName("Connection");
        var queue=(CheckBox)win.FindName("Queue");
        var grant=(CheckBox)win.FindName("Grant");
        var send=(Button)win.FindName("Send");
        var body=(TextBox)win.FindName("Body");
        win.Dispatcher.BeginInvoke(new Action(()=>win.RaiseEvent(new RoutedEventArgs(FrameworkElement.LoadedEvent,win))));
        Pump(()=>queue.IsEnabled&&status.Text.Contains("2 / 8"),20,"missing initial queue");
        var history=(ComboBox)win.FindName("History");
        var picked=history.Items.OfType<WindowRow>().Last(r=>r.Detail=="waiting");
        history.SelectedItem=picked;
        Require(((Button)win.FindName("Cancel")).IsEnabled,"cannot withdraw selected waiting task before restart");
        body.Text="draft retained only";
        queue.IsChecked=true;queue.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        grant.IsChecked=true;grant.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Require(send.IsEnabled,"fixture queue permission");
        Console.WriteLine("ready");Console.Out.Flush();
        Pump(()=>status.Text.Contains("等待原会话恢复")&&status.Text.Contains("2 / 8"),35,"subscription did not reconnect");
        Require(!send.IsEnabled&&grant.IsChecked==false,"permission was retained after restart");
        Require(body.Text=="draft retained only","draft lost after restart");
        Require(((WindowRow)history.SelectedItem).Id==picked.Id&&((Button)win.FindName("Cancel")).IsEnabled,"offline withdrawal target changed after restart");
        Console.WriteLine("reconnected");Console.Out.Flush();
        Pump(()=>status.Text.Contains("排队 0 / 8")&&((ComboBox)win.FindName("History")).Items.OfType<WindowRow>().Count(r=>r.Detail=="reported")==3,35,"missing receipts after reconnect");
        Require(!send.IsEnabled&&grant.IsChecked==false&&body.Text=="draft retained only","no stale grant or draft replay");
        win.Close();app.Shutdown();
        Console.WriteLine("reported");
    }
    static void Trio()
    {
        string test=Environment.GetEnvironmentVariable("AGENTDESK_DATA");
        Require(!String.IsNullOrEmpty(test)&&Path.GetFullPath(test).StartsWith(Path.GetFullPath(".build")+Path.DirectorySeparatorChar+"runtime-")&&File.Exists(Path.Combine(test,"profiles","web","node_modules","@local","fixture","index.js")),"Isolated test profile required");
        Console.OutputEncoding=Json.Utf8;
        var app=new Application();
        var meet=new MeetingWindow();
        var w=meet.Window;
        System.Threading.SynchronizationContext.SetSynchronizationContext(new System.Windows.Threading.DispatcherSynchronizationContext(w.Dispatcher));
        app.DispatcherUnhandledException+=(s,e)=>{Console.Error.WriteLine(e.Exception.GetType().Name+" "+e.Exception.Message+" "+e.Exception.StackTrace);e.Handled=true;Environment.Exit(1);};
        var go=(Button)w.FindName("Go");
        var warning=(TextBlock)w.FindName("Warning");
        w.Dispatcher.BeginInvoke(new Action(()=>w.RaiseEvent(new RoutedEventArgs(FrameworkElement.LoadedEvent,w))));
        Pump(()=>go.Content.ToString()=="新讨论"||((ComboBox)w.FindName("dshTarget")).IsEnabled,28,"meeting setup timed out");
        if(go.Content.ToString()=="新讨论")go.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Pump(()=>((ComboBox)w.FindName("dshTarget")).IsEnabled,28,"could not load catalog");
        var dsh=(ComboBox)w.FindName("dshTarget");
        Require(dsh.Items.Count==2&&dsh.Items.OfType<WindowRow>().All(x=>x.Title.StartsWith("桥接测试")),"Fixture only");
        dsh.SelectedIndex=0;
        // The preceding event-only fixture can end with a DSH + Grok meeting.
        foreach(var side in new[]{"grok","codex"}){
            var join=(CheckBox)w.FindName(side+"Join");
            if(join.IsChecked!=true){join.IsChecked=true;join.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));}
        }
        ((ComboBox)w.FindName("Chair")).SelectedIndex=1;
        ((ComboBox)w.FindName("Rounds")).SelectedIndex=0;
        ((ComboBox)w.FindName("grokTarget")).SelectedValue="@new";
        ((ComboBox)w.FindName("codexTarget")).SelectedValue="@new";
        ((TextBox)w.FindName("Topic")).Text="模拟议题：如何安排一场客户访谈？";
        foreach(var side in new[]{"dsh","grok","codex"}){
            Require(!go.IsEnabled,"must wait for all grants");
            var cb=(CheckBox)w.FindName(side+"Grant");
            cb.IsChecked=true;cb.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        }
        Require(go.IsEnabled,"all grants ready");
        Render(w,1010,718,"meeting-confirm");
        go.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Pump(()=>go.Content.ToString()=="新讨论"&&go.Visibility==Visibility.Visible||warning.Text.Length>0,85,"meeting did not complete");
        var state=((TextBlock)w.FindName("State")).Text;
        Console.WriteLine("WPF meeting: "+state+" "+warning.Text);
        Require(warning.Text.Length==0&&state.StartsWith("DSH 已完成")&&((StackPanel)w.FindName("Entries")).Children.Count==3,"DSH must be the last speaker");
        go.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Pump(()=>dsh.IsEnabled,28,"second setup timed out");
        ((Button)w.FindName("AddDsh")).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        var extra=(ComboBox)w.FindName("dsh2Target");
        extra.SelectedIndex=dsh.SelectedIndex==0?1:0;
        foreach(var other in new[]{"grok","codex"}){
            var cb=(CheckBox)w.FindName(other+"Join");
            cb.IsChecked=false;cb.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        }
        ((ComboBox)w.FindName("Chair")).SelectedIndex=2;
        ((ComboBox)w.FindName("Rounds")).SelectedIndex=1;
        ((TextBox)w.FindName("Topic")).Text="模拟议题：由两个 DSH 窗口讨论两轮。";
        foreach(var key in new[]{"dsh","dsh2"}){
            var cb=(CheckBox)w.FindName(key+"Grant");
            cb.IsChecked=true;cb.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        }
        Require(go.IsEnabled&&((TextBlock)w.FindName("Budget")).Text.Contains("4 次"),"duo configuration");
        go.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Pump(()=>go.Content.ToString()=="新讨论"&&go.Visibility==Visibility.Visible||warning.Text.Length>0,50,"duo did not complete");
        state=((TextBlock)w.FindName("State")).Text;
        Console.WriteLine("WPF duo: "+state+" "+warning.Text);
        Require(warning.Text.Length==0&&state.StartsWith("DSH 2 已完成")&&((StackPanel)w.FindName("Entries")).Children.Count==4,"DSH 2 must be the last speaker");
        foreach(bool open in new[]{false,true}){
            go.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            Pump(()=>dsh.IsEnabled,28,"new long meeting setup");
            var liveMode=(CheckBox)w.FindName("Continuous");
            Require(liveMode.IsEnabled&&liveMode.IsChecked==false,"new meeting defaults to finite");
            ((ComboBox)w.FindName("Chair")).SelectedIndex=2;
            ((ComboBox)w.FindName("Rounds")).Text="37";
            ((TextBox)w.FindName("Topic")).Text="模拟长项目讨论";
            if(open){liveMode.IsChecked=true;liveMode.RaiseEvent(new RoutedEventArgs(CheckBox.ClickEvent));}
            foreach(var key in new[]{"dsh","dsh2"}){
                var cb=(CheckBox)w.FindName(key+"Grant");
                cb.IsChecked=true;cb.RaiseEvent(new RoutedEventArgs(CheckBox.ClickEvent));
            }
            Require(go.IsEnabled,"custom and continuous plans allowed");
            go.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            var finish=(Button)w.FindName("Finish");
            var extend=(Button)w.FindName("Extend");
            var heading=(TextBlock)w.FindName("Heading");
            Pump(()=>finish.IsEnabled&&((StackPanel)w.FindName("Entries")).Children.Count>0||warning.Text.Length>0,18,"long meeting start");
            Require(warning.Text.Length==0,"long meeting warning "+warning.Text);
            if(!open){
                Require(extend.IsEnabled,"may extend before final round");
                extend.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                Pump(()=>heading.Text.Contains("42 轮")&&finish.IsEnabled,10,"extension acknowledgement");
                Render(w,990,710,"extend-live");
            }else Require(!extend.IsEnabled&&heading.Text.Contains("持续讨论"),"continuous mode");
            finish.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            Pump(()=>go.Content.ToString()=="新讨论"&&go.Visibility==Visibility.Visible||warning.Text.Length>0,40,"manual finish");
            Require(warning.Text.Length==0&&((TextBlock)w.FindName("State")).Text.StartsWith("DSH 2 已完成"),"automatic final round");
        }
        Console.WriteLine("PASS: WPF isolated finite 37 + 5 rounds, continuous, early closure and last speaker");
        var left=(WindowRow)dsh.SelectedItem;
        var right=(WindowRow)extra.SelectedItem;
        var fixedWindow=new LiveDesktop("dsh",left.Id,left.Route,"独立任务","用要点回复");
        var win=fixedWindow.Window;
        win.Dispatcher.BeginInvoke(new Action(()=>win.RaiseEvent(new RoutedEventArgs(FrameworkElement.LoadedEvent,win))));
        var input=(TextBox)win.FindName("Draft");
        var send=(Button)win.FindName("Send");
        input.Text="仅独立窗口联调";
        Live.Invoke("dsh","select",right.Id);
        Pump(()=>send.IsEnabled,12,"pinned target not enabled");
        send.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Pump(()=>input.Text==""||((TextBlock)win.FindName("Alert")).Text.Length>0,15,"pinned message not sent");
        Require(input.Text=="","pinned target rejected");
        Pump(()=>!Object.Equals(Live.Invoke("dsh","read",left.Id).Get("busy"),true),12,"pinned response pending");
        string linked=Live.Invoke("dsh","list").Str("selected");
        Require(linked==right.Id&&Json.Encode(Live.Invoke("dsh","read",left.Id)).Contains("用要点回复")&&!Json.Encode(Live.Invoke("dsh","read",right.Id)).Contains("仅独立窗口联调"),"pinned target leaked");
        win.Close();
        Console.WriteLine("PASS: pinned WPF send used the intended ID and role and left the linked target unchanged");
        // The isolated profile and its fixture are checked at the top of Trio.
        // Exercise the desktop send handler and wait for the reply event,
        // without a refresh click or calling Render from this integration test.
        var fixture=Live.Invoke("grok","mail",request:new {op="mail",action="open",title="模拟收件测试"},client:"Grok");
        var inbox=new LiveDesktop("grok",fixture.Str("id")).Window;
        var box=(TextBox)inbox.FindName("Draft");
        var submit=(Button)inbox.FindName("Send");
        var messages=(StackPanel)inbox.FindName("Lines");
        var statusBand=(FrameworkElement)inbox.FindName("Notice");
        inbox.Dispatcher.BeginInvoke(new Action(()=>inbox.RaiseEvent(new RoutedEventArgs(FrameworkElement.LoadedEvent,inbox))));
        box.Text="LOOP-000000000002";
        Pump(()=>submit.IsEnabled,12,"fixture Grok send not ready");
        submit.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Pump(()=>box.Text==""&&messages.Children.Count==1&&statusBand.Visibility==Visibility.Visible,12,"pending Grok state not displayed");
        var received=Live.Invoke("grok","mail",request:new {op="mail",action="receive",code=fixture.Str("code")},client:"Grok");
        Require(received.Str("text").EndsWith("LOOP-000000000002"),"unexpected isolated message");
        var echo=Live.Invoke("grok","mail",request:new {op="mail",action="reply",code=fixture.Str("code"),ticket=received.Str("ticket"),message="LOOP-000000000002"},client:"Grok");
        Require(Object.Equals(echo.Get("delivered"),true),"isolated reply missing");
        Pump(()=>messages.Children.Count==2,12,"Grok did not update on the reply event");
        Require(statusBand.Visibility==Visibility.Collapsed,"Grok still displays queued status after receipt");
        box.Text="下一条草稿";
        Require(submit.IsEnabled,"Grok remained busy after the event");
        inbox.Close();
        Console.WriteLine("PASS: Grok desktop queued, replied once, event cleared pending banner and restored send");
        w.Close();app.Shutdown();
        Console.WriteLine("PASS: Windows controls, independent grants, one full round, DSH initiated and summarized");
    }
    [STAThread]
    public static void Main(string[] args)
    {
        if (args.Length == 2 && args[0] == "--queue-follow") {try{QueueFollow(args[1]);}catch(Exception ex){Console.WriteLine(ex.Message);Environment.ExitCode=1;} return;}
        if (args.Length == 1 && args[0] == "--meeting") {try{Trio();}catch(Exception ex){Console.WriteLine(ex.Message);Environment.ExitCode=1;} return;}
        if (args.Length == 2 && args[0] == "--relay") { Relay(args[1]); return; }
        if (args.Length == 1 && args[0] == "--history") { HistoryChecks.Run(); return; }
        string id = "session-00000000-0000-4000-a000-000000000000";
        Require(Harness.IsId(id) && !Harness.IsId(id + " --help"), "session id check");
        var eventRow = new Obj { {"sessionId",id},{"type","final"},{"text","你好\nHello 👋"},{"reason",new { kind="completed" }} };
        var decoded = Json.Decode<Obj>(Json.Encode(eventRow));
        Require(Harness.Final(decoded,id,"test",0,"").Text == "你好\nHello 👋", "non-ASCII");
        Reject(() => Harness.Final(decoded,id,"test",1,""));
        Reject(() => Harness.Final(decoded,id.Replace('0','1'),"test",0,""));
        decoded["reason"] = new Obj { {"kind","aborted"} };
        Reject(() => Harness.Final(decoded,id,"test",0,""));
        Reject(() => Harness.Final(null,id,"test",0,""));
        Reject(() => Mcp.Call("dsh_chat",new Obj {{"message"," "}},default(System.Threading.CancellationToken)));
        Reject(() => Mcp.Call("dsh_chat",new Obj {{"message","test"},{"session_id","..\u005cother"}},default(System.Threading.CancellationToken)));
        Reject(() => Mcp.Call("dsh_chat",new Obj {{"message","test"},{"args","--anything"}},default(System.Threading.CancellationToken)));
        var blank=default(System.Threading.CancellationToken);
        var onlyListen=new Obj{{"scope","discussion"}};
        Reject(()=>Mcp.Call("bridge_standby",onlyListen,blank));
        Reject(()=>Mcp.Call("grok_standby",onlyListen,blank,true));
        var projectId=Guid.NewGuid().ToString("D");
        var expectedId=Guid.NewGuid().ToString("D");
        Reject(()=>Mcp.Call("bridge_standby",new Obj{{"scope","both"},{"expected",expectedId},{"project_id",projectId}},blank,false,expectedId));
        Reject(()=>Mcp.Call("bridge_standby",new Obj{{"scope","task"},{"project_id",projectId}},blank,false,expectedId));
        Reject(()=>Mcp.Call("grok_standby",new Obj{{"scope","task"},{"project_id",projectId},{"code",new string('b',24)},{"expected","desktop-"+expectedId},{"recover",true}},blank,true));
        Reject(()=>Mcp.Call("bridge_review",new Obj{{"action","claim"},{"task_id",Guid.NewGuid().ToString("D")}},blank));
        Reject(()=>Mcp.Call("bridge_standby",new Obj{{"scope","both"},{"target",Guid.NewGuid().ToString("D")}},blank,false,Guid.NewGuid().ToString("D")));
        var join=new Obj{{"meeting_id",Guid.NewGuid().ToString("D")},{"action","wait"}};
        Reject(()=>Mcp.Call("bridge_attend",join,blank));
        Reject(()=>Mcp.Call("bridge_attend",join,blank,true));
        Reject(()=>Mcp.Call("grok_attend",join,blank));
        Reject(()=>Mcp.Call("grok_attend",join,blank,true));
        join["target"]=Guid.NewGuid().ToString("D");
        Reject(()=>Mcp.Call("bridge_attend",join,blank,false,Guid.NewGuid().ToString("D")));
        const string config = "- id: llm-pi-ai\n  config:\n    providers:\n      example:\n        apiKeyEnv: EXAMPLE_KEY\n        baseURL: https://example.invalid\n        models:\n          - id: demo\n      other:\n        baseURL: https://notselected.invalid\n- id: agent-default-model\n  config:\n    provider: example\n    model: demo\n- id: custom\n  config:\n    notes: ignore-me";
        var profile = Profile.Parse(config.Split('\n'));
        Require(profile.Model=="demo" && profile.Overlay.Contains("example.invalid") && !profile.Overlay.Contains("notselected") && !profile.Overlay.Contains("ignore-me"),"profile isolation");
        Reject(() => Profile.Parse(config.Replace("https://","http://").Split('\n')));
        Reject(() => Profile.Parse(config.Replace("model: demo","model: !!js invalid").Split('\n')));
        Reject(() => Profile.Parse(config.Replace("https://example.invalid","https://example.invalid/?key=123").Split('\n')));

        var app = new Application();
        var desktop = new Desktop((prompt, previous, author, token) => {
            if (prompt == "cancel")
            {
                token.WaitHandle.WaitOne(5000);
                token.ThrowIfCancellationRequested();
                throw new Exception("Cancellation not received");
            }
            return new Reply { Id = id, Text = "ok", Model="offline", Saved=false };
        });
        desktop.Check();
        ProjectChecks.Run();
        ControlChecks.Run();
        ServiceChecks.Run();
        var win = desktop.Window;
        var draft = (TextBox)win.FindName("Draft");
        var send = (Button)win.FindName("Send");
        Require(!send.IsEnabled,"empty message");
        Render(win,940,640,"welcome");
        Render(win,775,520,"compact");
        ((Button)win.FindName("Idea")).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Require(draft.Text.Length > 0,"suggestion");
        draft.Clear();
        var now = DateTimeOffset.UtcNow.ToString("o");
        var chat = new Conversation { Id=id, Count=2, Updated=now, Model="claude-opus-5-5", Turns = new List<Turn> {
            new Turn { Prompt="帮我把周末的短途旅行分成三步。", Answer="先确定出发地和能接受的车程，再选一条主路线，最后留出半天机动时间。", Source="Codex",Time=now },
            new Turn { Prompt="如果下雨呢？", Answer="把上午的徒步换成室内展览，下午再根据天气决定是否散步。",Source="我",Time=now }
        }};
        desktop.Paint(chat);
        desktop.Recent(new[] {chat});
        Render(win,940,640,"conversation");
        Render(win,775,520,"conversation-compact");
        if (send.IsEnabled == false && ((TextBlock)win.FindName("Notice")).Text.Length == 0)
        {
            draft.Text = "cancel";
            send.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            Require(draft.IsReadOnly,"pending");
            send.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            WaitForReply(draft,3);
            Require(draft.Text == "cancel" && ((TextBlock)win.FindName("Notice")).Text.Contains("停止"),"cancel restored draft");
            draft.Text = "test";
            send.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            WaitForReply(draft,3);
            Require(draft.Text == "" && chat.Turns.Last().Answer == "ok","UI thread response");
            Console.WriteLine("PASS: WPF cancellation, draft restoration, response and re-enable");
        }
        win.Close();
        var live=new LiveDesktop();
        var main=live.Window;
        Render(main,990,665,"desktop-offline");
        var sample=new {release=4,loadedVersion=GrokSidebar.Build,supportsProjects=true,supportsTasks=true,supportsStandby=true,items=new[] {
            new {id="session-279416bf",title="方案讨论与下一步",front=true,active=true,busy=false,project="工作区",route=new {provider="项目路由 A",model="分析模型"}},
            new {id="session-fe250bbf",title="用户访谈整理",front=false,active=true,busy=false,project="研究笔记",route=new {provider="项目路由 B",model="评审模型"}},
            new {id="session-398a5dd2",title="周末路线规划",front=false,active=true,busy=true,project="旅行",route=new {provider="项目路由 C",model="规划模型"}}
        },selected="session-279416bf"};
        live.Catalog(Json.Decode<Obj>(Json.Encode(sample)));
        live.Choose("session-279416bf",false);
        Require(((Button)main.FindName("Projects")).IsEnabled,"project entry enabled on current service");
        live.Render(Json.Decode<Obj>(Json.Encode(new {selected="session-279416bf",messages=new[]{
            new {role="user",text="【来自 Codex · 协作台】\n能把方案的第一步拆得再具体一些吗？"},
            new {role="assistant",text="先约两位用户试用。记录他们第一次停下的位置和原因，再决定先改哪一处。"}
        }})));
        Render(main,990,665,"desktop-live");
        Render(main,810,540,"desktop-small");
        var input=(TextBox)main.FindName("Draft");
        input.Text="草稿 A";
        live.Choose("session-fe250bbf",false);
        Require(input.Text=="","draft separation");
        input.Text="草稿 B";
        live.Choose("session-279416bf",false);
        Require(input.Text=="草稿 A","draft retention");
        live.Render(new Obj {{"selected","session-fe250bbf"}});
        Require(!((Button)main.FindName("Send")).IsEnabled,"target switch guard");
        var orig=new Obj{{"provider","项目路由 A"},{"model","分析模型"}};
        var alt=new Obj{{"provider","项目路由 B"},{"model","评审模型"}};
        var child=new LiveDesktop("dsh","session-279416bf",orig,"需求分析","整理访谈记录并列出尚未确认的需求。");
        child.Catalog(Json.Decode<Obj>(Json.Encode(sample)));
        var childWindow=child.Window;
        var message=new Obj{{"selected","session-fe250bbf"},{"route",orig},{"messages",new object[0]}};
        child.Render(message);
        var childDraft=(TextBox)childWindow.FindName("Draft");
        childDraft.Text="哪些需求需要再次确认？";
        Require(((Button)childWindow.FindName("Send")).IsEnabled,"an independent window must ignore the global selection");
        Render(childWindow,625,600,"pinned");
        message["route"]=alt;child.Render(message);
        Require(!((Button)childWindow.FindName("Send")).IsEnabled&&childDraft.Text.Length>0,"hold draft after external route change");
        childWindow.Close();
        CheckGrokDiscovery();
        var settings=new WorkWindow(null,"需求分析","整理访谈记录并列出尚未确认的需求。");
        settings.Init(Json.Decode<Obj>(Json.Encode(new {route=orig,providers=new[]{new {id="项目路由 A",title="项目路由 A"}},projects=new[]{new {id="p",title="项目工作区",path=@"E:\Projects\Demo"}}})));
        settings.FillModels(Json.Decode<Obj>(Json.Encode(new {items=new[]{new {id="分析模型",title="分析模型"}}})));
        Render(settings.Window,550,645,"work-settings");
        Require(((Button)settings.Window.FindName("Apply")).IsEnabled,"work settings require title, workspace and selection");
        settings.Window.Close();
        var tasks=new TaskWindow("dsh","example-279416bf","材料核对",orig);
        tasks.Render(Json.Decode<Obj>(Json.Encode(new {pending=false,dispatcher=new {grant_id="demo",title="DSH · 项目协调 · 342e7c80"},items=new[]{new {task_id="4ebd1023-b535-47e8-9397-aea68d653de5",source="工作台本人",task="核对本地样例中的条目总数。",state="reported",report="样例中共有 12 项。"}}})));
        ((TextBox)tasks.Window.FindName("Body")).Text="检查样例文档中是否存在重复编号，列出行号。";
        Require(!((Button)tasks.Window.FindName("Send")).IsEnabled,"task requires separate grant");
        Render(tasks.Window,664,702,"task-desk");
        tasks.Window.Close();
        var duties=new TaskWindow("codex","10000000-0000-4000-a000-000000000012","交付评审",null);
        duties.Render(new Obj{{"supportsStandby",true},{"standby","both"},{"items",new object[0]}});
        Require(((TextBlock)duties.Window.FindName("Connection")).Text.Contains("已值守"),"standby state");
        Require(((Button)duties.Window.FindName("CopyDuty")).Visibility==Visibility.Visible,"standby controls");
        Render(duties.Window,670,710,"standby-desk");
        duties.Window.Close();
        var queueId="desktop-00000000-0000-4000-a000-0000000000ab";
        var buffered=new TaskWindow("grok",queueId,"验收记录",null);
        var panelQueue=buffered.Window;
        var record1=new {task_id="37d28a59-0000-4000-a000-000000000012",source="工作台",state="waiting",task="计算一组样例数据",report="等待原会话接单。"};
        var record2=new {task_id="10340d42-0000-4000-a000-000000000013",source="工作台",state="waiting",task="校验第二组样例数据",report="等待原会话接单。"};
        var queueState=Json.Decode<Obj>(Json.Encode(new {supportsStandby=true,supportsQueue=true,waitingCount=1,queueLimit=8,xiaoge=true,items=new[]{record1}}));
        buffered.Render(queueState);
        var enqueue=(CheckBox)panelQueue.FindName("Queue");var allow=(CheckBox)panelQueue.FindName("Grant");
        var dispatch=(Button)panelQueue.FindName("Send");var withdraw=(Button)panelQueue.FindName("Cancel");
        Require(!dispatch.IsEnabled&&!allow.IsEnabled&&enqueue.IsEnabled&&withdraw.IsEnabled,"queue is opt-in");
        enqueue.IsChecked=true;enqueue.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        allow.IsChecked=true;allow.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Require(dispatch.IsEnabled,"explicit queue authorization accepted in standby gap");
        Render(panelQueue,670,710,"queue-desk");
        queueState["items"]=Json.Decode<Obj>(Json.Encode(new {items=new[]{record2,record1}}))["items"];
        queueState["waitingCount"]=2;queueState["offline"]=true;buffered.Render(queueState);
        Require(((ComboBox)panelQueue.FindName("History")).SelectedIndex==1&&withdraw.IsEnabled&&!dispatch.IsEnabled&&!allow.IsEnabled,"keep selected withdrawal during reconnect and disable offline dispatch");
        Require(TaskWindow.Standby("grok",queueId,"task",true).Contains("recover=true")&&!TaskWindow.Standby("grok",queueId,"task").Contains("recover=true"),"recovery is opt-in");
        panelQueue.Close();
        Console.WriteLine("PASS: queue opt-in, dormant queue, preserved withdrawal selection and recovery instructions");

        var meet=new MeetingWindow();
        var meeting=meet.Window;
        var targets=new Dictionary<string,string>{{"dsh","session-279416bf"},{"grok","groktest-37a63d"},{"codex","codexdemo-434c5e"}};
        var titles=new Dictionary<string,string>{{"dsh","方案讨论与下一步"},{"grok","产品评审"},{"codex","实施计划"}};
        foreach(var side in targets.Keys)meet.Catalog(side,Json.Decode<Obj>(Json.Encode(new {items=new[]{new {id=targets[side],title=titles[side],project="示例项目",route=side=="dsh"?orig:null}},selected=targets[side]})));
        meet.Apply(new Obj{{"state","idle"}});
        Render(meeting,1010,718,"meeting-new");
        var log=new[]{new {side="grok",round=1,text="建议邀请五名用户，记录他们完成第一项操作所需的时间。"},
          new {side="codex",round=1,text="可以在本地记录耗时，用户退出后自动清除明细。"},
          new {side="dsh",round=1,text="先做一次小规模试用。由产品组招募，开发组准备演示，周五一起复盘。"}};
        var result=new {state="completed",id="1",round=1,rounds=1,count=3,chair="dsh",author="DSH",topic="如何验证首次使用体验？",targets,log,note="DSH 已完成最后发言，本次授权已结束。"};
        meet.Apply(Json.Decode<Obj>(Json.Encode(result)));
        Render(meeting,1010,718,"meeting");
        Render(meeting,884,617,"meeting-small");
        Require(((ComboBox)meeting.FindName("Chair")).SelectedIndex==1,"chair");
        Require(!((CheckBox)meeting.FindName("grokGrant")).IsChecked.Value,"grant expired");
        Require(((StackPanel)meeting.FindName("Entries")).Children.Count==3,"all messages");
        var demo=new MeetingWindow();
        var dialog=demo.Window;
        targets["grok"]="desktop-00000000-0000-4000-a000-0000000000ab";
        targets["codex"]="10000000-0000-4000-a000-000000000012";
        foreach(var side in targets.Keys)demo.Catalog(side,Json.Decode<Obj>(Json.Encode(new {items=new[]{new {id=targets[side],title=titles[side],manual=side=="grok",route=side=="dsh"?orig:null}},selected=targets[side]})));
        ((ComboBox)dialog.FindName("codexTarget")).SelectedIndex=1;
        demo.Apply(new Obj{{"state","idle"},{"supportsAttendance",true},{"standby",new Obj{{targets["grok"],"discussion"}}}});
        ((ComboBox)dialog.FindName("Rounds")).SelectedIndex=9;
        ((TextBox)dialog.FindName("Topic")).Text="评审本次交付范围、验证顺序和验收标准。";
        foreach(string side in targets.Keys)((CheckBox)dialog.FindName(side+"Grant")).IsChecked=true;
        var toggle=(CheckBox)dialog.FindName("codexAuto");
        Require(toggle.Visibility==Visibility.Visible&&toggle.IsChecked==true,"auto visible for an existing Codex chat");
        toggle.RaiseEvent(new RoutedEventArgs(CheckBox.ClickEvent));
        Require(!((CheckBox)dialog.FindName("dshGrant")).IsChecked.Value,"mode changes reset grants");
        Require(((Button)dialog.FindName("codexStandby")).Visibility==Visibility.Visible,"standby pre-join instruction");
        Require(((Button)dialog.FindName("grokStandby")).Visibility==Visibility.Collapsed,"paired Grok is already listening");
        Require(TaskWindow.Standby("codex",targets["codex"],"discussion").Contains("bridge_standby")&&!TaskWindow.Standby("codex",targets["codex"],"discussion").Contains("bridge_review"),"no task scope in discussion invitation");
        Render(dialog,1030,734,"attendance-setup");
        var run=Guid.NewGuid().ToString("D");
        var invite=MeetingWindow.Invite("codex",run,10);
        Require(invite.Contains(run)&&invite.Contains("bridge_attend")&&!invite.Contains(targets["codex"]),"host-derived thread, no manual target");
        Require(MeetingWindow.Invite("grok",run,10).Contains("grok_attend"),"paired invite");
        var status=Json.Decode<Obj>(Json.Encode(new {supportsAttendance=true,state="running",id=run,round=0,rounds=10,count=0,chair="human",author="我本人",topic="评审本次交付范围、验证顺序和验收标准。",targets,log=new object[0],
          attendance=new {grok=new {state="invited",seconds=545},codex=new {state="invited",seconds=545}},
          note="等待 Grok、Codex 接入。请把上方指令分别发到指定的原对话。"}));
        demo.Apply(status);
        Render(dialog,1030,734,"attendance-invite");
        Render(dialog,884,617,"attendance-compact");
        Require(((Button)dialog.FindName("grokInvite")).IsEnabled&&((TextBlock)dialog.FindName("codexState")).Text.Contains("09:05"),"waiting for invitations");
        status["attendance"]=new Obj{{"codex",new Obj{{"state","listening"}}},{"grok",new Obj{{"state","writing"}}}};
        demo.Apply(status);
        Require(((Button)dialog.FindName("codexInvite")).Visibility==Visibility.Collapsed,"hide after joining");
        var rejoinGrok=(Button)dialog.FindName("grokInvite");
        var rejoinCodex=(Button)dialog.FindName("codexInvite");
        var waitHelp=(TextBlock)dialog.FindName("AttendanceHelp");
        status["round"]=2;status["count"]=3;
        status["log"]=Json.Decode<Obj>(Json.Encode(result))["log"];
        status["note"]="等待 Codex 回复…";
        status["attendance"]=new Obj{{"codex",new Obj{{"state","writing"}}},{"grok",new Obj{{"state","disconnected"}}}};
        demo.Apply(status);
        Require(rejoinGrok.IsEnabled&&rejoinGrok.Visibility==Visibility.Visible&&rejoinGrok.Content.ToString().Contains("续接")&&
            !rejoinCodex.IsEnabled&&((TextBlock)dialog.FindName("grokState")).Text.Contains("0000ab")&&
            ((TextBlock)dialog.FindName("codexState")).Text.Contains("等待回复")&&((TextBlock)dialog.FindName("State")).Text==status.Str("note"),
            "rejoin only the disconnected seat without replacing active turn status");
        Require(((Button)dialog.FindName("Stop")).IsEnabled&&((CheckBox)dialog.FindName("grokGrant")).IsEnabled&&
            !((ComboBox)dialog.FindName("grokTarget")).IsEnabled&&((Button)dialog.FindName("Copy")).IsEnabled&&waitHelp.Text.Contains("核对尾号"),
            "keep original participants locked, minutes, revocation and stop available");
        status["attendance"]=new Obj{{"codex",new Obj{{"state","disconnected"}}},{"grok",new Obj{{"state","disconnected"}}}};
        status["note"]="等待 Grok 和 Codex 原会话续接。";
        demo.Apply(status);
        Render(dialog,884,617,"attendance-rejoin");
        Require(rejoinCodex.IsEnabled&&rejoinGrok.IsEnabled&&((TextBlock)dialog.FindName("Heading")).Text.Contains("等待续接"),
            "both original seats can rejoin this meeting");
        foreach(var seat in new[]{"grok","codex"}){
            var reconnect=MeetingWindow.Invite(seat,run,10,true);
            Require(reconnect.Contains("meeting_id="+run)&&reconnect.Contains(seat=="grok"?"grok_attend":"bridge_attend")&&
                reconnect.Contains("action=wait")&&reconnect.Contains("不补发")&&!reconnect.Contains(targets[seat])&&!reconnect.Contains("standby"),
                "resume the same meeting without replay, task standby or hand-entered identities");
        }
        status["attendance"]=new Obj{{"codex",new Obj{{"state","listening"}}},{"grok",new Obj{{"state","listening"}}}};
        status["note"]="等待 DSH 回复…";
        demo.Apply(status);
        Require(!rejoinCodex.IsEnabled&&!rejoinGrok.IsEnabled&&waitHelp.Visibility==Visibility.Collapsed&&
            !((TextBlock)dialog.FindName("Heading")).Text.Contains("等待续接")&&((StackPanel)dialog.FindName("Entries")).Children.Count==3,
            "resume clears prompts and preserves each speech once");
        Console.WriteLine("PASS: original-seat reconnect, live turn status, preserved minutes and stop controls");
        status["state"]="stopped";
        demo.Apply(status);
        Require(((Border)dialog.FindName("AttendancePanel")).Visibility==Visibility.Collapsed,"remove after stop");
        dialog.Close();
        Console.WriteLine("PASS: Grok / Codex invitation controls, grant reset, timer and shutdown");
        var many=new MeetingWindow();
        var layout=many.Window;
        foreach(var side in targets.Keys)many.Catalog(side,Json.Decode<Obj>(Json.Encode(new {items=new[]{new {id=targets[side],title=titles[side],route=side=="dsh"?orig:null}},selected=targets[side]})));
        var fields=new Obj{{"state","idle"},{"supportsLongMeetings",true},{"supportsAttendance",true},{"standby",new Obj()}};
        many.Apply(fields);
        ((TextBox)layout.FindName("Topic")).Text="规划项目交付，核对各模块的依赖与验证结果。";
        var roundsBox=(ComboBox)layout.FindName("Rounds");
        var mode=(CheckBox)layout.FindName("Continuous");
        var startButton=(Button)layout.FindName("Go");
        Require(roundsBox.Text=="3"&&mode.IsChecked==false,"finite default");
        roundsBox.Text="9999";
        foreach(var key in targets.Keys)((CheckBox)layout.FindName(key+"Grant")).IsChecked=true;
        Require(((TextBlock)layout.FindName("Budget")).Text.Contains("29997"),"custom budget");
        roundsBox.Text="10000";
        Require(!startButton.IsEnabled&&((CheckBox)layout.FindName("dshGrant")).IsChecked==false,"custom grant reset");
        roundsBox.Text="72";
        mode.IsChecked=true;mode.RaiseEvent(new RoutedEventArgs(CheckBox.ClickEvent));
        Require(!roundsBox.IsEnabled&&((TextBlock)layout.FindName("Budget")).Text.Contains("不限"),"continuous override");
        Require(!startButton.IsEnabled,"no unattended open start before event connection");
        Render(layout,1010,718,"long-setup");
        var speeches=Enumerable.Range(1,66).Select(i=>new {side=new[]{"grok","codex","dsh"}[(i-1)%3],round=(i+2)/3,text="发言-"+i+"。"}).ToArray();
        var pg=Json.Decode<Obj>(Json.Encode(new {id="long",targets,state="running",owned=true,rounds=0,continuous=true,supportsLongMeetings=true,round=22,chair="dsh",author="DSH",topic="项目交付",log=speeches.Take(32),logStart=0,count=66}));
        many.Apply(pg);
        Require(((Button)layout.FindName("Finish")).IsEnabled&&!((Button)layout.FindName("Copy")).IsEnabled,"only complete transcript can copy");
        pg["owned"]=false;many.Apply(pg);
        Require(!((Button)layout.FindName("Finish")).IsEnabled,"owner controls");
        pg["state"]="completed";pg["continuous"]=false;pg["rounds"]=22;
        pg["logStart"]=32;pg["log"]=Json.Decode<Obj>(Json.Encode(new {log=speeches.Skip(32).Take(32)})).Get("log");many.Apply(pg);
        pg["logStart"]=64;pg["log"]=Json.Decode<Obj>(Json.Encode(new {log=speeches.Skip(64)})).Get("log");many.Apply(pg);many.Apply(pg);
        var minutes=many.Minutes();
        Require(((Button)layout.FindName("Copy")).IsEnabled&&minutes.Contains("发言-1。")&&minutes.Contains("发言-66。")&&minutes.Split(new[]{"发言-"},StringSplitOptions.None).Length==67&&minutes.Contains("发起方汇总"),"complete transcript with idempotent pages");
        ((Button)layout.FindName("Previous")).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Require(((StackPanel)layout.FindName("Entries")).Children.Count==32,"previous page");
        ((Button)layout.FindName("Latest")).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Require(((StackPanel)layout.FindName("Entries")).Children.Count==2,"latest page");
        Render(layout,884,617,"long-report");
        layout.Close();
        Console.WriteLine("PASS: finite defaults, grant changes, owner controls and 66 speeches paginated and copied once");
        var panel=new MeetingWindow();
        panel.Catalog("dsh",Json.Decode<Obj>(Json.Encode(sample)));
        foreach(var other in new[]{"grok","codex"})panel.Catalog(other,Json.Decode<Obj>(Json.Encode(new {items=new object[0]})));
        panel.Apply(new Obj{{"state","idle"},{"supportsLongMeetings",true},{"supportsAttendance",true},{"standby",new Obj()}});
        var multi=panel.Window;
        ((Button)multi.FindName("AddDsh")).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        ((ComboBox)multi.FindName("dsh2Target")).SelectedIndex=1;
        ((ComboBox)multi.FindName("Chair")).SelectedIndex=2;
        ((ComboBox)multi.FindName("Rounds")).SelectedIndex=1;
        ((TextBox)multi.FindName("Topic")).Text="下周的访谈如何安排？请重点考虑样本选择和时间预算。";
        Render(multi,1070,825,"multiseat");
        Require(((TextBlock)multi.FindName("Budget")).Text.Contains("8 次"),"dynamic budget");
        ((Button)multi.FindName("RemoveDsh")).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Require(multi.FindName("dsh2Target")==null,"seat removed");
        multi.Close();
        var access=AccessWindow.Create(meeting,targets,titles);
        Render(access,530,485,"access");access.Close();
        meeting.Close();
        main.Close();app.Shutdown();
        Console.WriteLine("PASS: protocol, filtering, ID restrictions, both desktop layouts, switching and draft retention");
    }
}

internal static class HistoryChecks
{
    static void Check(bool value, string note)
    {
        if (!value) throw new InvalidOperationException("Encrypted history: " + note);
    }
    static void Reject(Action action)
    {
        try { action(); }
        catch (BridgeException) { return; }
        throw new InvalidOperationException("History operation should have failed");
    }
    static Conversation Blank()
    {
        return new Conversation { Id = "session-" + Guid.NewGuid().ToString("D"), Model = "local-test",
            Route = "test", Turns = new List<Turn>() };
    }
    static Turn Sample(int index)
    {
        return new Turn { Time = DateTimeOffset.UtcNow.ToString("o"), Prompt = "test-prompt-" + index,
            Answer = "离线记录 👋 " + index, Source = "test" };
    }
    static Obj Page(ConversationStore store, string id, int? before)
    {
        return Json.Decode<Obj>(Json.Encode(store.History(id, 10, before)));
    }
    static List<Turn> Rows(Obj page) { return Json.Decode<List<Turn>>(Json.Encode(page.Get("turns"))); }

    internal static void Run()
    {
        var path = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "history-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(path);
        try
        {
            var store = new ConversationStore(path);
            var chat = Blank();
            var id = chat.Id;
            string head = Path.Combine(path, id + ".bin");
            string archive = Path.Combine(path, "archive-" + id + "-100.bin");
            Reject(() => store.Read("..\\" + id));
            Reject(() => store.Forget(id + "\\.."));
            Reject(() => store.Read(id, -1));
            Reject(() => store.History(id, 11, null));
            Reject(() => store.History(id, 1, 0));
            for (int i = 1; i <= 100; i++) chat = store.Append(chat, Sample(i));
            Check(!File.Exists(archive) && chat.Count == 100 && chat.Turns.Count == 100, "100th turn");
            // Simulate interruption after the immutable archive was committed, before head replacement.
            File.Copy(head, archive);
            for (int i = 101; i <= 205; i++) chat = store.Append(chat, Sample(i));
            store = new ConversationStore(path);
            chat = store.Read(id);
            Check(chat.Count == 205 && chat.Turns.Count == 5 && chat.PreviousEnd == 200, "restart");
            Check(chat.Caption() == Sample(1).Prompt && store.Recent(80).SequenceEqual(new[] {id}), "stable title and index");
            Check(!Json.Utf8.GetString(File.ReadAllBytes(archive)).Contains(Sample(1).Prompt), "encrypted archive");
            var p = Page(store, id, null);
            Check((int)p.Get("first_turn") == 196 && Rows(p).Count == 10, "cross-page read");
            int expected = 205;
            do
            {
                foreach (var t in Rows(p).AsEnumerable().Reverse())
                    Check(t.Prompt == Sample(expected--).Prompt, "chronological retrieval without gaps");
                if (p.Get("next_before_turn") == null) break;
                int before = (int)p.Get("next_before_turn");
                Check(before == expected + 1 && before > 1, "exclusive cursor");
                p = Page(store, id, before);
            } while (expected > 0);
            Check(expected == 0 && Rows(Page(store, id, 1)).Count == 0, "first turn");
            Reject(() => store.History(id, 1, 999));

            var desktop = new Desktop((a,b,c,d) => { throw new InvalidOperationException("Offline only"); }, store);
            var win = desktop.Window;
            var older = (Button)win.FindName("OlderPage");
            var newer = (Button)win.FindName("NewerPage");
            var latest = (Button)win.FindName("LatestPage");
            var range = (TextBlock)win.FindName("PageRange");
            var draft = (TextBox)win.FindName("Draft");
            desktop.Paint(chat);
            draft.Text = "unsent";
            older.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            Check(range.Text.Contains("101–200") && older.IsEnabled && newer.IsEnabled, "desktop previous");
            older.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            Check(range.Text.Contains("1–100") && !older.IsEnabled, "desktop earliest");
            newer.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            Check(range.Text.Contains("101–200"), "desktop newer");
            latest.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            Check(range.Text.Contains("201–205") && !newer.IsEnabled && draft.Text == "unsent", "desktop latest and draft");

            var old = Blank();
            var legacy = new { old.Id, old.Model, old.Route, Count = 103, Updated = Sample(103).Time, Turns = new[] { Sample(102), Sample(103) } };
            string oldPath = Path.Combine(path, old.Id + ".bin");
            File.WriteAllBytes(oldPath, System.Security.Cryptography.ProtectedData.Protect(Json.Utf8.GetBytes(Json.Encode(legacy)), null,
                System.Security.Cryptography.DataProtectionScope.CurrentUser));
            old = store.Read(old.Id);
            desktop.Paint(old);
            Check(!older.IsEnabled && ((TextBlock)win.FindName("PageHint")).Text.Contains("101"), "legacy display");
            win.Close();
            var longTurn = Sample(104);
            longTurn.Answer = new string('中', 750001);
            old = store.Append(old, longTurn);
            old = store.Append(old, Sample(105));
            Check(old.PreviousEnd == 104 && old.Unavailable == 101 && Rows(Page(store, old.Id, null)).Count == 1, "large turn budget");
            Check(Rows(Page(store, old.Id, 105)).Single().Answer == longTurn.Answer, "oversize turn kept whole");
            p = Page(store, old.Id, 104);
            Check(Rows(p).Count == 2 && p.Get("next_before_turn") == null && (int)p.Get("unavailable_turns") == 101, "legacy boundary");
            File.Copy(oldPath, archive, true);
            Reject(() => store.History(id, 1, 101));
            File.Delete(archive);
            Reject(() => store.History(id, 1, 101));
            Check(store.Read(id).Count == 205, "missing page leaves latest readable");
            string other = Path.Combine(path, "archive-" + id + "-100.backup.bin");
            File.WriteAllText(other, "unrelated");
            store.Forget(id);
            Check(!File.Exists(head) && !File.Exists(Path.Combine(path, "archive-" + id + "-200.bin")) &&
                File.Exists(other) && store.Read(old.Id).Count == 105, "remove selected session only");
            store.Forget(old.Id);
            Check(Directory.GetFiles(path).Single() == other, "removed all selected archives");
            Console.WriteLine("PASS: encrypted history rollover, restart, cursor, desktop navigation, legacy gap and isolated removal");
        }
        finally
        {
            foreach (string file in Directory.GetFiles(path)) File.Delete(file);
            Directory.Delete(path);
        }
    }
}
