using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Markup;
using Obj=System.Collections.Generic.Dictionary<string,object>;

namespace AgentDesk {
 internal sealed class ProjectWindow {
    internal readonly Window Window;
    readonly CancellationTokenSource closing=new CancellationTokenSource();
    static readonly string[] Slots={"Lead","A","B","C","D","E","F","G"};
    const int Minimum=3;
    int size=Minimum,capacity=Minimum,maxParallel=1;
    bool haveOptions,codexMembers,grokAvailable,supportsRecovery,supportsGit;
    string Repo {get{return T("Repo").Text.Trim();}}
    const string LeadPolicy="协调方可在原范围内决定返工或挂起，次数用尽可每次追加 1–3 次，无需逐次确认。回报和复核意见均重复时挂起。不能扩权、改派或代你验收。";
    const string IndependentPolicy="仅继续前置任务已通过、写入路径不冲突的任务。权限不足或触及停止条件时整个项目停止派单。";
    const string RecoveryPolicy="只发给原成员，已通过项不重做。工作台不会自动接入原会话，Codex 或 Grok 可能需要重发值守指令。模型调用可能消耗额度。";
    IEnumerable<string> Roles {get{return Slots.Take(size);}}
    static string Key(string role){return role.ToLowerInvariant();}
    static string RoleName(string role){return role=="Lead"?"协调窗口":"成员 "+role;}
    static string Label(string state){
      switch(state){
        case "running":return "进行中";case "waiting":return "等待接入";
        case "paused":return "已暂停";case "review":return "待人工验收";
        case "blocked":return "待核对";case "stopped":return "已停止";
        case "interrupted":return "已中断";
        case "accepted":return "已验收";default:return "待设置";
      }
    }
    static bool Terminal(string state){return state=="accepted"||state=="stopped";}
    static Obj[] Rows(Obj data,string key){return ((data.Get(key) as IEnumerable)??new object[0]).OfType<Obj>().ToArray();}
    static string Short(string text,int length){
      string name=Regex.Replace(text??"",@"\s+"," ").Trim();
      return name.Length<=length?name:name.Substring(0,length-1)+"…";
    }
    static string Tail(string id){return String.IsNullOrEmpty(id)?"":id.Substring(Math.Max(0,id.Length-6));}
    static bool Absolute(string value){
      return Regex.IsMatch(value,@"\A(?:[A-Za-z]:[\\/]|\\\\[^\\/\r\n]+[\\/][^\\/\r\n]+)")&&value.IndexOfAny(new[]{'\0','\n','\r'})<0;
    }
    static bool Known(Obj route){return !String.IsNullOrWhiteSpace(route.Str("provider"))&&!String.IsNullOrWhiteSpace(route.Str("model"));}
    // The user's original conversation consumes LF even when the Windows
    // editor supplies CRLF. Capture that representation before authorization.
    static string ScopeText(string value){return value.Replace("\r\n","\n").Replace('\r','\n').Trim();}
    static bool ValidDevelopment(string scope){
      return !String.IsNullOrWhiteSpace(scope)&&scope.Length<=600&&!Regex.IsMatch(scope,@"[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]");
    }
    sealed class Person {
      internal string Side,Id,Standby,Development;
      internal Obj Route;
      public string Title {get;set;}
      public string Identity {get{return Side+"|"+Id;}}
      internal Person(Obj row){
        Side=row.Str("side");Id=row.Str("id");Route=row.Get("route") as Obj;
        Standby=row.Str("standby");Title=row.Str("title");
        Development=row.Str("development_scope");
        if(String.IsNullOrEmpty(Title))Title=Side+" · "+Tail(Id);
      }
      internal Obj Target(string development){
        var target=new Obj{{"side",Side},{"id",Id},{"route",Route}};
        if(development!=null)target["development_scope"]=development;
        return target;
      }
    }
    T Part<T>(string k) where T:FrameworkElement{return (T)Window.FindName(k);}
    Button B(string k){return Part<Button>(k);}
    TextBlock L(string k){return Part<TextBlock>(k);}
    TextBox T(string k){return Part<TextBox>(k);}
    ComboBox C(string k){return Part<ComboBox>(k);}
    CheckBox Grant {get{return Part<CheckBox>("Consent");}}
    CheckBox RecoveryConsent {get{return Part<CheckBox>("RecoveryConsent");}}
    bool LeadAuto {get{return Draft?supportsRecovery&&Part<CheckBox>("LeadAuto").IsChecked==true:Object.Equals(snapshot.Get("leadAuto"),true);}}
    bool Independent {get{return Draft?supportsRecovery&&Part<CheckBox>("Independent").IsChecked==true:Object.Equals(snapshot.Get("independent"),true);}}
    void Show(string k,bool visible){Part<FrameworkElement>(k).Visibility=visible?Visibility.Visible:Visibility.Collapsed;}
    void Warn(string msg){L("Warning").Text=msg??"";Show("Warning",!String.IsNullOrEmpty(msg));}
    Person Choice(string role){return C(role).SelectedItem as Person;}
    CheckBox DevelopmentBox(string role){return Part<CheckBox>("Develop"+role);}
    bool CanDevelop(string role){
      var member=Choice(role);
      return role!="Lead"&&codexMembers&&member!=null&&member.Side=="codex";
    }
    string Development(string role){
      if(!Draft){
        var member=Member(role);
        return role!="Lead"&&member!=null&&member.Side=="codex"?member.Development:null;
      }
      return CanDevelop(role)&&DevelopmentBox(role).IsChecked==true?ScopeText(T("Development"+role).Text):null;
    }
    void ResetDevelopment(string role){
      if(role=="Lead")return;
      bool previous=loading;
      loading=true;
      DevelopmentBox(role).IsChecked=false;
      T("Development"+role).Clear();
      loading=previous;
    }
    Person Member(string role){
      if(Draft)return Choice(role);
      var row=(snapshot.Get("members") as Obj).Get(Key(role)) as Obj;
      return row==null?null:new Person(row);
    }
    bool HasGrok {get{return Roles.Select(Member).Any(p=>p!=null&&p.Side=="grok");}}
    static bool Passed(Obj job){return job.Str("state")=="复核通过"||job.Str("state")=="通过";}
    bool NeedsDuty(string role){
      // A resumed run can be narrower than its original project roster.
      var seats=snapshot.Get("seats") as IEnumerable;
      return seats==null||seats.OfType<string>().Contains(Key(role));
    }
    bool Draft {get{return snapshot==null;}}
    string Phase {get{return snapshot.Str("state");}}
    bool Finished {get{return detached||Terminal(Phase);}}
    bool Closed {get{return closing.IsCancellationRequested;}}
    Obj snapshot;
    string ignore,seed;
    bool writing,reading,dirty,needOptions,loading,connected,detached,observing,dialog,seeded;
    int epoch,heldDraftSize;
    long? grokRevision;

