using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;

namespace AgentDesk
{
    public sealed class Turn
    {
        public string Source { get; set; }
        public string Prompt { get; set; }
        public string Answer { get; set; }
        public string Time { get; set; }
    }

    public sealed class Conversation
    {
        public string Id { get; set; }
        public string Model { get; set; }
        public string Route { get; set; }
        public string Updated { get; set; }
        public int Count { get; set; }
        public List<Turn> Turns { get; set; }
        public int PreviousEnd { get; set; }
        public int Unavailable { get; set; }
        public string Title { get; set; }

        internal string Caption()
        {
            if (!String.IsNullOrEmpty(Title)) return Title;
            string prompt = Regex.Replace(Turns[0].Prompt.Trim(), @"\s+", " ");
            if (prompt.Length <= 48) return prompt;
            return prompt.Substring(0, Char.IsHighSurrogate(prompt[47]) ? 47 : 48) + "…";
        }
    }

    // DSH owns the session context. Only the encrypted viewer copy is paged.
    // The session file always contains the latest page. Older pages are immutable
    // and identified by their last turn number, never by a user-supplied path.
    internal sealed class ConversationStore
    {
        internal readonly string Folder;
        internal ConversationStore(string folder) { Folder = Path.GetFullPath(folder); }

        string FileFor(string id, int end = 0)
        {
            if (!Harness.IsId(id)) throw new BridgeException("请提供由协作台返回的完整会话编号。");
            if (end < 0) throw new BridgeException("历史轮次无效。");
            return Path.Combine(Folder, (end == 0 ? id : "archive-" + id + "-" + end.ToString(CultureInfo.InvariantCulture)) + ".bin");
        }

        internal Conversation Read(string id, int end = 0)
        {
            string file = FileFor(id, end);
            if (!File.Exists(file)) throw new BridgeException(end == 0 ?
                "没有找到这条协作台记录。请新建对话或选择插件创建的会话。" : "历史分页缺失，无法读取截至第 " + end + " 轮的记录。");
            try
            {
                byte[] content = ProtectedData.Unprotect(File.ReadAllBytes(file), null, DataProtectionScope.CurrentUser);
                var chat = Json.Decode<Conversation>(Json.Utf8.GetString(content));
                if (chat == null || chat.Id != id || chat.Turns == null || chat.Turns.Count == 0 ||
                    chat.Count < chat.Turns.Count || (end != 0 && chat.Count != end) ||
                    chat.Turns.Any(t => t == null || t.Prompt == null || t.Answer == null))
                    throw new BridgeException("会话记录不完整。");
                int preceding = chat.Count - chat.Turns.Count;
                // Pre-4.5 files kept a cumulative count even after discarding turns.
                if (chat.PreviousEnd == 0) chat.Unavailable = preceding;
                else if (chat.PreviousEnd != preceding || chat.Unavailable < 0 || chat.Unavailable >= preceding)
                    throw new BridgeException("历史分页的轮次不连续。");
                return chat;
            }
            catch (CryptographicException) { throw new BridgeException("当前 Windows 账户无法打开这条本地记录。"); }
            catch (ArgumentException) { throw new BridgeException("无法解析本地历史分页。"); }
            catch (InvalidOperationException) { throw new BridgeException("无法解析本地历史分页。"); }
        }

        internal string[] Recent(int limit)
        {
            if (!Directory.Exists(Folder)) return new string[0];
            return new DirectoryInfo(Folder).EnumerateFiles("session-*.bin")
                .OrderByDescending(f => f.LastWriteTimeUtc)
                .Select(f => Path.GetFileNameWithoutExtension(f.Name)).Where(Harness.IsId).Take(limit).ToArray();
        }

