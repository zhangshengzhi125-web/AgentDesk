using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

namespace AgentDesk
{
    internal sealed class Desktop
    {
        public readonly Window Window;
        readonly TextBox draft;
        readonly StackPanel list, transcript;
        readonly Button send;
        readonly ScrollViewer scroll;
        readonly DispatcherTimer timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(2) };
        readonly Dictionary<string,string> drafts = new Dictionary<string,string>();
        readonly Func<string,string,string,CancellationToken,Reply> ask;
        readonly ConversationStore history;
        readonly Stack<int> newerPages = new Stack<int>();
        CancellationTokenSource waiting;
        Conversation current, archive;
        string versionStamp;
        string activeModel;
        bool ready, closed;

        static Brush Ink(string color) { return (Brush)new BrushConverter().ConvertFromString(color); }
        T Find<T>(string name) where T : FrameworkElement { return (T)Window.FindName(name); }
        TextBlock Label(string name) { return Find<TextBlock>(name); }
        Button Action(string name) { return Find<Button>(name); }
        string Key { get { return current == null ? "" : current.Id; } }

        public Desktop() : this(Conversations.Ask) { }
        internal Desktop(Func<string,string,string,CancellationToken,Reply> ask, ConversationStore history = null)
        {
            this.ask = ask;
            this.history = history ?? Conversations.Store;
            var assembly = Assembly.GetExecutingAssembly();
            using (var source = assembly.GetManifestResourceStream("Window.xaml"))
                Window = (Window)XamlReader.Load(source);
            using (var source = assembly.GetManifestResourceStream("bridge.png"))
                Window.Icon = Find<Image>("Logo").Source = BitmapFrame.Create(source, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
            draft = Find<TextBox>("Draft");
            list = Find<StackPanel>("SessionList");
            transcript = Find<StackPanel>("Transcript");
            scroll = Find<ScrollViewer>("Scroll");
            send = Action("Send");
            draft.TextChanged += (s,e) => UpdateSend();
            draft.GotKeyboardFocus += (s,e) => Find<Border>("Composer").BorderBrush = Ink("#6A80DF");
            draft.LostKeyboardFocus += (s,e) => Find<Border>("Composer").BorderBrush = Ink("#CED6E8");
            draft.PreviewKeyDown += (s,e) => {
                if (e.Key == System.Windows.Input.Key.Enter && Keyboard.Modifiers == ModifierKeys.None)
                {
                    e.Handled = true;
                    if (send.IsEnabled && waiting == null) SendMessage();
                }
            };
            Window.PreviewKeyDown += (s,e) => {
                if (e.Key == System.Windows.Input.Key.N && Keyboard.Modifiers == ModifierKeys.Control && waiting == null)
                { Select(null); e.Handled = true; }
            };
            Action("NewChat").Click += (s,e) => Select(null);
            Action("CopyId").Click += (s,e) => Copy(Key, Label("CopyLabel"), "复制编号");
            Action("Check").Click += (s,e) => { Check(); Refresh(true); };
            Action("Forget").Click += (s,e) => Forget();
            Action("OlderPage").Click += (s,e) => Browse(-1);
            Action("NewerPage").Click += (s,e) => Browse(1);
            Action("LatestPage").Click += (s,e) => Browse(0);
            Action("Idea").Click += (s,e) => Suggest("请帮我把下面的想法整理成目标、难点和第一步。\n\n");
            Action("Review").Click += (s,e) => Suggest("请找出这个方案最容易忽略的三个问题，并分别给出改进建议。\n\n");
            Action("Explain").Click += (s,e) => Suggest("请用一个日常生活中的例子，解释这个概念。\n\n");
            send.Click += (s,e) => {
                if (waiting == null) SendMessage();
                else { send.IsEnabled = false; waiting.Cancel(); }
            };
            timer.Tick += (s,e) => { if (waiting == null) Refresh(false); };
            Window.Loaded += (s,e) => { Check(); Refresh(true); draft.Focus(); timer.Start(); };
            Window.Activated += (s,e) => { if (waiting == null && Window.IsLoaded) Refresh(false); };
            Window.Closing += (s,e) => { timer.Stop(); closed = true; if (waiting != null) waiting.Cancel(); };
            UpdateSend();
        }

        void Suggest(string text)
        {
            if (draft.Text.Length == 0) draft.Text = text;
            else draft.Text = text + draft.Text;
            draft.Focus();
            draft.CaretIndex = draft.Text.Length;
        }

        void ShowNotice(string text)
        {
            Label("Notice").Text = text;
            Find<Border>("Banner").Visibility = String.IsNullOrEmpty(text) ? Visibility.Collapsed : Visibility.Visible;
        }

        internal void Check()
        {
            ShowNotice(null);
            try
            {
                string version = Harness.Version();
                var profile = Profile.Load();
                activeModel = profile.Model;
                ready = true;
                Label("InstallInfo").Text = "本机已检测  ·  " + version;
                Find<System.Windows.Shapes.Ellipse>("Dot").Fill = Ink("#24A778");
            }
            catch (Exception ex)
            {
                activeModel = "未检测到可用配置";
                ready = false;
                Label("InstallInfo").Text = "点击重新检测";
                Find<System.Windows.Shapes.Ellipse>("Dot").Fill = Ink("#E39331");
                ShowNotice(Harness.SafeError(ex));
            }
            UpdateHeader();
            UpdateSend();
        }

        void Latest()
        {
            archive = null;
            newerPages.Clear();
        }
        void Browse(int direction)
        {
            if (current == null || waiting != null) return;
            try
            {
                if (direction == 0 || (direction > 0 && newerPages.Count == 0)) Latest();
                else
                {
                    int end = direction < 0 ? (archive ?? current).PreviousEnd : newerPages.Peek();
                    if (end == 0) return;
                    var page = history.Read(Key, end);
                    if (page.Unavailable != current.Unavailable) throw new BridgeException("历史分页的轮次不连续。");
                    if (direction > 0) newerPages.Pop();
                    else if (archive != null) newerPages.Push(archive.Count);
                    archive = page;
                }
                Paint();
                if (direction > 0 && archive != null) scroll.ScrollToTop();
            }
            catch (Exception ex) { ShowNotice(Harness.SafeError(ex)); }
        }
        void UpdateHeader()
        {
            Label("ChatTitle").Text = current == null ? "新对话" : current.Caption();
            Label("Model").Text = (current == null ? activeModel : current.Model) + "   ·   只读对话";
            Find<StackPanel>("ChatActions").Visibility = current == null ? Visibility.Collapsed : Visibility.Visible;
        }
        void UpdateSend()
        {
            bool busy = waiting != null;
            send.IsEnabled = busy || (ready && !String.IsNullOrWhiteSpace(draft.Text));
            Label("Placeholder").Visibility = draft.Text.Length == 0 && !busy ? Visibility.Visible : Visibility.Collapsed;
            Label("SendText").Text = busy ? "停止" : "发送";
            Label("Hint").Text = busy ? "正在等待 DSH 回复…" : "Enter 发送    ·    Shift + Enter 换行";
            Find<FrameworkElement>("Arrow").Visibility = busy ? Visibility.Collapsed : Visibility.Visible;
            send.Background = Ink(busy ? "#B5454B" : "#3B54CE");
            draft.IsReadOnly = busy;
            Action("NewChat").IsEnabled = Action("Check").IsEnabled = Action("Forget").IsEnabled = list.IsEnabled = !busy;
            Find<Grid>("HistoryBar").IsEnabled = !busy;
        }
        void Forget()
        {
            if (current == null || waiting != null) return;
            if (MessageBox.Show(Window, "移除此会话的所有本地分页后，协作台将不能再接续此会话。DSH 自己保存的原会话仍然保留。", "移除本地副本？",
                MessageBoxButton.YesNo, MessageBoxImage.Question, MessageBoxResult.No) != MessageBoxResult.Yes) return;
            try { Conversations.Forget(Key); drafts.Remove(Key); draft.Clear(); Select(null); }
            catch (Exception ex) { ShowNotice(Harness.SafeError(ex)); }
        }
        internal void Select(Conversation value)
        {
            if (waiting != null) return;
            if (draft.Text.Length > 0) drafts[Key] = draft.Text;
            else drafts.Remove(Key);
            Latest();
            current = value;
            draft.Text = drafts.ContainsKey(Key) ? drafts[Key] : "";
            draft.CaretIndex = draft.Text.Length;
            Check();
            Paint();
            Refresh(true);
            draft.Focus();
        }
        void Refresh(bool force)
        {
            try
            {
                string[] ids = history.Recent(80);
                string next = String.Join(",", ids.Select(id => id + File.GetLastWriteTimeUtc(Path.Combine(history.Folder, id + ".bin")).Ticks));
                if (!force && next == versionStamp) return;
                bool external = versionStamp != null && next != versionStamp && !force;
                versionStamp = next;
                var recent = new List<Conversation>();
                foreach (string id in ids)
                {
                    try { recent.Add(history.Read(id)); }
                    catch (BridgeException) { }
                    catch (IOException) { versionStamp = null; }
                }
                var updated = recent.FirstOrDefault(c => c.Id == Key);
                if (updated != null && current.Updated != updated.Updated)
                {
                    if (archive != null && current.PreviousEnd != updated.PreviousEnd) Latest();
                    current = updated;
                    if (archive == null) Paint();
                    else HistoryBar();
                }
                if (external && current == null && draft.Text.Length == 0 && recent.Count > 0 && recent[0].Turns.Last().Source == "Codex")
                { current = recent[0]; Paint(); }
                Recent(recent);
            }
            catch (Exception ex) { ShowNotice(Harness.SafeError(ex)); }
        }
        internal void Recent(IEnumerable<Conversation> chats)
        {
            list.Children.Clear();
            foreach (var chat in chats)
            {
                bool selected = Key == chat.Id;
                var panel = new StackPanel();
                var latest = chat.Turns.Last();
                panel.Children.Add(new TextBlock { Text = chat.Caption(), FontSize = 13.5, FontWeight = selected ? FontWeights.SemiBold : FontWeights.Normal,
                    TextTrimming = TextTrimming.CharacterEllipsis, Foreground = Ink(selected ? "#284BC2" : "#273551") });
                var date = DateTimeOffset.Parse(chat.Updated).LocalDateTime;
                panel.Children.Add(new TextBlock { Text = (date.Date == DateTime.Today ? date.ToString("HH:mm") : date.ToString("MM/dd")) +
                    "   ·   " + chat.Count + " 轮   ·   " + latest.Source, Foreground = Ink("#73809A"), FontSize = 11.5, Margin = new Thickness(0,4,0,0) });
                var item = new Button { Content = panel, HorizontalContentAlignment = HorizontalAlignment.Stretch,
                    Background = selected ? Ink("#E3E9FF") : Brushes.Transparent, Margin = new Thickness(0,0,0,3), Padding = new Thickness(10,10,10,10) };
                item.Click += (s,e) => { try { Select(history.Read(chat.Id)); } catch (Exception ex) { ShowNotice(Harness.SafeError(ex)); } };
                list.Children.Add(item);
            }
            Label("NoRecent").Visibility = list.Children.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        }

        async void Copy(string text, TextBlock feedback, string normal)
        {
            try { Clipboard.SetText(text); feedback.Text = "已复制"; }
            catch (System.Runtime.InteropServices.ExternalException) { feedback.Text = "请重试"; }
            await Task.Delay(1400);
            feedback.Text = normal;
        }
        void Bubble(string author, string text, string time, bool outgoing)
        {
            var area = new StackPanel { Margin = outgoing ? new Thickness(45,0,0,16) : new Thickness(0,0,36,18) };
            var bar = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0,0,0,5) };
            bar.Children.Add(new TextBlock { Text = author, FontSize = 13, FontWeight = FontWeights.SemiBold,
                VerticalAlignment = VerticalAlignment.Center, Foreground = Ink(outgoing ? "#3B54CE" : "#127967") });
            bar.Children.Add(new TextBlock { Text = time, VerticalAlignment = VerticalAlignment.Center, Foreground = Ink("#7E8BA3"),
                FontSize = 11.5, Margin = new Thickness(9,0,6,0) });
            var copy = new TextBlock { Text = "复制", Foreground = Ink("#61708D"), FontSize = 11.5 };
            var copyButton = new Button { Content = copy, Padding = new Thickness(6,3,6,3) };
            copyButton.Click += (s,e) => Copy(text, copy, "复制");
            bar.Children.Add(copyButton);
            bar.HorizontalAlignment = outgoing ? HorizontalAlignment.Right : HorizontalAlignment.Left;
            area.Children.Add(bar);
            var body = new TextBox { IsReadOnly = true, Background = Brushes.Transparent, BorderThickness = new Thickness(0),
                Padding = new Thickness(0), FontSize = 15, TextWrapping = TextWrapping.Wrap, Text = text, Foreground = Ink("#1F2D48") };
            TextBlock.SetLineHeight(body, 24);
            var bubble = new Border { Background = Ink(outgoing ? "#EAF0FF" : "#F4F6FA"), Child = body,
                CornerRadius = outgoing ? new CornerRadius(14,3,14,14) : new CornerRadius(3,14,14,14),
                Padding = new Thickness(13,10,13,10), HorizontalAlignment = outgoing ? HorizontalAlignment.Right : HorizontalAlignment.Left };
            area.Children.Add(bubble);
            transcript.Children.Add(area);
        }
        void HistoryBar()
        {
            var page = archive ?? current;
            bool show = page != null && (page.PreviousEnd > 0 || archive != null || page.Unavailable > 0);
            Find<Grid>("HistoryBar").Visibility = show ? Visibility.Visible : Visibility.Collapsed;
            if (!show) return;
            Label("PageRange").Text = "第 " + (page.Count - page.Turns.Count + 1) + "–" + page.Count + " 轮，共 " + current.Count + " 轮";
            Label("PageHint").Text = (archive == null ? "" : "查看历史中，发送会接续最新一轮。") +
                (page.Unavailable > 0 ? "旧版未保留前 " + page.Unavailable + " 轮，本地副本无法恢复。" : "");
            Label("PageHint").Visibility = Label("PageHint").Text.Length == 0 ? Visibility.Collapsed : Visibility.Visible;
            Action("OlderPage").IsEnabled = page.PreviousEnd > 0;
            Action("NewerPage").IsEnabled = Action("LatestPage").IsEnabled = archive != null;
        }
        internal void Paint(Conversation preview = null, string pending = null)
        {
            if (preview != null) { Latest(); current = preview; }
            UpdateHeader();
            HistoryBar();
            bool empty = current == null && pending == null;
            Find<StackPanel>("Welcome").Visibility = empty ? Visibility.Visible : Visibility.Collapsed;
            scroll.Visibility = empty ? Visibility.Collapsed : Visibility.Visible;
            transcript.Children.Clear();
            if (current != null)
            {
                foreach (var turn in (archive ?? current).Turns)
                {
                    string time = DateTimeOffset.Parse(turn.Time).LocalDateTime.ToString("HH:mm");
                    Bubble(turn.Source, turn.Prompt, time, true);
                    Bubble("DSH", turn.Answer, time, false);
                }
            }
            if (pending != null) Bubble("我", pending, DateTime.Now.ToString("HH:mm"), true);
            scroll.ScrollToEnd();
        }
        void SendMessage()
        {
            string prompt = draft.Text.Trim();
            if (!ready || waiting != null || prompt.Length == 0) return;
            Check();
            if (!ready) return;
            var id = current == null ? null : current.Id;
            waiting = new CancellationTokenSource();
            var token = waiting.Token;
            drafts.Remove(Key);
            draft.Clear();
            Latest();
            UpdateSend();
            Paint(null,prompt);
            var dispatcher = Window.Dispatcher;
            Task.Run(() => ask(prompt, id, "我", token)).ContinueWith(result => {
                if (!dispatcher.HasShutdownStarted)
                    dispatcher.BeginInvoke(new Action(() => FinishMessage(result, prompt)));
            },TaskScheduler.Default);
        }

        // Both visible windows and offscreen hosts must update WPF on the owner thread.
        void FinishMessage(Task<Reply> result, string prompt)
        {
            try
            {
                var reply = result.GetAwaiter().GetResult();
                if (closed) return;
                if (reply.Saved) current = history.Read(reply.Id);
                else
                {
                    string time = DateTimeOffset.UtcNow.ToString("o");
                    if (current == null) current = new Conversation { Id = reply.Id, Model = reply.Model, Turns = new List<Turn>() };
                    current.Turns.Add(new Turn { Source="我", Time=time, Prompt=prompt, Answer=reply.Text });
                    current.Count++;
                    current.Updated = time;
                    ShowNotice("回复已收到，但本地副本保存失败。请先复制所需内容。");
                }
            }
            catch (Exception ex) { if (!closed) { draft.Text = prompt; ShowNotice(Harness.SafeError(ex)); } }
            finally
            {
                waiting.Dispose();
                waiting = null;
                if (!closed) { Paint(); UpdateSend(); Refresh(true); draft.Focus(); draft.CaretIndex = draft.Text.Length; }
            }
        }
    }

    internal static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            if(args.Length==2&&args[0]=="--grok-monitor"){
                Guid id;
                if(!args[1].StartsWith("desktop-",StringComparison.Ordinal)||!Guid.TryParseExact(args[1].Substring(8),"D",out id))return 2;
                try{
                    using(var output=new StreamWriter(Console.OpenStandardOutput(),Json.Utf8){AutoFlush=true,NewLine="\n"}){
                        Live.Watch(new {op="monitor",target=args[1]},"Grok",v=>{
                            Guid reference;
                            if(Guid.TryParseExact(v.Str("reference"),"D",out reference)){
                                if(v.Str("kind")=="discussion")output.WriteLine("DSH meeting_id="+reference+" grok_attend");
                                if(v.Str("kind")=="task")output.WriteLine("DSH task_id="+reference+" grok_work");
                            }
                        },CancellationToken.None);
                    }
                    return 0;
                }catch(Exception){return 1;}
            }
            if (args.Length == 1 && (args[0] == "--mcp" || args[0]=="--grok-mcp"))
            {
                try { new Mcp(args[0]=="--grok-mcp").Run(); return 0; } catch (IOException) { return 1; }
            }
            if (args.Length==1 && args[0]=="--projects")return new Application().Run(new ServiceWindow().Window);
            if (args.Length != 0 && !(args.Length==1 && args[0]=="--standalone")) return 2;
            var app = new Application();
            return app.Run(args.Length==1 ? new Desktop().Window : new LiveDesktop().Window);
        }
    }
}