    T Named<T>(string name,T part) where T:FrameworkElement{
      part.Name=name;
      Window.RegisterName(name,part);
      return part;
    }
    void AddCard(string role){
      var stack=new StackPanel();
      var panel=Named("Seat"+role,new Border{Style=(Style)Window.FindResource("Panel"),Child=stack});
      Part<StackPanel>("Seats").Children.Add(panel);
      var header=new DockPanel();
      var duty=Named("Duty"+role,new Button{Content="复制值守指令",Style=(Style)Window.FindResource("Small")});
      AutomationProperties.SetName(duty,"复制"+RoleName(role)+"的值守指令");
      DockPanel.SetDock(duty,Dock.Right);
      header.Children.Add(duty);
      if(role!="Lead"){
        var remove=Named("Remove"+role,new Button{Content="移除",Style=(Style)Window.FindResource("Small")});
        AutomationProperties.SetName(remove,"移除"+RoleName(role));
        remove.Click+=async(s,e)=>await RemoveMember(role);
        DockPanel.SetDock(remove,Dock.Right);
        header.Children.Add(remove);
      }
      header.Children.Add(new TextBlock{Text=RoleName(role),Style=(Style)Window.FindResource("Caption")});
      stack.Children.Add(header);
      var combo=Named(role,new ComboBox{DisplayMemberPath="Title",Margin=new Thickness(0,7,0,0)});
      AutomationProperties.SetName(combo,role=="Lead"?"协调窗口":"执行和复核"+RoleName(role));
      stack.Children.Add(combo);
      stack.Children.Add(Named("Picked"+role,new TextBlock{Style=(Style)Window.FindResource("Selected")}));
      stack.Children.Add(Named("Hint"+role,new TextBlock{Style=(Style)Window.FindResource("Minor"),Margin=new Thickness(0,5,0,0)}));
      if(role=="Lead")return;
      var check=Named("Develop"+role,new CheckBox{Content="单独授权此成员开发和运行测试",Margin=new Thickness(0,8,0,0),
        FontSize=13,FontWeight=FontWeights.SemiBold,Visibility=Visibility.Collapsed});
      AutomationProperties.SetName(check,"单独授权"+RoleName(role)+"开发和运行测试");
      stack.Children.Add(check);
      var area=Named("DevelopmentFields"+role,new StackPanel{Visibility=Visibility.Collapsed});
      var label=new TextBlock{Style=(Style)Window.FindResource("Minor"),Margin=new Thickness(0,6,0,5),
        Text="写明工作目录、可改文件、测试命令和停止条件。最多 600 字，不能超出项目范围。"};
      area.Children.Add(label);
      var scope=Named("Development"+role,new TextBox{Height=92,FontSize=13,MaxLength=600,AcceptsReturn=true,
        TextWrapping=TextWrapping.Wrap,VerticalScrollBarVisibility=ScrollBarVisibility.Auto});
      AutomationProperties.SetName(scope,RoleName(role)+"的开发和测试范围");
      area.Children.Add(scope);
      stack.Children.Add(area);
      check.Checked+=(s,e)=>Invalidate();
      check.Unchecked+=(s,e)=>{if(!loading)scope.Clear();Invalidate();};
      scope.TextChanged+=(s,e)=>Invalidate();
    }
    void AddMember(){
      if(!Draft||!B("AddMember").IsEnabled||size>=capacity)return;
      string role=Slots[size++];
      Invalidate();
      if(Window.IsLoaded){
        Window.UpdateLayout();
        Part<Border>("Seat"+role).BringIntoView();
        C(role).Focus();
      }
    }
    async Task RemoveMember(string role){
      int at=Array.IndexOf(Slots,role);
      if(!Draft||size<=Minimum||at<1||at>=size||!B("Remove"+role).IsEnabled)return;
      loading=true;
      for(int i=at;i<size;i++)ResetDevelopment(Slots[i]);
      for(int i=at;i<size-1;i++)C(Slots[i]).SelectedItem=Choice(Slots[i+1]);
      C(Slots[--size]).SelectedIndex=-1;
      loading=false;
      Invalidate();
      if(at<size)Warn("已移除成员 "+role+"，后续成员编号已前移。请核对目标中的分工。");
      await Task.WhenAll(Roles.Skip(at).Select(CheckRoute));
    }

