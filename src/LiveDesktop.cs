using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Obj=System.Collections.Generic.Dictionary<string,object>;

namespace AgentDesk
{
    public sealed class WindowRow
    {
        public string Id {get;set;}
        public bool Offline {get;set;}
        public string Title {get;set;}
        public string AccessibleName {get{return Title+" · "+Caption;}}
        public string Caption {get;set;}
        public string Detail {get;set;}
        public string Project {get;set;}
        public Obj Route {get;set;}
    }

    internal sealed class LiveDesktop
    {
        public readonly Window Window;
        readonly System.Threading.CancellationTokenSource closing=new System.Threading.CancellationTokenSource();
        bool following,pendingRefresh;
        readonly Dictionary<string,string> drafts=new Dictionary<string,string>();
        readonly Dictionary<string,string> targets=new Dictionary<string,string>();
        readonly ListBox list;
        readonly TextBox draft, search;
        readonly ScrollViewer log;
        readonly StackPanel lines;
        List<WindowRow> rows=new List<WindowRow>();
        readonly bool pinned;
        Obj expected,actual;
        bool currentRelease,routeChanged;
        string job="",role="";
        string side="dsh",id="",last="",lastList="",shared="";
        string grokNoticeTicket;
        int generation;
        bool changing,connected,busy,choosing,polling,blocked,sending,closed;
        DateTime nextList=DateTime.MinValue;
        Desktop independent;
        MeetingWindow meeting;
        ProjectWindow projects;
        ControlWindow backend;
        ServiceWindow service;
        bool supportsControl;
        bool supportsProjects;
        bool supportsTasks,supportsStandby;
        readonly Dictionary<string,Window> taskWindows=new Dictionary<string,Window>();
        string Name { get { return side=="dsh"?"DSH":side=="grok"?"Grok":"Codex"; } }
        string Key { get { return side+"|"+id; } }
        static Brush Ink(string c){return (Brush)new BrushConverter().ConvertFromString(c);}
        T Part<T>(string key) where T : FrameworkElement {return (T)Window.FindName(key);}
        TextBlock Label(string key){return Part<TextBlock>(key);}
        Button Btn(string key){return Part<Button>(key);}
        void Show(string key,bool visible){Part<FrameworkElement>(key).Visibility=visible?Visibility.Visible:Visibility.Collapsed;}
        static bool Yes(Obj o,string name){return Object.Equals(o.Get(name),true);}
        static IEnumerable<Obj> Items(Obj o,string field){return ((o.Get(field) as IEnumerable)??new object[0]).OfType<Obj>();}

