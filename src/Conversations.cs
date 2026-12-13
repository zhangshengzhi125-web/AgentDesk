using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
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
    }

    // Only sessions created through this bridge are indexed. The actual context and
    // session persistence belong to DSH. The encrypted copy powers the local viewer.
    internal static class Conversations
    {
        internal static readonly string Folder = Path.Combine(Harness.Data, "chats");
        static string FileFor(string id)
        {
            if (!Harness.IsId(id)) throw new BridgeException("请提供由协作台返回的完整会话编号。");
            return Path.Combine(Folder, id + ".bin");
        }

        static string Fingerprint(Profile profile)
        {
            using (var hash = SHA256.Create())
                return Convert.ToBase64String(hash.ComputeHash(Json.Utf8.GetBytes(profile.Overlay)));
        }

        internal static Conversation Read(string id)
        {
            string file = FileFor(id);
            if (!File.Exists(file)) throw new BridgeException("没有找到这条协作台记录。请新建对话或选择插件创建的会话。");
            try
            {
                byte[] content = ProtectedData.Unprotect(File.ReadAllBytes(file), null, DataProtectionScope.CurrentUser);
                var chat = Json.Decode<Conversation>(Json.Utf8.GetString(content));
                if (chat == null || chat.Id != id || chat.Turns == null || chat.Turns.Count == 0)
                    throw new BridgeException("会话记录不完整。");
                return chat;
            }
            catch (CryptographicException) { throw new BridgeException("当前 Windows 账户无法打开这条本地记录。"); }
        }

        internal static string[] Recent(int limit)
        {
            if (!Directory.Exists(Folder)) return new string[0];
            return new DirectoryInfo(Folder).EnumerateFiles("session-*.bin")
                .OrderByDescending(f => f.LastWriteTimeUtc)
                .Select(f => Path.GetFileNameWithoutExtension(f.Name)).Where(Harness.IsId).Take(limit).ToArray();
        }

        internal static void Save(Conversation chat)
        {
            string file = FileFor(chat.Id);
            Directory.CreateDirectory(Folder);
            string temp = Path.Combine(Folder, Guid.NewGuid().ToString("N") + ".tmp");
            try
            {
                byte[] content = ProtectedData.Protect(Json.Utf8.GetBytes(Json.Encode(chat)), null, DataProtectionScope.CurrentUser);
                File.WriteAllBytes(temp, content);
                if (File.Exists(file)) File.Replace(temp, file, null);
                else File.Move(temp, file);
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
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
            using (Lock()) File.Delete(FileFor(id));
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
                chat.Updated = DateTimeOffset.UtcNow.ToString("o");
                chat.Count++;
                chat.Turns.Add(new Turn { Source = source, Time = chat.Updated, Prompt = message, Answer = reply.Text });
                int chars = chat.Turns.Sum(t => t.Prompt.Length + t.Answer.Length);
                while (chat.Turns.Count > 1 && (chat.Turns.Count > 100 || chars > 750000))
                {
                    chars -= chat.Turns[0].Prompt.Length + chat.Turns[0].Answer.Length;
                    chat.Turns.RemoveAt(0);
                }
                try { Save(chat); reply.Saved = true; }
                catch (IOException) { reply.Saved = false; }
                catch (UnauthorizedAccessException) { reply.Saved = false; }
                catch (CryptographicException) { reply.Saved = false; }
                catch (InvalidOperationException) { reply.Saved = false; }
                return reply;
            }
        }
    }
}
