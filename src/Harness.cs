using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Obj = System.Collections.Generic.Dictionary<string,object>;

namespace AgentDesk
{
    internal sealed class Reply
    {
        public string Id, Text, Model;
        public bool Saved;
    }

    internal static class Harness
    {
        internal static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
        internal static readonly string Data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AgentDesk");
        private static readonly string Patch = Path.Combine(Root, "chat.patch.yml");
        internal const string IdPattern = @"\Asession-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\z";
        internal static bool IsId(string id) { return id != null && Regex.IsMatch(id, IdPattern); }

        internal static string Find()
        {
            var overridePath = Environment.GetEnvironmentVariable("AGENTDESK_DSH_EXE");
            string[] options = String.IsNullOrWhiteSpace(overridePath) ? new[] {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "DeepSeek Harness", "DeepSeek Harness.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "DeepSeek Harness", "DeepSeek Harness.exe")
            } : new[] { overridePath };
            foreach (string path in options)
            {
                if (Path.IsPathRooted(path) && File.Exists(path) &&
                    File.Exists(Path.Combine(Path.GetDirectoryName(path), "resources", "app.asar")) &&
                    File.Exists(Path.Combine(Path.GetDirectoryName(path), @"resources\runtime\cli\bin\dsh.cmd")))
                    return Path.GetFullPath(path);
            }
            throw new BridgeException("找不到带命令行工具的 DeepSeek Harness。若安装目录已变更，请设置 AGENTDESK_DSH_EXE 环境变量。");
        }

        internal static string Version()
        {
            if (!File.Exists(Patch)) throw new BridgeException("缺少 chat.patch.yml，请重新安装协作台。");
            return FileVersionInfo.GetVersionInfo(Find()).FileVersion;
        }
        internal static string SafeError(Exception error)
        {
            if (error is OperationCanceledException) return "本次请求已停止。";
            if (error is BridgeException) return error.Message;
            if (error is UnauthorizedAccessException) return "无法访问本机配置。请检查当前账户的文件权限。";
            if (error is IOException) return "本机文件暂不可用，请稍后重试。";
            return "协作台运行出错，请检查 DSH 安装和模型设置。";
        }
        internal static BridgeException Diagnose(string error)
        {
            if (Regex.IsMatch(error, "MISSING_CREDENTIAL|[Aa]uthentication|401|403|API key|sign in|unauthorized", RegexOptions.IgnoreCase))
                return new BridgeException("DSH 无法使用已选模型的凭据。请在 DSH 的模型设置中检查登录状态并试发一条消息。");
            if (Regex.IsMatch(error, "EPERM|EACCES|access denied", RegexOptions.IgnoreCase))
                return new BridgeException("DSH 无法写入它自己的配置或会话目录，请检查权限。");
            if (Regex.IsMatch(error, @"session .*(?:does not exist|not found)", RegexOptions.IgnoreCase))
                return new BridgeException("DSH 已找不到这条会话，请新建对话。");
            if (Regex.IsMatch(error, @"429|rate.limit|quota|payment|balance|insufficient", RegexOptions.IgnoreCase))
                return new BridgeException("DSH 服务限流或额度不足，请稍后重试或检查模型额度。");
            if (Regex.IsMatch(error, @"timeout|ETIMEDOUT|fetch failed|ENOTFOUND|ECONN|NETWORK|50[0234]", RegexOptions.IgnoreCase))
                return new BridgeException("DSH 未能连接到模型服务，请检查网络和 DSH 的服务状态。");
            if (Regex.IsMatch(error, @"model|provider|route|invalid.*config", RegexOptions.IgnoreCase))
                return new BridgeException("DSH 无法加载所选模型。请确认桌面端的默认模型支持文字对话。");
            return new BridgeException("DSH 未完成本轮对话。请检查桌面端的模型能否正常使用。");
        }

        internal static Reply Final(Obj evt, string expectedId, string model, int exitCode, string error)
        {
            var reason = evt.Get("reason") as Obj;
            string kind = reason.Str("kind") ?? evt.Str("reason");
            if (exitCode != 0 || kind != "completed")
                throw Diagnose(Json.Encode(reason) + " " + error);
            string text = evt.Str("text"), id = evt.Str("sessionId");
            if (evt.Str("type") != "final" || !IsId(id) || (expectedId != null && expectedId != id) || String.IsNullOrWhiteSpace(text))
                throw new BridgeException("DSH 返回了不完整的结果或不同的会话，未写入对话记录。");
            return new Reply { Id = id, Text = text, Model = model };
        }