        void Write(Conversation chat, int end = 0)
        {
            string file = FileFor(chat.Id, end);
            Directory.CreateDirectory(Folder);
            string temp = Path.Combine(Folder, Guid.NewGuid().ToString("N") + ".tmp");
            try
            {
                byte[] content = ProtectedData.Protect(Json.Utf8.GetBytes(Json.Encode(chat)), null, DataProtectionScope.CurrentUser);
                File.WriteAllBytes(temp, content);
                if (end == 0 && File.Exists(file)) File.Replace(temp, file, null);
                else File.Move(temp, file);
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
        }

        // Caller holds the shared writer lock. Publish the archive before updating
        // the head pointer, so an interrupted rollover leaves the old head usable.
        internal Conversation Append(Conversation head, Turn turn)
        {
            int chars = head.Turns.Sum(t => t.Prompt.Length + t.Answer.Length);
            bool rollover = head.Turns.Count != 0 &&
                (head.Turns.Count >= 100 || chars + turn.Prompt.Length + turn.Answer.Length > 750000);
            if (rollover)
            {
                if (!File.Exists(FileFor(head.Id, head.Count))) Write(head, head.Count);
                else if (Json.Encode(Read(head.Id, head.Count)) != Json.Encode(head))
                    throw new BridgeException("已有同轮历史分页，内容不一致。请保留原记录并检查本地副本。");
            }
            var next = new Conversation {
                Id = head.Id, Route = head.Route, Model = head.Model, Updated = turn.Time,
                Count = checked(head.Count + 1), Unavailable = head.Unavailable,
                PreviousEnd = rollover ? head.Count : head.PreviousEnd,
                Title = head.Turns.Count == 0 ? null : head.Caption(),
                Turns = rollover ? new List<Turn>() : new List<Turn>(head.Turns)
            };
            next.Turns.Add(turn);
            Write(next);
            return next;
        }

        internal object History(string id, int count, int? before)
        {
            if (count < 1 || count > 10 || before < 1) throw new BridgeException("请指定 1 到 10 轮及有效的起始轮次。");
            var head = Read(id);
            int end = before.HasValue ? before.Value - 1 : head.Count;
            if (end > head.Count) throw new BridgeException("起始轮次超过当前会话范围。");
            var page = head;
            var result = new List<Turn>();
            int chars = 0;
            while (end > head.Unavailable && result.Count < count)
            {
                while (end <= page.PreviousEnd)
                {
                    page = Read(id, page.PreviousEnd);
                    if (page.Unavailable != head.Unavailable) throw new BridgeException("历史分页的轮次不连续。");
                }
                var turn = page.Turns[page.Turns.Count - (page.Count - end) - 1];
                chars += Json.Encode(turn).Length;
                if (result.Count > 0 && chars > 750000) break;
                result.Add(turn);
                end--;
            }
            result.Reverse();
            return new { session_id = id, turns = result, total_turns = head.Count,
                first_turn = result.Count == 0 ? (int?)null : end + 1,
                next_before_turn = end > head.Unavailable ? (int?)(end + 1) : null,
                unavailable_turns = head.Unavailable,
                notice = head.Unavailable == 0 ? null : "旧版未保留前 " + head.Unavailable + " 轮，本地副本无法恢复。" };
        }

        internal void Forget(string id)
        {
            string file = FileFor(id);
            if (!Directory.Exists(Folder)) return;
            string prefix = "archive-" + id + "-";
            foreach (var path in Directory.EnumerateFiles(Folder, prefix + "*.bin"))
            {
                string name = Path.GetFileNameWithoutExtension(path);
                int end;
                if (name.StartsWith(prefix, StringComparison.Ordinal) &&
                    Int32.TryParse(name.Substring(prefix.Length), NumberStyles.None, CultureInfo.InvariantCulture, out end) &&
                    end > 0 && String.Equals(path, FileFor(id, end), StringComparison.Ordinal))
                    File.Delete(path);
            }
            File.Delete(file);
        }
    }

    internal static class Conversations
    {
        internal static readonly ConversationStore Store = new ConversationStore(Path.Combine(Harness.Data, "chats"));
        internal static Conversation Read(string id) { return Store.Read(id); }
        internal static string[] Recent(int limit) { return Store.Recent(limit); }

        static string Fingerprint(Profile profile)
        {
            using (var hash = SHA256.Create())
                return Convert.ToBase64String(hash.ComputeHash(Json.Utf8.GetBytes(profile.Overlay)));
        }

        // Protect DSH profile startup and the read/append/replace sequence across
        // simultaneous desktop windows and independent Codex MCP server processes.
        private static FileStream Lock()
        {
            Directory.CreateDirectory(Harness.Data);
            try
            {
                return new FileStream(Path.Combine(Harness.Data, "bridge.lock"), FileMode.OpenOrCreate,
                    FileAccess.ReadWrite, FileShare.None, 1, FileOptions.DeleteOnClose);
            }
            catch (IOException) { throw new BridgeException("协作台还有一条消息正在处理，请等它完成后再试。"); }
        }
        public static void Forget(string id)
        {
            using (Lock()) Store.Forget(id);
        }

        internal static Reply Ask(string message, string id, string source, CancellationToken token)
        {
            var profile = Profile.Load();
            using (Lock())
            {
                string hash = Fingerprint(profile);
                var chat = id == null ?
                    new Conversation { Route = hash, Model = profile.Model, Turns = new List<Turn>() } : Read(id);
                if (chat.Route != hash)
                    throw new BridgeException("DSH 默认模型或服务已改变。请新建对话，或在 DSH 中切回原来的模型和服务。");
                var reply = Harness.Send(message, id, profile, token);
                chat.Id = reply.Id;
                try
                {
                    Store.Append(chat, new Turn { Source = source, Time = DateTimeOffset.UtcNow.ToString("o"), Prompt = message, Answer = reply.Text });
                    reply.Saved = true;
                }
                catch (BridgeException) { reply.Saved = false; }
                catch (IOException) { reply.Saved = false; }
                catch (UnauthorizedAccessException) { reply.Saved = false; }
                catch (CryptographicException) { reply.Saved = false; }
                catch (InvalidOperationException) { reply.Saved = false; }
                return reply;
            }
        }
    }
}
