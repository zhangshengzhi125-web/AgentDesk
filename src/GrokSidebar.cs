using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Automation;

namespace AgentDesk
{
    // A sidebar label is useful for discovery only. It never becomes a bridge
    // address. Pairing, reading and sending still require a real registered ID.
    internal sealed class GrokSidebar
    {
        internal const string Build="4.8.3";
        internal readonly List<WindowRow> Items=new List<WindowRow>();
        internal string Hint;
        internal GrokSidebar(string hint=""){Hint=hint;}
        static string Label(string value,int limit)
        {
            string clean=Regex.Replace(value??"", @"[\p{Cc}\p{Cf}\s]+"," ").Trim();
            return clean.Length>limit?clean.Substring(0,limit):clean;
        }
        internal void Add(string project,string itemName,string buttonName)
        {
            string title=Label(buttonName,200);
            string item=Label(itemName,260);
            if(title==""||Items.Count>=150||(item!=""&&!item.StartsWith(title,StringComparison.OrdinalIgnoreCase)))return;
            string section=Label(project,96);
            if(section=="")section="Grok Build";
            Items.Add(new WindowRow{Id=null,Title=title,Project=section,
                Caption="桌面  ·  "+section,Detail="待接入  ·  选择后复制指令"});
        }
        // Fold a single visible title into the matching entries for display.
        // Never collapse actual registrations. Each keeps its own ID, even
        // after registering twice. A label cannot inherit the selection.
        internal IEnumerable<WindowRow> Display(List<WindowRow> rows)
        {
            var registered=rows.Where(r=>r.Id.StartsWith("desktop-",StringComparison.Ordinal)).ToList();
            var labels=Items.ToLookup(r=>r.Title);
            var byName=registered.Where(r=>!r.Offline).ToLookup(r=>r.Title);
            var folded=new HashSet<WindowRow>();
            foreach(var row in registered){
                row.Detail=null;
                if(row.Offline){yield return row;continue;}
                if(labels[row.Title].Count()==1){
                    var label=labels[row.Title].First();
                    folded.Add(label);
                    row.Detail=(byName[row.Title].Count()>1?"核对编号  ·  同名分组 ":"侧栏同名  ·  ")+label.Project;
                }else if(byName[row.Title].Count()>1){
                    row.Detail="同名登记  ·  请核对编号";
                }
                yield return row;
            }
            foreach(var label in Items){
                if(folded.Contains(label))continue;
                label.Detail=byName.Contains(label.Title)?"同名会话已登记  ·  请核对编号":"待接入  ·  选择后复制指令";
                yield return label;
            }
            foreach(var row in rows.Where(r=>!r.Id.StartsWith("desktop-",StringComparison.Ordinal)))yield return row;
        }
        static PropertyCondition Kind(ControlType type){
            return new PropertyCondition(AutomationElement.ControlTypeProperty,type);
        }
        // Only inspect named list controls inside the Grok Build sidebar.
        // Never read the transcript, input box, browser profile or user data files.
        // No selection, input, window activation or UI actions on the host.
        internal static GrokSidebar Read()
        {
            var data=new GrokSidebar("打开 Grok Build 桌面窗口和侧边栏，再点刷新。");
            try{
                foreach(string name in new[]{"Cursor","Grok Build"}){
                    foreach(var proc in Process.GetProcessesByName(name)){
                        using(proc){
                            try{
                                IntPtr handle=proc.MainWindowHandle;
                                if(handle==IntPtr.Zero||proc.MainWindowTitle.IndexOf("Grok Build",StringComparison.OrdinalIgnoreCase)<0)continue;
                                data.Hint="请展开 Grok Build 的侧边栏和会话分组，再点刷新。";
                                var window=AutomationElement.FromHandle(handle);
                                if(window==null||window.Current.ProcessId!=proc.Id)continue;
                                var rail=window.FindFirst(TreeScope.Descendants,new PropertyCondition(AutomationElement.AutomationIdProperty,"glass-sidebar"));
                                if(rail==null)continue;
                                foreach(AutomationElement group in rail.FindAll(TreeScope.Descendants,Kind(ControlType.List))){
                                    var section=group.Current.Name;
                                    foreach(AutomationElement item in group.FindAll(TreeScope.Children,Kind(ControlType.ListItem))){
                                        var button=item.FindFirst(TreeScope.Descendants,Kind(ControlType.Button));
                                        if(button!=null)data.Add(section,item.Current.Name,button.Current.Name);
                                        if(data.Items.Count>=150)return data;
                                    }
                                }
                            }catch(ElementNotAvailableException){}
                            catch(InvalidOperationException){}
                            catch(System.Runtime.InteropServices.COMException){}
                            catch(System.ComponentModel.Win32Exception){}
                        }
                    }
                }
            }catch(Exception){data.Hint="本次未能读取侧边栏标题。请打开 Grok Build 后刷新，或直接接入原对话。";}
            return data;
        }
        // No background polling. A slow or unavailable sidebar must never
        // prevent the user from working with registered conversations.
        static readonly object Gate=new object();
        static Task<GrokSidebar> pending;
        internal static async Task<GrokSidebar> Discover(){
            Task<GrokSidebar> task;
            lock(Gate){
                if(pending==null||pending.IsCompleted)pending=Task.Run((Func<GrokSidebar>)Read);
                task=pending;
            }
            if(await Task.WhenAny(task,Task.Delay(4000))!=task)return new GrokSidebar("Grok Build 暂未返回标题。可稍后刷新或直接接入原对话。");
            return await task;
        }
    }
}
