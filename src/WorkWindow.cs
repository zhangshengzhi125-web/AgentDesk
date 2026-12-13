using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Markup;
using Obj=System.Collections.Generic.Dictionary<string,object>;

namespace AgentDesk {
 internal sealed class WorkWindow {
    internal readonly Window Window;
    readonly string id;
    Obj original;
    bool ready,editing,saving,closed;
    int request;
    internal Obj Result;
    internal string Role {get{return P<TextBox>("Role").Text.Trim();}}
    internal string Job {get{return P<TextBox>("Job").Text.Trim();}}
    bool New {get{return String.IsNullOrEmpty(id);}}
    T P<T>(string key) where T:FrameworkElement{return (T)Window.FindName(key);}
    ComboBox Box(string key){return P<ComboBox>(key);}
    string Value(string key){return Box(key).SelectedValue as string;}
    TextBlock L(string key){return P<TextBlock>(key);}
    Button B(string key){return P<Button>(key);}
    static List<WindowRow> Items(Obj data,string field){
      return ((data.Get(field) as IEnumerable)??new object[0]).OfType<Obj>().Select(o=>{
        string title=o.Str("title"),key=o.Str("id"),path=o.Str("path");
        return new WindowRow{Id=key,Caption=path,Title=path!=null?title+"  ·  "+path:title==key?key:title+"  ·  "+key};
      }).ToList();
    }
    public WorkWindow(string current=null,string title="",string role=""){
      id=current;
      using(var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream("WorkWindow.xaml"))Window=(Window)XamlReader.Load(stream);
      if(!New){
        Window.Title="AgentDesk · 多方协作台 · 模型与职责";
        L("Heading").Text="模型与职责";
        L("Lead").Text="切换模型会影响使用本会话的所有窗口。项目和聊天记录保持不变。";
        L("NameLabel").Text="窗口名称（仅本窗口）";
        P<DockPanel>("FolderPicker").Visibility=Visibility.Collapsed;
        B("Apply").Content="保存设置";
      }
      P<TextBox>("Job").Text=title;
      P<TextBox>("Role").Text=role;
      P<TextBox>("Job").TextChanged+=(s,e)=>Update();
      Box("Project").SelectionChanged+=(s,e)=>{
        var item=Box("Project").SelectedItem as WindowRow;
        L("PathLabel").Text=item==null?"请选择工作区或已有项目文件夹":item.Caption;
        L("PathLabel").ToolTip=L("PathLabel").Text;
        Update();
      };
      Box("Provider").SelectionChanged+=async(s,e)=>{if(!editing)await Models();};
      Box("Model").SelectionChanged+=(s,e)=>Update();
      B("Browse").Click+=(s,e)=>Browse();
      B("Apply").Click+=async(s,e)=>await Save();
      Window.Loaded+=async(s,e)=>await Load();
      Window.Closing+=(s,e)=>{if(saving)e.Cancel=true;};
      Window.Closed+=(s,e)=>{closed=true;request++;};
      Update();
    }
    void Update(){
      bool valid=ready&&!editing&&!saving;
      B("Apply").IsEnabled=valid&&!String.IsNullOrWhiteSpace(Job)&&(!New||Value("Project")!=null)
        &&Value("Provider")!=null&&Value("Model")!=null;
      P<StackPanel>("Form").IsEnabled=ready&&!saving;
      B("Cancel").IsEnabled=!saving;
      foreach(var name in new[]{"Model","Provider","Project"}){
        var row=Box(name).SelectedItem as WindowRow;
        Box(name).ToolTip=row==null?null:row.Title;
      }
    }
    void Browse(){
      using(var dlg=new System.Windows.Forms.FolderBrowserDialog{Description="选择 DSH 工作目录，创建时将它加入工作区",ShowNewFolderButton=false}){
        if(dlg.ShowDialog()!=System.Windows.Forms.DialogResult.OK)return;
        var projects=Box("Project").Items.OfType<WindowRow>().Where(x=>x.Id!="@folder").ToList();
        var row=projects.FirstOrDefault(x=>String.Equals(x.Caption,dlg.SelectedPath,StringComparison.OrdinalIgnoreCase));
        if(row==null){row=new WindowRow{Id="@folder",Title="加入工作区  ·  "+dlg.SelectedPath,Caption=dlg.SelectedPath};projects.Add(row);}
        Box("Project").ItemsSource=projects;Box("Project").SelectedItem=row;
      }
    }
    async Task Load(){
      L("Warning").Text="读取 DSH 设置…";
      try{
        var data=await MeetingWindow.Call(new {op="work",side="dsh",action="options",id});
        if(closed)return;
        Init(data);
        await Models();
      }catch(Exception e){editing=false;L("Warning").Text=Harness.SafeError(e);Update();}
    }
    internal void Init(Obj data){
      editing=true;
      original=data.Get("route") as Obj;
      if(New){
        Box("Project").ItemsSource=Items(data,"projects");
        if(Box("Project").Items.Count==1)Box("Project").SelectedIndex=0;
        else L("PathLabel").Text="请选择工作区或已有项目文件夹";
      }else{
        L("PathLabel").Text=data.Str("project");
        L("PathLabel").ToolTip=L("PathLabel").Text;
        L("RouteNote").Text="原路由与模型    "+LiveDesktop.RouteName(original);
      }
      Box("Provider").ItemsSource=Items(data,"providers");
      Box("Provider").SelectedValue=original==null?null:original.Str("provider");
      ready=true;editing=false;Update();
    }
    async Task Models(){
      int stamp=++request;
      string provider=Value("Provider");
      Box("Model").ItemsSource=null;
      L("Warning").Text=provider==null?"请先选择路由。":"读取可用模型…";
      if(provider==null)return;
      try{
        var data=await MeetingWindow.Call(new {op="work",side="dsh",action="models",provider});
        if(stamp==request)FillModels(data);
      }catch(Exception e){if(stamp==request)L("Warning").Text=Harness.SafeError(e);}
    }
    internal void FillModels(Obj data){
      Box("Model").ItemsSource=Items(data,"items");
      if(original!=null&&original.Str("provider")==Value("Provider"))Box("Model").SelectedValue=original.Str("model");
      if(Box("Model").SelectedIndex<0&&Box("Model").Items.Count==1)Box("Model").SelectedIndex=0;
      L("Warning").Text=Box("Model").Items.Count>0?"":"当前路由没有可选模型。";
      Update();
    }
    async Task Save(){
      if(!B("Apply").IsEnabled)return;
      var route=new {provider=Value("Provider"),model=Value("Model")};
      var folder=Box("Project").SelectedItem as WindowRow;
      var workspaceId=folder==null||folder.Id=="@folder"?null:folder.Id;
      var path=folder!=null&&workspaceId==null?folder.Caption:null;
      saving=true;L("Warning").Text=New?"正在创建会话…":"正在保存…";Update();
      try{
        if(!New&&original!=null&&route.provider==original.Str("provider")&&route.model==original.Str("model")){
          Result=new Obj{{"id",id},{"route",original}};
        }else{
          Result=await MeetingWindow.Call(new {op="work",side="dsh",action=New?"create":"set",id,workspaceId,path,title=Job,route,expected=original});
        }
        saving=false;
        Window.DialogResult=true;
      }catch(Exception e){L("Warning").Text=Harness.SafeError(e);}
      finally{saving=false;Update();}
    }
 }
}