        private static void Stop(Process proc)
        {
            try { if (!proc.HasExited) proc.Kill(); }
            catch (InvalidOperationException) { }
            catch (System.ComponentModel.Win32Exception) { }
        }

        private static string Quote(string path) { return "\"" + path + "\""; }

        public static Reply Send(string message, string id, Profile profile, CancellationToken cancel)
        {
            if (String.IsNullOrWhiteSpace(message) || message.Length > 32000 || message.Contains("\0"))
                throw new BridgeException("请输入 1 至 32000 个字符。");
            if (id != null && !IsId(id)) throw new BridgeException("会话编号格式不正确。");
            string exe = Find();
            string cli = Path.Combine(Path.GetDirectoryName(exe), @"resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js");
            string room = Path.Combine(Data, "room");
            Directory.CreateDirectory(room);
            string overlay = Path.Combine(Data, Guid.NewGuid().ToString("N") + ".yml");
            try
            {
                File.WriteAllText(overlay, File.ReadAllText(Patch, Json.Utf8) + "\n" + profile.Overlay, Json.Utf8);
                // Match DSH's own dsh.cmd entry point without a shell. Only a validated ID
                // is allowed on the command line. Text always travels on standard input.
                var start = new ProcessStartInfo(exe,
                    "--expose-internals " + Quote(cli) + " headless --patch " + Quote(overlay) +
                    " --json --permission-mode read-only --approval-policy never" +
                    (id == null ? "" : " --session-id " + id) + " -") {
                    WorkingDirectory = room, CreateNoWindow = true, UseShellExecute = false,
                    RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                    StandardOutputEncoding = Json.Utf8, StandardErrorEncoding = Json.Utf8
                };
                start.EnvironmentVariables["ELECTRON_RUN_AS_NODE"] = "1";
                start.EnvironmentVariables["DSH_PERMISSION_MODE"] = "read-only";
                using (var proc = new Process { StartInfo = start })
                using (var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(120)))
                using (var stop = CancellationTokenSource.CreateLinkedTokenSource(timeout.Token, cancel))
                {
                    stop.Token.ThrowIfCancellationRequested();
                    proc.Start();
                    using (stop.Token.Register(() => Stop(proc)))
                    {
                        try
                        {
                            var diagnostics = Task.Run(() => {
                                var log = new System.Text.StringBuilder();
                                string line;
                                while ((line = proc.StandardError.ReadLine()) != null)
                                    if (log.Length < 16000) log.AppendLine(line);
                                return log.ToString();
                            });
                            byte[] bytes = Json.Utf8.GetBytes(message);
                            using (var input = proc.StandardInput.BaseStream)
                                input.Write(bytes, 0, bytes.Length);
                            string output, failure = "";
                            Obj final = null;
                            while ((output = proc.StandardOutput.ReadLine()) != null)
                            {
                                if (output.Length > 4000000) throw new BridgeException("DSH 的单次输出过长，请缩小问题范围。");
                                if (String.IsNullOrWhiteSpace(output)) continue;
                                Obj row;
                                try { row = Json.Decode<Obj>(output); }
                                catch (ArgumentException) { continue; }
                                if (row.Str("type") == "final") final = row;
                                else if (row.Str("type") == "error") failure = row.Str("message");
                            }
                            proc.WaitForExit();
                            string details = diagnostics.GetAwaiter().GetResult();
                            stop.Token.ThrowIfCancellationRequested();
                            return Final(final, id, profile.Model, proc.ExitCode, failure + " " + details);
                        }
                        finally
                        {
                            Stop(proc);
                            cancel.ThrowIfCancellationRequested();
                            if (timeout.IsCancellationRequested) throw new BridgeException("DSH 超过 120 秒未完成回复，已停止等待。");
                        }
                    }
                }
            }
            finally
            {
                try { File.Delete(overlay); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            }
        }
    }
}
