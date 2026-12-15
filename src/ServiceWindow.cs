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
 internal sealed class ServiceWindow {
    internal readonly Window Window;
    readonly CancellationTokenSource closing=new CancellationTokenSource();
    static readonly string[] Slots={"Lead","A","B","C","D","E","F","G"};
    int size=3;
    IEnumerable<string> Roles {get{return Slots.Take(size);}}
    int Capacity {get{return Math.Min(Slots.Length,agents.Length);}}
    static readonly string[] Fields={"Goal","Scope","Criteria","Repo"};
    static readonly string[] Sections={"Overview","Tasks","Changes","Events"};
    static readonly string[] Actions={"Pause","Resume","Stop","Accept","Restore"};
    Entry[] projects=new Entry[0];
    Adapter[] agents=new Adapter[0];
    Obj current;
    string selected,configuration,catalogError,error,section="Overview",lastSync;
    bool online,reading,writing,pending,observing,loading,editing,canSetup,reviewing,dialog,missing;
    int generation,diffGeneration;
    bool Closed {get{return closing.IsCancellationRequested;}}
    bool Ready {get{return online&&!Closed&&!writing&&!dialog;}}
    bool Ours {get{return current.Str("source")=="service";}}
    string Phase {get{return current.Str("state");}}
    int Parallel {get{return Convert.ToInt32(C("Parallel").SelectedItem);}}
    T Part<T>(string key) where T:FrameworkElement{return (T)Window.FindName(key);}
    TextBox T(string key){return Part<TextBox>(key);}
    TextBlock L(string key){return Part<TextBlock>(key);}
    ComboBox C(string key){return Part<ComboBox>(key);}
    Button B(string key){return Part<Button>(key);}
    CheckBox Consent {get{return Part<CheckBox>("Consent");}}
    ListBox Index {get{return Part<ListBox>("Projects");}}
    Adapter Pick(string name){return C(name).SelectedItem as Adapter;}
    string Field(string name){return T(name).Text.Replace("\r\n","\n").Replace('\r','\n').Trim();}
    void Show(string key,bool yes){Part<FrameworkElement>(key).Visibility=yes?Visibility.Visible:Visibility.Collapsed;}
    static Obj[] Rows(Obj data,string key){return ((data.Get(key) as IEnumerable)??new object[0]).OfType<Obj>().ToArray();}
    static bool Has(Obj data,string key){return Object.Equals(data.Get(key),true);}
    static string Line(string value){return Regex.Replace(value??"",@"\s+"," ").Trim();}
    static string Tail(string id){return String.IsNullOrEmpty(id)?"":id.Substring(Math.Max(0,id.Length-6));}
    static string Source(string source){return source=="service"?"独立项目":"DSH · 原会话";}
    static string Clock(object value){
      long ms;
      if(!Int64.TryParse(Convert.ToString(value),out ms)||ms<=0||ms>253402214400000L)return "";
      return new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc).AddMilliseconds(ms).ToLocalTime().ToString("yyyy-MM-dd HH:mm");
    }
    static string State(string state){
      switch(state){
        case "running":return "进行中";case "waiting":return "等待接入";case "paused":return "已暂停";
        case "blocked":return "受阻";case "interrupted":return "已中断";case "review":return "待验收";
        case "stopped":return "已停止";case "accepted":return "已验收";default:return state??"未确认";
      }
    }
    sealed class Entry {
      public string Id {get;private set;}
      public string Goal {get;private set;}
      public string Stage {get;private set;}
      public string Stamp {get;private set;}
      public string Source {get;private set;}
      internal Entry(Obj row){
        Id=row.Str("id");Goal=Line(row.Str("goal"));Stage=State(row.Str("state"));
        Stamp=Clock(row.Get("updated"))+"  ·  "+Tail(Id);Source=ServiceWindow.Source(row.Str("source"));
      }
      internal bool Matches(string query){
        return (Goal+" "+Source+" "+Stage+" "+Id).IndexOf(query,StringComparison.OrdinalIgnoreCase)>=0;
      }
    }
    sealed class Adapter {
      internal readonly string Id,Details;
      internal readonly bool Develop;
      public string Label {get;private set;}
      internal Adapter(Obj row){
        Id=row.Str("id");Develop=Has(row,"develop");
        Label=Line(row.Str("title")??Id)+" · "+(Develop?"可执行":"只读");
        Details=Label+"\n"+Id+"  "+Line(row.Str("type"));
      }
    }
    internal ServiceWindow(){
      using(var s=Assembly.GetExecutingAssembly().GetManifestResourceStream("ServiceWindow.xaml"))Window=(Window)XamlReader.Load(s);
      foreach(var name in Slots){
        var label=name=="Lead"?"协调方":"成员 "+name;
        var panel=new StackPanel{Margin=new Thickness(4,0,4,0)};
        var box=new ComboBox{Name=name,DisplayMemberPath="Label"};
        AutomationProperties.SetName(box,label+"适配器");
        Window.RegisterName(name,box);
        panel.Children.Add(new TextBlock{Text=label,Style=(Style)Window.FindResource("Tag")});
        panel.Children.Add(box);Part<Panel>("Roster").Children.Add(panel);
        box.SelectionChanged+=(s,e)=>Changed();
      }
      B("AddMember").Click+=(s,e)=>Resize(size+1);
      B("RemoveMember").Click+=(s,e)=>Resize(size-1);
      C("Parallel").ItemsSource=new[]{1};C("Parallel").SelectedIndex=0;
      C("Parallel").SelectionChanged+=(s,e)=>Changed();
      foreach(var name in Fields)T(name).TextChanged+=(s,e)=>Changed();
      Consent.Checked+=(s,e)=>Update();Consent.Unchecked+=(s,e)=>Update();
      T("Search").TextChanged+=(s,e)=>Filter();
      Index.SelectionChanged+=async(s,e)=>{
        var entry=Index.SelectedItem as Entry;
        if(loading||writing||entry==null||entry.Id==selected)return;
        Select(entry.Id);
        if(Window.IsLoaded)await Refresh();
      };
      B("New").Click+=(s,e)=>{if(!writing){Select(null);T("Goal").Focus();}};
      B("PickRepo").Click+=(s,e)=>{
        using(var browser=new System.Windows.Forms.FolderBrowserDialog{Description="选择干净的 Git 仓库根目录",ShowNewFolderButton=false}){
          if(browser.ShowDialog()==System.Windows.Forms.DialogResult.OK)T("Repo").Text=browser.SelectedPath;
        }
      };
      foreach(var key in Sections)B(key).Click+=(s,e)=>{section=((Button)s).Name;Report(true);};
      C("Task").SelectionChanged+=(s,e)=>{if(!loading){ClearDiff();Report(true);}};
      B("ReadDiff").Click+=async(s,e)=>await ReadDiff();
      B("Reload").Click+=async(s,e)=>{error=null;Consent.IsChecked=false;await Refresh();};
      B("StartService").Click+=async(s,e)=>await Boot();
      B("Setup").Click+=async(s,e)=>{
        if(Ready&&canSetup&&Confirm("配置本机 Codex","创建协调方、成员 A 和成员 B 三个 Codex CLI 角色？\n\n仅创建独立服务的适配器配置，不修改 Codex 配置，不启动项目。")&&Ready&&canSetup)
          await Write(new Obj{{"action","setup"},{"confirmed",true}});
      };
      B("Shutdown").Click+=async(s,e)=>{
        if(Ready&&Confirm("停止独立服务","停止本机独立服务？项目档案仍保留。有项目正在执行时服务会拒绝停止。\n\n如果只想离开此页面，请直接关闭窗口。")&&Ready)
          await Write(new Obj{{"action","shutdown"},{"confirmed",true}});
      };
      B("Start").Click+=async(s,e)=>{var request=StartRequest();if(request!=null)await Write(request);};
      foreach(var name in Actions)B(name).Click+=async(s,e)=>await Act(((Button)s).Name.ToLowerInvariant());
      Window.Loaded+=async(s,e)=>await Refresh();
      Window.Closed+=(s,e)=>closing.Cancel();
      Update();
    }
    void Changed(){
      if(loading)return;
      Consent.IsChecked=false;error=null;Update();
    }
    void Resize(int next){
      if(!editing||writing||next<3||next>size&&next>Capacity)return;
      loading=true;
      if(next<size)C(Slots[next]).SelectedIndex=-1;
      size=next;
      loading=false;Changed();
    }
    void FitTeam(){
      int workers=Roles.Skip(1).Select(Pick).Where(a=>a!=null&&a.Develop&&a!=Pick("Lead")).Distinct().Count();
      int maximum=Field("Repo")==""?1:Math.Max(1,Math.Min(4,workers));
      if(C("Parallel").Items.Count!=maximum){
        var chosen=Math.Max(1,Math.Min(Parallel,maximum));
        loading=true;
        C("Parallel").ItemsSource=Enumerable.Range(1,maximum).ToArray();
        C("Parallel").SelectedItem=chosen;
        loading=false;
      }
      C("Parallel").IsEnabled=maximum>1;
      C("Parallel").ToolTip=Field("Repo")==""?"纯文字项目固定为 1 单。选择 Git 仓库后可并行。":"最多 4 单，不能超过可执行成员数。";
      B("AddMember").IsEnabled=size<Capacity;
      B("RemoveMember").IsEnabled=size>3;
      L("TeamSize").Text="协调方 1 人  ·  成员 "+(size-1)+" / 7  ·  可执行 "+workers+" 人";
      for(int i=0;i<Slots.Length;i++)Part<Panel>("Roster").Children[i].Visibility=i<size?Visibility.Visible:Visibility.Collapsed;
    }
    void Filter(){
      var query=Field("Search");
      Show("SearchHint",T("Search").Text.Length==0);
      var rows=projects.Where(p=>p.Matches(query)).ToArray();
      loading=true;
      Index.ItemsSource=rows;
      Index.SelectedItem=rows.FirstOrDefault(p=>p.Id==selected);
      loading=false;
      L("Count").Text=query.Length>0?rows.Length+" / "+projects.Length:projects.Length+" 项";
      L("Empty").Text=projects.Length==0?(online?"暂无项目":"暂未读取档案"):"没有匹配的项目";
      Show("Empty",rows.Length==0);
    }
    void Select(string id){
      generation++;editing=id==null;selected=id;current=null;section="Overview";error=null;missing=false;
      ClearDiff();Consent.IsChecked=false;Filter();Update();
    }
    // A delivery may change the archive while the user is composing. Only
    // recreate the roster if the trusted configuration actually changed.
    internal void Catalog(Obj data){
      online=true;lastSync=DateTime.Now.ToString("HH:mm:ss");
      catalogError=data.Str("errorHint");
      var incoming=data.Str("configRevision");
      if(configuration!=incoming||incoming==null){
        loading=true;
        configuration=incoming;
        agents=Rows(data,"adapters").Where(a=>!String.IsNullOrEmpty(a.Str("id"))).Select(a=>new Adapter(a)).ToArray();
        foreach(string key in Slots){
          var prior=Pick(key);
          C(key).ItemsSource=agents;
          C(key).SelectedItem=prior==null?null:agents.FirstOrDefault(a=>a.Id==prior.Id&&a.Details==prior.Details);
        }
        Consent.IsChecked=false;loading=false;
      }
      canSetup=agents.Length==0&&Has(data,"canSetup");
      T("ConfigPath").Text=data.Str("configPath")??"";
      projects=Rows(data,"projects").Where(p=>!String.IsNullOrEmpty(p.Str("id"))).Select(p=>new Entry(p)).ToArray();
      if(!editing&&selected==null){
        if(projects.Length==0)editing=true;
        else selected=projects[0].Id;
      }
      Filter();Update();
    }
    internal void Render(Obj project){
      if(editing||selected==null||project.Str("id")!=selected||project.Get("revision")==null)return;
      if(current!=null&&Convert.ToInt64(project.Get("revision"))<Convert.ToInt64(current.Get("revision")))return;
      bool changed=!Object.Equals(current.Get("revision"),project.Get("revision"))||Phase!=project.Str("state");
      bool first=current==null;
      current=project;
      if(changed){Consent.IsChecked=false;ClearDiff();}
      L("Title").Text=Line(current.Str("goal"));L("Title").ToolTip=L("Title").Text;
      L("State").Text=State(Phase);
      var items=Rows(current,"items");
      L("Meta").Text=Source(current.Str("source"))+"   ·   "+Tail(selected)+"   ·   已通过 "+
        items.Count(i=>i.Str("state")=="复核通过")+"/"+items.Length+"   ·   版本 "+current.Get("revision");
      L("Note").Text=Line(current.Str("note"));L("Note").ToolTip=L("Note").Text;
      int i0=Math.Max(0,C("Task").SelectedIndex);
      loading=true;
      C("Task").ItemsSource=items.Select((item,i)=>(i+1)+"  ·  "+item.Str("state")+"   "+Line(item.Str("title"))).ToArray();
      C("Task").SelectedIndex=items.Length>0?Math.Min(i0,items.Length-1):-1;
      loading=false;
      Report(first);Update();
    }
    string Problem(){
      if(!String.IsNullOrWhiteSpace(catalogError))return catalogError;
      if(agents.Length<3||String.IsNullOrEmpty(configuration))return "请先配置三个可信的智能体角色，再点刷新。";
      if(size>Capacity)return "当前名册不足，请补充适配器或移除末位成员。";
      if(Roles.Any(k=>Pick(k)==null))return "请选择协调方和各成员。";
      if(Roles.Select(k=>Pick(k).Id).Distinct().Count()!=size)return "请给协调方和所有成员选择不同的适配器。";
      if(Field("Repo")==""&&Parallel!=1)return "纯文字项目只能选择 1 单。";
      if(Parallel<1||Parallel>4||Parallel>Roles.Skip(1).Count(k=>Pick(k).Develop))return "请至少选择一名可执行的成员，协调方不计入执行人数。";
      if(new[]{"Goal","Scope","Criteria"}.Any(k=>Field(k)==""||Regex.IsMatch(Field(k),@"[\x00-\x08\x0b-\x1f]")))
        return "请填写项目目标、允许的范围与停止条件，以及验收标准。";
      if(Field("Repo")!=""&&!Regex.IsMatch(Field("Repo"),@"\A[A-Za-z]:[\\/][^\x00-\x1f]*\z"))
        return "请输入 Git 仓库根目录的本机绝对路径，或留空仅处理文字。";
      return null;
    }
    internal Obj StartRequest(){
      if(!Ready||!editing||Consent.IsChecked!=true||Problem()!=null)return null;
      return new Obj{{"action","start"},{"confirmed",true},{"configRevision",configuration},
        {"members",Roles.ToDictionary(k=>k.ToLowerInvariant(),k=>Pick(k).Id)},{"goal",Field("Goal")},{"scope",Field("Scope")},
        {"criteria",Field("Criteria")},{"repo",Field("Repo")},{"parallel",Parallel}};
    }
    bool Allowed(string action){
      if(!Ours||editing||current.Str("id")!=selected||current.Get("revision")==null)return false;
      switch(action){
        case "pause":return Phase=="running";
        case "resume":return Phase=="paused";
        case "restore":return Phase=="interrupted";
        case "accept":return Phase=="review";
        case "stop":return new[]{"running","paused","interrupted","blocked","review"}.Contains(Phase);
        default:return false;
      }
    }
    internal Obj ActionRequest(string action){
      if(!Ready||!Allowed(action))return null;
      if((action=="restore"||action=="accept")&&Consent.IsChecked!=true)return null;
      var body=new Obj{{"action",action},{"id",selected},{"revision",current.Get("revision")},{"confirmed",true}};
      if(action=="restore"){
        if(String.IsNullOrEmpty(configuration)||!String.IsNullOrWhiteSpace(catalogError)||agents.Length<3)return null;
        body["configRevision"]=configuration;
      }
      return body;
    }
    bool Confirm(string title,string text){
      dialog=true;
      try{return MessageBox.Show(Window,text,title,MessageBoxButton.YesNo,MessageBoxImage.Warning,MessageBoxResult.No)==MessageBoxResult.Yes;}
      finally{dialog=false;Update();}
    }
    async Task Act(string action){
      var request=ActionRequest(action);
      if(request==null)return;
      var number=Tail(selected);
      if(action=="stop"&&!Confirm("停止项目","停止项目 "+number+" 的后续工作？\n已完成的操作和 Git 工作区会保留。请核对在途任务。"))return;
      if(action=="accept"&&!Confirm("人工验收","确认已核对项目 "+number+" 的结果、测试和代码变更？\n验收后将结束项目，不自动合并分支。"))return;
      if(action=="restore"&&!Confirm("核对并恢复","恢复项目 "+number+"？\n\n保留已通过项，按原成员、范围和配置接续未完成项。若中断前已执行但未回报，可能重复执行并消耗额度。请先核对原记录和实际变更。"))return;
      if(Json.Encode(request)==Json.Encode(ActionRequest(action)))await Write(request);
    }
    string Overview(){
      var sb=new StringBuilder();
      sb.Append("项目目标\n").Append(current.Str("goal")).Append("\n\n项目编号\n").Append(selected)
        .Append("\n\n范围与停止条件\n").Append(current.Str("scope"))
        .Append("\n\n验收标准\n").Append(current.Str("criteria")).Append("\n\n参与成员");
      var members=current.Get("members") as Obj;
      if(members!=null)foreach(var pair in members.OrderBy(m=>m.Key=="lead"?"":m.Key)){
        var row=pair.Value as Obj;
        sb.Append("\n").Append(pair.Key=="lead"?"协调方":"成员 "+pair.Key.ToUpperInvariant()).Append("　")
          .Append(Line(row.Str("title"))).Append("　").Append(row.Str("id"));
      }
      if(Ours||!String.IsNullOrEmpty(current.Str("repo")))sb.Append("\n\n工作方式\n").Append(String.IsNullOrWhiteSpace(current.Str("repo"))?"仅处理文字":"每项任务独立工作区\n"+current.Str("repo"));
      var inFlight=Rows(current,Phase=="interrupted"?"interruptedSteps":"active");
      if(inFlight.Length>0){
        sb.Append(Phase=="interrupted"?"\n\n中断前在途任务，请逐单核对":"\n\n正在处理");
        foreach(var step in inFlight){
          var kind=step.Str("kind");
          string title=kind=="plan"?"拆单":kind=="implement"?"开发":kind=="review"?"复核":kind=="summary"?"汇总":kind=="intervene"?"协调":kind;
          var role=step.Str("role")??"";
          sb.Append("\n").Append(role=="lead"?"协调方":"成员 "+role.ToUpperInvariant()).Append("　").Append(title);
          if(Convert.ToInt32(step.Get("index"))>0)sb.Append("　·　第 ").Append(step.Get("index")).Append(" 项");
          sb.Append("\n").Append(step.Str("task_id"));
        }
      }
      if(!String.IsNullOrEmpty(current.Str("note")))sb.Append("\n\n最近进度\n").Append(current.Str("note"));
      if(!String.IsNullOrEmpty(current.Str("summary")))sb.Append("\n\n交付总结\n").Append(current.Str("summary"));
      return sb.ToString();
    }
    Obj SelectedTask {
      get{int i=C("Task").SelectedIndex;return i<0?null:Rows(current,"items").ElementAtOrDefault(i);}
    }
    static string Job(Obj item){
      if(item==null)return "暂无任务。拆单完成后可在这里逐项查看执行回报和复核意见。";
      var sb=new StringBuilder();
      sb.Append(item.Str("title")).Append("　·　").Append(item.Str("state")).Append("\n执行　").Append((item.Str("owner")??"").ToUpperInvariant())
        .Append("　　复核　").Append((item.Str("reviewer")??"").ToUpperInvariant()).Append("　　执行次数　").Append(item.Get("attempt"))
        .Append("\n\n任务要求\n").Append(item.Str("task"));
      var space=item.Get("space") as Obj;
      if(space!=null)sb.Append("\n\n工作区\n").Append(space.Str("path")).Append("\n分支　").Append(space.Str("branch")).Append("\n基线　").Append(space.Str("base"));
      foreach(var prior in Rows(item,"history"))sb.Append("\n\n第 ").Append(prior.Get("attempt")).Append(" 次执行\n").Append(prior.Str("report")).Append("\n复核意见\n").Append(prior.Str("review"));
      return sb.Append("\n\n本次回报\n").Append(item.Str("report")).Append("\n\n复核意见\n").Append(item.Str("review")).ToString();
    }
    void Report(bool reset){
      if(current==null)return;
      bool diff=section=="Changes";
      foreach(var name in Sections)B(name).Tag=name==section?"active":null;
      Show("TaskRow",diff||section=="Tasks");Show("ReadDiff",diff);
      Show("Diff",diff);Show("DiffHint",diff);Show("Report",!diff);
      if(diff){
        if(T("Diff").Text.Length==0&&!reviewing)L("DiffHint").Text=SelectedTask.Get("space")==null?
          "此任务暂无 Git 工作区。":"选择任务后点“读取变更”，查看相对起始提交的文件和代码变动。";
      }else{
        var events=Rows(current,"events");
        string text=section=="Overview"?Overview():section=="Tasks"?Job(SelectedTask):events.Length==0?"暂无事件。":
          String.Join("\n\n",events.Reverse().Select(r=>Clock(r.Get("time"))+"　"+r.Str("text")+
            (String.IsNullOrEmpty(r.Str("task_id"))?"":"\n任务编号　"+r.Str("task_id"))));
        var box=T("Report");
        double offset=box.VerticalOffset;
        if(box.Text!=text)box.Text=text;
        box.ScrollToVerticalOffset(reset?0:offset);
      }
      Update();
    }
    void ClearDiff(){
      diffGeneration++;reviewing=false;
      T("Diff").Clear();L("DiffHint").Text="";
    }
    internal Obj DiffRequest(){
      if(!Ready||reviewing||section!="Changes"||SelectedTask.Get("space")==null)return null;
      return new Obj{{"action","diff"},{"id",selected},{"index",C("Task").SelectedIndex+1}};
    }
    internal void RenderDiff(Obj data){
      var files=Rows(data,"files");
      var content=new StringBuilder();
      var space=SelectedTask.Get("space") as Obj;
      content.AppendLine(space.Str("path")).AppendLine(space.Str("branch")).AppendLine(space.Str("base")).AppendLine();
      foreach(var f in files)content.Append(f.Str("status")).Append("   ").AppendLine(f.Str("path"));
      content.AppendLine().Append(data.Str("diff"));
      T("Diff").Text=content.ToString();T("Diff").ScrollToHome();
      L("DiffHint").Text=DateTime.Now.ToString("HH:mm:ss")+"  ·  "+files.Length+" 个文件　"+
        (Has(data,"truncated")?"内容已截断。请在该任务工作区核对完整变更。":"显示读取时的变更。文件更新后请重新读取。");
    }
    async Task ReadDiff(){
      var body=DiffRequest();
      if(body==null)return;
      ClearDiff();int ticket=diffGeneration;
      reviewing=true;L("DiffHint").Text="正在读取文件和代码变更…";Update();
      try{
        var result=await Call(body);
        if(!Closed&&ticket==diffGeneration)RenderDiff(result);
      }catch(Exception e){if(!Closed&&ticket==diffGeneration)L("DiffHint").Text=Explain(e);}
      finally{if(!Closed&&ticket==diffGeneration){reviewing=false;Update();}}
    }
    string Hint(){
      if(writing)return "正在提交，请稍候…";
      if(!String.IsNullOrEmpty(error))return error;
      if(!online)return "服务未连接。启动服务后可查阅档案、创建和管理独立项目。";
      if(editing)return Problem()??"仅限本次项目。修改目标、成员、目录或其他设置后需重新确认。";
      if(current==null)return "正在读取项目档案…";
      if(!Ours)return "原会话项目在这里只读。请回到工作台的“项目协作”核对恢复和验收选项。";
      if(Phase=="interrupted")return catalogError??(agents.Length<3?"请先恢复原智能体配置并点刷新，再核对项目。":
        "请先核对任务回报和实际变更。恢复会重新派发未完成项，可能重复执行。");
      if(Phase=="review")return "请核对任务回报、测试和实际变更。验收后不会自动合并分支。";
      if(Phase=="running"||Phase=="paused")return "暂停只影响后续派单。已经发出的任务可能继续执行。";
      if(Phase=="blocked")return "项目受阻，请核对任务与回报。停止后，已完成的改动会保留。";
      return "项目记录已保留，选择任务可逐项查阅回报。";
    }
    void Update(){
      if(loading||Closed)return;
      bool idle=!online&&!reading&&!writing;
      L("Connection").Text=online?"在线  ·  "+lastSync:idle?"未连接":"连接中";
      Show("StartService",idle);Show("Shutdown",online);
      B("Reload").IsEnabled=!writing&&!reading;B("Shutdown").IsEnabled=Ready;
      Index.IsEnabled=online&&!writing;B("New").IsEnabled=!editing&&!writing;
      B("New").Content=!editing&&(size>3||Roles.Any(k=>Pick(k)!=null)||Fields.Any(k=>Field(k)!=""))?"继续编辑草稿":"＋ 新建独立项目";
      Show("EditorScroll",editing);Show("Details",current!=null);Show("Idle",!editing&&current==null);
      L("IdleTitle").Text=idle?"尚未连接独立服务":missing?"未能读取这份档案":online?"正在读取项目档案":"正在连接独立服务";
      L("IdleHint").Text=idle?"点右上角“启动独立服务”获取项目记录。无需启动 DSH。":missing?"可选择其他项目，或点刷新重新核对。":"";
      Part<StackPanel>("Editor").IsEnabled=!writing;
      Show("Setup",canSetup&&online);B("Setup").IsEnabled=Ready;
      L("AdapterHint").Text=catalogError??(agents.Length==0?"尚未配置智能体。可在下方路径配置适配器，保存后点刷新。":
        "可选 "+agents.Length+" 个适配器。协调方拆单，2 至 7 名成员分工并交叉复核。纯文字项目限 1 单，选择 Git 仓库后可并行最多 4 单。");
      FitTeam();
      foreach(var key in Roles)C(key).ToolTip=Pick(key)==null?null:Pick(key).Details;
      L("RepoHint").Text=Field("Repo")==""?"留空仅允许处理文字。智能体在独立空目录运行，未获项目文件访问权限。":
        "请选择有提交且干净的仓库。各任务从同一基线独立开发，不自动合并。请勿安排依赖其他任务改动的工作。";
      bool restore=Allowed("restore"),accept=Allowed("accept");
      Show("Consent",editing||restore||accept);
      Consent.IsEnabled=Ready&&(editing?Problem()==null:accept||restore&&String.IsNullOrEmpty(catalogError)&&agents.Length>=3);
      L("ConsentText").Text=editing?(Field("Repo")==""?"授权所选智能体仅处理文字":"授权所选智能体在独立工作区执行项目")+"，最多 12 单，每单可返工一次":restore?
        "我已核对在途任务，允许按原范围重新派发未完成项":"我已核对交付物和复核记录，同意验收";
      Show("Start",editing);B("Start").IsEnabled=StartRequest()!=null;
      foreach(var key in Actions){
        string action=key.ToLowerInvariant();Show(key,Allowed(action));B(key).IsEnabled=ActionRequest(action)!=null;
      }
      B("Changes").IsEnabled=!String.IsNullOrEmpty(current.Str("repo"));
      B("ReadDiff").IsEnabled=DiffRequest()!=null;
      L("Hint").Text=Hint();L("Hint").ToolTip=L("Hint").Text;
    }
    static string Explain(Exception e){
      return e is BridgeException?e.Message:"无法读取本机独立服务。请检查服务状态和本机访问权限。";
    }
    void Dispatch(Action a){
      if(!Closed&&!Window.Dispatcher.HasShutdownStarted)Window.Dispatcher.BeginInvoke(a);
    }
    async void Watch(){
      if(observing||Closed||!Window.IsLoaded)return;
      observing=true;
      try{
        await Task.Run(()=>ServiceLink.Follow(v=>Dispatch(async()=>await Refresh()),()=>Dispatch(Disconnect),closing.Token));
      }catch(Exception e){if(!Closed){Disconnect();error=Explain(e);Update();}}
      finally{observing=false;}
    }
    internal void Disconnect(){
      if(Closed)return;
      generation++;online=false;canSetup=false;Consent.IsChecked=false;ClearDiff();
      error="独立服务已断开，仅保留上次读取的内容。请重连并核对原项目，操作不会自动重发。";Update();
    }
    Task<Obj> Call(object body){return Task.Run(()=>ServiceLink.Request(body),closing.Token);}
    async Task Refresh(){
      if(Closed)return;
      if(reading||writing){pending=true;return;}
      int stamp=generation;bool listed=false;
      reading=true;pending=false;Update();
      try{
        var data=await Call(new {action="list"});
        if(Closed||stamp!=generation)return;
        if(!online||missing)error=null;
        Catalog(data);Watch();listed=true;missing=false;
        if(!editing&&selected!=null){
          var result=await Call(new {action="get",id=selected});
          if(Closed||stamp!=generation)return;
          var snapshot=result.Get("project") as Obj;
          if(snapshot.Str("id")!=selected)throw new BridgeException("档案编号不匹配，请刷新。");
          Render(snapshot);
        }
      }catch(Exception e){
        if(!Closed&&stamp==generation){
          if(listed){
            // A damaged record must not lock the user out of the other archives.
            missing=true;current=null;Consent.IsChecked=false;ClearDiff();
          }else Disconnect();
          error=Explain(e);
        }
      }finally{
        reading=false;Update();
        if(pending&&!Closed&&!writing)Dispatch(async()=>await Refresh());
      }
    }
    async Task Boot(){
      if(writing||online||Closed)return;
      writing=true;generation++;error=null;Update();
      try{await Task.Run(()=>ServiceLink.Start(),closing.Token);}
      catch(Exception e){if(!Closed)error=Explain(e);}
      finally{writing=false;Update();}
      if(!Closed&&error==null)await Refresh();
    }
    async Task Write(Obj body){
      if(!Ready)return;
      string action=body.Str("action");
      int stamp=++generation;
      writing=true;error=null;Consent.IsChecked=false;Update();
      try{
        var data=await Call(body);
        if(Closed||generation!=stamp)return;
        if(action=="shutdown"){Disconnect();error="独立服务已停止。";return;}
        if(action=="setup")return;
        var snapshot=data.Get("project") as Obj;
        if(String.IsNullOrEmpty(snapshot.Str("id")))throw new BridgeException("未收到项目编号。");
        if(action=="start"){
          loading=true;
          foreach(var key in Slots)C(key).SelectedIndex=-1;
          size=3;
          foreach(var key in Fields)T(key).Clear();
          C("Parallel").SelectedIndex=0;T("Search").Clear();loading=false;
          Select(snapshot.Str("id"));
        }
        Render(snapshot);
      }catch(Exception e){
        if(!Closed&&stamp==generation)error=Explain(e)+" 请核对项目记录，操作不会自动重发。";
      }finally{
        writing=false;Update();
        if(!Closed&&(action!="shutdown"||online))Dispatch(async()=>await Refresh());
      }
    }
 }
}
