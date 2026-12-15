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
 internal sealed class ControlWindow {
    internal readonly Window Window;
    readonly CancellationTokenSource closing=new CancellationTokenSource();
    readonly List<Seat> seats=new List<Seat>();
    Obj[] options=new Obj[0];
    Obj policy,review;
    string instance,error,lastSync;
    object revision;
    int epoch,nextSeat;
    bool loading,connected,observing,reading,writing,dirty,needCatalog;
    bool Closed {get{return closing.IsCancellationRequested;}}
    bool Editing {get{return policy==null&&review==null;}}
    bool Online {get{return connected&&!writing&&!Closed;}}
    CheckBox Consent {get{return Part<CheckBox>("Consent");}}
    T Part<T>(string key) where T:FrameworkElement{return (T)Window.FindName(key);}
    Button B(string key){return Part<Button>(key);}
    TextBox T(string key){return Part<TextBox>(key);}
    TextBlock L(string key){return Part<TextBlock>(key);}
    ComboBox C(string key){return Part<ComboBox>(key);}
    bool On(string key){return Part<CheckBox>(key).IsChecked==true;}
    void Show(string key,bool visible){Part<FrameworkElement>(key).Visibility=visible?Visibility.Visible:Visibility.Collapsed;}
    static bool Has(Obj row,string key){return Object.Equals(row.Get(key),true);}
    static Obj[] Rows(Obj data,string key){return ((data.Get(key) as IEnumerable)??new object[0]).OfType<Obj>().ToArray();}
    static string Text(string s){return (s??"").Replace("\r\n","\n").Replace('\r','\n').Trim();}
    static string Line(string value){return Regex.Replace(value??"",@"\s+"," ").Trim();}
    static bool Valid(string s,int max){
      return s.Length>0&&s.Length<=max&&!Regex.IsMatch(s,@"[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]");
    }
    static bool PathValid(string path){
      return Valid(path,1000)&&!path.Contains("\n")&&Regex.IsMatch(path,@"\A(?:[A-Za-z]:[\\/]|\\\\[^\\/\r\n]+[\\/][^\\/\r\n]+)");
    }
    static string Tail(string id){return String.IsNullOrEmpty(id)?"":id.Substring(Math.Max(0,id.Length-6));}
    static bool Known(Obj route){return !String.IsNullOrWhiteSpace(route.Str("provider"))&&!String.IsNullOrWhiteSpace(route.Str("model"));}
    static Obj Route(Obj r){return Known(r)?new Obj{{"provider",r.Str("provider")},{"model",r.Str("model")}}:null;}
    sealed class Seat {
      internal Border Card;
      internal Button Remove;
      internal ComboBox Choice;
      internal TextBlock Caption,Note;
      internal CheckBox Developer;
      internal TextBox Scope;
      internal Obj Row {get{return Choice.SelectedItem as Obj;}}
      internal string Id {get{return Row.Str("id");}}
      internal string Side {get{return Row.Str("side");}}
      internal Obj Model {get{return Row.Get("route") as Obj;}}
      internal bool Develop {get{return Side=="codex"&&Developer.IsChecked==true;}}
    }

    internal ControlWindow(){
      using(var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream("ControlWindow.xaml"))Window=(Window)XamlReader.Load(stream);
      loading=true;
      C("Limit").ItemsSource=Enumerable.Range(1,12).ToArray();C("Limit").SelectedItem=4;
      C("Parallel").ItemsSource=Enumerable.Range(1,4).ToArray();C("Parallel").SelectedItem=1;
      C("Retries").ItemsSource=Enumerable.Range(0,4).ToArray();C("Retries").SelectedItem=1;
      foreach(string name in new[]{"Limit","Parallel","Retries"})C(name).SelectionChanged+=(s,e)=>Changed();
      foreach(string name in new[]{"Scope","Sheet","Report","Rounds"})T(name).TextChanged+=(s,e)=>Changed();
      foreach(string name in new[]{"Project","Meeting","TaskGrant","LeadAuto","Independent"}){
        Part<CheckBox>(name).Checked+=(s,e)=>Changed();
        Part<CheckBox>(name).Unchecked+=(s,e)=>Changed();
      }
      B("AddMember").Click+=(s,e)=>Add();
      B("Back").Click+=(s,e)=>{ResetReview();Update();};
      B("Inspect").Click+=(s,e)=>Inspect();
      B("Allow").Click+=async(s,e)=>{var request=GrantRequest();if(request!=null)await Submit(request);};
      B("Revoke").Click+=async(s,e)=>await Revoke();
      B("Reload").Click+=async(s,e)=>{ResetReview();error=null;Watch();await Refresh(true);};
      Consent.Checked+=(s,e)=>Update();
      Consent.Unchecked+=(s,e)=>Update();
      B("PickSheet").Click+=(s,e)=>{
        var dialog=new Microsoft.Win32.OpenFileDialog{CheckFileExists=true,Title="选择 Grok 任务单"};
        if(dialog.ShowDialog(Window)==true)T("Sheet").Text=dialog.FileName;
      };
      B("PickReport").Click+=(s,e)=>{
        using(var dialog=new System.Windows.Forms.FolderBrowserDialog{Description="选择 Grok 回报目录",ShowNewFolderButton=false}){
          if(dialog.ShowDialog()==System.Windows.Forms.DialogResult.OK)T("Report").Text=dialog.SelectedPath;
        }
      };
      Window.Loaded+=async(s,e)=>{Watch();await Refresh(true);};
      Window.Closed+=(s,e)=>closing.Cancel();
      Add();loading=false;Update();
    }
    void Add(){
      if(seats.Count==8||!Editing)return;
      var area=new StackPanel();
      var seat=new Seat{
        Card=new Border{Style=(Style)Window.FindResource("Card"),Child=area},
        Remove=new Button{Style=(Style)Window.FindResource("Mini"),Content="移除"},
        Caption=new TextBlock{Style=(Style)Window.FindResource("Tag")},
        Choice=new ComboBox{DisplayMemberPath="[title]",ItemsSource=options,Margin=new Thickness(0,5,0,0)},
        Note=new TextBlock{Style=(Style)Window.FindResource("Minor"),Margin=new Thickness(0,5,0,0)},
        Developer=new CheckBox{Content="单独授权此 Codex 成员开发并运行测试",Margin=new Thickness(0,6,0,0),FontSize=13},
        Scope=new TextBox{AcceptsReturn=true,MaxLength=600,Height=76,Margin=new Thickness(0,6,0,0),
          ToolTip="写明工作目录、可改文件、获准命令和停止条件，最多 600 字。"}
      };
      var row=new DockPanel();
      DockPanel.SetDock(seat.Remove,Dock.Right);row.Children.Add(seat.Remove);row.Children.Add(seat.Caption);
      area.Children.Add(row);area.Children.Add(seat.Choice);area.Children.Add(seat.Note);
      area.Children.Add(seat.Developer);area.Children.Add(seat.Scope);
      seat.Choice.SelectionChanged+=async(s,e)=>{
        if(loading)return;
        seat.Developer.IsChecked=false;seat.Scope.Clear();Changed();await CheckRoute(seat);
      };
      seat.Remove.Click+=(s,e)=>{
        if(!Editing||seats.Count<=1)return;
        Part<StackPanel>("Seats").Children.Remove(seat.Card);
        seats.Remove(seat);Changed();
      };
      seat.Developer.Checked+=(s,e)=>Changed();
      seat.Developer.Unchecked+=(s,e)=>{seat.Scope.Clear();Changed();};
      seat.Scope.TextChanged+=(s,e)=>Changed();
      seat.Choice.Name="Window"+(++nextSeat);
      seats.Add(seat);Part<StackPanel>("Seats").Children.Add(seat.Card);Changed();
      if(Window.IsLoaded&&!loading){seat.Card.UpdateLayout();seat.Card.BringIntoView();seat.Choice.Focus();}
    }
    async Task CheckRoute(Seat seat){
      var row=seat.Row;
      if(seat.Side!="dsh"||Known(seat.Model))return;
      int start=epoch;
      try{
        var result=await MeetingWindow.Call(new {op="work",side="dsh",action="inspect",id=seat.Id});
        if(start!=epoch||Closed||row!=seat.Row||!seats.Contains(seat))return;
        row["route"]=Route(result.Get("route") as Obj);
        Changed();
      }catch(Exception e){
        if(start==epoch&&!Closed&&row==seat.Row&&seats.Contains(seat)){error=Harness.SafeError(e);Update();}
      }
    }
    internal void Catalog(Obj data){
      loading=true;ResetReview();
      options=Rows(data,"items").Where(o=>!String.IsNullOrEmpty(o.Str("id"))&&o.Str("id")!="@new"&&
        new[]{"codex","dsh","grok"}.Contains(o.Str("side"))).ToArray();
      foreach(var seat in seats){
        var id=seat.Id;var side=seat.Side;
        seat.Choice.ItemsSource=options;
        seat.Choice.SelectedItem=options.FirstOrDefault(o=>o.Str("side")==side&&o.Str("id")==id);
        if(seat.Row==null){seat.Developer.IsChecked=false;seat.Scope.Clear();}
      }
      loading=false;Update();
    }
    void ResetReview(){
      review=null;
      Consent.IsChecked=false;
    }
    void Changed(){
      if(loading)return;
      error=null;ResetReview();Update();
    }
    bool GrokFiles {get{return (On("Project")||On("TaskGrant"))&&seats.Any(s=>s.Side=="grok");}}
    int Rounds {
      get{
        int value;
        return !On("Meeting")?3:Int32.TryParse(T("Rounds").Text,out value)?value:0;
      }
    }
    string Problem(){
      if(!On("Project")&&!On("Meeting")&&!On("TaskGrant"))return "先选择至少一种允许的操作。未授权前不会执行。";
      if(Rounds<1||Rounds>9999)return "请填写 1 至 9999 之间的轮数上限。";
      if(!Valid(Text(T("Scope").Text),1000))return "请明确允许的范围和停止条件，最多 1000 字。";
      if(On("Project")&&seats.Count<3)return "项目至少需要 3 个不同窗口，请添加参与窗口。";
      if(On("Meeting")&&seats.Count<2)return "讨论至少需要 2 个不同窗口。";
      if(seats.Any(s=>s.Row==null))return "请选择每个参与窗口，或移除未使用的位置。";
      if(seats.Select(s=>s.Id).Distinct().Count()!=seats.Count)return "同一原会话不能重复选择。";
      if(seats.Any(s=>s.Side=="dsh"&&!Known(s.Model)))return "等待核对 DSH 窗口的模型。若无法确认，请刷新。";
      if(On("Meeting")&&!seats.Any(s=>s.Side=="dsh"))return "讨论至少需要 1 个 DSH 原会话。";
      if(On("Project")){
        if(!seats.Any(s=>s.Side!="codex"||s.Develop))return "项目至少需要一名可开发的成员。";
        if(seats.Any(s=>s.Develop&&!Valid(Text(s.Scope.Text),600)))return "请为每个获准开发的 Codex 成员填写范围与测试命令，最多 600 字。";
        if((int)C("Parallel").SelectedItem>(int)C("Limit").SelectedItem)return "并行上限不能超过拆单数。";
      }
      if(GrokFiles&&(!PathValid(Text(T("Sheet").Text))||!PathValid(Text(T("Report").Text))))return "请为 Grok 选择任务单和回报目录，填写完整路径。";
      return null;
    }
    Obj Form(){
      var participants=seats.Select(s=>{
        var record=new Obj{{"side",s.Side},{"id",s.Id},{"route",s.Side=="dsh"?Route(s.Model):null}};
        if(On("Project")&&s.Develop)record["development_scope"]=Text(s.Scope.Text);
        return record;
      }).ToArray();
      return new Obj{{"op","control"},{"action","grant"},{"confirmed",true},{"instance",instance},{"revision",revision},
        {"participants",participants},{"scope",Text(T("Scope").Text)},{"project",On("Project")},{"meeting",On("Meeting")},{"task",On("TaskGrant")},
        {"rounds",Rounds},{"limit",On("Project")?C("Limit").SelectedItem:4},{"parallel",On("Project")?C("Parallel").SelectedItem:1},
        {"retries",On("Project")?C("Retries").SelectedItem:1},{"leadAuto",On("Project")&&On("LeadAuto")},{"independent",On("Project")&&On("Independent")},
        {"sheet",GrokFiles?Text(T("Sheet").Text):""},{"report",GrokFiles?Text(T("Report").Text):""}};
    }
    void Inspect(){
      if(!Online||!Editing||Problem()!=null)return;
      review=Form();Consent.IsChecked=false;error=null;
      T("Summary").Text=Describe(review);T("Summary").ScrollToHome();Update();
    }
    internal Obj GrantRequest(){
      if(!Online||policy!=null||review==null||Consent.IsChecked!=true||Problem()!=null)return null;
      return Json.Encode(Form())==Json.Encode(review)?review:null;
    }
    string Describe(Obj grant){
      var text=new StringBuilder();
      if(Has(grant,"project")){
        text.Append("项目协作　最多 ").Append(grant.Get("limit")).Append(" 单，同时最多 ").Append(grant.Get("parallel")).Append(" 单")
          .Append("\n每单初始返工 ").Append(grant.Get("retries")).Append(" 次。")
          .Append(Has(grant,"leadAuto")?"允许协调方自动介入并多次追加，没有累计上限。":"不允许协调方自动追加。")
          .Append(Has(grant,"independent")?"允许挂起后继续无依赖任务。":"按批次顺序推进。").Append("\n");
      }
      if(Has(grant,"meeting"))text.Append("组织讨论　每场最多 ").Append(grant.Get("rounds")).Append(" 轮\n");
      if(Has(grant,"task"))text.Append("派发单项任务　Codex 仅做文字分析\n");
      text.Append("\n范围和停止条件\n").Append(grant.Str("scope")).Append("\n\n允许参与的原会话");
      int n=0;
      foreach(var person in Rows(grant,"participants")){
        n++;
        var row=options.FirstOrDefault(s=>s.Str("id")==person.Str("id")&&s.Str("side")==person.Str("side"));
        text.Append("\n\n").Append(person.Str("ref")??("w"+n)).Append("　").Append(Line(person.Str("title")??row.Str("title")??person.Str("side"))).Append("\n").Append(person.Str("id"));
        if(person.Str("side")=="dsh")text.Append("\n").Append(LiveDesktop.RouteName(person.Get("route") as Obj));
        if(person.Str("side")=="codex"&&Has(grant,"project"))text.Append(person.ContainsKey("development_scope")?
          "\n获准开发和运行测试\n"+person.Str("development_scope"):"\n仅文字协调或复核");
      }
      if(!String.IsNullOrEmpty(grant.Str("sheet")))text.Append("\n\nGrok 任务单\n").Append(grant.Str("sheet")).Append("\n回报目录\n").Append(grant.Str("report"));
      text.Append("\n\n原会话沿用各自权限，范围说明不会隔离文件访问。所有本机 Codex 和 DeepSeek 会话均能查看本授权的内容、进度和派单回报。模型调用会消耗额度。");
      return text.ToString();
    }
    static string State(string state){
      switch(state){
        case "idle":return "空闲";case "running":return "进行中";case "waiting":return "等待接入";
        case "paused":return "已暂停";case "review":return "待你验收";case "accepted":return "已验收";
        case "blocked":return "待核对";case "reported":return "已回报";case "stopped":return "已停止";
        case "cancelled":return "已撤回";case "working":return "执行中";case "queued":return "待领取";
        case "completed":return "已结束";case "late":return "迟到回报";case "stopping":return "等待停止";
        case "failed":case "error":return "失败";case "unknown":return "未确认";default:return state??"暂无";
      }
    }
    static string Clock(object value){
      long ms;
      if(!Int64.TryParse(Convert.ToString(value),out ms)||ms<=0||ms>253402214400000L)return "";
      return new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc).AddMilliseconds(ms).ToLocalTime().ToString("MM-dd HH:mm:ss");
    }
    static string Progress(Obj row,string label){
      string number=Tail(row.Str("id"));
      string summary=Line(row.Str("summary"));
      return label+"　"+State(row.Str("state"))+(number!=""?"  ·  "+number:"")+
        (row.Str("state")=="idle"||summary==""?"":"\n"+summary);
    }
    void Readout(string name,string text){
      var box=T(name);
      if(box.Text==text)return;
      double offset=box.VerticalOffset;
      box.Text=text;box.ScrollToVerticalOffset(offset);
    }
    internal void Render(Obj data){
      if(String.IsNullOrEmpty(data.Str("instance"))||data.Get("revision")==null)
        throw new BridgeException("后台服务版本不匹配，请检查 DSH 插件。");
      var current=data.Get("policy") as Obj;
      if(instance!=data.Str("instance")||!Object.Equals(revision,data.Get("revision"))||current.Str("id")!=policy.Str("id")){
        loading=true;ResetReview();
        foreach(var s in seats){s.Developer.IsChecked=false;s.Scope.Clear();}
        if(instance!=null&&instance!=data.Str("instance"))needCatalog=true;
        if(policy!=null&&current==null)needCatalog=true;
        if(current!=null){T("Summary").Text=Describe(current);T("Summary").ScrollToHome();}
        instance=data.Str("instance");revision=data.Get("revision");policy=current;
        loading=false;
      }
      var rows=new List<string>{Progress(data.Get("project") as Obj,"项目"),Progress(data.Get("meeting") as Obj,"讨论")};
      var tasks=Rows(data,"tasks");
      if(tasks.Length==0)rows.Add("派单　暂无后台任务");
      rows.AddRange(tasks.Select(t=>Progress(t,Line(t.Str("title")??"任务"))));
      Readout("Progress",String.Join("\n",rows));
      var records=Rows(data,"activity").OrderByDescending(x=>Convert.ToInt64(x.Get("time"))).Select(x=>
        Clock(x.Get("time"))+"　"+Line(x.Str("actor"))+"  ·  "+Line(x.Str("action"))+"\n"+Line(x.Str("detail"))).ToArray();
      Readout("Activity",records.Length==0?"暂无操作记录。授权后从这里查看发起会话、操作时间和结果。":String.Join("\n\n",records));
      lastSync=DateTime.Now.ToString("HH:mm:ss");
      connected=true;Update();
    }
    void Update(){
      if(loading||Closed)return;
      bool active=policy!=null;
      bool ready=Online&&!reading;
      Show("EditScroll",Editing);Show("Review",!Editing);
      Show("Inspect",Editing);Show("Back",review!=null);Show("Consent",review!=null);
      Show("Allow",review!=null);Show("Revoke",active);
      Show("ProjectFields",On("Project"));Show("MeetingFields",On("Meeting"));Show("GrokFields",GrokFiles);
      L("Count").Text=seats.Count+" / 8";
      for(int i=0;i<seats.Count;i++){
        var s=seats[i];
        string name="窗口 "+(i+1);
        s.Caption.Text=name;
        AutomationProperties.SetName(s.Choice,name+"的原会话");
        AutomationProperties.SetName(s.Scope,name+"的开发和测试范围");
        AutomationProperties.SetName(s.Remove,"移除"+name);
        AutomationProperties.SetName(s.Developer,"授权"+name+"开发和运行测试");
        s.Remove.Visibility=seats.Count>1?Visibility.Visible:Visibility.Collapsed;
        bool dev=s.Side=="codex"&&On("Project");
        s.Developer.Visibility=dev?Visibility.Visible:Visibility.Collapsed;
        s.Scope.Visibility=dev&&s.Develop?Visibility.Visible:Visibility.Collapsed;
        s.Note.Text=s.Row==null?"请选择已有原会话。":s.Side=="dsh"?Known(s.Model)?LiveDesktop.RouteName(s.Model):"正在核对模型…":
          s.Side=="grok"?"Grok 原对话 · 需保持登记":dev&&s.Develop?"写明工作目录、可改文件、测试命令和停止条件。最多 600 字。":"Codex · 仅文字分析";
        s.Choice.ToolTip=s.Row==null?null:s.Row.Str("title")+"\n"+s.Id;
      }
      B("AddMember").IsEnabled=seats.Count<8;
      B("Reload").IsEnabled=!writing;
      B("Back").IsEnabled=!writing;
      B("Revoke").IsEnabled=Online&&active;
      B("Inspect").IsEnabled=ready&&Editing&&Problem()==null;
      Consent.IsEnabled=Online&&review!=null;
      B("Allow").IsEnabled=GrantRequest()!=null;
      Part<StackPanel>("Editor").IsEnabled=!writing;
      L("ReviewTitle").Text=active?(connected?"生效中的授权":"上次授权记录")+"  ·  "+Tail(policy.Str("id")):"核对后台授权";
      L("ReviewHint").Text="所有本机 Codex 和 DeepSeek 会话均能在此范围内多次操作并查看授权内容和派单回报。关闭本窗口不撤权，撤权或刷新 DSH 后失效。";
      L("Phase").Text=!connected?"未连接":active?"已授权":Editing?"未授权":"待你确认";
      L("Sync").Text=connected?"已同步  "+lastSync:"同步中断";
      L("Hint").Text=writing?"正在提交，请稍候…":error??(!connected?"等待连接 DSH，暂时无法提交。":active?
        "撤权将停止该授权下的项目与讨论并撤回在途派单。已完成的操作不会自动回滚。":
        !Editing?"授权在本次 DSH 服务期间有效。范围和模型变更后需要重新核对。":
        Problem()??"请先核对窗口、用途和范围，再确认授权。");
    }
    object grokRevision;
    async void Watch(){
      if(observing||Closed)return;
      observing=true;
      try{
        await Task.Run(()=>Live.FollowService(new {op="subscribe",owner=Guid.NewGuid().ToString("D")},v=>
          Window.Dispatcher.BeginInvoke(new Action(async()=>{
            if(Closed)return;
            var next=v.Get("grokRevision");
            bool reload=!connected||!Object.Equals(grokRevision,next);
            grokRevision=next;
            await Refresh(reload);
          })),
          ()=>Window.Dispatcher.BeginInvoke(new Action(Disconnect)),closing.Token));
      }catch(Exception){if(!Closed)Disconnect();}
      finally{observing=false;}
    }
    internal void Disconnect(){
      if(Closed)return;
      epoch++;connected=false;needCatalog=true;loading=true;
      ResetReview();
      foreach(var s in seats){s.Developer.IsChecked=false;s.Scope.Clear();}
      loading=false;error="连接中断，仅显示上次记录。重连后请核对最新状态。";Update();
    }
    async Task Refresh(bool catalog=false){
      if(Closed)return;
      needCatalog|=catalog;
      if(reading||writing){dirty=true;return;}
      dirty=false;reading=true;
      int stamp=epoch;
      try{
        var panel=await MeetingWindow.Call(new {op="control",action="panel"});
        if(Closed||stamp!=epoch)return;
        if(!connected)error=null;
        Render(panel);
        if(needCatalog&&Editing){
          needCatalog=false;
          var optionsData=await MeetingWindow.Call(new {op="project",action="options"});
          if(Closed||stamp!=epoch||!Editing)return;
          Catalog(optionsData);
          await Task.WhenAll(seats.Select(CheckRoute).ToArray());
        }
      }catch(Exception e){
        if(!Closed&&stamp==epoch){Disconnect();error=Harness.SafeError(e);}
      }finally{
        reading=false;Update();
        if(dirty&&!Closed&&!writing)Schedule();
      }
    }
    void Schedule(){Window.Dispatcher.BeginInvoke(new Action(async()=>await Refresh()));}
    async Task Submit(Obj request){
      if(!Online)return;
      writing=true;error=null;
      int stamp=++epoch;
      ResetReview();Update();
      try{
        var data=await MeetingWindow.Call(request);
        if(!Closed&&stamp==epoch)Render(data);
      }catch(Exception e){
        if(!Closed&&stamp==epoch)error=Harness.SafeError(e);
      }finally{
        writing=false;
        if(!Closed){Update();Schedule();}
      }
    }
    async Task Revoke(){
      if(policy==null||!Online)return;
      string grant=policy.Str("id"),host=instance;
      if(MessageBox.Show(Window,
        "撤销后台授权 "+Tail(grant)+"？\n\n这会停止本授权下进行中的项目和讨论，并撤回在途派单。已交付到验收阶段的项目保留。原窗口已经执行的操作不会自动回滚，请核对相关会话。",
        "撤销后台授权",MessageBoxButton.YesNo,MessageBoxImage.Warning,MessageBoxResult.No)!=MessageBoxResult.Yes)return;
      if(!Online||instance!=host||grant!=policy.Str("id"))return;
      await Submit(new Obj{{"op","control"},{"action","revoke"},{"instance",instance},{"id",grant},{"confirmed",true}});
    }
 }
}