        internal static string RouteName(Obj value){
            return value==null?"选中会话后读取模型":value.Str("provider")+"   /   "+value.Str("model");
        }
        public LiveDesktop(string fixedSide=null,string fixedId=null,Obj route=null,string name="",string task="")
        {
            pinned=!String.IsNullOrEmpty(fixedId);
            if(!pinned&&fixedSide=="grok")side="grok";
            if(pinned){side=fixedSide;id=fixedId;job=name;role=task;expected=route;}
            var resources=Assembly.GetExecutingAssembly();
            using(var s=resources.GetManifestResourceStream("LiveWindow.xaml")) Window=(Window)XamlReader.Load(s);
            using(var s=resources.GetManifestResourceStream("bridge.png"))
                Window.Icon=Part<Image>("Mark").Source=BitmapFrame.Create(s,BitmapCreateOptions.None,BitmapCacheOption.OnLoad);
            list=Part<ListBox>("Targets"); draft=Part<TextBox>("Draft"); search=Part<TextBox>("Search");
            log=Part<ScrollViewer>("Log"); lines=Part<StackPanel>("Lines");
            if(pinned){
                Show("Rail",false);
                ((Grid)Window.Content).ColumnDefinitions[0].Width=new GridLength(0);
                Window.MinWidth=480;Window.Width=650;Window.MinHeight=480;Window.Height=680;
                Window.Title="独立工作窗口 · "+(job!=""?job:Name);
            }
            Btn("NewWork").Click+=(s,e)=>Configure(true);
            Btn("Configure").Click+=(s,e)=>Configure(false);
            Btn("Detach").Click+=(s,e)=>OpenWork(side,id,actual,"","");
            Btn("DshSide").Click+=(s,e)=>Switch("dsh");
            Btn("CodexSide").Click+=(s,e)=>Switch("codex");
            Btn("GrokSide").Click+=(s,e)=>Switch("grok");
            Btn("PairGrok").Click+=(s,e)=>PairMenu(Btn("PairGrok"));
            Btn("GrokJoin").Click+=(s,e)=>PairMenu(Btn("GrokJoin"));
            Btn("NewGrok").Click+=async(s,e)=>{
                Btn("NewGrok").IsEnabled=false;
                try {
                    var r=await Task.Run(()=>Live.Request(new {op="new",side="grok"}));
                    if(side=="grok") { nextList=DateTime.MinValue;Choose(r.Str("id"),false); }
                }catch(Exception ex){Notice(Harness.SafeError(ex));}
                finally{Btn("NewGrok").IsEnabled=true;}
            };
            Btn("Tasks").Click+=(s,e)=>{
                if(!supportsTasks){Notice("任务结束后请完全退出并重启 DSH，载入任务服务。");return;}
                var row=rows.FirstOrDefault(r=>r.Id==id);
                if(row==null){Notice("请先在左侧选中一个接单窗口。");return;}
                if(side=="grok"&&!id.StartsWith("desktop-",StringComparison.Ordinal)){
                    Notice("请先在 Grok 原对话用 grok_mail 登记或启动自建桥，再选择已登记的窗口。");return;
                }
                string key=Key;
                Window active;
                if(!taskWindows.TryGetValue(key,out active)){
                    active=new TaskWindow(side,id,row.Title,actual??row.Route).Window;
                    active.Owner=Window;
                    taskWindows[key]=active;
                    active.Closed+=(a,b)=>taskWindows.Remove(key);
                    active.Show();
                }else {active.WindowState=WindowState.Normal;active.Activate();}
            };
            Btn("ServiceDesk").Click+=(s,e)=>{
                if(service==null){
                    service=new ServiceWindow();service.Window.Owner=Window;
                    service.Window.Closed+=(a,b)=>service=null;
                    service.Window.Show();
                }else {service.Window.WindowState=WindowState.Normal;service.Window.Activate();}
            };
            Btn("Backend").Click+=(s,e)=>{
                if(backend==null){
                    backend=new ControlWindow();backend.Window.Owner=Window;
                    backend.Window.Closed+=(a,b)=>backend=null;
                    backend.Window.Show();
                }else {backend.Window.WindowState=WindowState.Normal;backend.Window.Activate();}
            };
            Btn("Projects").Click+=(s,e)=>{
                if(projects==null){
                    projects=new ProjectWindow();projects.Window.Owner=Window;
                    projects.Window.Closed+=(a,b)=>projects=null;
                    projects.Window.Show();
                }else{projects.Window.WindowState=WindowState.Normal;projects.Window.Activate();}
            };
            Btn("Meeting").Click+=(s,e)=>{
                if(meeting==null){meeting=new MeetingWindow(side=="dsh"?id:null);meeting.Window.Owner=Window;meeting.Window.Closed+=(a,b)=>meeting=null;meeting.Window.Show();}
                else {meeting.Window.WindowState=WindowState.Normal;meeting.Window.Activate();}
            };
            Btn("Refresh").Click+=(s,e)=>{nextList=DateTime.MinValue;DiscoverGrok();Refresh(true);};
            Btn("Reselect").Click+=(s,e)=>{
                if(pinned){expected=actual;routeChanged=false;blocked=true;Notice(null);Refresh(true);}
                else Choose(id,true);
            };
            list.SelectionChanged+=(s,e)=>{var row=list.SelectedItem as WindowRow;if (!changing&&row!=null){if(row.Id==null)PreviewGrok(row);else Choose(row.Id,true);}};
            search.TextChanged+=(s,e)=>Filter();
            draft.TextChanged+=(s,e)=>Buttons();
            draft.PreviewKeyDown+=(s,e)=>{
                if(e.Key==System.Windows.Input.Key.Enter&&Keyboard.Modifiers==ModifierKeys.None) {
                    e.Handled=true;if(Btn("Send").IsEnabled) Send();
                }
            };
            Btn("Send").Click+=(s,e)=>Send();
            Btn("Standalone").Click+=(s,e)=>{
                if(independent==null){independent=new Desktop(); independent.Window.Closed+=(a,b)=>independent=null;independent.Window.Show();}
                else {independent.Window.WindowState=WindowState.Normal; independent.Window.Activate();}
            };
            Btn("Copy").Click+=async (s,e)=>{
                try{Clipboard.SetText(id);Btn("Copy").Content="已复制";}catch(System.Runtime.InteropServices.ExternalException){Btn("Copy").Content="请重试";}
                await Task.Delay(1400); Btn("Copy").Content="复制编号";
            };
            Window.Loaded+=(s,e)=>{DiscoverGrok();Refresh(true);};
            Window.Activated+=(s,e)=>{if(Window.IsLoaded){DiscoverGrok();Refresh(false);}};
            Window.Closed+=(s,e)=>{closed=true;closing.Cancel();generation++;};
            Tabs();Buttons();
        }
        void PairMenu(Button anchor){
            var menu=new ContextMenu();
            Action<string,string> add=(label,scope)=>{
                var item=new MenuItem{Header=label};
                item.Click+=(sender,args)=>{
                    var setup="请把当前 Grok 桌面原对话接入本机 多方协作台。若本次 DSH 启动后已登记，请沿用本对话的编号和配对码。否则只用 grok_mail 的 open 登记一次，title 用当前对话的简短名称。不展示或分享配对码，不另开会话。";
                    var instruction=scope==null?"只登记，不收发消息，不执行任务。":
                      TaskWindow.Standby("grok","本对话登记结果中的完整 id",scope);
                    try{Clipboard.SetText(setup+instruction);Notice("指令已复制。请发到要接入的 Grok 原对话，登记成功后会出现在左侧。");}
                    catch(Exception){Notice("复制失败，请重试。");}
                };
                menu.Items.Add(item);
            };
            add("复制指令 · 只登记",null);
            if(connected&&supportsStandby){
                add("复制指令 · 登记并值守讨论","discussion");
                add("复制指令 · 登记并值守任务","task");
                add("复制指令 · 登记并值守讨论和任务","both");
            }
            menu.PlacementTarget=anchor;menu.IsOpen=true;
        }
        GrokSidebar sidebar=new GrokSidebar();
        WindowRow preview;
        int discovery;
        bool listInvalidated;
        bool AtGrok { get {return !pinned&&side=="grok";} }
        bool OfflineGrok { get {return AtGrok&&rows.Any(r=>r.Id==id&&r.Offline);} }
        void PreviewGrok(WindowRow row){
            if(!AtGrok||row.Id!=null||!sidebar.Items.Contains(row))return;
            Stash();id="";preview=row;ClearView();Filter();
        }
        internal void ShowSidebar(GrokSidebar value){
            if(!AtGrok||closed)return;
            if(preview!=null){
                // Keep only an unaddressable preview after a refresh, never
                // transfer a selection or an authorization by a visible title.
                var before=preview;
                var same=value.Items.Where(x=>x.Title==before.Title&&x.Project==before.Project).ToList();
                preview=same.Count==1?same[0]:null;
            }
            sidebar=value;
            Filter();Header();Buttons();
        }
        async void DiscoverGrok(){
            if(!AtGrok||closed||!Window.IsLoaded)return;
            int token=++discovery;
            if(sidebar.Items.Count==0)sidebar.Hint="正在读取 Grok 侧边栏标题…";
            Filter();
            var result=await GrokSidebar.Discover();
            if(token==discovery&&AtGrok&&!closed)ShowSidebar(result);
        }
        async void Follow(){
            if(following||closed)return;
            following=true;
            var owner=Guid.NewGuid().ToString("D");
            try{
              await Task.Run(()=>Live.FollowService(new {op="subscribe",owner,desk=true},v=>Window.Dispatcher.BeginInvoke(new Action(()=>{
                  if(closed)return;
                  if(AtGrok||!connected)listInvalidated=true;
                  Btn("Backend").Content=Yes(v,"control")?"后台已授权":"后台授权";
                  Refresh(false);
              })),()=>Window.Dispatcher.BeginInvoke(new Action(()=>{
                  if(closed)return;
                  connected=false;blocked=true;nextList=DateTime.MinValue;
                  Notice("服务已断开，等待 DSH 重新连接。");Header();Buttons();
              })),closing.Token));
            }catch(Exception){}
            following=false;
            if(!closed){connected=false;Notice("事件连接已断开，请在 DSH 就绪后刷新。");Buttons();}
        }
        void OpenWork(string where,string target,Obj route,string name,string task)
        {
            if(String.IsNullOrEmpty(target))return;
            var work=new LiveDesktop(where,target,route,name,task);
            var area=SystemParameters.WorkArea;
            int index=Application.Current==null?1:Application.Current.Windows.Count;
            work.Window.WindowStartupLocation=WindowStartupLocation.Manual;
            work.Window.Left=Math.Max(area.Left,Math.Min(Window.Left+42*(1+index%6),area.Right-work.Window.Width));
            work.Window.Top=Math.Max(area.Top,Math.Min(Window.Top+26*(1+index%5),area.Bottom-work.Window.Height));
            work.Window.Show();
        }
        void Configure(bool create)
        {
            if(!create&&(side!="dsh"||id==""))return;
            string target=create?null:id;
            var row=rows.FirstOrDefault(r=>r.Id==target);
            var config=new WorkWindow(target,create?"":job!=""?job:row!=null?row.Title:"",create?"":role);
            config.Window.Owner=Window;
            if(config.Window.ShowDialog()!=true||config.Result==null||closed)return;
            var route=config.Result.Get("route") as Obj;
            var resultId=config.Result.Str("id");
            if(pinned&&!create){
                job=config.Job;role=config.Role;expected=route;routeChanged=false;blocked=true;
                generation++;Notice(null);Header();Buttons();
            }else OpenWork("dsh",resultId,route,config.Job,config.Role);
            nextList=DateTime.MinValue;Refresh(true);
        }
        void Tabs()
        {
            foreach(string n in new[]{"DshSide","CodexSide","GrokSide"}) {
                bool on=n.StartsWith(side,StringComparison.OrdinalIgnoreCase);
                Btn(n).Background=Ink(on?"#3E59CA":"#FFFFFF");Btn(n).Foreground=Ink(on?"#FFFFFF":"#435372");
            }
            Show("NewGrok",side=="grok"&&!pinned);
            Show("PairGrok",side=="grok"&&!pinned);
            if(pinned){
                Label("Policy").Text="独立窗口  ·  只同步当前会话，不跟随其他窗口切换";
                return;
            }
            Label("Policy").Text=side=="grok"?"侧栏标题仅供查找  ·  登记后才能收发  ·  值守范围单独选择":side=="dsh"?"消息发至 DSH 原会话，沿用该会话的模型和权限":"多方讨论可在原对话连续参会  ·  不强行接管占用中的窗口";
        }
        void ClearView()
        {
            generation++;last=""; actual=null;routeChanged=false;lines.Children.Clear(); Show("Log",false); Show("Welcome",true);
            busy=false;blocked=false;choosing=false;Notice(null);
            draft.Text=drafts.ContainsKey(Key)?drafts[Key]:"";
            draft.CaretIndex=draft.Text.Length;
            Buttons();Header();
        }
        void Stash(){ if(id.Length>0) drafts[Key]=draft.Text; }
        void Switch(string value)
        {
            if(value==side){if(AtGrok){DiscoverGrok();Refresh(true);}return;}
            discovery++;preview=null;sidebar=new GrokSidebar();
            Stash();side=value; id=targets.ContainsKey(side)?targets[side]:"";
            shared="";lastList="";rows.Clear();search.Clear();nextList=DateTime.MinValue;
            Filter();Tabs();ClearView();DiscoverGrok();Refresh(true);
        }
        void Notice(string text,bool again=false)
        {
            grokNoticeTicket=null;
            Label("Alert").Text=text??""; Show("Reselect",again&&id.Length>0); Show("Notice",!String.IsNullOrEmpty(text));
        }
        internal void ShowQueued(string destination,Obj result)
        {
            if(closed||destination!=Key)return;
            Notice(result.Str("note"));
            if(side=="grok"&&id.StartsWith("desktop-",StringComparison.Ordinal))grokNoticeTicket=result.Str("ticket");
        }
        void Header()
        {
            var row=rows.FirstOrDefault(r=>r.Id==id);
            bool discover=AtGrok&&row==null&&id.Length==0;
            Show("GrokJoin",discover&&connected);
            Show("Composer",!discover&&!OfflineGrok);
            string title=job!=""?job:preview!=null?preview.Title:discover?"Grok 桌面对话":row==null?"窗口同步":row.Title;
            Label("Heading").Text=title;Label("Heading").ToolTip=title;
            if(pinned)Window.Title=title+"  ·  "+Name+" 独立工作窗口";
            Show("Info",side=="dsh"&&row!=null);
            if(row!=null&&side=="dsh"){
                Label("Route").Text=RouteName(actual??row.Route);
                Label("Route").ToolTip=Label("Route").Text;
                Label("TaskLine").Text=row.Project+"  ·  "+(role!=""?role.Replace("\n"," ").Replace("\r",""):pinned?"固定本会话":"跟随联动目标");
                Label("TaskLine").ToolTip=Label("TaskLine").Text;
                Btn("Configure").Content=pinned?"模型与职责":"配置并独立打开";
            }
            Show("Detach",!pinned&&row!=null&&!OfflineGrok);
            Label("Status").Text=!connected?"等待连接 DSH 桌面端":choosing?"正在切换…":row==null?Name+"  ·  已连接":
                Name+(pinned?"  ·  独立":"")+"   ·   "+(blocked?"待确认目标":busy?"正在处理":side=="grok"&&id.StartsWith("desktop-",StringComparison.Ordinal)?"已登记":"同步中")+"   ·   "+row.Id.Substring(Math.Max(0,row.Id.Length-8));
            Part<System.Windows.Shapes.Ellipse>("Indicator").Fill=Ink(connected&&!blocked?"#1FA77D":"#E09D47");
            Show("Copy",row!=null&&!OfflineGrok);
            if(connected&&OfflineGrok){
                Label("Status").Text="加密队列  ·  "+id.Substring(id.Length-6);
                Part<System.Windows.Shapes.Ellipse>("Indicator").Fill=Ink("#E09D47");
                Label("IntroTitle").Text="等待原会话恢复";
                Label("Intro").Text="打开「任务与接单」可查看排队状态、撤回任务或复制值守指令。\n请回到原登记对话，保留原编号和配对信息。";
                return;
            }
            if(discover&&connected){
                bool same=preview!=null&&rows.Any(x=>!x.Offline&&x.Id.StartsWith("desktop-",StringComparison.Ordinal)&&x.Title==preview.Title);
                Label("Status").Text=preview==null?"可见标题 "+sidebar.Items.Count+" 个  ·  已登记 "+rows.Count(r=>!r.Offline&&r.Id.StartsWith("desktop-",StringComparison.Ordinal))+" 个":
                    "Grok Build  ·  "+(same?"已有同名登记，请核对编号":"等待原对话登记");
                Label("IntroTitle").Text=same?"请核对已登记的会话":preview!=null?"接入这个原对话":sidebar.Items.Count>0?"选择左侧的桌面对话":"接入 Grok 原对话";
                Label("Intro").Text=same?"左侧有同名的已登记会话。请先核对编号。\n只有在它们是不同的对话时，才需要再次登记。":
                   preview!=null?"复制下方指令，发到 Grok 中选定的原对话。\n登记后，选择左侧标有「已登记」的会话。":
                   sidebar.Items.Count>0?"左侧列出 Grok 侧边栏里可见的标题。\n选中后可复制接入指令，聊天正文不会被读取。":
                   sidebar.Hint+"\n也可以直接复制指令，在原对话里登记。";
                Btn("GrokJoin").Content=same?"接入另一个同名对话  ▾":"复制接入指令  ▾";
                return;
            }
            if(connected&&row!=null&&!choosing&&side=="grok"&&id.StartsWith("desktop-",StringComparison.Ordinal)){
                Label("IntroTitle").Text="原对话已登记";
                Label("Intro").Text="这里仅显示通过协作台收发的消息。\n普通消息需在 Grok 原对话里收取，讨论和任务值守需另行开启。";
                return;
            }
            Label("IntroTitle").Text=!connected?"等待 DSH 连接":row==null?"选择一个已有窗口":choosing?"正在连接会话":"还没有文字消息";
            Label("Intro").Text=!connected?"首次安装后，完全退出并重新打开 DeepSeek Harness。\n如需单独提问，点击左下角的“独立对话与旧记录”。":
              row==null&&side=="grok"?"点击左侧「接入原对话」，复制指令给要接入的 Grok 对话。\n登记完成后，即可在左侧选中它。":row==null?"在左侧选择一个"+Name+" 对话，查看最近的消息并继续交流。":"发出的文字将直接进入原对话。";
        }
        void Buttons()
        {
            bool valid=connected&&id.Length>0&&rows.Any(r=>r.Id==id);
            Btn("NewWork").IsEnabled=connected&&currentRelease;
            Btn("Meeting").IsEnabled=connected&&currentRelease;
            Btn("Projects").IsEnabled=connected&&supportsProjects;
            Btn("Backend").IsEnabled=connected&&supportsControl;
            if(!connected)Btn("Backend").Content="后台授权";
            Btn("Projects").ToolTip=supportsProjects?"设置协调窗口、拆单及交叉复核":"请点击 DSH 顶栏刷新按钮，加载 5.1.0 项目服务。";
            Btn("Tasks").IsEnabled=connected&&currentRelease&&!choosing&&(!AtGrok||valid);
            if(OfflineGrok)valid=false;
            Btn("Configure").IsEnabled=valid&&currentRelease&&!busy&&!sending&&!choosing;
            Btn("Detach").IsEnabled=valid&&currentRelease&&!choosing;
            draft.IsEnabled=valid;
            Show("Placeholder",draft.Text.Length==0);
            Label("Placeholder").Text=valid?"输入要发到 "+Name+" 原窗口的消息…":"请先选择目标窗口";
            Btn("Send").Content=sending?"正在发送…":busy?"目标忙碌":"发送到 "+Name;
            Btn("Send").IsEnabled=valid&&currentRelease&&(!pinned||currentRelease&&(side!="dsh"||actual!=null&&expected!=null))&&!choosing&&!blocked&&!busy&&!sending&&!String.IsNullOrWhiteSpace(draft.Text);
        }
        void Filter()
        {
            changing=true;
            string filter=search.Text.Trim();
            Show("SearchHint",search.Text.Length==0);
            var source=rows.AsEnumerable();
            if(AtGrok)source=sidebar.Display(rows);
            var visible=source.Where(r=>(r.Title+" "+r.Caption+" "+r.Detail+" "+r.Id).IndexOf(filter,StringComparison.OrdinalIgnoreCase)>=0).ToList();
            list.ItemsSource=visible;list.SelectedItem=visible.FirstOrDefault(r=>preview!=null?r==preview:r.Id==id);
            Label("Count").Text=Name+"   ·   "+visible.Count+" 个会话";
            Label("LeftHint").Text=visible.Count!=0?"":filter.Length>0?"未找到匹配的会话":connected?"暂无可用会话":"等待 DSH 连接";
            if(AtGrok){
                Label("Count").Text="Grok  ·  "+visible.Count+" 项";
                if(visible.Count==0&&filter.Length==0&&connected)Label("LeftHint").Text=sidebar.Hint;
                if(filter.Length>0&&visible.Count==0)Label("LeftHint").Text="没有匹配的标题。请展开 Grok 侧边栏中对应的分组，再点刷新。";
            }
            changing=false;
        }
        internal void Catalog(Obj value)
        {
            if(!connected&&Label("Alert").Text.StartsWith("服务已断开"))Notice(null);
            connected=true;currentRelease=Object.Equals(value.Get("release"),4);supportsTasks=Yes(value,"supportsTasks");supportsStandby=Yes(value,"supportsStandby");
            supportsProjects=Yes(value,"supportsProjects");
            supportsControl=Yes(value,"supportsControl");
            if(!pinned)Window.Title="AgentDesk · 多方协作台  "+GrokSidebar.Build+"     服务 "+(value.Str("loadedVersion")??"版本未确认");
            shared=pinned?id:value.Str("selected")??"";
            var signature=Json.Encode(value.Get("items"));
            if(signature!=lastList){
                bool wasOffline=OfflineGrok;
                rows=Items(value,"items").Select(o=>new WindowRow {Offline=Yes(o,"offline"),Id=o.Str("id"),Title=o.Str("title"),Project=o.Str("project")??"本机",
                    Route=o.Get("route") as Obj,Detail=side=="dsh"?RouteName(o.Get("route") as Obj):null,
                    Caption=Yes(o,"offline")?"加密排队  ·  选择后打开任务与接单":(side=="grok"&&Yes(o,"manual")?"已登记  ·  Grok 桌面":(Yes(o,"busy")?"处理中":Yes(o,"front")?"当前显示":Yes(o,"active")?"空闲":"最近")+
                        "  ·  "+(String.IsNullOrEmpty(o.Str("project"))?"本机":o.Str("project")))+"  ·  "+o.Str("id").Substring(Math.Max(0,o.Str("id").Length-6))
                }).ToList();
                if(OfflineGrok&&!wasOffline){Stash();ClearView();}
                if(wasOffline&&!OfflineGrok)blocked=true;
                if(AtGrok&&id.StartsWith("desktop-",StringComparison.Ordinal)&&!rows.Any(r=>r.Id==id)){
                    Stash();id="";targets.Remove(side);ClearView();
                    Notice("原登记已失效。请在 Grok 原对话重新登记，再按编号选择。");
                }
                lastList=signature;Filter();
            }
            Header();Buttons();
        }
        internal async void Choose(string next,bool publish)
        {
            if(pinned||closed||String.IsNullOrEmpty(next))return;
            Stash();preview=null;id=next;targets[side]=id; string where=side;
            ClearView();Filter();if(OfflineGrok)return;int stamp=generation;choosing=true;Header();Buttons();
            try {
                if(publish) await Task.Run(()=>Live.Invoke(where,"select",next));
                if(stamp!=generation)return;
                shared=next;choosing=false;if(Window.IsLoaded) Refresh(false);
            } catch(Exception e) {
                if(stamp==generation){choosing=false;blocked=true;Notice(Harness.SafeError(e),true);Buttons();Header();}
            }
        }
        void QueueRefresh(){Window.Dispatcher.BeginInvoke(new Action(()=>Refresh(false)));}
        async void Refresh(bool force)
        {
            if(closed||choosing)return;
            if(polling){pendingRefresh=true;listInvalidated|=force;return;}
            pendingRefresh=false;
            polling=true;
            int stamp=generation;string where=side,target=id;
            try {
                if(force||listInvalidated||nextList<=DateTime.UtcNow||!connected)
                {
                    listInvalidated=false;
                    var catalog=await Task.Run(()=>pinned?Live.Request(new {side=where,op="list",pin=target,refresh=force}):Live.Invoke(where,"list",refresh:force));
                    if(stamp!=generation)return;
                    Catalog(catalog);nextList=DateTime.UtcNow.AddSeconds(3);
                    if(supportsTasks)Follow();
                    if(stamp!=generation)return;
                    if(!currentRelease){blocked=true;Notice("DSH 尚未载入 4.0，请在任务结束后正常退出并重新打开 DSH。");Buttons();return;}
                    if(!pinned&&!OfflineGrok&&preview==null&&shared!=""&&shared!=id&&rows.Any(r=>r.Id==shared)&&draft.Text.Length==0&&!sending) {
                        Choose(shared,false);return;
                    }
                    if(connected&&id.Length==0&&preview==null&&!AtGrok)Notice(null);
                }
                if(target.Length==0||!currentRelease||OfflineGrok)return;
                var data=await Task.Run(()=>Live.Invoke(where,"read",target));
                if(stamp==generation&&data.Str("id")==id) Render(data);
            } catch(Exception e) {
                if(stamp!=generation)return;
                bool offline=e.Message==Live.Offline;
                if(offline) {connected=false;rows.Clear();lastList="";Filter();Show("Welcome",true);Show("Log",false);last="";}
                blocked=true; if(!offline)Notice(Harness.SafeError(e),!pinned&&id.Length>0);
                Header();Buttons();
            } finally {polling=false;if(pendingRefresh&&!closed)QueueRefresh();}
        }
        internal void Render(Obj data)
        {
            busy=Yes(data,"busy")||Yes(data,"waiting");
            shared=pinned?id:data.Str("selected")??"";
            actual=data.Get("route") as Obj;
            if(pinned&&side=="dsh"&&expected==null)expected=actual;
            routeChanged=pinned&&side=="dsh"&&(actual==null||expected.Str("provider")!=actual.Str("provider")||expected.Str("model")!=actual.Str("model"));
            bool changed=shared!=id||routeChanged;
            if(routeChanged){
                Btn("Reselect").Content="确认新模型";
                Notice(actual==null?"无法读取当前模型，请在 DSH 检查。":"原会话模型已变更，原先为 "+RouteName(expected)+"。请核对上方新模型。",actual!=null);
            }else if(changed)Notice("另一端已切换目标，此处保留当前草稿。要发往本窗口，请重新选中。",true);
            else if(Yes(data,"waiting")) Notice("原窗口正在等待确认，请到原窗口处理。");
            else if(blocked||Label("Alert").Text.StartsWith("原窗口正在"))Notice(null);
            // Only the matching pending item owns this notice. A reply, timeout
            // or cancellation clears it without dismissing unrelated warnings.
            else if(grokNoticeTicket!=null&&!Items(data,"messages").Any(m=>m.Str("role")=="pending"&&m.Str("seq")==grokNoticeTicket))Notice(null);
            blocked=changed;Header();Buttons();
            string signature=Json.Encode(data.Get("messages"));
            if(signature==last)return;
            bool end=last==""||log.ScrollableHeight-log.VerticalOffset<50;
            last=signature; lines.Children.Clear();
            foreach(var m in Items(data,"messages"))
            {
                bool user=m.Str("role")=="user";
                var group=new StackPanel {Margin=user?new Thickness(46,0,0,15):new Thickness(0,0,40,15)};
                group.Children.Add(new TextBlock{Text=m.Str("role")=="notice"?"协作台":m.Str("role")=="pending"?"临时收件箱 · 待接收":user?"输入":Name+(Yes(m,"partial")?" · 生成中":""),
                    HorizontalAlignment=user?HorizontalAlignment.Right:HorizontalAlignment.Left,Margin=new Thickness(0,0,0,6),FontSize=13,
                    FontWeight=FontWeights.SemiBold,Foreground=Ink(user?"#395ACD":"#187860")});
                var body=new TextBox{Text=m.Str("text"),IsReadOnly=true,TextWrapping=TextWrapping.Wrap,BorderThickness=new Thickness(0),Background=Brushes.Transparent,Foreground=Ink("#202E49"),FontSize=15};
                TextBlock.SetLineHeight(body,24);
                group.Children.Add(new Border{Background=Ink(user?"#EAF0FF":"#F3F6FA"),CornerRadius=new CornerRadius(12),Padding=new Thickness(12,10,12,10),Child=body,
                    HorizontalAlignment=user?HorizontalAlignment.Right:HorizontalAlignment.Left});
                lines.Children.Add(group);
            }
            Show("Log",lines.Children.Count>0);Show("Welcome",lines.Children.Count==0);
            if(end)log.ScrollToEnd();
        }
        async void Send()
        {
            if(preview!=null||id.Length==0||!Btn("Send").IsEnabled)return;
            string where=side,target=id,text=draft.Text, key=Key;
            sending=true;Notice(null);Buttons();
            try {
                var pin=new {side=where,id=target,route=expected};
                var message=role==""?text:"【工作职责】"+role+"\n\n"+text;
                if(message.Length>16000)throw new BridgeException("职责和消息合计请控制在 16000 字内。");
                var r=await Task.Run(()=>pinned?Live.Request(new {side=where,op="send",id=target,text=message,pin}):Live.Invoke(where,"send",target,text));
                if(Yes(r,"queued"))ShowQueued(key,r);
                else if(!Yes(r,"accepted"))throw new BridgeException("暂未确认送达，请检查原对话。");
                if(key==Key&&draft.Text==text)draft.Clear();
                if(drafts.ContainsKey(key)&&drafts[key]==text)drafts.Remove(key);
            } catch(Exception e){ Notice((key==Key?"":"上一窗口未确认送达。")+Harness.SafeError(e)); }
            finally {sending=false;Buttons();Refresh(false);}
        }
    }
}
