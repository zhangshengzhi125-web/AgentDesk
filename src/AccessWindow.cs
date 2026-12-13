using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Obj=System.Collections.Generic.Dictionary<string,object>;

namespace AgentDesk {
 internal static class AccessWindow {
  sealed class Direction{
    public string Key,From,To;
    static string Title(string s){
      return s=="codex"?"本机 Codex":s=="grok"?"Grok":s=="peer"?"另一 DSH 会话":("DSH "+s.Substring(3)).Trim();
    }
    public Direction(string key,string a,string b){Key=key;From=a;To=b;}
    public override string ToString(){return Title(From)+"    →    "+Title(To);}
  }
  public static Window Create(Window parent,Dictionary<string,string> targets,Dictionary<string,string> labels){
    var w=new Window{Title="协作台 · 单独授权",Width=570,Height=570,ResizeMode=ResizeMode.NoResize,FontFamily=parent.FontFamily,FontSize=14,Background=Brushes.White,Foreground=parent.Foreground,WindowStartupLocation=WindowStartupLocation.CenterOwner};
    var stack=new StackPanel{Margin=new Thickness(26,22,26,22)};
    w.Content=new Border{Background=Brushes.White,Child=stack};
    var heading=new TextBlock{Text="单独联系权限",FontWeight=FontWeights.Bold,FontSize=21};
    var note=new TextBlock{Text="每个来源会话可分别授权一个同类目标。保存会替换该来源同一方向的权限。退出 DSH 后清空。",TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,9,0,16)};
    var routes=new List<Direction>{new Direction("codex-grok","codex","grok")};
    var dsh=targets.Keys.Where(k=>k.StartsWith("dsh")).OrderBy(k=>k).ToList();
    foreach(string a in dsh){
      routes.Add(new Direction("dsh-grok",a,"grok"));
      routes.Add(new Direction("grok-dsh","grok",a));
      var peers=dsh.Where(k=>k!=a).ToList();
      if(peers.Count==0)peers.Add("peer");
      foreach(string b in peers)routes.Add(new Direction("dsh-dsh",a,b));
    }
    routes.Add(new Direction("grok-codex","grok","codex"));
    var route=new ComboBox{ItemsSource=routes,Height=32,Padding=new Thickness(9,4,9,4),SelectedIndex=0};
    Func<Direction> selected=()=>routes[route.SelectedIndex];
    Func<string,string> target=k=>targets.ContainsKey(k)?targets[k]:null;
    Func<string,string> title=k=>labels.ContainsKey(k)?labels[k]??"尚未选择":"尚未选择";
    var path=new TextBlock{TextWrapping=TextWrapping.Wrap,MaxHeight=105};
    var card=new Border{Child=path,Background=new SolidColorBrush(Color.FromRgb(242,245,252)),Padding=new Thickness(12),CornerRadius=new CornerRadius(9),Margin=new Thickness(0,12,0,12)};
    var read=new CheckBox{Content="允许读取目标窗口最近的可见文字",Margin=new Thickness(1,0,0,10)};
    var send=new CheckBox{Content="允许向目标窗口发送文字"};
    var status=new TextBlock{TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,14,0,12),MinHeight=48,Foreground=Brushes.DarkSlateBlue};
    var buttons=new StackPanel{Orientation=Orientation.Horizontal};
    var save=new Button{Content="保存该方向",Padding=new Thickness(18,8,18,8),IsEnabled=false};
    var revoke=new Button{Content="撤销该方向",Padding=save.Padding,Margin=new Thickness(10,0,0,0),IsEnabled=false};
    var close=new Button{Content="返回",Padding=save.Padding,Margin=revoke.Margin};
    foreach(var a in new UIElement[]{heading,note,route,card,read,send,status,buttons})stack.Children.Add(a);
    foreach(var a in new UIElement[]{save,revoke,close})buttons.Children.Add(a);
    Obj links=null;
    int version=0;
    Action update=()=>{
      var direction=selected();
      var a=direction.From;var b=direction.To;
      bool local=a=="codex";
      var key=direction.Key+(local?"":":"+target(a));
      var old=links.Get(key) as Obj;
      string src=local?"本机所有启用此插件的 Codex 对话":title(a);
      bool valid=target(b)!=null&&target(b)!="@new"&&(local||a.StartsWith("dsh")&&target(a)!=null&&target(a)!=target(b)||a=="grok"&&(target(a)??"").StartsWith("desktop-"));
      bool same=old!=null&&old.Str("id")==target(b)&&(local||old.Str("from")==target(a));
      path.Text="来源    "+src+"\n目标    "+title(b);
      path.ToolTip=path.Text;
      read.IsChecked=same&&Object.Equals(old.Get("read"),true);
      send.IsChecked=same&&Object.Equals(old.Get("send"),true);
      save.IsEnabled=links!=null&&valid;revoke.IsEnabled=old!=null;
      status.Text=(old==null?"该方向尚未授权。":same?"当前窗口的权限如上。":"该方向已授权其他窗口，可撤销或替换。")+
        (valid?"":direction.Key=="dsh-dsh"?"请返回讨论面板添加另一个 DSH 窗口，选择两个不同的会话。":"请返回选择具体会话。Grok 作为来源时需选已登记的桌面窗口。");
    };
    Func<bool,bool,System.Threading.Tasks.Task> apply=async(write,clear)=>{
      route.IsEnabled=save.IsEnabled=revoke.IsEnabled=read.IsEnabled=send.IsEnabled=false;
      try{
        var direction=selected();
        var destinations=new Dictionary<string,string>(targets);
        if(direction.From.StartsWith("dsh"))destinations["dsh"]=target(direction.From);
        else if(direction.To.StartsWith("dsh"))destinations["dsh"]=target(direction.To);
        var data=await MeetingWindow.Call(new {op="contacts",action=write?"set":"list",route=direction.Key,version,targets=destinations,peer=target(direction.To),read=!clear&&read.IsChecked==true,send=!clear&&send.IsChecked==true});
        links=data.Get("links") as Obj;version=Convert.ToInt32(data.Get("version"));update();
        if(write)status.Text=(clear?"已撤销。":"已保存。")+status.Text;
      }catch(Exception e){status.Text=Harness.SafeError(e)+" 请关闭并重新打开授权面板。";links=null;}
      finally{route.IsEnabled=read.IsEnabled=send.IsEnabled=true;}
    };
    route.SelectionChanged+=(s,e)=>update();
    close.Click+=(s,e)=>w.Close();
    revoke.Click+=async(s,e)=>await apply(true,true);
    save.Click+=async(s,e)=>await apply(true,false);
    w.Loaded+=async(s,e)=>await apply(false,false);
    update();
    return w;
  }
  internal static void Open(Window parent,Dictionary<string,string> targets,Dictionary<string,string> labels){
    var w=Create(parent,targets,labels);w.Owner=parent;w.ShowDialog();
  }
 }
}