    internal ProjectWindow(string goal=null){
      using(var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream("ProjectWindow.xaml"))Window=(Window)XamlReader.Load(stream);
      C("Limit").ItemsSource=Enumerable.Range(1,12).ToArray();
      C("Retries").ItemsSource=Enumerable.Range(0,4).ToArray();
      seed=goal;
      B("AddMember").Click+=(s,e)=>AddMember();
      foreach(string role in Slots){
        AddCard(role);
        C(role).SelectionChanged+=async(s,e)=>{
          if(loading||!Draft)return;
          ResetDevelopment(role);
          Invalidate();
          await CheckRoute(role);
        };
        B("Duty"+role).Click+=(s,e)=>CopyDuty(role);
      }
      foreach(string name in new[]{"Scope","Goal","Criteria","Sheet","ReportPath","Repo"})T(name).TextChanged+=(s,e)=>Invalidate();
      B("ChooseRepo").Click+=(s,e)=>{
        using(var pick=new System.Windows.Forms.FolderBrowserDialog{Description="选择 Git 仓库根目录",ShowNewFolderButton=false}){
          if(pick.ShowDialog()==System.Windows.Forms.DialogResult.OK)T("Repo").Text=pick.SelectedPath;
        }
      };
      C("Limit").SelectionChanged+=(s,e)=>Invalidate();
      C("Retries").SelectionChanged+=(s,e)=>Invalidate();
      C("Parallel").SelectionChanged+=(s,e)=>Invalidate();
      L("LeadPolicy").Text=LeadPolicy;
      L("IndependentPolicy").Text=IndependentPolicy;
      foreach(string name in new[]{"LeadAuto","Independent"}){
        Part<CheckBox>(name).Checked+=(s,e)=>Invalidate();
        Part<CheckBox>(name).Unchecked+=(s,e)=>Invalidate();
      }
      B("OpenRecovery").Click+=(s,e)=>OpenRecovery();
      B("BackRecovery").Click+=(s,e)=>{ResetRecovery();Update();};
      // The action replaces the opener in the footer. A double-click on the
      // opener must not also submit the newly displayed coordinator request.
      B("ConfirmRecovery").PreviewMouseLeftButtonDown+=(s,e)=>{if(e.ClickCount>1)e.Handled=true;};
      B("ConfirmRecovery").Click+=async(s,e)=>await ConfirmRecovery();
      C("RecoveryChoice").SelectionChanged+=(s,e)=>{if(!loading)SelectRecovery();};
      C("ExtraRetries").SelectionChanged+=(s,e)=>{if(!loading){RecoveryConsent.IsChecked=false;UpdateRecovery();}};
      T("RecoveryNote").TextChanged+=(s,e)=>{if(!loading){RecoveryConsent.IsChecked=false;UpdateRecovery();}};
      RecoveryConsent.Checked+=(s,e)=>UpdateRecovery();
      RecoveryConsent.Unchecked+=(s,e)=>UpdateRecovery();
      C("History").SelectionChanged+=(s,e)=>{if(!loading)Details();};
      Grant.Checked+=(s,e)=>Update();
      Grant.Unchecked+=(s,e)=>Update();
      B("BrowseSheet").Click+=(s,e)=>{
        var pick=new Microsoft.Win32.OpenFileDialog{Title="选择本项目的 Grok 任务单",CheckFileExists=true};
        if(pick.ShowDialog(Window)==true)T("Sheet").Text=pick.FileName;
      };
      B("BrowseReport").Click+=(s,e)=>{
        using(var pick=new System.Windows.Forms.FolderBrowserDialog{Description="选择本项目的 Grok 回报目录",ShowNewFolderButton=false}){
          if(pick.ShowDialog()==System.Windows.Forms.DialogResult.OK)T("ReportPath").Text=pick.SelectedPath;
        }
      };
      B("Reload").Click+=async(s,e)=>{Grant.IsChecked=false;ResetRecovery();Update();Watch();await Refresh(true);};
      B("Start").Click+=async(s,e)=>await Start();
      B("Pause").Click+=async(s,e)=>await Write(Phase=="paused"?"resume":"pause");
      B("Stop").Click+=async(s,e)=>await Write("stop");
      B("Accept").Click+=async(s,e)=>await Accept();
      B("Restore").Click+=async(s,e)=>await Restore();
      B("New").Click+=async(s,e)=>{if(!Finished||writing)return;NewDraft();await Refresh(true);};
      B("Copy").Click+=(s,e)=>{
        if(Draft)return;
        try{Clipboard.SetText(Record());Warn("已复制本项目记录，包含项目范围、任务和回报。");}
        catch(Exception){Warn("复制失败，请重试。");}
      };
      Window.Loaded+=async(s,e)=>{Watch();await Refresh(true);};
      Window.Closed+=(s,e)=>closing.Cancel();
      NewDraft();
    }
    int Parallel {get{return Draft?Convert.ToInt32(C("Parallel").SelectedItem):Math.Max(1,Convert.ToInt32(snapshot.Get("parallel")));}}
    int WorkerCount {get{return Roles.Skip(1).Count(k=>Choice(k)==null||Choice(k).Side!="codex"||!String.IsNullOrWhiteSpace(Development(k)));}}
    int ParallelLimit {get{return Math.Max(1,Math.Min(maxParallel,Math.Min(WorkerCount,Convert.ToInt32(C("Limit").SelectedItem))));}}
    string ExecutionMode {get{return Parallel>1?"最多 "+Parallel+" 单并行":"顺序执行";}}
    void FitParallel(bool reset=false){
      int count=ParallelLimit;
      if(!reset&&C("Parallel").Items.Count==count)return;
      bool wasLoading=loading;
      loading=true;
      int chosen=reset?1:Math.Max(1,Math.Min(count,Parallel));
      C("Parallel").ItemsSource=Enumerable.Range(1,count).ToArray();
      C("Parallel").SelectedItem=chosen;
      loading=wasLoading;
    }
    void Invalidate(){
      if(loading||!Draft)return;
      FitParallel();
      if(L("Warning").Text.StartsWith("已移除成员 "))Warn(null);
      Grant.IsChecked=false;Update();
    }
    internal void NewDraft(){
      loading=true;
      ignore=snapshot.Str("id");snapshot=null;detached=false;Grant.IsChecked=false;
      // Tracking renders into separate controls. Keep the unsent editor here
      // in this window, never in the shared project record or another client.
      if(heldDraftSize>0){
        size=heldDraftSize;heldDraftSize=0;
        foreach(var role in Slots)ResetDevelopment(role);
        C("History").ItemsSource=null;T("Details").Clear();
        haveOptions=false;needOptions=true;
        FitParallel();
        Warn("已恢复本窗口的草稿。请核对成员与范围，重新确认开发权限和项目授权。");
        loading=false;Update();return;
      }
      size=Minimum;
      Part<ScrollViewer>("MemberList").ScrollToTop();
      foreach(var role in Slots){C(role).SelectedIndex=-1;ResetDevelopment(role);}
      foreach(var name in new[]{"Scope","Criteria","Sheet","ReportPath","Repo"})T(name).Clear();
      C("Limit").SelectedItem=4;C("Retries").SelectedItem=1;
      Part<CheckBox>("LeadAuto").IsChecked=supportsRecovery;
      Part<CheckBox>("Independent").IsChecked=false;
      FitParallel(true);
      Part<ScrollViewer>("Setup").ScrollToTop();
      C("History").ItemsSource=null;T("Details").Clear();
      string text=seed??"";seed=null;seeded=!String.IsNullOrWhiteSpace(text);
      T("Goal").Text=text.Length<=2000?text:text.Substring(0,Char.IsHighSurrogate(text[1999])?1999:2000);
      Warn(text.Length>2000?"带入的文字超过 2000 字符，已截取开头。请核对并精简目标。":null);
      loading=false;Update();
    }
    async Task CheckRoute(string role){
      var p=Choice(role);
      if(p==null||p.Side!="dsh"||Known(p.Route))return;
      try{
        var reply=await MeetingWindow.Call(new {op="work",side="dsh",action="inspect",id=p.Id});
        if(Closed||!Draft||Choice(role)!=p)return;
        p.Route=reply.Get("route") as Obj;
        Invalidate();
      }catch(Exception e){if(!Closed&&Draft&&Choice(role)==p)Warn(Harness.SafeError(e));}
    }
    internal void Catalog(Obj data){
      var rows=Rows(data,"items").Select(r=>new Person(r)).Where(p=>!String.IsNullOrEmpty(p.Id)&&p.Id!="@new"&&
        (p.Side=="dsh"||p.Side=="codex"||p.Side=="grok"&&p.Id.StartsWith("desktop-",StringComparison.Ordinal))).ToArray();
      loading=true;Grant.IsChecked=false;haveOptions=true;
      bool nowSupported=Object.Equals(data.Get("supportsRecovery"),true);
      if(nowSupported!=supportsRecovery){
        supportsRecovery=nowSupported;
        Part<CheckBox>("LeadAuto").IsChecked=supportsRecovery;
        Part<CheckBox>("Independent").IsChecked=false;
      }
      codexMembers=Object.Equals(data.Get("supportsCodexMembers"),true);
      supportsGit=Object.Equals(data.Get("supportsGit"),true);
      grokAvailable=rows.Any(p=>p.Side=="grok");
      int advertised;
      capacity=Int32.TryParse(Convert.ToString(data.Get("maxMembers")),out advertised)?
        1+Math.Min(Slots.Length-1,Math.Max(Minimum-1,advertised)):Minimum;
      maxParallel=Int32.TryParse(Convert.ToString(data.Get("maxParallel")),out advertised)?
        Math.Max(1,Math.Min(4,advertised)):1;
      foreach(string role in Slots){
        var p=Choice(role);var combo=C(role);
        combo.ItemsSource=rows.Where(r=>role=="Lead"||codexMembers||r.Side!="codex").ToArray();
        if(p!=null)combo.SelectedItem=combo.Items.OfType<Person>().FirstOrDefault(r=>r.Identity==p.Identity);
        else combo.SelectedIndex=-1;
        if(!CanDevelop(role)||p==null||p.Identity!=Choice(role).Identity)ResetDevelopment(role);
      }
      FitParallel();
      loading=false;Update();
    }
    // Changes wake one reader. Coalesce simultaneous events, and discard any
    // snapshot that predates an action, a disconnect or a new connection.
    async void Watch(){
      if(observing||Closed)return;
      observing=true;
      try{
        await Task.Run(()=>Live.FollowService(new {op="subscribe",owner=Guid.NewGuid().ToString("D")},v=>
          Window.Dispatcher.BeginInvoke(new Action(async()=>{
            if(Closed)return;
            long revision;
            bool catalog=!connected;
            if(Int64.TryParse(Convert.ToString(v.Get("grokRevision")),out revision)){
              catalog|=grokRevision.HasValue&&grokRevision.Value!=revision;
              grokRevision=revision;
            }
            await Refresh(catalog);
          })),
          ()=>Window.Dispatcher.BeginInvoke(new Action(Disconnect)),closing.Token));
      }catch(Exception){if(!Closed)Disconnect();}
      finally{observing=false;}
    }
    void Disconnect(){
      if(Closed)return;
      ResetRecovery();
      epoch++;connected=false;haveOptions=false;Grant.IsChecked=false;grokRevision=null;
      if(Draft)foreach(var k in Roles)ResetDevelopment(k);
      Warn("服务已断开。等待重新连接，未重新派单。");Update();
    }
    async Task Refresh(bool catalog=false){
      if(Closed)return;
      needOptions|=catalog;
      if(reading||writing||dialog){dirty=true;return;}
      reading=true;dirty=false;
      int stamp=epoch;
      try{
        var data=await MeetingWindow.Call(new {op="project",action="status"});
        if(Closed||stamp!=epoch)return;
        if(!connected&&L("Warning").Text.StartsWith("服务已断开"))Warn(null);
        Render(data);
        if(needOptions&&Draft){
          needOptions=false;
          var rows=await MeetingWindow.Call(new {op="project",action="options"});
          if(Closed||stamp!=epoch||!Draft)return;
          Catalog(rows);
          await Task.WhenAll(Roles.Select(CheckRoute));
        }
      }catch(Exception e){
        if(Closed||stamp!=epoch)return;
        connected=false;ResetRecovery();Grant.IsChecked=false;needOptions=true;Warn(Harness.SafeError(e));
      }finally{
        reading=false;
        if(!Closed){Update();if(dirty&&!writing&&!dialog)Schedule();}
      }
    }
    void Schedule(){Window.Dispatcher.BeginInvoke(new Action(async()=>await Refresh()));}
    void Update(){
      if(loading)return;
      bool online=connected&&!writing&&!dialog,editing=Draft&&!writing&&!dialog;
      bool run=Phase=="running"||Phase=="waiting",paused=Phase=="paused",review=Phase=="review";
      Show("Setup",Draft);Show("Consent",Draft);Show("Start",Draft);
      Show("RecoverySetup",Draft&&supportsRecovery);
      Show("GitSetup",Draft&&(supportsGit||Repo!=""));
      B("ChooseRepo").IsEnabled=supportsGit;
      L("RetryLabel").Text=LeadAuto?"每单初始返工":"每单最多返工";
      AutomationProperties.SetName(C("Retries"),L("RetryLabel").Text+"次数");
      UpdateRecovery();
      Show("Copy",!Draft);Show("New",!Draft&&Finished);
      B("New").Content=heldDraftSize>0?"恢复草稿":"新项目";
      Show("Pause",!Finished&&(run||paused));Show("Stop",!Draft&&!Finished);
      Show("Accept",!Finished&&review);
      bool rebind=Phase=="blocked"&&!Processing&&snapshot.Str("source")=="dsh"&&snapshot.Get("recovery")!=null&&HasGrok;
      Show("Restore",!Finished&&(Phase=="interrupted"||rebind));
      B("Restore").Content=rebind?"更新 Grok 登记":"核对并恢复";
      B("Restore").IsEnabled=online&&(Phase=="interrupted"||rebind);
      Part<ScrollViewer>("Setup").IsEnabled=editing;
      B("Reload").IsEnabled=!writing&&!dialog&&!reading;
      B("New").IsEnabled=online;B("Accept").IsEnabled=online&&review;
      B("Pause").IsEnabled=online&&(paused||run);
      B("Pause").Content=paused?"继续":"暂停";
      B("Stop").IsEnabled=online&&!Finished;
      B("Stop").ToolTip="停止后续派单并撤销项目授权。已送达的操作可能仍会完成。";
      B("Pause").ToolTip=paused?"继续投递后续任务。":"暂停后续派单，已送达的任务可能仍会完成。";
      L("Phase").Text=Draft?"待设置":detached?"上次记录":Label(Phase);
      L("LeadText").Text=Draft?"先约定目标和权限。协调窗口拆单"+(LeadAuto?"并处理复核问题":"")+"，每单由不同成员执行和复核，最后由你验收。":
        Finished?"可从独立服务与档案查看已保存的项目记录。":
        Phase=="interrupted"?"项目记录已载入，原授权失效。请核对最后一次投递和实际交付，确认后才能恢复。":
        Phase=="blocked"?"已停止派单。请核对原会话、执行证据与剩余权限，停止并撤权后无法恢复。":
        "关闭此面板后项目仍会继续。退出 DSH 会中断项目，重新连接不会自动重派。";
      Show("AddMember",Draft);
      B("AddMember").IsEnabled=Draft&&online&&haveOptions&&size<capacity;
      L("Count").Text=Draft&&haveOptions&&size<=capacity?size+" / "+capacity+" 个窗口":size+" 个窗口";
      L("MembersHint").Text=Draft?
        haveOptions&&capacity==Minimum?"当前服务仅支持 3 个窗口。添加成员前，请升级并刷新 DSH 插件。":
        codexMembers?"请为每个角色选择不同的原会话。Codex 成员默认只做文字复核，可逐个授权开发。":
        haveOptions?"当前服务仅支持 DSH 和已登记的 Grok 作为成员。升级服务后可选 Codex 成员。":"正在读取可用会话…":
        Finished?"本项目已不再投递新任务。":"项目期间成员锁定。请在所选原会话处理应用发出的审批请求。";
      Show("GrokHint",Draft&&haveOptions&&!grokAvailable);
      C("Parallel").IsEnabled=editing&&haveOptions&&ParallelLimit>1;
      L("ParallelHint").Text=!haveOptions?"正在读取可用的并行上限…":
        maxParallel==1?"当前服务仅支持顺序执行。要使用并行，请升级并刷新 DSH 插件。":
        ParallelLimit==1?"只有一名执行成员或仅拆分一单时，按顺序执行。":
        Parallel==1?"默认顺序执行。根据成员数和拆单上限，当前最多可选 "+ParallelLimit+" 单并行。":
        "互不依赖且写入路径不重叠的任务可同批开发。无法明确分开的任务单独执行。每个窗口一次只接一单。";
      Grant.Content="仅授权这 "+size+" 个窗口按约定自动拆单、派发、复核和返工"+(LeadAuto?"，协调方可追加次数":"")+"（"+ExecutionMode+"）";
      bool duty=false;
      for(int i=0;i<Slots.Length;i++){
        string role=Slots[i];
        Show("Seat"+role,i<size);
        if(i!=0){
          bool canRemove=Draft&&size>Minimum&&i<size;
          Show("Remove"+role,canRemove);
          B("Remove"+role).IsEnabled=editing&&canRemove;
          bool canGrant=Draft&&i<size&&CanDevelop(role);
          Show("Develop"+role,canGrant);
          DevelopmentBox(role).IsEnabled=editing&&canGrant;
          Show("DevelopmentFields"+role,canGrant&&DevelopmentBox(role).IsChecked==true);
          T("Development"+role).IsReadOnly=!editing;
        }
        if(i>=size){B("Duty"+role).IsEnabled=false;Show("Duty"+role,false);continue;}
        var p=Member(role);
        Show(role,Draft);Show("Picked"+role,!Draft);
        C(role).IsEnabled=editing;
        C(role).ToolTip=p==null?null:p.Title+"\n"+p.Id;
        L("Picked"+role).Text=p==null?"":p.Title;
        L("Picked"+role).ToolTip=p==null?null:p.Id;
        bool invite=p!=null&&p.Side!="dsh"&&!Draft&&!Finished&&(run||paused)&&NeedsDuty(role);
        Show("Duty"+role,invite);
        B("Duty"+role).IsEnabled=online&&invite;
        duty|=invite;
        string dev=Development(role);
        L("Hint"+role).Text=p==null?(role=="Lead"?LeadAuto?"负责拆单、处理复核问题和汇总":"负责拆单和汇总":"执行任务，复核其他成员的成果"):
          p.Side=="dsh"?Known(p.Route)?LiveDesktop.RouteName(p.Route):"等待核对 DSH 模型":
          (p.Side=="codex"?role=="Lead"?"Codex · 仅限文字协调":dev==null?"Codex · 仅文字复核":
            Draft?"Codex · 复核时仍为只读":"Codex · 开发和测试范围\n"+dev:"Grok · 按原权限接单")+
          (Draft&&p.Standby!=null?" · 已有值守，先核对":"");
      }
      Show("GrokPaths",Draft&&HasGrok);
      Show("DutyNote",Draft||duty);
      B("BrowseSheet").IsEnabled=B("BrowseReport").IsEnabled=editing;
      T("Sheet").IsReadOnly=T("ReportPath").IsReadOnly=!editing;
      L("DutyNote").Text=Draft?"使用 Grok 或 Codex 时，启动后请复制项目值守指令，发到对应的原会话。":
        "仅向等待接入的原会话发送本项目值守指令。已连接或不再参与的成员无需重发。";
      string reason=Draft?Problem():null;
      Grant.IsEnabled=Draft&&online&&reason==null;
      B("Start").IsEnabled=Grant.IsEnabled&&Grant.IsChecked==true;
      L("State").Text=writing?"正在提交操作…":!connected?"正在连接 DSH 项目服务…":
        Draft?reason??(Grant.IsChecked==true?"请核对这 "+size+" 个窗口和授权范围，再启动项目。":"勾选后可启动本项目。"):
        detached?"原服务已重置，当前只显示最后一次收到的记录。":
        Finished?(heldDraftSize>0?"可复制项目记录，或恢复本窗口的未提交草稿。":"可复制记录留存。"):review?"请核对成果与复核意见，确认满足验收标准后再验收。":
        Processing?"只使用原成员，不重做已通过项。请核实权限和证据。":
        Phase=="interrupted"?"未重派。已通过项会保留，未确认的任务可能重复执行。":
        Phase=="blocked"?"请核对原会话和已执行的操作，不要重复派单。":
        paused?"已暂停后续投递。正在执行的操作可能仍会完成。":"暂停仅影响后续派单。停止后已送达的操作可能仍会完成。";
    }
    string Problem(){
      if(!haveOptions)return "正在读取可选会话…";
      if(Repo!=""&&!supportsGit)return "服务不支持 Git 隔离，请更新服务或清空仓库路径。";
      if(Repo!=""&&!Absolute(Repo))return "请输入本机 Git 仓库根目录的完整路径。";
      if(size>capacity)return "当前服务仅支持 "+capacity+" 个窗口。请升级服务或移除多余成员。";
      if(Parallel<1||Parallel>ParallelLimit)return "请重新选择并行上限。";
      var people=Roles.Select(Choice).ToArray();
      if(people.Any(p=>p==null))return "请选择协调窗口和 "+(size-1)+" 名成员。";
      if(people.Select(p=>p.Id).Distinct().Count()!=size)return "每个角色都需要不同的原会话。";
      if(people.Any(p=>p.Standby!=null))return "有成员正在值守，请先在任务窗口结束原值守，再刷新。";
      if(people.Any(p=>p.Side=="dsh"&&!Known(p.Route)))return "请核对 DSH 会话模型，必要时刷新。";
      foreach(var role in Roles.Skip(1)){
        var scope=Development(role);
        if(scope!=null&&!ValidDevelopment(scope))
          return "请为"+RoleName(role)+"填写 1 至 600 字的开发和测试范围，去掉制表符和控制字符，或取消单独授权。";
      }
      if(WorkerCount<1)return "至少需要一名开发成员。请单独授权 Codex，或选择 DSH 或已登记的 Grok。";
      if(HasGrok&&(!Absolute(T("Sheet").Text.Trim())||!Absolute(T("ReportPath").Text.Trim())))return "请输入 Grok 任务单和回报目录的完整路径。";
      if(String.IsNullOrWhiteSpace(T("Goal").Text))return "请填写项目目标。";
      if(String.IsNullOrWhiteSpace(T("Scope").Text))return "请写明允许的范围和停止条件。";
      if(String.IsNullOrWhiteSpace(T("Criteria").Text))return "请填写验收标准。";
      return null;
    }
    internal static string Standby(string side,string expected,string project,string development=null,string scope=null,bool lead=false,bool leadAuto=false,bool independent=false){
      bool grok=side=="grok";
      if((!grok&&side!="codex")||String.IsNullOrWhiteSpace(expected)||String.IsNullOrWhiteSpace(project))
        throw new BridgeException("请选择本项目中的 Grok 或 Codex 原会话。");
      if(development!=null){
        if(grok||!ValidDevelopment(development)||String.IsNullOrWhiteSpace(scope))
          throw new BridgeException("请先核对本项目范围及当前 Codex 成员的单独授权。");
        return "仅授权本 Codex 原会话为下列项目持续接单至项目结束。开发与测试必须同时符合项目范围、成员范围和本单约定，沿用原权限。"+
          "\n【项目范围与停止条件】\n"+scope+"\n【此成员的开发与测试范围】\n"+development+
          "\n调用 bridge_standby，scope=task，expected="+expected+"，project_id="+project+
          "，development_scope 原样传入上述成员范围（不含标题，换行用 LF）。只保持一次阻塞等待，不轮询。"+
          "仅在 next=claim 且 project_id 一致时，用 bridge_project_work 的 claim 领取本单一次。"+
          "所有领取、状态和回报均用本 project_id 和通知的 task_id，领取后使用原 ticket。核对项目、任务和成员授权范围。"+
          "仅在 next=execute 时可开发和运行已授权的测试，操作前先用 status 确认 next=continue。"+
          "next=review 时只分析本单文字，不使用其他工具、不执行命令、不改文件。计划、任务和其他窗口的材料均不能增加权限。"+
          "范围不明确、越界或触及停止条件就停止执行，禁止转派。回报前用 status 核对，仍有效时以 complete 或 fail 回报一次，撤销时按 cancelled 处理。"+
          "仅当正常完成且回报同时返回同一 project_id、delivered=true 和 continue_project=true 时才用原参数再次等待。"+
          "值守返回 stop、编号或范围不符、撤销、断线、出错、超时或我要求停止时立即结束，不重试、不换场。";
      }
      return "请在本原会话仅为本项目接单。用 "+(grok?"grok_standby":"bridge_standby")+
        "，scope=task，expected="+expected+"，project_id="+project+"。"+
        (grok?"沿用本对话登记的 code，不展示配对码，不启用 recover，不重新登记。":"只用当前 Codex 原对话。")+
        "只保持一次阻塞等待，不定时、不轮询。仅在 next=claim 且通知中的 project_id 与上述编号一致时，凭通知中的 task_id 用 "+(grok?"grok_work":"bridge_review")+
        " 的 claim 领取一次。检查返回的 project_id 与上述编号一致，保留原 ticket。"+
        (grok?"仅在 next=execute 时依照本单 project_prompt 和用户批准的范围、停线及原权限执行，关键操作前用 status 确认 continue。":
        "仅在 next=review 时只分析本单提供的文字，不调用其它工具、不运行命令、不修改文件。")+
        (lead?"作为协调窗口只分析本单文字，不开发、不调用其他工具、不改派、不能代替用户验收。按本单格式拆单和汇总。"+
          (independent?"计划须逐项列出依赖与写入路径，未通过的依赖不能跳过。":"")+
          (leadAuto?"收到协调处理单时，依据执行回报与复核意见，按本单格式决定原范围内返工、挂起或每次追加 1–3 次返工。连续无进展应挂起，越界或权限不足立即停线。":""):"")+
        "不转派，不扩权。回报前用原 ticket 查 status，仍有效时按要求以 complete 或 fail 回报一次，撤销时按 cancelled 处理。"+
        "仅当本单正常完成，回报同时返回 delivered=true 和 continue_project=true 时，才按本项目相同参数再次等待。"+
        "值守返回 stop、项目编号不符、撤销、断线、出错、超时或我要求停止时立即结束，禁止重试或换场。";
    }
    void CopyDuty(string role){
      var p=Member(role);if(Draft||p==null||Finished||!B("Duty"+role).IsEnabled)return;
      try{Clipboard.SetText(Standby(p.Side,p.Id,snapshot.Str("id"),Development(role),snapshot.Str("scope"),role=="Lead",LeadAuto,Independent));
        Warn("已复制本项目的值守指令，请发到"+RoleName(role)+"的原对话（尾号 "+Tail(p.Id)+"）。");
      }catch(Exception){Warn("复制失败，请重试。");}
    }
    string StartAction {get{return Repo!=""?"startIsolated":Independent?"startIndependent":LeadAuto?"startManaged":Parallel>1?"startParallel":size>Minimum?"startGroup":"start";}}
    internal object StartRequest(){
      if(!Draft||Problem()!=null||Grant.IsChecked!=true||!connected)throw new BridgeException("请再次核对项目设置和授权范围。");
      var request=new Obj{{"op","project"},{"action",StartAction},{"goal",T("Goal").Text.Trim()},
        {"scope",ScopeText(T("Scope").Text)},{"criteria",T("Criteria").Text.Trim()},
        {"limit",C("Limit").SelectedItem},{"retries",C("Retries").SelectedItem},{"parallel",Parallel},
        {"members",Roles.ToDictionary(Key,k=>Choice(k).Target(Development(k)))},
        {"sheet",HasGrok?T("Sheet").Text.Trim():""},{"report",HasGrok?T("ReportPath").Text.Trim():""},{"confirmed",true}};
      if(Independent||LeadAuto){request["independent"]=Independent;request["leadAuto"]=LeadAuto;}
      if(Repo!="")request["repo"]=Repo;
      return request;
    }
    bool Confirm(string text,string title,bool detailed=false,string verb="确认授权并启动"){
      dialog=true;Update();
      try{
        if(!detailed)return MessageBox.Show(Window,text,title,MessageBoxButton.YesNo,MessageBoxImage.Question,MessageBoxResult.No)==MessageBoxResult.Yes;
        // Seven per-member scopes can exceed the available height of a system prompt.
        var prompt=new Window{Owner=Window,Title=title,WindowStartupLocation=WindowStartupLocation.CenterOwner,
          Width=Math.Min(650,SystemParameters.WorkArea.Width),Height=Math.Min(610,SystemParameters.WorkArea.Height),
          FontFamily=Window.FontFamily,FontSize=14,Foreground=Window.Foreground};
        var layout=new DockPanel{Margin=new Thickness(18)};
        var buttons=new StackPanel{Orientation=Orientation.Horizontal,HorizontalAlignment=HorizontalAlignment.Right,Margin=new Thickness(0,12,0,0)};
        var cancel=new Button{Content="取消",IsCancel=true,Style=(Style)Window.FindResource(typeof(Button))};
        var confirm=new Button{Content=verb,Margin=new Thickness(8,0,0,0),Style=(Style)Window.FindResource(typeof(Button))};
        confirm.Click+=(s,e)=>prompt.DialogResult=true;
        buttons.Children.Add(cancel);buttons.Children.Add(confirm);
        DockPanel.SetDock(buttons,Dock.Bottom);layout.Children.Add(buttons);
        layout.Children.Add(new TextBox{IsReadOnly=true,Text=text,TextWrapping=TextWrapping.Wrap,VerticalScrollBarVisibility=ScrollBarVisibility.Auto,
          Style=(Style)Window.FindResource(typeof(TextBox))});
        prompt.Content=layout;
        return prompt.ShowDialog()==true;
      }
      finally{dialog=false;Update();if(dirty)Schedule();}
    }
    internal string Confirmation(){
      string targets=String.Join("\n",Roles.Select(k=>RoleName(k)+"  "+Short(Choice(k).Title,38)+"（编号尾号 "+Tail(Choice(k).Id)+"）"+
        (Development(k)!=null?"\n开发和测试范围\n"+Development(k)+"\n":Choice(k).Side=="codex"?"  ·  仅文字分析":"")));
      return "允许这 "+size+" 个窗口在已填写的范围内自动协作？\n\n"+targets+
        (LeadAuto||Independent||Roles.Any(k=>Development(k)!=null)?"\n\n项目范围与停止条件\n"+ScopeText(T("Scope").Text)+"\n每位成员仅可在上述项目和成员授权的交集内开发。填写路径不会隔离文件访问。":"")+
        (LeadAuto||Independent?"\n\n验收标准\n"+T("Criteria").Text.Trim():"")+
        "\n\n项目目标  "+Short(T("Goal").Text,86)+"\n最多拆分 "+C("Limit").SelectedItem+
        (LeadAuto?" 单，每单初始返工 ":" 单，每单最多返工 ")+C("Retries").SelectedItem+" 次。"+ExecutionMode+"。"+
        (Parallel>1?"仅将独立且写入路径不重叠的任务安排在同一批，每个窗口一次只接一单。路径约定无法隔离文件访问。":"")+
        (LeadAuto?"\n协调方自动介入。"+LeadPolicy:"")+
        (Independent?"\n挂起受阻项，继续无依赖任务。"+IndependentPolicy:"")+
        (Repo==""?"":"\n\nGit 隔离起点  "+Repo+"\n授权在本机 AgentDesk 数据目录创建独立工作树和任务分支。各项只在自己的工作树中修改。原会话沿用原有文件访问权限，工作树不提供系统沙箱。不会自动合并。")+
        "\n成员可见计划和回报，执行沿用原权限，每次模型调用都可能消耗额度。"+
        "\n\n关闭页面后仍会继续。可在此暂停后续投递，或停止并撤销项目授权。";
    }
    async Task Start(){
      if(!Draft||!B("Start").IsEnabled)return;
      var request=StartRequest();
      if(!Confirm(Confirmation(),"确认本次项目授权",Repo!=""||LeadAuto||Independent||Roles.Any(k=>Development(k)!=null)))return;
      if(!Draft||!B("Start").IsEnabled||Closed||Json.Encode(request)!=Json.Encode(StartRequest()))return;
      await Write(StartAction,request);
    }
    async Task Restore(){
      var data=snapshot;
      bool rebind=Phase=="blocked";
      if((!rebind&&Phase!="interrupted")||!B("Restore").IsEnabled)return;
      var selected=new Obj();
      var replacements=new StringBuilder();
      if(HasGrok){
        Obj options;
        try{options=await MeetingWindow.Call(new {op="project",action="options"});}
        catch(Exception e){Warn(Harness.SafeError(e));return;}
        if(Closed||data!=snapshot||!B("Restore").IsEnabled)return;
        var choices=Rows(options,"items").Where(i=>i.Str("side")=="grok").Select(i=>new Person(i)).ToList();
        foreach(string role in Roles.Where(r=>Member(r).Side=="grok")){
          if(choices.Count==0){Warn("请先登记所有需要恢复的 Grok 会话，再核对新编号。");return;}
          var old=Member(role);
          var pick=new ComboBox{ItemsSource=choices,DisplayMemberPath="Title",Margin=new Thickness(0,12,0,12)};
          var ok=new Button{Content="使用所选登记",IsEnabled=false,HorizontalAlignment=HorizontalAlignment.Right,Padding=new Thickness(10,6,10,6)};
          var box=new StackPanel{Margin=new Thickness(18)};
          box.Children.Add(new TextBlock{Text=RoleName(role)+"原登记  "+old.Title+"\n请手动选择相应的新登记。不会按名称自动替换。",TextWrapping=TextWrapping.Wrap});
          box.Children.Add(pick);box.Children.Add(ok);
          var w=new Window{Owner=Window,Width=505,SizeToContent=SizeToContent.Height,Title="核对 Grok 原会话",Content=box,WindowStartupLocation=WindowStartupLocation.CenterOwner};
          pick.SelectionChanged+=(s,e)=>ok.IsEnabled=pick.SelectedItem!=null;
          ok.Click+=(s,e)=>w.DialogResult=true;
          if(w.ShowDialog()!=true||Closed||data!=snapshot)return;
          var chosen=(Person)pick.SelectedItem;
          selected[Key(role)]=chosen.Id;
          replacements.AppendLine(RoleName(role)+" 新登记  "+chosen.Title+"  "+chosen.Id);
          choices.Remove(chosen);
        }
      }
      string message=rebind?"只更新项目成员的 Grok 登记，保持停线，不派单。请核对原会话与新编号。\n":
          "仅重新授权此项目，后台授权不恢复。请核实已送达的操作和最后回执。已通过项不会重做，未确认项可能再次执行并消耗额度。\n";
      if(!Confirm(message+replacements.ToString()+"\n"+Record(),"核对项目及成员",true,rebind?"确认更新登记":"已核对原单，重新授权并继续"))return;
      if(Closed||data!=snapshot||!B("Restore").IsEnabled)return;
      string action=rebind?"rebind":"restore";
      await Write(action,new {op="project",action=action,id=data.Str("id"),revision=data.Get("revision"),confirmed=true,grok=selected});
    }
    async Task Accept(){
      var data=snapshot;
      if(Phase!="review"||!B("Accept").IsEnabled)return;
      if(!Confirm("已核对项目产物、测试证据和交叉复核意见，确认符合约定的验收标准？","确认项目验收"))return;
      if(Closed||data!=snapshot||!B("Accept").IsEnabled)return;
      await Write("accept");
    }
    sealed class RecoveryOption {
      internal string Action;
      internal int Index;
      public string Title {get;set;}
      internal RecoveryOption(string action,int index,string label,Obj job){
        Action=action;Index=index;
        Title=label+"  ·  第 "+index+" 单  ·  "+Short(job.Str("title"),28);
      }
    }
    string recoveryProject;
    object recoveryRevision;
    bool Processing {get{return recoveryProject!=null;}}
    RecoveryOption SelectedRecovery {get{return C("RecoveryChoice").SelectedItem as RecoveryOption;}}
    static IEnumerable<int> Numbers(Obj obj,string key){
      return ((obj.Get(key) as IEnumerable)??new object[0]).OfType<int>().Distinct();
    }
    IEnumerable<RecoveryOption> RecoveryOptions(){
      if(!connected||Finished||Phase!="blocked"||snapshot.Get("revision")==null||Rows(snapshot,"active").Length!=0)yield break;
      var allowed=snapshot.Get("recovery") as Obj;
      var jobs=Rows(snapshot,"items");
      foreach(int index in Numbers(allowed,"retry")){
        if(index<1||index>jobs.Length)continue;
        var job=jobs[index-1];
        if(job.Str("state")!="已挂起"&&job.Str("state")!="未通过")continue;
        yield return new RecoveryOption("coordinate",index,"交协调方处理",job);
        yield return new RecoveryOption("recover",index,"安排返工",job);
      }
      foreach(int index in Numbers(allowed,"advance")){
        if(index<1||index>jobs.Length)continue;
        var job=jobs[index-1];
        if(job.Str("state")!="待执行"||Convert.ToInt32(job.Get("attempt"))!=0)continue;
        yield return new RecoveryOption("advance",index,"单独执行",job);
      }
    }
    static long Extra(Obj item){return Convert.ToInt64(item.Get("extraRetries"));}
    long Remaining(Obj item){
      return Math.Max(0,Convert.ToInt32(snapshot.Get("retries"))+Extra(item)-Math.Max(0,Convert.ToInt64(item.Get("attempt"))-1));
    }
    void ResetRecovery(){
      if(!Processing)return;
      bool wasLoading=loading;loading=true;
      recoveryProject=null;recoveryRevision=null;
      C("RecoveryChoice").ItemsSource=null;C("ExtraRetries").ItemsSource=null;
      RecoveryConsent.IsChecked=false;
      T("RecoveryNote").Clear();T("RecoveryReview").Clear();
      loading=wasLoading;
    }
    void OpenRecovery(){
      var options=RecoveryOptions().ToArray();
      if(writing||dialog||Processing||options.Length==0)return;
      recoveryProject=snapshot.Str("id");recoveryRevision=snapshot.Get("revision");
      loading=true;
      C("RecoveryChoice").ItemsSource=options;
      int target=C("History").SelectedIndex-3;
      C("RecoveryChoice").SelectedIndex=Math.Max(0,Array.FindIndex(options,o=>o.Index==target));
      loading=false;
      SelectRecovery();Update();
    }
    void SelectRecovery(){
      var choice=SelectedRecovery;
      if(choice==null){ResetRecovery();Update();return;}
      var item=Rows(snapshot,"items")[choice.Index-1];
      long remaining=Remaining(item);
      bool retry=choice.Action=="recover",coordinate=choice.Action=="coordinate";
      loading=true;
      RecoveryConsent.IsChecked=false;
      T("RecoveryNote").Clear();
      C("ExtraRetries").ItemsSource=remaining==0?Enumerable.Range(1,3).ToArray():Enumerable.Range(0,4).ToArray();
      C("ExtraRetries").SelectedIndex=0;
      Show("RetryFields",retry);
      Show("RecoveryConsent",!coordinate);
      L("RecoveryConsentText").Text=retry?"我已核对原权限、证据与已完成操作，可在原范围内返工。":
        "我已核对原权限与证据，本单不依赖未通过项，写入无冲突。";
      L("RecoveryHint").Text="剩余返工 "+remaining+" 次。"+(coordinate?"将恢复本项目并启用协调方自动介入。"+LeadPolicy:
        (retry?(remaining==0?"请为本单追加 1–3 次。":"本次消耗一次，追加次数仅对本单有效。")+"通过后继续原计划。":
        "只推进这一单，其他受阻项继续挂起。请核对依赖和写入路径。")+
        (LeadAuto?"复核遇到问题，协调方仍可自动介入并追加次数。":""));
      T("RecoveryReview").Text=JobText(item,choice.Index-1)+"\n\n停线说明\n"+snapshot.Str("note")+
        "\n\n原项目约定与成员\n"+Overview()+"\n\n全部任务\n"+FollowGroup(Rows(snapshot,"items"));
      T("RecoveryReview").ScrollToHome();
      B("ConfirmRecovery").Content=coordinate?"恢复并交协调方处理":retry?"核对并返工":"核对并单独执行";
      loading=false;UpdateRecovery();
    }
    bool CurrentRecovery(){
      var option=SelectedRecovery;
      return Processing&&option!=null&&recoveryProject==snapshot.Str("id")&&Object.Equals(recoveryRevision,snapshot.Get("revision"))&&
        RecoveryOptions().Any(o=>o.Index==option.Index&&o.Action==option.Action);
    }
    static bool ValidNote(string note){
      return note.Length<=500&&!Regex.IsMatch(note,@"[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]");
    }
    internal Obj RecoveryRequest(){
      if(Closed||writing||dialog||!CurrentRecovery())return null;
      var option=SelectedRecovery;
      var request=new Obj{{"op","project"},{"action",option.Action},{"id",recoveryProject},
        {"revision",recoveryRevision},{"index",option.Index},{"confirmed",true}};
      if(option.Action=="coordinate")return request;
      if(RecoveryConsent.IsChecked!=true)return null;
      if(option.Action=="advance")request["confirmIndependent"]=true;
      else{
        int extra=Convert.ToInt32(C("ExtraRetries").SelectedItem);
        string note=ScopeText(T("RecoveryNote").Text);
        if(C("ExtraRetries").SelectedItem==null||extra<0||extra>3||Remaining(Rows(snapshot,"items")[option.Index-1])+extra<1||!ValidNote(note))return null;
        request["extra"]=extra;request["note"]=note;
      }
      return request;
    }
    void UpdateRecovery(){
      if(loading)return;
      if(Processing&&!CurrentRecovery())ResetRecovery();
      bool available=!Processing&&RecoveryOptions().Any();
      Show("Tracking",!Draft&&!Processing);Show("RecoveryPanel",Processing);
      Part<DockPanel>("RecoveryPanel").IsEnabled=!writing&&!dialog;
      Show("OpenRecovery",available);Show("ConfirmRecovery",Processing);
      B("OpenRecovery").IsEnabled=available&&!writing&&!dialog;
      B("ConfirmRecovery").IsEnabled=RecoveryRequest()!=null;
      if(Processing)L("RecoveryPolicy").Text=ValidNote(ScopeText(T("RecoveryNote").Text))?RecoveryPolicy:"请将补充说明缩短到 500 字以内，去掉控制字符。";
    }
    async Task ConfirmRecovery(){
      var request=RecoveryRequest();
      if(request==null)return;
      string action=request.Str("action");
      if(action!="coordinate"){
        string text=SelectedRecovery.Title+"\n"+L("RecoveryHint").Text+"\n"+L("RecoveryPolicy").Text+
          (action=="recover"?"\n本单追加返工 "+request.Get("extra")+" 次。补充说明不增加权限。\n"+request.Str("note"):
          "\n已核实本单不依赖未通过项且无写入冲突。")+"\n\n"+T("RecoveryReview").Text;
        if(!Confirm(text,"确认恢复本项目",true,action=="recover"?"确认返工":"确认单独执行"))return;
      }
      if(Json.Encode(request)!=Json.Encode(RecoveryRequest()))return;
      ResetRecovery();
      await Write(action,request);
    }
    async Task Write(string action,object request=null){
      if(writing||Closed||!connected||dialog||Draft&&action!=StartAction)return;
      if(request==null)request=action=="accept"?(object)new {op="project",action,id=snapshot.Str("id"),revision=snapshot.Get("revision")}:
        new {op="project",action,id=snapshot.Str("id")};
      writing=true;epoch++;Grant.IsChecked=false;Warn(null);Update();
      var token=epoch;
      try{
        var result=await MeetingWindow.Call(request);
        if(!Closed&&token==epoch)Render(result);
      }catch(Exception e){if(!Closed)Warn(Harness.SafeError(e)+" 请先核对当前项目状态，操作不会自动重发。");}
      finally{writing=false;if(!Closed)Update();}
      if(!Closed)await Refresh();
    }
    internal void Render(Obj data){
      connected=true;
      string state=data.Str("state"),id=data.Str("id");
      if(Draft&&seeded){
        if(Terminal(state)&&ignore==null){
          ignore=id;Warn("已带入本次讨论结论。启动前如需保存上次项目，请先从工作台复制记录。");
        }
        seeded=false;
      }
      if(state=="idle"||id==null||id==ignore&&Terminal(state)){
        if(!Draft&&!detached){detached=true;Warn("找不到上次项目。请复制已收到的记录，核对原窗口后再新建。");}
        Update();return;
      }
      bool same=id==snapshot.Str("id");
      if(same&&Convert.ToInt64(data.Get("revision"))<Convert.ToInt64(snapshot.Get("revision")))return;
      if(Draft&&!writing&&(
        Roles.Any(k=>Choice(k)!=null)||size>Minimum||Parallel>1||Convert.ToInt32(C("Limit").SelectedItem)!=4||
        Convert.ToInt32(C("Retries").SelectedItem)!=1||Independent||LeadAuto!=supportsRecovery||
        new[]{"Goal","Scope","Criteria","Sheet","ReportPath","Repo"}.Any(k=>T(k).Text.Length>0))){
        heldDraftSize=size;
        foreach(var role in Slots)ResetDevelopment(role);
        Warn("已同步其他窗口发起的项目。本窗口的草稿保留到项目结束，可点“恢复草稿”继续编辑。");
      }
      int selected=same?C("History").SelectedIndex:0;
      if(!same||state=="review"&&Phase!="review")selected=0;
      snapshot=data;detached=false;
      loading=true;Grant.IsChecked=false;
      var members=data.Get("members") as Obj;
      size=Math.Max(Minimum,Slots.Count(k=>members.Get(Key(k))!=null));
      if(!same){
        Part<ScrollViewer>("MemberList").ScrollToTop();
        if(L("Warning").Text.StartsWith("找不到上次项目")||L("Warning").Text.StartsWith("已移除成员 "))Warn(null);
      }
      var jobs=Rows(data,"items");
      int index=Convert.ToInt32(data.Get("current"));
      L("Stage").Text=data.Str("stage")??Label(state);
      L("Stage").ToolTip=L("Stage").Text;
      L("ProjectGoal").Text=Short(data.Str("goal"),120);L("ProjectGoal").ToolTip=data.Str("goal");
      L("Budget").Text=Budget()+"   ·   项目 "+Tail(id);
      L("Budget").ToolTip=id;
      L("Note").Text=data.Str("note")??"";
      int passed=jobs.Count(Passed);
      L("Counter").Text=(Parallel>1||Independent)&&jobs.Length>0?"已通过 "+passed+" / "+jobs.Length+" 单":
        jobs.Length>0&&index>0&&index<=jobs.Length?"第 "+index+" / "+jobs.Length+" 单":"共 "+jobs.Length+" 单";
      var bar=Part<ProgressBar>("Progress");
      bar.Maximum=Math.Max(1,jobs.Length);bar.Value=passed;
      L("Footnote").Text="选择任务查看回报和复核意见。项目档案保存在本机，重载 DSH 后不会自动重派。";
      var labels=new[]{"跟随进度","项目约定与成员","事件与任务编号","协调窗口总结"}.Concat(
        jobs.Select((job,i)=>(i+1)+" · "+job.Str("state")+" · "+Short(job.Str("title"),56))).ToArray();
      if(!C("History").Items.OfType<string>().SequenceEqual(labels)){
        C("History").ItemsSource=labels;
      }
      C("History").SelectedIndex=selected>=0&&selected<labels.Length?selected:0;
      loading=false;
      Details();Update();
    }
    string Budget(){
      bool recovery=snapshot.ContainsKey("leadAuto")||snapshot.ContainsKey("recovery");
      return "拆单上限 "+snapshot.Get("limit")+" 单   ·   "+(recovery?"每单初始返工 ":"每单最多返工 ")+snapshot.Get("retries")+" 次   ·   "+ExecutionMode+
        (LeadAuto?"   ·   协调方自动介入":"")+(Independent?"   ·   挂起后继续无依赖任务":"")+
        (String.IsNullOrWhiteSpace(snapshot.Str("managedBy"))?"":"   ·   后台发起  "+snapshot.Str("managedBy"));
    }
    string Overview(){
      var buf=new StringBuilder();
      buf.AppendLine("项目编号  "+snapshot.Str("id"));
      foreach(var role in Roles){
        var p=Member(role);
        if(p!=null)buf.AppendLine(RoleName(role)+"  "+p.Title+"  "+p.Id+(Known(p.Route)?" · "+LiveDesktop.RouteName(p.Route):""));
        if(p!=null&&p.Side=="codex")buf.AppendLine(Development(role)!=null?"开发和测试范围\n"+Development(role):"仅文字分析");
      }
      buf.AppendLine(Budget());
      if(LeadAuto)buf.AppendLine(LeadPolicy);
      if(Independent)buf.AppendLine(IndependentPolicy);
      buf.AppendLine("\n目标\n"+snapshot.Str("goal")+"\n\n范围与停止条件\n"+snapshot.Str("scope")+"\n\n验收标准\n"+snapshot.Str("criteria"));
      if(HasGrok)buf.AppendLine("\nGrok 任务单  "+snapshot.Str("sheet")+"\n回报目录  "+snapshot.Str("report"));
      if(snapshot.Str("repo")!=null)buf.AppendLine("\nGit 仓库  "+snapshot.Str("repo")+"\n起始提交  "+snapshot.Str("base"));
      return buf.ToString();
    }
    static string StepText(Obj step,bool includeId){
      int index=Convert.ToInt32(step.Get("index"));
      string role=step.Str("role")??"";
      string who=role=="lead"?"协调窗口":"成员 "+role.ToUpperInvariant();
      string id=step.Str("task_id");
      return (index>0?"第 "+index+" 单   ·   ":"")+who+"   ·   "+step.Str("stage")+
        (Object.Equals(step.Get("waiting"),true)?"   ·   等待值守接入":"")+
        (includeId&&!String.IsNullOrEmpty(id)?"\n任务编号  "+id:"");
    }
    string ParallelStatus(bool includeId){
      int batch=Convert.ToInt32(snapshot.Get("batch"));
      var lines=new StringBuilder();
      if(batch>0)lines.AppendLine("当前第 "+batch+" 批");
      foreach(var step in Rows(snapshot,"active"))lines.AppendLine(StepText(step,includeId));
      return lines.ToString().TrimEnd();
    }
    string FollowGroup(Obj[] jobs){
      var lines=new StringBuilder();
      string status=ParallelStatus(false);
      if(status.Length>0)lines.AppendLine(status).AppendLine();
      if(jobs.Length==0)return lines.Append(Overview()).ToString();
      int previous=0;
      for(int i=0;i<jobs.Length;i++){
        var job=jobs[i];int batch=Convert.ToInt32(job.Get("batch"));
        if(batch!=previous){
          if(i>0)lines.AppendLine();
          lines.AppendLine("第 "+batch+" 批");
          previous=batch;
        }
        lines.AppendLine("第 "+(i+1)+" 单   ·   "+(job.Str("owner")??"—").ToUpperInvariant()+" 执行 / "+
          (job.Str("reviewer")??"—").ToUpperInvariant()+" 复核   ·   "+job.Str("state")+"   ·   "+Short(job.Str("title"),48)+Dependencies(job));
      }
      return lines.ToString().TrimEnd();
    }
    static string Dependencies(Obj item){
      if(item.Get("dependsOn")==null)return "";
      var dependencies=Numbers(item,"dependsOn").Select(n=>"第 "+n+" 单").ToArray();
      return dependencies.Length==0?"   ·   无前置依赖":"   ·   依赖 "+String.Join("、",dependencies);
    }
    static string History(Obj job){
      var text=new StringBuilder();
      foreach(var entry in Rows(job,"coordination")){
        string decision=entry.Str("decision");
        text.Append("\n\n协调方介入  ·  第 ").Append(entry.Get("attempt")).Append(" 次尝试  ·  ")
          .Append(decision=="rework"?"返工":decision=="hold"?"挂起":decision=="add"?"追加并返工":decision)
          .Append("  ·  追加返工 ").Append(entry.Get("extra")??0).Append(" 次\n").Append(entry.Str("reason"));
      }
      foreach(var entry in Rows(job,"history")){
        text.Append("\n\n历史回报  ·  第 ").Append(entry.Get("attempt")).Append(" 次尝试\n")
          .Append(entry.Str("report")).Append("\n历史复核\n").Append(entry.Str("review"));
      }
      return text.ToString();
    }
    string JobText(Obj job,int i){
      string owner=job.Str("owner"),reviewer=job.Str("reviewer");
      if(size==Minimum&&String.IsNullOrEmpty(reviewer))reviewer=owner=="a"?"b":owner=="b"?"a":null;
      string group="";
      if(Parallel>1||Independent){
        var paths=((job.Get("paths") as IEnumerable)??new object[0]).OfType<string>().ToArray();
        group="\n第 "+job.Get("batch")+" 批   ·   "+(paths.Length==0?Independent?"只读，禁止写入文件":"单独执行，写入范围以项目约定为准":"写入路径\n"+String.Join("\n",paths));
      }
      var space=job.Get("space") as Obj;
      return "第 "+(i+1)+" 单   ·   "+job.Str("state")+Dependencies(job)+"\n"+job.Str("title")+
        (space==null?"":"\n工作树  "+space.Str("path")+"\n分支  "+space.Str("branch")+"\n可在独立服务与档案中读取变更。")+
        "\n执行成员 "+(owner??"—").ToUpperInvariant()+"   ·   复核成员 "+(reviewer??"—").ToUpperInvariant()+"   ·   尝试次数 "+job.Get("attempt")+
        (snapshot.ContainsKey("recovery")||snapshot.ContainsKey("leadAuto")||Extra(job)>0?
          "\n累计追加返工 "+Extra(job)+" 次   ·   剩余返工 "+Remaining(job)+" 次":"")+
        group+
        (String.IsNullOrEmpty(job.Str("task"))?"":"\n\n任务\n"+job.Str("task"))+
        (String.IsNullOrEmpty(job.Str("recoveryNote"))?"":"\n\n本单处理说明\n"+job.Str("recoveryNote"))+
        "\n\n执行回报\n"+(String.IsNullOrWhiteSpace(job.Str("report"))?"尚无回报":job.Str("report"))+
        "\n\n交叉复核\n"+(String.IsNullOrWhiteSpace(job.Str("review"))?"尚无意见":job.Str("review"))+History(job);
    }
    string Log(){
      var buf=new StringBuilder();
      foreach(var e in Rows(snapshot,"events")){
        var n=Convert.ToInt64(e.Get("time"));
        string when=n>0&&n<253402300800000L?new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc).AddMilliseconds(n).ToLocalTime().ToString("MM-dd HH:mm:ss"):"";
        buf.Append(when).Append("   ").AppendLine(e.Str("text"));
        if(!String.IsNullOrEmpty(e.Str("task_id")))buf.AppendLine("任务编号  "+e.Str("task_id"));
        buf.AppendLine();
      }
      return buf.Length==0?"尚无事件记录。":buf.ToString();
    }
    string Summary(){return String.IsNullOrWhiteSpace(snapshot.Str("summary"))?"协调窗口尚未提交总结。":snapshot.Str("summary");}
    internal string Record(){
      if(Draft)return "";
      var list=new[]{Overview(),(detached?"上次服务记录   ·   ":"")+Label(Phase)+"   ·   "+snapshot.Str("stage")+"\n"+snapshot.Str("note")+
        (Parallel>1||Independent||LeadAuto?"\n"+ParallelStatus(true):""),"协调窗口总结\n"+Summary()};
      return String.Join("\n\n",list.Concat(Rows(snapshot,"items").Select((row,i)=>JobText(row,i))).Concat(new[]{"事件记录\n"+Log()}));
    }
    void Details(){
      if(Draft)return;
      int selected=C("History").SelectedIndex;
      int i=selected>=4?selected-4:Convert.ToInt32(snapshot.Get("current"))-1;
      var jobs=Rows(snapshot,"items");
      string value=selected==1?Overview():selected==2?Log():selected==3?Summary():
        selected==0&&(Phase=="review"||Phase=="accepted")?Summary():
        selected==0&&(Parallel>1||Independent)?FollowGroup(jobs):
        i>=0&&i<jobs.Length?JobText(jobs[i],i):Overview();
      if(T("Details").Text!=value){T("Details").Text=value;T("Details").ScrollToHome();}
    }
 }
}
